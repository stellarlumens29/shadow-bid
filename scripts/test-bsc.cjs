/**
 * Shadow Sale — full-flow test on BNB Smart Chain testnet (chain 97).
 * Run AFTER deploy-bsc.cjs and after funding the deployer with free tBNB.
 *
 *   node scripts/test-bsc.cjs
 *
 * Flow: issuer opens a sale (100 slots, token SHDW, allocation credit 0.01 tBNB,
 * sealed floor price 500) -> 3 fresh participant wallets seal prices
 * (alice 700, bob 500, carol 900) -> wait -> resolve() -> publicDecrypt via
 * relayer -> finalizeResolution() -> verify winner == carol, winning price 900
 * (bob's 500 ties the floor, so neither is unique) -> carol claims the credit
 * -> verify losers' sealed prices stay sealed (publicDecrypt rejects).
 *
 * Appends results to docs/TEST-BSC.md.
 */
const { createInstance } = require("@zama-fhe/relayer-sdk/node");
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
const { BSC_TESTNET_RPC, BscTestnetConfig } = require("./bsc-config.cjs");

const CREDIT = ethers.parseEther("0.01");
const FUND = ethers.parseEther("0.005");
const BIDS = [
  { name: "alice", bid: 700 },
  { name: "bob", bid: 500 },
  { name: "carol", bid: 900 },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function out(msg) {
  console.log(msg);
}

async function main() {
  const root = path.join(__dirname, "..");
  const contractAddress =
    process.env.CONTRACT_ADDRESS ||
    fs.readFileSync(path.join(root, "deployments", "bsc-testnet-address.txt"), "utf8").trim();
  const key = fs.readFileSync(path.join(root, "deployer.key"), "utf8").trim();
  const abi = JSON.parse(fs.readFileSync(path.join(root, "artifacts-bsc", "ShadowSale.json"), "utf8")).abi;

  const provider = new ethers.JsonRpcProvider(BSC_TESTNET_RPC);
  const issuer = new ethers.Wallet(key, provider);
  const contract = new ethers.Contract(contractAddress, abi, provider);
  out(`Contract: ${contractAddress}`);
  out(`Issuer: ${issuer.address} balance ${ethers.formatEther(await provider.getBalance(issuer.address))} tBNB`);

  const instance = await createInstance({ ...BscTestnetConfig, network: BSC_TESTNET_RPC });
  out("Relayer SDK instance created (BSC testnet config)");

  const participants = BIDS.map((b) => ({ ...b, wallet: ethers.Wallet.createRandom().connect(provider) }));
  for (const b of participants) {
    const tx = await issuer.sendTransaction({ to: b.wallet.address, value: FUND });
    await tx.wait();
    out(`Funded ${b.name} ${b.wallet.address}`);
  }

  const floorInput = instance.createEncryptedInput(contractAddress, issuer.address);
  floorInput.add32(500);
  const floorEnc = await floorInput.encrypt();
  out("Opening sale (100 slots, SHDW, credit 0.01 tBNB, 180s window, sealed floor 500)...");
  let tx = await contract
    .connect(issuer)
    .createSale(180, 100, "SHDW", true, floorEnc.handles[0], floorEnc.inputProof, { value: CREDIT });
  const createReceipt = await tx.wait();
  const saleId = Number(await contract.saleCount()) - 1;
  out(`Sale ${saleId} created in tx ${createReceipt.hash} status ${createReceipt.status}`);

  for (const b of participants) {
    const input = instance.createEncryptedInput(contractAddress, b.wallet.address);
    input.add32(b.bid);
    const enc = await input.encrypt();
    tx = await contract.connect(b.wallet).placeSealedBid(saleId, enc.handles[0], enc.inputProof);
    const receipt = await tx.wait();
    out(`${b.name} sealed price placed tx ${receipt.hash} status ${receipt.status} gasUsed ${receipt.gasUsed}`);
  }

  const sale = await contract.getSale(saleId);
  const deadlineMs = Number(sale[2]) * 1000;
  out(`Deadline ${new Date(deadlineMs).toISOString()}, waiting...`);
  while (Date.now() < deadlineMs + 3000) await sleep(5000);

  tx = await contract.connect(issuer).resolve(saleId);
  const resolveReceipt = await tx.wait();
  out(`resolve tx ${resolveReceipt.hash} status ${resolveReceipt.status} gasUsed ${resolveReceipt.gasUsed}`);

  const [priceHandle, indexHandle] = await contract.getResultHandles(saleId);
  out("Requesting publicDecrypt from the relayer...");
  const decrypted = await instance.publicDecrypt([priceHandle, indexHandle]);
  out(`clearValues: ${JSON.stringify(decrypted.clearValues, (k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  tx = await contract
    .connect(issuer)
    .finalizeResolution(saleId, decrypted.abiEncodedClearValues, decrypted.decryptionProof);
  const finReceipt = await tx.wait();
  out(`finalize tx ${finReceipt.hash} status ${finReceipt.status} gasUsed ${finReceipt.gasUsed}`);

  const after = await contract.getSale(saleId);
  const winner = after[6];
  const winningPrice = Number(after[7]);
  const carol = participants.find((b) => b.name === "carol");
  out(`Winner on-chain: ${winner} (expected carol ${carol.wallet.address})`);
  out(`Winning price on-chain: ${winningPrice} (expected 900)`);
  if (winner.toLowerCase() !== carol.wallet.address.toLowerCase()) throw new Error("WINNER MISMATCH");
  if (winningPrice !== 900) throw new Error("WINNING PRICE MISMATCH");
  out("WINNER + WINNING PRICE VERIFIED");

  const beforeBal = await provider.getBalance(carol.wallet.address);
  tx = await contract.connect(carol.wallet).claimAllocation(saleId);
  const claimReceipt = await tx.wait();
  const gasCost = claimReceipt.gasUsed * claimReceipt.gasPrice;
  const received = (await provider.getBalance(carol.wallet.address)) - beforeBal + gasCost;
  out(`Carol claimed ${ethers.formatEther(received)} tBNB tx ${claimReceipt.hash} status ${claimReceipt.status}`);
  if (received !== CREDIT) throw new Error("CREDIT AMOUNT MISMATCH");

  const bobHandle = await contract.getBidHandle(saleId, 2); // 0=floor,1=alice,2=bob,3=carol
  let sealed = false;
  try {
    await instance.publicDecrypt([bobHandle]);
    out("WARNING: loser sealed price publicly decrypted (UNEXPECTED)");
  } catch (e) {
    sealed = true;
    out(`Loser sealed price NOT publicly decryptable (expected): ${String(e.message).slice(0, 120)}`);
  }
  if (!sealed) throw new Error("LOSER PRICE WAS DECRYPTABLE");

  out("ALL BSC TESTNET CHECKS PASSED");
  out(`Explorer: https://testnet.bscscan.com/address/${contractAddress}`);
  fs.appendFileSync(
    path.join(root, "docs", "TEST-BSC.md"),
    `\n## Run ${new Date().toISOString()}\n\n- Contract: ${contractAddress}\n- Sale ${saleId}: 100 slots SHDW, credit 0.01 tBNB, sealed floor 500, sealed prices alice 700 / bob 500 / carol 900\n- Create tx: ${createReceipt.hash}\n- Resolve tx: ${resolveReceipt.hash} (gas ${resolveReceipt.gasUsed})\n- Finalize tx: ${finReceipt.hash} (gas ${finReceipt.gasUsed})\n- Winner: carol (${carol.wallet.address}), winning price 900\n- Claim tx: ${claimReceipt.hash}\n- Loser sealed price not publicly decryptable: verified\n- Explorer: https://testnet.bscscan.com/address/${contractAddress}\n`
  );
  out("Results appended to docs/TEST-BSC.md");
}

main().catch((e) => {
  console.error("BSC TEST FAILED:", e);
  process.exit(1);
});
