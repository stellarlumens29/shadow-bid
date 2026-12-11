import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";
import * as fs from "fs";
import * as path from "path";

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;

  const deployed = await deploy("ShadowBid", {
    from: deployer,
    log: true,
  });

  console.log(`ShadowBid contract: `, deployed.address);

  // Plain-text address file for the Sepolia test script + frontend config.
  const outDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "sepolia-address.txt"), deployed.address + "\n");
  console.log(`Address also written to deployments/sepolia-address.txt`);
};
export default func;
func.id = "deploy_shadowBid"; // id required to prevent reexecution
func.tags = ["ShadowBid"];
