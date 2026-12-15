// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint32, ebool, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title Shadow Sale — sealed-bid token sale allocation nobody can front-run
/// @author stellarlumens29 — built for Zama Developer Program Mainnet Season 6:
///         Confidential Finance on BNB Chain (BNB Privacy Hackathon, Zama track)
/// @notice A token sale / launchpad allocation round where every participant seals
/// their price (1-1000 price units). Public bids break token sales: whales get
/// copied, snipers front-run the clearing price by one tick, and small buyers
/// reveal their whole demand curve. Here every sealed price stays encrypted
/// until the sale closes, the allocation is computed homomorphically, and only
/// the winning allocation (winner + winning price) is ever revealed. Losing
/// prices stay sealed forever — nobody learns what the losers were willing to pay.
///
/// Allocation rule: the HIGHEST UNIQUE sealed price wins the allocation slot.
/// Uniqueness is the anti-copy mechanism: copying a whale's exact price cancels
/// both bids instead of stealing the slot, so participants must bid their own
/// honest price. The issuer may seal a floor price when opening the sale; if
/// the floor wins, no allocation is made and the allocation credit returns to
/// the issuer. The floor is revealed ONLY if it wins.
///
/// Prices are sealed price UNITS, not escrowed funds: a bid costs nothing except
/// gas, so a sealed price can never be traced to a wallet balance. The
/// allocation credit (tBNB on BSC testnet) is funded by the sale issuer and
/// claimed by the winner. One sealed bid per address per sale (anti-sybil,
/// enforced on-chain).
///
/// Resolution is the self-relaying public-decrypt flow of fhevm-solidity:
///  1. resolve() computes the winner homomorphically and marks the two result
///     handles (winning price + winner index) publicly decryptable.
///  2. Anyone calls publicDecrypt([priceHandle, indexHandle]) via the relayer.
///  3. Anyone submits the cleartexts + KMS proof to finalizeResolution(), which
///     verifies them with FHE.checkSignatures before storing the winner.
///     No trusted party, no issuer discretion after the sale closes.
contract ShadowSale is ZamaMultiChainConfig {

    /// @notice Suggested board: bids are points in [1, MAX_PRICE]. Out-of-range bids are
    /// clamped to 0 on-chain and can never win.
    uint32 public constant MAX_PRICE = 1000;

    /// @notice Max human participants per sale. Uniqueness is an O(n^2) FHE check, so the
    /// cap keeps resolve() gas inside one block. The issuer floor floor (if any) is extra.
    uint8 public constant MAX_PARTICIPANTS = 8;

    /// @notice Sentinel winner index meaning "no eligible bid" (nobody won).
    uint32 public constant NO_WINNER = type(uint32).max;

    /// @notice Participant marker for the issuer floor floor bid.
    address public constant ISSUER_FLOOR = address(0);

    struct Sale {
        address payable issuer;
        uint256 allocationCredit;
        uint256 deadline;
        uint32 slotCount; // allocation slots this sale represents (e.g. 100)
        string tokenSymbol; // sale token label, e.g. "SHDW"
        address[] participants; // participant addresses in bid order; ISSUER_FLOOR (address(0)) = floor
        euint32[] bids; // encrypted bid amounts, parallel to participants
        bool resolutionRequested;
        bool resolved;
        address winner; // address(0) = nobody won (credit returns to issuer)
        uint32 winningPrice;
        bool claimed;
        euint32 resultBidHandle; // encrypted winning bid (decryptable after resolve)
        euint32 resultIndexHandle; // encrypted winner index (decryptable after resolve)
    }

    uint256 public saleCount;
    mapping(uint256 => Sale) private _sales;
    mapping(uint256 => mapping(address => bool)) private _hasBid;

    event SaleCreated(uint256 indexed saleId, address indexed issuer, uint256 allocationCredit, uint256 deadline, uint32 slotCount, string tokenSymbol, bool hasFloor);
    event SealedBidPlaced(uint256 indexed saleId, address indexed participant, uint256 bidIndex);
    event ResolutionRequested(uint256 indexed saleId, bytes32 bidHandle, bytes32 indexHandle);
    event Resolved(uint256 indexed saleId, address indexed winner, uint32 winningPrice);
    event AllocationClaimed(uint256 indexed saleId, address indexed claimer, uint256 allocationCredit);

    error ZeroAllocation();
    error BadDuration();
    error TooManyParticipants();
    error AlreadyBid();
    error SaleNotFound();
    error SaleNotOpen();
    error SaleNotEnded();
    error AlreadyRequested();
    error NotRequested();
    error AlreadyResolved();
    error NotResolved();
    error AlreadyClaimed();
    error NotWinner();

    /// @notice Open a sale and fund the allocation credit.
    /// @param durationSeconds bidding window in seconds (60s .. 7 days)
    /// @param hasFloor true to seal an issuer floor price with the sale
    /// @param floorPrice encrypted floor value (ignored when hasFloor is false)
    /// @param floorProof input proof for the floor value
    function createSale(
        uint256 durationSeconds,
        uint32 slotCount,
        string calldata tokenSymbol,
        bool hasFloor,
        externalEuint32 floorPrice,
        bytes calldata floorProof
    ) external payable returns (uint256 saleId) {
        if (msg.value == 0) revert ZeroAllocation();
        if (durationSeconds < 60 || durationSeconds > 7 days) revert BadDuration();

        saleId = saleCount++;
        Sale storage r = _sales[saleId];
        r.issuer = payable(msg.sender);
        r.allocationCredit = msg.value;
        r.deadline = block.timestamp + durationSeconds;
        r.slotCount = slotCount;
        r.tokenSymbol = tokenSymbol;

        if (hasFloor) {
            euint32 floor = FHE.fromExternal(floorPrice, floorProof);
            floor = _clampBid(floor);
            r.participants.push(ISSUER_FLOOR);
            r.bids.push(floor);
            FHE.allowThis(floor);
        }

        emit SaleCreated(saleId, msg.sender, msg.value, r.deadline, slotCount, tokenSymbol, hasFloor);
    }

    /// @notice Seal one price bid for a sale. One bid per address, enforced on-chain.
    /// @dev The bid value is encrypted in the caller's browser with the relayer SDK.
    /// Out-of-range values are clamped to 0 and can never win.
    function placeSealedBid(uint256 saleId, externalEuint32 bid, bytes calldata proof) external {
        Sale storage r = _sales[saleId];
        if (r.issuer == address(0)) revert SaleNotFound();
        if (block.timestamp >= r.deadline || r.resolutionRequested) revert SaleNotOpen();
        if (_hasBid[saleId][msg.sender]) revert AlreadyBid();
        if (r.participants.length >= uint256(MAX_PARTICIPANTS) + 1) revert TooManyParticipants();

        euint32 amount = FHE.fromExternal(bid, proof);
        amount = _clampBid(amount);

        _hasBid[saleId][msg.sender] = true;
        r.participants.push(msg.sender);
        r.bids.push(amount);
        FHE.allowThis(amount);
        FHE.allow(amount, msg.sender); // participant can user-decrypt their OWN bid later

        emit SealedBidPlaced(saleId, msg.sender, r.participants.length - 1);
    }

    /// @notice After the deadline, compute the winner homomorphically and mark the two
    /// result handles publicly decryptable. Anyone may call this.
    /// @dev Highest UNIQUE bid wins. Uniqueness is a pairwise FHE.eq OR-chain per bid.
    function resolve(uint256 saleId) external {
        Sale storage r = _sales[saleId];
        if (r.issuer == address(0)) revert SaleNotFound();
        if (block.timestamp < r.deadline) revert SaleNotEnded();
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

        emit ResolutionRequested(saleId, FHE.toBytes32(bestBid), FHE.toBytes32(bestIndex));
    }

    /// @notice Finalize a resolved sale with the relayer's public-decrypt output.
    /// @dev Anyone may submit. The KMS proof is verified on-chain; a forged cleartext
    /// reverts. Handles must be in the order [winningPrice, winnerIndex], matching the
    /// publicDecrypt call, and cleartexts must be abi.encode(uint32, uint32) in that order.
    function finalizeResolution(
        uint256 saleId,
        bytes calldata abiEncodedCleartexts,
        bytes calldata decryptionProof
    ) external {
        Sale storage r = _sales[saleId];
        if (r.issuer == address(0)) revert SaleNotFound();
        if (!r.resolutionRequested) revert NotRequested();
        if (r.resolved) revert AlreadyResolved();

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(r.resultBidHandle);
        handles[1] = FHE.toBytes32(r.resultIndexHandle);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        (uint32 winningPrice, uint32 winnerIndex) = abi.decode(abiEncodedCleartexts, (uint32, uint32));

        r.winningPrice = winningPrice;
        if (winnerIndex == NO_WINNER || winnerIndex >= r.participants.length) {
            r.winner = address(0);
        } else {
            r.winner = r.participants[winnerIndex];
        }
        r.resolved = true;

        emit Resolved(saleId, r.winner, winningPrice);
    }

    /// @notice Winner claims the allocation credit. If nobody won (floor won or no
    /// eligible bid), the issuer reclaims the credit.
    function claimAllocation(uint256 saleId) external {
        Sale storage r = _sales[saleId];
        if (r.issuer == address(0)) revert SaleNotFound();
        if (!r.resolved) revert NotResolved();
        if (r.claimed) revert AlreadyClaimed();

        address claimer;
        if (r.winner == address(0)) {
            claimer = r.issuer;
        } else {
            claimer = r.winner;
        }
        if (msg.sender != claimer) revert NotWinner();

        r.claimed = true;
        uint256 allocationCredit = r.allocationCredit;
        (bool ok, ) = payable(claimer).call{value: allocationCredit}("");
        require(ok, "allocationCredit transfer failed");

        emit AllocationClaimed(saleId, claimer, allocationCredit);
    }

    /// @notice Clamp a bid into the [1, MAX_PRICE] board; out-of-range becomes 0 (never wins).
    function _clampBid(euint32 bid) internal returns (euint32) {
        ebool inRange = FHE.and(FHE.ge(bid, FHE.asEuint32(1)), FHE.le(bid, FHE.asEuint32(MAX_PRICE)));
        return FHE.select(inRange, bid, FHE.asEuint32(0));
    }

    // ---- view helpers ----

    function getSale(
        uint256 saleId
    )
        external
        view
        returns (
            address issuer,
            uint256 allocationCredit,
            uint256 deadline,
            uint256 participantCount,
            bool resolutionRequested,
            bool resolved,
            address winner,
            uint32 winningPrice,
            bool claimed,
            uint32 slotCount,
            string memory tokenSymbol
        )
    {
        Sale storage r = _sales[saleId];
        return (
            r.issuer,
            r.allocationCredit,
            r.deadline,
            r.participants.length,
            r.resolutionRequested,
            r.resolved,
            r.winner,
            r.winningPrice,
            r.claimed,
            r.slotCount,
            r.tokenSymbol
        );
    }

    function getParticipants(uint256 saleId) external view returns (address[] memory) {
        return _sales[saleId].participants;
    }

    function getBidHandle(uint256 saleId, uint256 index) external view returns (euint32) {
        return _sales[saleId].bids[index];
    }

    function getResultHandles(uint256 saleId) external view returns (bytes32 bidHandle, bytes32 indexHandle) {
        Sale storage r = _sales[saleId];
        return (FHE.toBytes32(r.resultBidHandle), FHE.toBytes32(r.resultIndexHandle));
    }

    function hasParticipantBid(uint256 saleId, address participant) external view returns (bool) {
        return _hasBid[saleId][participant];
    }
}
