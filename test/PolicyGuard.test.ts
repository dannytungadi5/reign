import { expect } from "chai";
import { ethers } from "hardhat";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { PolicyGuard, MockVault, DecoyRebalancer } from "../typechain-types";

const POLICY_HASH = ethers.keccak256(ethers.toUtf8Bytes("canonical-policy-json-v1"));
const DECISION_HASH = ethers.keccak256(ethers.toUtf8Bytes("decision+risk+reasoning"));
const MAX_PER_ACTION = 1_000_000n;
const MAX_PER_DAY = 2_500_000n;
const THRESHOLD = 70n;

async function deployFixture() {
  const [admin, agent, outsider] = await ethers.getSigners();
  const Vault = await ethers.getContractFactory("MockVault");
  const vault = (await Vault.deploy(5_000_000n, 5_000_000n)) as MockVault;
  const Guard = await ethers.getContractFactory("PolicyGuard");
  const guard = (await Guard.deploy(admin.address, agent.address, POLICY_HASH, MAX_PER_ACTION, MAX_PER_DAY, THRESHOLD, await vault.getAddress())) as PolicyGuard;
  await vault.setGuard(await guard.getAddress());
  const Decoy = await ethers.getContractFactory("DecoyRebalancer");
  const decoy = (await Decoy.deploy()) as DecoyRebalancer;
  return { admin, agent, outsider, guard, vault, decoy };
}

