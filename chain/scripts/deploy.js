const hre = require("hardhat");

// Deploys both JobAnchor and PassportRegistry and prints .env lines for the Node API.
async function main() {
  const JobAnchor = await hre.ethers.getContractFactory("JobAnchor");
  const jobAnchor = await JobAnchor.deploy();
  await jobAnchor.waitForDeployment();
  const jobAddr = await jobAnchor.getAddress();

  const PassportRegistry = await hre.ethers.getContractFactory("PassportRegistry");
  const passport = await PassportRegistry.deploy();
  await passport.waitForDeployment();
  const passAddr = await passport.getAddress();

  console.log("JobAnchor deployed:", jobAddr);
  console.log("PassportRegistry deployed:", passAddr);
  console.log("\nAdd to server/.env:");
  console.log("CHAIN_ENABLED=true");
  console.log(`JOB_ANCHOR_ADDRESS=${jobAddr}`);
  console.log(`PASSPORT_REGISTRY_ADDRESS=${passAddr}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
