# Shadow Bid — Sepolia end-to-end test

Contract: `0x2d42D729C21AEDfCd44F770B99eA7b64Bb45A16A`
Etherscan: https://sepolia.etherscan.io/address/0x2d42D729C21AEDfCd44F770B99eA7b64Bb45A16A
Deploy tx: `0x02c8664a0d6425bc0195716ab121147e19a111261a11aba7a5219356bcdcd914` (status 1, gasUsed 12833253)

## Run 2026-12-15 (round 1, full flow)

- Round 1: prize 0.01 ETH, sealed house reserve 500, bids alice 700 / bob 500 / carol 900
- Create tx: `0xde3131a32242d5a1fffface7b0f7a318567b5b4eb3637238dfd1ecfb3b666b3f`
- Bid txs: alice `0x07214f2f67a76161c483c89427b9a690f678890b3e595fd42ee21f608ba9690e`, bob `0xd830ea37e2ce232186c5f2cd11d95c3ec65ddd815366ff740072c76c13f4cb75`, carol `0x9a2704ab3dd97da8d3e53aa6a588c3dbd88c3fa435df436ac3ad0ef76a07cc3b`
- Resolve tx: `0xad569d77f3e6c9ad5a1b205d1be822e4fdc31358cf3b397d7246f7edac719c47` (gasUsed 1754181)
- Public decrypt (relayer/KMS): winning bid 900, winner index 3
- Finalize tx: `0x6aa9a511396e94d12601fad22f28676b4d46b1b8e5c1cd006803b61f7b08e100` (gasUsed 378756)
- Winner on-chain: carol `0xD719eC857bbc1c820C62D4470cbDaF19Ab69D3fc`, winning bid 900 — verified
- Claim tx: `0xc77084cc107f7eb0c8a765b20791578c7bcbd6378d556526c44e019e5cee10d8` (status 1, gasUsed 43771); round 1 claimed flag = true; prize 0.01 ETH minus claim gas 0.000000038874600856 ETH
- Loser bid handle not publicly decryptable: verified (relayer rejects public decryption)

## Round 0 (same flow, finalized after a script logging bug)

- Winner on-chain: carol `0x3963540D5dbbed85215Ab829351deE17cD17C7Ea`, winning bid 900
- Finalize tx: `0x8d1b3092cb9be985ebf4c48ff8ebdab71f78480f02d746d585a6d385c69bdb1e`
- Loser bid handle not publicly decryptable: verified
