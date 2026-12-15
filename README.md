# Shadow Sale (Season 6) / Shadow Bid (Season 5)

**Season 6 — confidential finance on BNB Chain:** Shadow Sale is a
sealed-bid token sale allocation where nobody can front-run or copy a
whale's price. Only the winning allocation is ever revealed; losing
prices stay sealed forever. See [docs/SEASON6.md](docs/SEASON6.md) for
the design, official BSC testnet config, and status checklist.
Branch `season6-bsc`; BSC testnet deploy + demo pending tBNB faucet.

---

# Shadow Bid

**The sealed-bid auction nobody can spy on.** A confidential game built on the
[Zama Protocol](https://www.zama.org/) (FHEVM) for the Zama Developer Program
Mainnet Season 5: Confidential Gaming.

- **Live demo:** https://stellarlumens29.github.io/shadow-bid/ (Sepolia testnet)
- **Contract (Sepolia):** `0x2d42D729C21AEDfCd44F770B99eA7b64Bb45A16A`
- **Etherscan:** https://sepolia.etherscan.io/address/0x2d42D729C21AEDfCd44F770B99eA7b64Bb45A16A
- **Sepolia end-to-end test:** [docs/TEST-SEPOLIA.md](docs/TEST-SEPOLIA.md)

## What it is

A round has a prize pot (Sepolia ETH, funded by the round creator) and a bidding
deadline. Anyone can place **one sealed bid** — a number from 1 to 1000 — which is
encrypted in the browser and stored encrypted on-chain. Nobody sees any bid:
not the other players, not the creator, not even the contract itself.

After the deadline, anyone calls `resolve()`. The contract finds the highest
**unique** bid homomorphically — the whole comparison runs on ciphertexts — and
then publicly decrypts **only** the winner index and the winning bid amount via
the Zama relayer/KMS, with an on-chain signature check. Every losing bid stays
encrypted forever.

The winner claims the pot.

## How to play

1. Connect a wallet (MetaMask / Rabby) on **Sepolia**.
2. **Create a round** — set the prize (ETH), the bidding window, and optionally a
   sealed house reserve bid (see below).
3. **Place a bid** — pick a number 1–1000. It is encrypted in your browser before
   it leaves your machine. One bid per address per round.
4. **Wait for the deadline**, then anyone can hit **Resolve**, then **Finalize**
   (the public decrypt of the winner).
5. **Claim** — if you won, claim the pot. If the house reserve won, the creator
   reclaims it.

### The twist: highest *unique* bid wins

Bids are free points, so if plain "highest wins" applied, everyone would just bid
1000. Uniqueness is what makes the game real: if two players both bid 900, both
are cancelled and the next-highest unique bid wins. You have to guess a number
nobody else picked — a sealed game of chicken.

## Confidentiality design

| Data | Visibility |
|---|---|
| Every bid | Encrypted in the browser (`@zama-fhe/relayer-sdk`), stored on-chain as an `euint32` ciphertext. Never in plaintext anywhere. |
| Bids during the round | Invisible to everyone, including the contract. The contract only ever holds handles. |
| Winner index + winning bid | Publicly decrypted **after** the deadline via the relayer/KMS, with the decryption proof verified on-chain (`FHE.checkSignatures`). This is the only plaintext the game ever produces. |
| Losing bids | **Never decrypted.** They are never marked publicly decryptable, so the relayer will not decrypt them. They stay sealed forever. |
| Reserve bid | Sealed like any other bid. Its value is revealed only if it wins. |

How the winner is found without seeing bids: `resolve()` loops over the encrypted
bids with `FHE.gt` / `FHE.eq` comparisons and `FHE.select` accumulators, computing
the max and its uniqueness entirely on ciphertexts. The contract then marks only
the two result handles publicly decryptable. The Sepolia test verifies the
losers' handles are not publicly decryptable (the relayer refuses).

## Fairness

- **Bids are points, not escrowed ETH.** A bid costs nothing but gas. This is a
  deliberate design choice: if bids were escrowed ETH, bid amounts would leak
  through wallet balances and transaction values. Points keep bids truly secret.
- **One bid per address per round**, enforced on-chain (`placeBid` reverts on a
  second bid). No bid editing.
- **The winner is proven, not trusted.** The winning bid is publicly decrypted
  with a KMS signature that the contract verifies on-chain before it is accepted.
  A forged cleartext is rejected (`KMSInvalidSigner`).
- **House-reserve mode.** A round can carry a sealed reserve bid set by the
  creator, so a solo player can still play: beat the reserve and you win the pot.
  If the reserve is the max (or the top bids tie), there is no winner and the
  pot returns to the creator. The reserve value is never revealed unless it wins.
- **Anyone can resolve.** After the deadline, any address may call `resolve()`
  and `finalizeResolution()` — the game cannot be stalled by the creator.
- **Bid range is enforced on-chain.** Bids outside 1–1000 are clamped to 0 by an
  FHE range check and can never win.

## Architecture

```
frontend/ (Vite + TypeScript + ethers v6 + @zama-fhe/relayer-sdk)
  │  encrypts bids in the browser · calls the contract · public-decrypts the winner
  ▼
contracts/ShadowBid.sol  (@fhevm/solidity 0.11, Solidity ^0.8.24)
  │  createRound · placeBid · resolve · finalizeResolution · claimPrize
  ▼
Sepolia testnet  ── relayer/KMS (public decryption of the winner only)
```

Contract entry points:

- `createRound(durationSeconds, hasReserve, reserveHandle, reserveProof)` payable — creates a round and funds the prize pot.
- `placeBid(roundId, bidHandle, inputProof)` — one sealed bid per address.
- `resolve(roundId)` — after the deadline; computes the winner homomorphically and marks the two result handles publicly decryptable.
- `finalizeResolution(roundId, abiEncodedCleartexts, decryptionProof)` — verifies the KMS proof on-chain and records the winner.
- `claimPrize(roundId)` — winner claims the pot; creator reclaims it when there is no winner.
- Views: `getRound`, `getBidders`, `getBidHandle`, `getResultHandles`, `roundCount`.

## Run locally

```bash
# Contract (Hardhat + FHEVM mock — no Sepolia ETH needed for tests)
npm install
npx hardhat test            # 8 ShadowBid tests + 3 template tests

# Frontend
cd frontend
npm install
VITE_CONTRACT_ADDRESS=0xYourDeployedAddress npm run dev
```

Deploy to Sepolia (needs a funded deployer — see
[docs/FAUCET-BLOCKER.md](docs/FAUCET-BLOCKER.md)):

```bash
npx hardhat deploy --network sepolia --tags ShadowBid
node scripts/test-sepolia.cjs   # full flow: 3 bidders, resolve, claim, sealed-check
```

## Testing

- **Mock tests:** `test/ShadowBid.ts` — 8 tests, all passing (highest-unique wins,
  duplicate top bids cancel, reserve wins, no-bids, out-of-range clamp, one-bid
  rule, bids unreadable before/after resolve, resolve/finalize guards, forged
  cleartext rejected). Run with `npx hardhat test`.
- **Sepolia test:** `scripts/test-sepolia.cjs` — the real flow with 3 fresh bidder
  wallets. Results go to [docs/TEST-SEPOLIA.md](docs/TEST-SEPOLIA.md).
  **Blocked on funding** (deployer balance 0 ETH) — see
  [docs/FAUCET-BLOCKER.md](docs/FAUCET-BLOCKER.md).

## Known notes

- `@zama-fhe/relayer-sdk` 0.4.5 prints a deprecation notice ("use @zama-fhe/sdk
  instead"). The template pins the relayer-sdk and the full flow is verified
  against it; a migration to `@zama-fhe/sdk` is a post-submission cleanup, not a
  blocker.
- The SDK has no bare `"."` export — Node code imports
  `@zama-fhe/relayer-sdk/node`, browser code imports
  `@zama-fhe/relayer-sdk/web`.
- Max 8 bidders per round (`MAX_BIDDERS`) — the uniqueness check is O(n²) in
  FHE operations, so the cap keeps `resolve()` gas inside one block
  (~863k gas measured for 4 entries).

## Submission

Built for Zama Developer Program Mainnet Season 5: Confidential Gaming
(deadline 14 Dec 2026 23:59 AOE). Original code, from the official
[fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template) and
Zama docs only — no code from other Season 5 entries was read or used.
