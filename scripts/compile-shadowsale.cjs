/**
 * Compile contracts/ShadowSale.sol with solc directly.
 * The @fhevm/hardhat-plugin (0.4.2) rejects the multi-chain ZamaConfig.sol in
 * @fhevm/solidity 0.14.9, and the plugin is only needed for the local mock —
 * real BSC testnet deployment does not need it. Sepolia ShadowBid keeps using
 * the Hardhat flow on main.
 *
 *   node scripts/compile-shadowsale.cjs
 * Writes artifacts-bsc/ShadowSale.json { abi, bytecode }.
 */
const solc = require("solc");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "contracts", "ShadowSale.sol"), "utf8");

function findImports(importPath) {
  const candidates = [
    path.join(root, "node_modules", importPath),
    path.join(root, importPath),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return { contents: fs.readFileSync(c, "utf8") };
  }
  return { error: `File not found: ${importPath}` };
}

const input = {
  language: "Solidity",
  sources: { "contracts/ShadowSale.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 800 },
    evmVersion: "cancun",
    metadata: { bytecodeHash: "none" },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
const errors = (output.errors || []).filter((e) => e.severity === "error");
for (const e of output.errors || []) console.log(e.formattedMessage);
if (errors.length) process.exit(1);

const c = output.contracts["contracts/ShadowSale.sol"]["ShadowSale"];
const outDir = path.join(root, "artifacts-bsc");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "ShadowSale.json"),
  JSON.stringify({ abi: c.abi, bytecode: "0x" + c.evm.bytecode.object }, null, 2)
);
console.log(`ShadowSale compiled: bytecode ${(c.evm.bytecode.object.length / 2)} bytes, abi ${c.abi.length} entries`);
console.log("Wrote artifacts-bsc/ShadowSale.json");
