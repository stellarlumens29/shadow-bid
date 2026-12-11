# Sepolia test results

The full-flow test script is `scripts/test-sepolia.cjs`. It creates a round
(prize 0.01 ETH, 90s window, sealed house reserve 500), funds 3 fresh bidder
wallets, places sealed bids (alice 700, bob 500, carol 900), waits for the
deadline, resolves, publicly decrypts the winner via the relayer, finalizes
on-chain, verifies winner = carol with winning bid 900, has carol claim the
pot, and verifies a loser's bid handle is NOT publicly decryptable.

**Status: NOT RUN YET — blocked on funding.** The deployer
(`0xd8093F4A5fD20874F903536a9d6d336b6883e755`) holds 0 Sepolia ETH, so no
contract is deployed and no Sepolia test can run. See
[FAUCET-BLOCKER.md](FAUCET-BLOCKER.md) for exactly which faucets were tried
and what each asked for.

Once funded, run:

```bash
npx hardhat deploy --network sepolia --tags ShadowBid
node scripts/test-sepolia.cjs
```

The script appends its results to this file automatically.