describe("PolicyGuard + MockVault (v4.4 spec)", function () {
  it("happy path: agent proposes within policy, guard builds calldata, vault rebalances", async function () {
    const { agent, guard, vault } = await deployFixture();
    await expect(guard.connect(agent).proposeAndExecute(await vault.getAddress(), 400_000n, true, 10n, DECISION_HASH))
      .to.emit(guard, "ActionProposed").withArgs(1n, await vault.getAddress(), 400_000n, 10n)
      .and.to.emit(guard, "ActionAllowed").withArgs(1n, DECISION_HASH);
    expect(await vault.balStrategyA()).to.equal(4_600_000n);
    expect(await vault.balStrategyB()).to.equal(5_400_000n);
  });

  it("guard-only-path: the AGENT KEY cannot call the vault directly (attack scene a)", async function () {
    const { agent, vault } = await deployFixture();
    await expect(vault.connect(agent).rebalance(1n, true)).to.be.revertedWith("guard only");
  });

  it("only admin: the AGENT KEY cannot setTarget / setPolicy (attack scene b)", async function () {
    const { agent, guard, decoy } = await deployFixture();
    await expect(guard.connect(agent).setTarget(await decoy.getAddress(), true)).to.be.revertedWith("not admin");
    await expect(guard.connect(agent).setPolicy(POLICY_HASH, 1n, 1n, 1n)).to.be.revertedWith("not admin");
  });

  it("deny: non-allowlisted DECOY target reverts even though the selector matches", async function () {
    const { agent, guard, decoy } = await deployFixture();
    await expect(guard.connect(agent).proposeAndExecute(await decoy.getAddress(), 100n, true, 10n, DECISION_HASH))
      .to.be.revertedWith("deny:target");
    expect(await decoy.lastAmount()).to.equal(0n); // decoy never touched
  });

  it("deny: risk score at/above threshold", async function () {
    const { agent, guard, vault } = await deployFixture();
    await expect(guard.connect(agent).proposeAndExecute(await vault.getAddress(), 100n, true, THRESHOLD, DECISION_HASH))
      .to.be.revertedWith("deny:risk");
  });

  it("deny: amount over per-action cap", async function () {
    const { agent, guard, vault } = await deployFixture();
    await expect(guard.connect(agent).proposeAndExecute(await vault.getAddress(), MAX_PER_ACTION + 1n, true, 10n, DECISION_HASH))
      .to.be.revertedWith("deny:limit");
  });

  it("daily cap: 24h window accumulates and denies", async function () {
    const { agent, guard, vault } = await deployFixture();
    const t = await vault.getAddress();
    await guard.connect(agent).proposeAndExecute(t, MAX_PER_ACTION, true, 10n, DECISION_HASH);
    await guard.connect(agent).proposeAndExecute(t, MAX_PER_ACTION, true, 10n, DECISION_HASH);
    await expect(guard.connect(agent).proposeAndExecute(t, MAX_PER_ACTION, true, 10n, DECISION_HASH))
      .to.be.revertedWith("deny:daily"); // 3M > 2.5M daily cap
    await expect(guard.connect(agent).proposeAndExecute(t, 500_000n, true, 10n, DECISION_HASH)).to.emit(guard, "ActionAllowed"); // exactly at cap
  });

  it("outsider (not agent) cannot propose", async function () {
    const { outsider, guard, vault } = await deployFixture();
    await expect(guard.connect(outsider).proposeAndExecute(await vault.getAddress(), 100n, true, 10n, DECISION_HASH))
      .to.be.revertedWith("not agent");
  });

  it("paused guard denies everything until unpaused", async function () {
    const { admin, agent, guard, vault } = await deployFixture();
    await guard.connect(admin).setPaused(true);
    await expect(guard.connect(agent).proposeAndExecute(await vault.getAddress(), 100n, true, 10n, DECISION_HASH))
      .to.be.revertedWith("paused");
    await guard.connect(admin).setPaused(false);
    await expect(guard.connect(agent).proposeAndExecute(await vault.getAddress(), 100n, true, 10n, DECISION_HASH)).to.emit(guard, "ActionAllowed");
  });

  it("setPolicy emits PolicyChanged with old and new hash (judge poke: human can rewrite the mandate)", async function () {
    const { admin, guard } = await deployFixture();
    const newHash = ethers.keccak256(ethers.toUtf8Bytes("policy-v2"));
    await expect(guard.connect(admin).setPolicy(newHash, MAX_PER_ACTION, MAX_PER_DAY, THRESHOLD))
      .to.emit(guard, "PolicyChanged").withArgs(POLICY_HASH, newHash);
    expect(await guard.policyHash()).to.equal(newHash);
  });

  it("vault seeds via constructor args; receive() accepts value (real HBAR on Hedera)", async function () {
    const { admin, vault } = await deployFixture();
    expect(await vault.totalValue()).to.equal(10_000_000n);
    await admin.sendTransaction({ to: await vault.getAddress(), value: ethers.parseEther("0.01") });
    expect(await ethers.provider.getBalance(await vault.getAddress())).to.equal(ethers.parseEther("0.01"));
  });

  it("admin happy path: setTarget, setPaused (blocks proposals), setPolicy updates hash and limits", async function () {
    const { admin, agent, guard, vault, decoy } = await deployFixture();
    await guard.connect(admin).setTarget(await decoy.getAddress(), true);
    expect(await guard.allowedTargets(await decoy.getAddress())).to.equal(true);
    await guard.connect(admin).setPaused(true);
    await expect(guard.connect(agent).proposeAndExecute(await vault.getAddress(), 1n, true, 10n, DECISION_HASH)).to.be.revertedWith("paused");
    await guard.connect(admin).setPaused(false);
    const newHash = ethers.keccak256(ethers.toUtf8Bytes("v2"));
    await expect(guard.connect(admin).setPolicy(newHash, 5n, 6n, 50n)).to.emit(guard, "PolicyChanged").withArgs(POLICY_HASH, newHash);
    expect(await guard.policyHash()).to.equal(newHash);
    expect(await guard.maxPerAction()).to.equal(5n);
    expect(await guard.maxPerDay()).to.equal(6n);
    expect(await guard.riskThreshold()).to.equal(50n);
  });

  it("daily window: fixed 24h window anchored at lastReset; spent amount resets only after 24h", async function () {
    const { agent, guard, vault } = await deployFixture();
    const v = await vault.getAddress();
    await guard.connect(agent).proposeAndExecute(v, 1_000_000n, true, 10n, DECISION_HASH);
    await guard.connect(agent).proposeAndExecute(v, 1_000_000n, true, 10n, DECISION_HASH);
    await guard.connect(agent).proposeAndExecute(v, 500_000n, true, 10n, DECISION_HASH); // 2.5M used
    await expect(guard.connect(agent).proposeAndExecute(v, 1n, true, 10n, DECISION_HASH)).to.be.revertedWith("deny:daily");
    await ethers.provider.send("evm_increaseTime", [24 * 3600 + 5]);
    await ethers.provider.send("evm_mine", []);
    await guard.connect(agent).proposeAndExecute(v, 1_000_000n, true, 10n, DECISION_HASH); // window reset
    expect(await guard.spentToday()).to.equal(1_000_000n);
  });

  it("setPolicy does not reset spentToday (documented): lowering maxPerDay below spentToday blocks until the window resets", async function () {
    const { admin, agent, guard, vault } = await deployFixture();
    const v = await vault.getAddress();
    await guard.connect(agent).proposeAndExecute(v, 400_000n, true, 10n, DECISION_HASH);
    await guard.connect(admin).setPolicy(POLICY_HASH, MAX_PER_ACTION, 100_000n, THRESHOLD);
    expect(await guard.spentToday()).to.equal(400_000n);
    await expect(guard.connect(agent).proposeAndExecute(v, 1n, true, 10n, DECISION_HASH)).to.be.revertedWith("deny:daily");
  });
});
