/**
 * Shadow Bid — full-flow test on Sepolia (run AFTER funding the deployer).
 *
 *   node scripts/test-sepolia.cjs
 *
 * Flow: create round (prize 0.01 ETH, 90s window, sealed house reserve 500)
 *   -> 3 fresh bidder wallets place sealed bids (alice 700, bob 500, carol 900)
 *   -> wait for deadline -> resolve() -> publicDecrypt via relayer SDK
 *   -> finalizeResolution() -> verify winner == carol, winning bid == 900
 *   -> carol claims the pot -> verify losers' bids stay sealed (publicDecrypt rejects)
 *
 * Expected: reserve 500 and bob 500 tie (not unique); 700 and 900 unique;
 * highest unique = 900 -> carol wins.
 *
 * Writes a results log to docs/TEST-SEPOLIA.md (appends a run section).
 */
const { createInstance, SepoliaConfig } = require("@zama-fhe/relayer-sdk/node");
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");

const RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
const ADDRESS_FILE = path.join(__dirname, "..", "deployments", "sepolia-address.txt");
const KEY_FILE = path.join(__dirname, "..", "deployer.key");
const ABI_FILE = path.join(__dirname, "..", "artifacts", "contracts", "ShadowBid.sol", "ShadowBid.json");

const PRIZE = ethers.parseEther("0.01");
const FUND_BIDDER = ethers.parseEther("0.002");
const BIDS = [
  { name: "alice", bid: 700 },
  { name: "bob", bid: 500 },
  { name: "carol", bid: 900 },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
function out(msg) {
  console.log(msg);
  log.push(msg);
}

async function main() {
  const contractAddress = process.env.CONTRACT_ADDRESS || fs.readFileSync(ADDRESS_FILE, "utf8").trim();
  const deployerKey = fs.readFileSync(KEY_FILE, "utf8").trim();
  const abi = JSON.parse(fs.readFileSync(ABI_FILE, "utf8")).abi;

  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const deployer = new ethers.Wallet(deployerKey, provider);
  const contract = new ethers.Contract(contractAddress, abi, provider);
  out(`Contract: ${contractAddress}`);
  out(`Deployer: ${deployer.address} balance ${ethers.formatEther(await provider.getBalance(deployer.address))} ETH`);

  const instance = await createInstance({ ...SepoliaConfig, network: RPC_URL });
  out("Relayer SDK instance created");

  // Fresh bidder wallets (in-memory only, never saved).
  const bidders = BIDS.map((b) => ({ ...b, wallet: ethers.Wallet.createRandom().connect(provider) }));
  for (const b of bidders) {
    out(`Funding ${b.name} ${b.wallet.address} with 0.002 ETH...`);
    const tx = await deployer.sendTransaction({ to: b.wallet.address, value: FUND_BIDDER });
    await tx.wait();
  }

  // 1. Create round with sealed house reserve 500.
  const reserveInput = instance.createEncryptedInput(contractAddress, deployer.address);
  reserveInput.add32(500);
  const reserveEnc = await reserveInput.encrypt();
  out("Creating round (prize 0.01 ETH, 180s window, reserve 500)...");
  let tx = await contract
    .connect(deployer)
    .createRound(180, true, reserveEnc.handles[0], reserveEnc.inputProof, { value: PRIZE });
  const createReceipt = await tx.wait();
  const roundId = Number(await contract.roundCount()) - 1; // round just created
  out(`Round ${roundId} created in tx ${createReceipt.hash}`);

  // 2. Place the three sealed bids.
  for (const b of bidders) {
    const input = instance.createEncryptedInput(contractAddress, b.wallet.address);
    input.add32(b.bid);
    const enc = await input.encrypt();
    out(`Placing sealed bid for ${b.name} (value hidden, handle ${enc.handles[0].slice(0, 18)}...)...`);
    tx = await contract.connect(b.wallet).placeBid(roundId, enc.handles[0], enc.inputProof);
    const receipt = await tx.wait();
    out(`  bid tx ${receipt.hash} gasUsed ${receipt.gasUsed}`);
  }

  // 3. Wait for the deadline.
  const round = await contract.getRound(roundId);
  const deadlineMs = Number(round[2]) * 1000;
  out(`Deadline at ${new Date(deadlineMs).toISOString()}, waiting...`);
  while (Date.now() < deadlineMs + 3000) await sleep(5000);
  out("Deadline passed");

  // 4. Resolve (homomorphic winner computation, marks result handles decryptable).
  out("Calling resolve()...");
  tx = await contract.connect(deployer).resolve(roundId);
  const resolveReceipt = await tx.wait();
  out(`  resolve tx ${resolveReceipt.hash} gasUsed ${resolveReceipt.gasUsed}`);

  // 5. Public-decrypt the two result handles via the relayer, then finalize on-chain.
  const [bidHandle, indexHandle] = await contract.getResultHandles(roundId);
  out(`Result handles: bid ${bidHandle} index ${indexHandle}`);
  out("Requesting publicDecrypt from the relayer (KMS, can take a minute)...");
  const decrypted = await instance.publicDecrypt([bidHandle, indexHandle]);
  out(`  clearValues: ${JSON.stringify(decrypted.clearValues, (k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  tx = await contract
    .connect(deployer)
    .finalizeResolution(roundId, decrypted.abiEncodedClearValues, decrypted.decryptionProof);
  const finReceipt = await tx.wait();
  out(`  finalize tx ${finReceipt.hash} gasUsed ${finReceipt.gasUsed}`);

  // 6. Verify the outcome.
  const after = await contract.getRound(roundId);
  const winner = after[6];
  const winningBid = Number(after[7]);
  const carol = bidders.find((b) => b.name === "carol");
  out(`Winner on-chain: ${winner} (expected carol ${carol.wallet.address})`);
  out(`Winning bid on-chain: ${winningBid} (expected 900)`);
  if (winner.toLowerCase() !== carol.wallet.address.toLowerCase()) throw new Error("WINNER MISMATCH");
  if (winningBid !== 900) throw new Error("WINNING BID MISMATCH");
  out("WINNER + WINNING BID VERIFIED");

  // 7. Carol claims the pot.
  const beforeBal = await provider.getBalance(carol.wallet.address);
  tx = await contract.connect(carol.wallet).claimPrize(roundId);
  const claimReceipt = await tx.wait();
  const gasCost = claimReceipt.gasUsed * claimReceipt.gasPrice;
  const afterBal = await provider.getBalance(carol.wallet.address);
  const received = afterBal - beforeBal + gasCost;
  out(`Carol claimed ${ethers.formatEther(received)} ETH (expected 0.01), tx ${claimReceipt.hash}`);
  if (received !== PRIZE) throw new Error("PRIZE AMOUNT MISMATCH");

  // 8. Losers stay sealed: publicDecrypt of a loser's bid handle must fail.
  const bobBidHandle = await contract.getBidHandle(roundId, 2); // index 2 = bob (0=reserve,1=alice,2=bob,3=carol)
  let sealed = false;
  try {
    await instance.publicDecrypt([bobBidHandle]);
    out("WARNING: loser bid handle publicly decrypted (UNEXPECTED)");
  } catch (e) {
    sealed = true;
    out(`Loser bid handle NOT publicly decryptable (expected): ${String(e.message).slice(0, 120)}`);
  }
  if (!sealed) throw new Error("LOSER BID WAS DECRYPTABLE");

  out("ALL SEPOLIA CHECKS PASSED");
  out(`Etherscan: https://sepolia.etherscan.io/address/${contractAddress}`);

  const doc = path.join(__dirname, "..", "docs", "TEST-SEPOLIA.md");
  const stamp = new Date().toISOString();
  fs.mkdirSync(path.dirname(doc), { recursive: true });
  fs.appendFileSync(doc, `\n## Run ${stamp}\n\n- Contract: ${contractAddress}\n- Round ${roundId}: prize 0.01 ETH, reserve 500, bids alice 700 / bob 500 / carol 900\n- Winner: carol (${carol.wallet.address}), winning bid 900\n- Resolve gas: ${resolveReceipt.gasUsed}, finalize gas: ${finReceipt.gasUsed}, claim gas: ${claimReceipt.gasUsed}\n- Loser bid handle not publicly decryptable: verified\n- Etherscan: https://sepolia.etherscan.io/address/${contractAddress}\n`);
  out(`Results appended to docs/TEST-SEPOLIA.md`);
}

main().catch((e) => {
  console.error("SEPOLIA TEST FAILED:", e);
  process.exit(1);
});
