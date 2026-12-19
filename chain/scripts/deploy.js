const hre = require("hardhat");

async function main() {
  const JobAnchor = await hre.ethers.getContractFactory("JobAnchor");
  const contract = await JobAnchor.deploy();
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log("JobAnchor deployed to:", address);
  console.log("Set in .env -> CHAIN_ENABLED=true and CHAIN_CONTRACT_ADDRESS=" + address);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
