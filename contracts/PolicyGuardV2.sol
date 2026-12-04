// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24; // evmVersion cancun, same toolchain settings as PolicyGuard

/// @title PolicyGuardV2 - experimental, parallel to PolicyGuard (v1 stays the main evidence).
/// @notice v1 builds the vault calldata itself, so it cannot be handed bad calldata,
///         but it can only talk to one hard-coded function shape. v2 lets the agent
///         pass calldata for a generic venue and binds that calldata onchain:
///         1. per-target selector allowlist (target + 4-byte selector must be admin-approved),
///         2. exact calldata length per selector (no trailing junk),
///         3. the uint256 amount argument INSIDE the calldata must equal the declared amount
///            that the caps are checked against,
///         4. decisionHash is computed by the contract from (guard, chain, target, calldata hash,
///            amount, riskScore, reasoningHash, deadline) and emitted, so the HCS attestation can
///            be matched to exactly what was executed. Replays are rejected.
///         The risk score is still self-reported by the agent: v2 commits to it, it does not verify it.
///         Admin-only policy, same mandate hash as v1.
contract PolicyGuardV2 {
    address public admin;
    address public agent;
    bytes32 public policyHash;
    uint256 public maxPerAction;
    uint256 public maxPerDay;
    uint256 public spentToday;
    uint256 public lastReset;
    bool public paused;
    uint256 public actionCounter;
    uint256 public riskThreshold;
    mapping(address => bool) public allowedTargets;

    struct Rule { bool allowed; uint8 amountArg; uint16 dataLen; }
    mapping(address => mapping(bytes4 => Rule)) public rules;
    mapping(bytes32 => bool) public usedDecision;

    event ActionProposed(uint256 indexed id, address target, bytes4 selector, uint256 amount, uint256 riskScore);
    event ActionAllowed(uint256 indexed id, bytes32 decisionHash);
    event PolicyChanged(bytes32 oldHash, bytes32 newHash);

    error Deny_amount_binding();
    error Deny_daily();
    error Deny_datalen();
    error Deny_expired();
    error Deny_limit();
    error Deny_replay();
    error Deny_risk();
    error Deny_selector();
    error Deny_target();
    error Not_admin();
    error Not_agent();
    error IsPaused();
    error Vault_call_failed();

    modifier onlyAgent() { if (msg.sender != agent) revert Not_agent(); _; }
    modifier onlyAdmin() { if (msg.sender != admin) revert Not_admin(); _; }

    constructor(address admin_, address agent_, bytes32 policyHash_, uint256 maxPer_, uint256 maxDay_, uint256 threshold_, address firstTarget_, bytes4 firstSelector_, uint8 firstAmountArg_, uint16 firstDataLen_) {
        admin = admin_;
        agent = agent_;
        lastReset = block.timestamp;
        if (policyHash_ != bytes32(0)) { emit PolicyChanged(bytes32(0), policyHash_); policyHash = policyHash_; }
        maxPerAction = maxPer_;
        maxPerDay = maxDay_;
        riskThreshold = threshold_;
        if (firstTarget_ != address(0)) {
            allowedTargets[firstTarget_] = true;
            rules[firstTarget_][firstSelector_] = Rule(true, firstAmountArg_, firstDataLen_);
        }
    }

    /// @notice The only path to funds. Reverts on denial (custom errors, to fit Tachi 1M deploy gas) (events roll back; read denials from tx status + HCS).
    function execute(address target, bytes calldata data, uint256 amount, uint256 riskScore, bytes32 reasoningHash, uint256 deadline) external onlyAgent returns (bytes32 decisionHash) {
        if (!(!paused)) revert IsPaused();
        if (!(block.timestamp <= deadline)) revert Deny_expired();
        if (block.timestamp > lastReset + 1 days) { lastReset = block.timestamp; spentToday = 0; }
        uint256 id = ++actionCounter;

        if (!(allowedTargets[target])) revert Deny_target();
        bytes4 sel = bytes4(data[:4]);
        Rule memory r = rules[target][sel];
        if (!(r.allowed)) revert Deny_selector();
        if (!(data.length == r.dataLen)) revert Deny_datalen();
        if (!(uint256(bytes32(data[4 + 32 * uint256(r.amountArg): 36 + 32 * uint256(r.amountArg)])) == amount)) revert Deny_amount_binding();
        emit ActionProposed(id, target, sel, amount, riskScore);
        if (!(riskScore < riskThreshold)) revert Deny_risk();
        if (!(amount <= maxPerAction)) revert Deny_limit();
        if (!(spentToday + amount <= maxPerDay)) revert Deny_daily();

        decisionHash = keccak256(abi.encode(address(this), block.chainid, target, keccak256(data), amount, riskScore, reasoningHash, deadline));
        if (!(!usedDecision[decisionHash])) revert Deny_replay();
        usedDecision[decisionHash] = true;
        spentToday += amount;

        (bool ok, ) = target.call(data);
        if (!(ok)) revert Vault_call_failed();
        emit ActionAllowed(id, decisionHash);
    }

    function setPolicy(bytes32 hash_, uint256 maxPer, uint256 maxDay, uint256 threshold) external onlyAdmin {
        emit PolicyChanged(policyHash, hash_);
        policyHash = hash_; maxPerAction = maxPer; maxPerDay = maxDay; riskThreshold = threshold;
    }
    function setTarget(address t, bool ok) external onlyAdmin { allowedTargets[t] = ok; }
    function setRule(address t, bytes4 sel, bool allowed, uint8 amountArg, uint16 dataLen) external onlyAdmin {
        rules[t][sel] = Rule(allowed, amountArg, dataLen);
    }
    function setPaused(bool p) external onlyAdmin { paused = p; }
}
