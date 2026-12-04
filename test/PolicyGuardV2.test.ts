import { expect } from "chai";
import { ethers } from "hardhat";

const POLICY_HASH = ethers.keccak256(ethers.toUtf8Bytes("canonical-policy-json-v1"));
const REASON = ethers.keccak256(ethers.toUtf8Bytes("reasoning"));
const SEL = ethers.id("rebalance(uint256,bool)").slice(0, 10);
const iface = new ethers.Interface(["function rebalance(uint256,bool)", "function setGuard(address)"]);
const call = (amt: bigint, toB = true) => iface.encodeFunctionData("rebalance", [amt, toB]);

async function fx() {
  const [admin, agent, outsider] = await ethers.getSigners();
  const vault = await (await ethers.getContractFactory("MockVault")).deploy(5_000_000n, 5_000_000n);
  const guard = await (await ethers.getContractFactory("PolicyGuardV2")).deploy(admin.address, agent.address, POLICY_HASH, 1_000_000n, 2_500_000n, 70n, await vault.getAddress(), SEL, 0, 68);
  await vault.setGuard(await guard.getAddress());
  const decoy = await (await ethers.getContractFactory("DecoyRebalancer")).deploy();
  const dl = BigInt((await ethers.provider.getBlock("latest"))!.timestamp) + 3600n;
  return { admin, agent, outsider, guard, vault, decoy, dl, V: await vault.getAddress() };
}

describe("PolicyGuardV2 (parallel, experimental)", () => {
  it("allow: bound calldata executes, decisionHash is computed onchain and emitted", async () => {
    const { agent, guard, vault, dl, V } = await fx();
    const data = call(400_000n);
    const expected = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256", "address", "bytes32", "uint256", "uint256", "bytes32", "uint256"], [await guard.getAddress(), (await ethers.provider.getNetwork()).chainId, V, ethers.keccak256(data), 400_000n, 10n, REASON, dl]));
    await expect(guard.connect(agent).execute(V, data, 400_000n, 10n, REASON, dl)).to.emit(guard, "ActionAllowed").withArgs(1n, expected);
    expect(await vault.balStrategyB()).to.equal(5_400_000n);
  });
  it("deny: inner amount differs from declared amount (v1-style caps would be bypassed by this)", async () => {
    const { agent, guard, vault, dl, V } = await fx();
    await expect(guard.connect(agent).execute(V, call(900_000n), 100_000n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_amount_binding");
    expect(await vault.balStrategyB()).to.equal(5_000_000n);
  });
  it("deny: selector not allowlisted, wrong length, short data", async () => {
    const { agent, guard, dl, V } = await fx();
    await expect(guard.connect(agent).execute(V, iface.encodeFunctionData("setGuard", [agent.address]), 1n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_selector");
    await expect(guard.connect(agent).execute(V, call(1n) + "00", 1n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_datalen");
    await expect(guard.connect(agent).execute(V, "0x12", 1n, 10n, REASON, dl)).to.be.reverted;
  });
  it("deny: non-allowlisted target, expired, risk, per-action cap, daily cap, replay, paused", async () => {
    const { admin, agent, guard, decoy, dl, V } = await fx();
    await expect(guard.connect(agent).execute(await decoy.getAddress(), call(1n), 1n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_target");
    await expect(guard.connect(agent).execute(V, call(1n), 1n, 10n, REASON, 1n)).to.be.revertedWithCustomError(guard, "Deny_expired");
    await expect(guard.connect(agent).execute(V, call(1n), 1n, 70n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_risk");
    await expect(guard.connect(agent).execute(V, call(1_000_001n), 1_000_001n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_limit");
    await guard.connect(agent).execute(V, call(1_000_000n), 1_000_000n, 10n, REASON, dl);
    await expect(guard.connect(agent).execute(V, call(1_000_000n), 1_000_000n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_replay");
    await guard.connect(agent).execute(V, call(1_000_000n), 1_000_000n, 11n, REASON, dl);
    await expect(guard.connect(agent).execute(V, call(600_000n), 600_000n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Deny_daily");
    await guard.connect(admin).setPaused(true);
    await expect(guard.connect(agent).execute(V, call(1n), 1n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "IsPaused");
  });
  it("only agent executes; only admin changes target, rule, policy; vault stays guard-only", async () => {
    const { agent, outsider, guard, vault, decoy, dl, V } = await fx();
    await expect(guard.connect(outsider).execute(V, call(1n), 1n, 10n, REASON, dl)).to.be.revertedWithCustomError(guard, "Not_agent");
    await expect(guard.connect(agent).setTarget(await decoy.getAddress(), true)).to.be.revertedWithCustomError(guard, "Not_admin");
    await expect(guard.connect(agent).setRule(V, SEL, true, 0, 68)).to.be.revertedWithCustomError(guard, "Not_admin");
    await expect(guard.connect(agent).setPolicy(POLICY_HASH, 1n, 1n, 1n)).to.be.revertedWithCustomError(guard, "Not_admin");
    await expect(vault.connect(agent).rebalance(1n, true)).to.be.revertedWith("guard only");
  });
  it("deploy gas fits Tachi cap; admin can set a target", async () => {
    const { admin, guard, V } = await fx();
    const dg = (await (await ethers.getContractFactory("PolicyGuardV2")).getDeployTransaction(admin.address, admin.address, POLICY_HASH, 1n, 2n, 70n, V, SEL, 0, 68));
    const est = await ethers.provider.estimateGas(dg); console.log("      v2 deploy gas estimate", est.toString()); expect(est < 1_000_000n).to.equal(true);
    await guard.connect(admin).setTarget(V, false); expect(await guard.allowedTargets(V)).to.equal(false);
  });
});
