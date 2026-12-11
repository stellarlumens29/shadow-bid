# Faucet blocker — Sepolia ETH for the deployer (12 Dec 2026, ~01:55 WIB)

Deployer: `0xd8093F4A5fD20874F903536a9d6d336b6883e755` (fresh, testnet-only, key in
`deployer.key` 0600). Balance verified 0 ETH on Sepolia via public RPC
(`ethereum-sepolia-rpc.publicnode.com`, chain 11155111).

## What was tried (all from this VM, no browser, no logins)

| Faucet | Result |
|---|---|
| pk910 PoW faucet (`sepolia-faucet.pk910.de`) | JS bundle loads Cloudflare Turnstile (`cf__reactTurnstileOnLoad`, `challenges.cloudflare.com`). Claim flow renders a Turnstile captcha. Cannot be solved from this VM. |
| Chainlink faucet (`faucets.chain.link/sepolia`) | Claim POSTs to `/api/faucet` with `{turnstileToken, requests, walletAddress}`. Turnstile captcha required. Cannot be solved from this VM. |
| Alchemy faucet (`sepoliafaucet.com`) | No account required, BUT requires >= 0.001 ETH on Ethereum mainnet + real mainnet tx history on the claiming wallet. Fresh deployer has none → would be rejected. |
| QuickNode faucet (`faucet.quicknode.com/ethereum/sepolia`) | No account, BUT requires a small mainnet balance + a verification step. Fresh deployer has none → would be rejected. |
| Chainstack faucet | Requires Chainstack API key + >= 0.08 ETH on mainnet. Not available. |
| Google Cloud Web3 faucet (`cloud.google.com/application/web3/faucet/ethereum/sepolia`) | Google account sign-in required. Needs a browser + his Google account. |
| testnet.help / faucet.zalalena.com | Captcha ("I'm not a robot") required. Cannot be solved from this VM. |
| GetSepolia (`debutly.app/app/getsepolia`) | Advertises 0.02 ETH / 24h with just an address, no account. Claim endpoint is not discoverable from the page's static assets (no API route in the HTML/JS chunks); no claim was attempted (no blind POSTs to guessed endpoints). |
| Infura faucet | Links redirect to Infura homepage (dead, confirmed by two faucet lists 3 Dec 2026). |
| Paradigm faucet | X/Twitter auth required. |

No Zama-run Sepolia ETH faucet exists (Zama's own faucet was for their Confidential
Blockchain Protocol testnet tokens, not Sepolia ETH).

## What is needed

~0.05–0.1 Sepolia ETH to the deployer address above (contract deploy ~0.005 ETH,
test flow ~0.03 ETH incl. funding 3 test bidders + round prize 0.01 ETH).

Fastest route for the parent (browser, ~2 min): Google Cloud Web3 faucet, signed in
as stellarlumens29@gmail.com → paste the deployer address → claim. Alternative:
Alchemy faucet from a wallet that already holds >= 0.001 ETH on mainnet.

## Status

Everything else is built and ready: contract compiled + 8/8 mock tests pass,
deploy script + Sepolia test script written, frontend built. The moment the deployer
is funded, run `npx hardhat deploy --network sepolia` then
`node scripts/test-sepolia.cjs` — no other step is blocked.
