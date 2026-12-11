// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint32, ebool, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title Shadow Bid — a sealed-bid auction where nobody sees any bid
/// @author stellarlumens29 — built for Zama Developer Program Mainnet Season 5: Confidential Gaming
/// @notice The game: every player seals ONE bid (points, 1-1000). The HIGHEST UNIQUE bid wins
/// the pot. "Unique" means no other bid has the same value. Bidding the max (1000) is a
/// trap: if anyone else also bids 1000, neither of you can win. You have to guess a high
/// number nobody else picks. On a transparent chain this game is impossible — everyone
/// would see the bid distribution and the game collapses. Here every bid stays encrypted
/// until the round resolves, and only the winning bid is ever revealed. Losing bids stay
/// sealed forever.
///
/// Bids are POINTS, not escrowed ETH: a bid costs nothing except the gas to place it, so
/// a bid can never be traced to a wallet balance. The pot is Sepolia ETH funded by the
/// round creator. One bid per address per round (anti-sybil, enforced on-chain).
///
/// House-reserve mode: the creator may seal a reserve bid when creating the round. The
/// reserve plays like any other bid. If the reserve wins, nobody wins and the pot returns
/// to the creator. The reserve value is revealed ONLY if it wins — if a player beats it,
/// the reserve stays sealed forever.
///
/// Resolution is the self-relaying public-decrypt flow of fhevm-solidity 0.11:
///  1. resolve() computes the winner homomorphically and marks the two result handles
///     (winning bid + winner index) publicly decryptable.
///  2. Anyone calls publicDecrypt([bidHandle, indexHandle]) via relayer-sdk.
///  3. Anyone submits the cleartexts + KMS proof to finalizeResolution(), which verifies
///     them with FHE.checkSignatures before storing the winner. No trusted party.
contract ShadowBid is ZamaEthereumConfig {
    /// @notice Suggested board: bids are points in [1, MAX_BID]. Out-of-range bids are
    /// clamped to 0 on-chain and can never win.
    uint32 public constant MAX_BID = 1000;

    /// @notice Max human bidders per round. Uniqueness is an O(n^2) FHE check, so the
    /// cap keeps resolve() gas inside one block. The house reserve (if any) is extra.
    uint8 public constant MAX_BIDDERS = 8;

    /// @notice Sentinel winner index meaning "no eligible bid" (nobody won).
    uint32 public constant NO_WINNER = type(uint32).max;

    /// @notice Bidder marker for the house reserve bid.
    address public constant HOUSE = address(0);

    struct Round {
        address payable creator;
        uint256 prize;
        uint256 deadline;
        address[] bidders; // bidder addresses in bid order; HOUSE (address(0)) = reserve
        euint32[] bids; // encrypted bid amounts, parallel to bidders
        bool resolutionRequested;
        bool resolved;
        address winner; // address(0) = nobody won (pot returns to creator)
        uint32 winningBid;
        bool claimed;
        euint32 resultBidHandle; // encrypted winning bid (decryptable after resolve)
        euint32 resultIndexHandle; // encrypted winner index (decryptable after resolve)
    }

    uint256 public roundCount;
    mapping(uint256 => Round) private _rounds;
    mapping(uint256 => mapping(address => bool)) private _hasBid;

    event RoundCreated(uint256 indexed roundId, address indexed creator, uint256 prize, uint256 deadline, bool hasReserve);
    event BidPlaced(uint256 indexed roundId, address indexed bidder, uint256 bidIndex);
    event ResolutionRequested(uint256 indexed roundId, bytes32 bidHandle, bytes32 indexHandle);
    event Resolved(uint256 indexed roundId, address indexed winner, uint32 winningBid);
    event PrizeClaimed(uint256 indexed roundId, address indexed claimer, uint256 prize);

    error ZeroPrize();
    error BadDuration();
    error TooManyBidders();
    error AlreadyBid();
    error RoundNotFound();
    error RoundNotOpen();
    error RoundNotEnded();
    error AlreadyRequested();
    error NotRequested();
    error AlreadyResolved();
    error NotResolved();
    error AlreadyClaimed();
    error NotWinner();

    /// @notice Create a round and fund the prize pot.
    /// @param durationSeconds bidding window in seconds (60s .. 7 days)
    /// @param hasReserve true to seal a house reserve bid with the round
    /// @param reserveBid encrypted reserve value (ignored when hasReserve is false)
    /// @param reserveProof input proof for the reserve value
    function createRound(
        uint256 durationSeconds,
        bool hasReserve,
        externalEuint32 reserveBid,
        bytes calldata reserveProof
    ) external payable returns (uint256 roundId) {
        if (msg.value == 0) revert ZeroPrize();
        if (durationSeconds < 60 || durationSeconds > 7 days) revert BadDuration();

        roundId = roundCount++;
        Round storage r = _rounds[roundId];
        r.creator = payable(msg.sender);
        r.prize = msg.value;
        r.deadline = block.timestamp + durationSeconds;

        if (hasReserve) {
            euint32 reserve = FHE.fromExternal(reserveBid, reserveProof);
            reserve = _clampBid(reserve);
            r.bidders.push(HOUSE);
            r.bids.push(reserve);
            FHE.allowThis(reserve);
        }

        emit RoundCreated(roundId, msg.sender, msg.value, r.deadline, hasReserve);
    }

    /// @notice Seal one bid for a round. One bid per address, enforced on-chain.
    /// @dev The bid value is encrypted in the caller's browser with the relayer SDK.
    /// Out-of-range values are clamped to 0 and can never win.
    function placeBid(uint256 roundId, externalEuint32 bid, bytes calldata proof) external {
        Round storage r = _rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (block.timestamp >= r.deadline || r.resolutionRequested) revert RoundNotOpen();
        if (_hasBid[roundId][msg.sender]) revert AlreadyBid();
        if (r.bidders.length >= uint256(MAX_BIDDERS) + 1) revert TooManyBidders();

        euint32 amount = FHE.fromExternal(bid, proof);
        amount = _clampBid(amount);

        _hasBid[roundId][msg.sender] = true;
        r.bidders.push(msg.sender);
        r.bids.push(amount);
        FHE.allowThis(amount);
        FHE.allow(amount, msg.sender); // bidder can user-decrypt their OWN bid later

        emit BidPlaced(roundId, msg.sender, r.bidders.length - 1);
    }

    /// @notice After the deadline, compute the winner homomorphically and mark the two
    /// result handles publicly decryptable. Anyone may call this.
    /// @dev Highest UNIQUE bid wins. Uniqueness is a pairwise FHE.eq OR-chain per bid.
    function resolve(uint256 roundId) external {
        Round storage r = _rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (block.timestamp < r.deadline) revert RoundNotEnded();
        if (r.resolutionRequested) revert AlreadyRequested();

        uint256 n = r.bids.length;
        euint32 bestBid = FHE.asEuint32(0);
        euint32 bestIndex = FHE.asEuint32(NO_WINNER);

        for (uint256 i = 0; i < n; i++) {
            // Is bid i unique? OR together "equals some other bid j".
            ebool hasMatch = FHE.asEbool(false);
            for (uint256 j = 0; j < n; j++) {
                if (i == j) continue;
                hasMatch = FHE.or(hasMatch, FHE.eq(r.bids[i], r.bids[j]));
            }
            ebool unique = FHE.not(hasMatch);
            euint32 eligible = FHE.select(unique, r.bids[i], FHE.asEuint32(0));
            ebool better = FHE.gt(eligible, bestBid);
            bestBid = FHE.select(better, eligible, bestBid);
            bestIndex = FHE.select(better, FHE.asEuint32(uint32(i)), bestIndex);
        }

        r.resultBidHandle = bestBid;
        r.resultIndexHandle = bestIndex;
        FHE.allowThis(bestBid);
        FHE.allowThis(bestIndex);
        FHE.makePubliclyDecryptable(bestBid);
        FHE.makePubliclyDecryptable(bestIndex);
        r.resolutionRequested = true;

        emit ResolutionRequested(roundId, FHE.toBytes32(bestBid), FHE.toBytes32(bestIndex));
    }

    /// @notice Finalize a resolved round with the relayer's public-decrypt output.
    /// @dev Anyone may submit. The KMS proof is verified on-chain; a forged cleartext
    /// reverts. Handles must be in the order [winningBid, winnerIndex], matching the
    /// publicDecrypt call, and cleartexts must be abi.encode(uint32, uint32) in that order.
    function finalizeResolution(
        uint256 roundId,
        bytes calldata abiEncodedCleartexts,
        bytes calldata decryptionProof
    ) external {
        Round storage r = _rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (!r.resolutionRequested) revert NotRequested();
        if (r.resolved) revert AlreadyResolved();

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(r.resultBidHandle);
        handles[1] = FHE.toBytes32(r.resultIndexHandle);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        (uint32 winningBid, uint32 winnerIndex) = abi.decode(abiEncodedCleartexts, (uint32, uint32));

        r.winningBid = winningBid;
        if (winnerIndex == NO_WINNER || winnerIndex >= r.bidders.length) {
            r.winner = address(0);
        } else {
            r.winner = r.bidders[winnerIndex];
        }
        r.resolved = true;

        emit Resolved(roundId, r.winner, winningBid);
    }

    /// @notice Winner claims the pot. If nobody won (reserve won or no eligible bid),
    /// the creator reclaims the pot.
    function claimPrize(uint256 roundId) external {
        Round storage r = _rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (!r.resolved) revert NotResolved();
        if (r.claimed) revert AlreadyClaimed();

        address claimer;
        if (r.winner == address(0)) {
            claimer = r.creator;
        } else {
            claimer = r.winner;
        }
        if (msg.sender != claimer) revert NotWinner();

        r.claimed = true;
        uint256 prize = r.prize;
        (bool ok, ) = payable(claimer).call{value: prize}("");
        require(ok, "prize transfer failed");

        emit PrizeClaimed(roundId, claimer, prize);
    }

    /// @notice Clamp a bid into the [1, MAX_BID] board; out-of-range becomes 0 (never wins).
    function _clampBid(euint32 bid) internal returns (euint32) {
        ebool inRange = FHE.and(FHE.ge(bid, FHE.asEuint32(1)), FHE.le(bid, FHE.asEuint32(MAX_BID)));
        return FHE.select(inRange, bid, FHE.asEuint32(0));
    }

    // ---- view helpers ----

    function getRound(
        uint256 roundId
    )
        external
        view
        returns (
            address creator,
            uint256 prize,
            uint256 deadline,
            uint256 bidderCount,
            bool resolutionRequested,
            bool resolved,
            address winner,
            uint32 winningBid,
            bool claimed
        )
    {
        Round storage r = _rounds[roundId];
        return (
            r.creator,
            r.prize,
            r.deadline,
            r.bidders.length,
            r.resolutionRequested,
            r.resolved,
            r.winner,
            r.winningBid,
            r.claimed
        );
    }

    function getBidders(uint256 roundId) external view returns (address[] memory) {
        return _rounds[roundId].bidders;
    }

    function getBidHandle(uint256 roundId, uint256 index) external view returns (euint32) {
        return _rounds[roundId].bids[index];
    }

    function getResultHandles(uint256 roundId) external view returns (bytes32 bidHandle, bytes32 indexHandle) {
        Round storage r = _rounds[roundId];
        return (FHE.toBytes32(r.resultBidHandle), FHE.toBytes32(r.resultIndexHandle));
    }

    function hasBidderBid(uint256 roundId, address bidder) external view returns (bool) {
        return _hasBid[roundId][bidder];
    }
}
