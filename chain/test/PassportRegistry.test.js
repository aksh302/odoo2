const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("PassportRegistry", function () {
  it("allows issuer to register, verify, and revoke a passport hash", async function () {
    const [, other] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("PassportRegistry");
    const reg = await Factory.deploy();
    await reg.waitForDeployment();

    const hash = ethers.sha256(ethers.toUtf8Bytes("passport-farmer-001"));
    await expect(reg.connect(other).issue(hash)).to.be.revertedWith("Not an authorised issuer");

    await expect(reg.issue(hash)).to.emit(reg, "CredentialIssued");
    const [valid, isRevoked, ts] = await reg.verify(hash);
    expect(valid).to.equal(true);
    expect(isRevoked).to.equal(false);
    expect(ts).to.be.gt(0n);

    await expect(reg.revoke(hash)).to.emit(reg, "CredentialRevoked");
    const [valid2, isRevoked2] = await reg.verify(hash);
    expect(valid2).to.equal(false);
    expect(isRevoked2).to.equal(true);
  });
});
