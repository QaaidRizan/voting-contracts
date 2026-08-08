import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Deployment script for VotingSystem.sol
 *
 * Usage:
 *   Local:   npx hardhat run scripts/deploy.ts --network localhost
 *   Sepolia: npx hardhat run scripts/deploy.ts --network sepolia
 */
async function main() {
  const [deployer] = await ethers.getSigners();

  console.log("─────────────────────────────────────────────");
  console.log("  VotingSystem Deployment");
  console.log("─────────────────────────────────────────────");
  console.log(`  Network:  ${(await ethers.provider.getNetwork()).name}`);
  console.log(`  Deployer: ${deployer.address}`);

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`  Balance:  ${ethers.formatEther(balance)} ETH`);
  console.log("─────────────────────────────────────────────");

  // Deploy
  console.log("\n📦 Deploying VotingSystem...");
  const VotingSystem = await ethers.getContractFactory("VotingSystem");
  const votingSystem = await VotingSystem.deploy();
  await votingSystem.waitForDeployment();

  const contractAddress = await votingSystem.getAddress();
  console.log(`\n✅ VotingSystem deployed to: ${contractAddress}`);

  // Save deployment info to a JSON file so the backend can read it
  const deploymentInfo = {
    network: (await ethers.provider.getNetwork()).name,
    contractAddress,
    deployedAt: new Date().toISOString(),
    deployerAddress: deployer.address,
    transactionHash: votingSystem.deploymentTransaction()?.hash ?? "",
  };

  const outputDir = path.join(__dirname, "../deployments");
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const outputPath = path.join(outputDir, `deployment.json`);
  fs.writeFileSync(outputPath, JSON.stringify(deploymentInfo, null, 2));
  console.log(`\n📄 Deployment info saved to: ${outputPath}`);

  // Also update the .env file hint
  console.log(`\n➡️  Add this to your backend .env:`);
  console.log(`   VOTING_CONTRACT_ADDRESS=${contractAddress}`);

  // Verify instruction for Sepolia
  const network = (await ethers.provider.getNetwork()).name;
  if (network === "sepolia" || network === "unknown") {
    console.log(`\n🔍 To verify on Etherscan, run:`);
    console.log(`   npx hardhat verify --network sepolia ${contractAddress}`);
  }

  console.log("\n─────────────────────────────────────────────");
  console.log("  Deployment complete!");
  console.log("─────────────────────────────────────────────");
}

main().catch((error) => {
  console.error("❌ Deployment failed:", error);
  process.exitCode = 1;
});
