/**
 * Zama Protocol config for BNB Smart Chain testnet (chain 97).
 * Source: official Zama docs, verified 15 Dec 2026:
 *  - https://docs.zama.org/protocol/solidity-guides/confidential-smart-contracts/configure.md
 *    (ZamaBscConfig / ZamaMultiChainConfig cover chain 97)
 *  - https://docs.zama.org/protocol/solidity-guides/foundry/reference/chains-and-rpc.md
 *    (testnet group: bnb_smart_chain_testnet addresses + relayer)
 * The relayer-sdk 0.4.5 ships no BSC preset, so the instance config is built
 * from the official addresses. Testnet gateway contracts (Decryption /
 * InputVerification) are shared across the testnet group.
 */
const BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";

const BscTestnetConfig = {
  aclContractAddress: "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36",
  kmsContractAddress: "0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB",
  inputVerifierContractAddress: "0xDd378841F0125656b97818d9d371e1027Df4c424",
  verifyingContractAddressDecryption: "0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478",
  verifyingContractAddressInputVerification: "0x483b9dE06E4E4C7D35CCf5837A1668487406D955",
  chainId: 97,
  gatewayChainId: 10901,
  relayerUrl: "https://relayer.testnet.zama.org",
};

module.exports = { BSC_TESTNET_RPC, BscTestnetConfig };
