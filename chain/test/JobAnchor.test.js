const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("JobAnchor", function () {
  it("anchors a hash once and verifies existence + timestamp", async function () {
    const JobAnchor = await ethers.getContractFactory("JobAnchor");
    const contract = await JobAnchor.deploy();
    await contract.waitForDeployment();

    const sampleHash = ethers.sha256(ethers.toUtf8Bytes("dharti-job-001"));
    const tx = await contract.anchor(sampleHash);
    await expect(tx).to.emit(contract, "JobAnchored");

    const [exists, ts] = await contract.verify(sampleHash);
    expect(exists).to.equal(true);
    expect(ts).to.be.gt(0n);

    // Reject duplicate anchor
    await expect(contract.anchor(sampleHash)).to.be.revertedWith("Hash already anchored");

    // Unanchored hash returns false, 0
    const otherHash = ethers.sha256(ethers.toUtf8Bytes("dharti-job-tampered"));
    const [exists2, ts2] = await contract.verify(otherHash);
    expect(exists2).to.equal(false);
    expect(ts2).to.equal(0n);
  });
});
