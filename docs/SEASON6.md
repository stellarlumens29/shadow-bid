# Shadow Sale — Zama Season 6 (Confidential Finance on BNB Chain)

Built for the Zama track of the BNB Privacy Hackathon (HackQuest), Zama
Developer Program Mainnet Season 6. Submissions close **15 Jan 2027**.
Official direction this entry follows: *sealed-bid allocations for token
sales and launchpads* (zama.org Season 6 announcement, 15 Dec 2026).

## Why public bids break token sales

- **Whale-copying:** a large buyer's visible price becomes the market's
  anchor; copycats bid the same or one tick more and steal allocation
  without doing their own price discovery.
- **Front-running:** a sniper who sees the current clearing price can
  outbid it by the minimum increment in the same block.
- **Demand leakage:** every participant's willingness to pay is public
  forever, which poisons future sales, OTC pricing, and treasury strategy.

A sealed-bid allocation only works if the seal is real. Commit-reveal
schemes leak at reveal time (all prices become public) and can be
griefed by non-revealers. FHE keeps losing prices encrypted forever and
needs no reveal step from participants.

## What is encrypted, who can decrypt

| Data | Visibility |
|---|---|
| Every sealed price | Encrypted in the browser (`@zama-fhe/relayer-sdk`), stored on-chain as an `euint32` ciphertext handle. Never plaintext anywhere. |
| Prices during the sale | Invisible to everyone: other participants, the issuer, the contract itself (it only holds handles). |
| Winner + winning price | Publicly decrypted **after** the deadline via the Zama relayer/KMS; the decryption proof is verified on-chain (`FHE.checkSignatures`) before the result is stored. This is the only plaintext the sale produces. |
| Losing prices | **Never decrypted.** Never marked publicly decryptable; the relayer refuses. Verified in the BSC testnet run (see TEST-BSC.md once deployed). |
| Issuer floor price | Sealed like any bid. Revealed only if it wins (no allocation made). |
| Participant addresses, sale timing, slot count, token symbol | Public, as on any EVM chain. |

A participant can user-decrypt their **own** sealed price (the contract
grants `FHE.allow` to the bidder); nobody else can.

## Allocation rule

Highest **unique** sealed price wins the allocation slot. Uniqueness is
the anti-copy mechanism: copying the leading price exactly cancels both
bids, so the profitable strategy is bidding your own honest price, not
mirroring a whale. The issuer may seal a floor price; if the floor is
the highest unique price, no allocation is made and the allocation
credit returns to the issuer.

Example: 100 slots of SHDW, sealed floor 500. Alice seals 700, Bob
seals 500, Carol seals 900. Bob ties the floor (not unique), Alice is
unique but lower, Carol's 900 wins the allocation. Nobody learns
Alice's or Bob's price.

## Architecture

```
frontend/ (Vite + TypeScript + ethers v6 + @zama-fhe/relayer-sdk)
  │  encrypts sealed prices in the browser · BSC testnet (chain 97)
  ▼
contracts/ShadowSale.sol  (@fhevm/solidity 0.14.9, ZamaMultiChainConfig)
  │  createSale · placeSealedBid · resolve · finalizeResolution · claimAllocation
  ▼
BNB Smart Chain testnet ── Zama relayer/KMS (public decryption of winner only)
```

Zama BSC testnet config (official docs, verified 15 Dec 2026 —
docs.zama.org `configure.md` + `chains-and-rpc.md`):

- Chain ID 97, RPC `https://bsc-testnet-rpc.publicnode.com`
- ACL `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36`
- FHEVMExecutor `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08`
- InputVerifier `0xDd378841F0125656b97818d9d371e1027Df4c424`
- KMSVerifier `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB`
- Relayer `https://relayer.testnet.zama.org` (testnet group, no API key)
- Explorer https://testnet.bscscan.com

relayer-sdk 0.4.5 ships no BSC preset, so `scripts/bsc-config.cjs` and
the frontend build the instance config from the official addresses.
Verified live 15 Dec 2026: relayer instance creation + input encryption
succeed against chain 97.

## Relationship to Season 5

Shadow Bid (Season 5, confidential gaming) proved the sealed-bid
mechanism on Sepolia: contract
`0x2d42D729C21AEDfCd44F770B99eA7b64Bb45A16A`, winner 900, claim
verified, loser sealed (docs/TEST-SEPOLIA.md). It was never submitted
to Season 5. Shadow Sale is a new contract reframed for confidential
finance — token sale allocation with slot count, token symbol, issuer
floor, and anti-copy uniqueness — ported to BNB Smart Chain testnet
for Season 6. The Sepolia game contract and demo stay untouched on
`main`; Season 6 work lives on branch `season6-bsc`.

## Run it

```bash
npm install
node scripts/compile-shadowsale.cjs   # solc direct (hardhat plugin 0.4.2
                                      # rejects the multi-chain ZamaConfig)
node scripts/deploy-bsc.cjs           # needs free tBNB in deployer.key
node scripts/test-bsc.cjs             # full seal-resolve-finalize-claim flow
cd frontend && npm install
VITE_CONTRACT_ADDRESS=0x... npm run build
```

## Status (15 Dec 2026)

- [x] Season 6 + HackQuest rules verified from official pages
- [x] BSC testnet Zama config verified from official docs + live relayer check
- [x] ShadowSale contract compiled (solc 0.8.26, @fhevm/solidity 0.14.9)
- [x] Frontend reframed to token sale allocation, builds clean
- [x] tBNB faucet for deployer — 0.1 tBNB via official BNB Chain Telegram bot, 15 Dec 2026
- [x] Deploy + full on-chain test on BSC testnet — contract 0x2d42D729C21AEDfCd44F770B99eA7b64Bb45A16A, winner 900 verified, loser sealed (docs/TEST-BSC.md)
- [x] Demo deployed — https://stellarlumens29.github.io/shadow-bid/season6/ (HTTP 200, bundle contains BSC contract address; Sepolia demo at root untouched)
- [x] HackQuest join — registered for BNB Privacy Hackathon 15 Dec 2026 via Google; Zama track choice not offered at registration, expected at submission
- [ ] 3-minute video pitch (real face) — needs creator ACC
- [ ] X thread tagging @zama @BNBCHAIN #ZamaDeveloperProgram — needs ACC
- [ ] HackQuest submission — needs explicit ACC, deadline 15 Jan 2027
