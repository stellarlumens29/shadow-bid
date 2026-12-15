/**
 * Deploy ShadowSale to BNB Smart Chain testnet (chain 97).
 * Needs tBNB in the deployer (deployer.key, gitignored) — free faucet only.
 *
 *   node scripts/compile-shadowsale.cjs
 *   node scripts/deploy-bsc.cjs
 */
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
const { BSC_TESTNET_RPC } = require("./bsc-config.cjs");

async function main() {
  const root = path.join(__dirname, "..");
  const artifact = JSON.parse(fs.readFileSync(path.join(root, "artifacts-bsc", "ShadowSale.json"), "utf8"));
  const key = fs.readFileSync(path.join(root, "deployer.key"), "utf8").trim();
  const provider = new ethers.JsonRpcProvider(BSC_TESTNET_RPC);
  const deployer = new ethers.Wallet(key, provider);
  const net = await provider.getNetwork();
  const bal = await provider.getBalance(deployer.address);
  console.log(`Network chainId ${net.chainId} (expected 97)`);
  console.log(`Deployer ${deployer.address} balance ${ethers.formatEther(bal)} tBNB`);
  if (net.chainId !== 97n) throw new Error("WRONG CHAIN");
  if (bal === 0n) throw new Error("DEPLOYER HAS 0 tBNB — claim the free faucet first");

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);
  const contract = await factory.deploy();
  const receipt = await contract.deploymentTransaction().wait();
  const address = await contract.getAddress();
  console.log(`ShadowSale deployed: ${address}`);
  console.log(`Deploy tx: ${receipt.hash} status ${receipt.status} gasUsed ${receipt.gasUsed}`);
  console.log(`confidentialProtocolId: ${await contract.confidentialProtocolId()}`);
  console.log(`Explorer: https://testnet.bscscan.com/address/${address}`);

  const outDir = path.join(root, "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "bsc-testnet-address.txt"), address + "\n");
  fs.appendFileSync(
    path.join(root, "docs", "TEST-BSC.md"),
    `\n## Deploy ${new Date().toISOString()}\n\n- Contract: ${address}\n- Deploy tx: ${receipt.hash} (status ${receipt.status})\n- Explorer: https://testnet.bscscan.com/address/${address}\n`
  );
  console.log("Address written to deployments/bsc-testnet-address.txt");
}

main().catch((e) => {
  console.error("BSC DEPLOY FAILED:", e.message || e);
  process.exit(1);
});
