// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24; // compiled with evmVersion: "cancun" (Tachi requirement)

/// @title PolicyGuard - the public mandate, enforced onchain.
/// @notice SAME SOURCE deployed to Hedera testnet AND Tachi Signet.
///         No immutables -> identical storage layout -> identical runtime
///         bytecode on both chains (dashboard "bytecode match" badge).
///         The agent can only PROPOSE within the mandate; it can never
///         rewrite it. Only the admin (human) changes policy.
contract PolicyGuard {
    address public admin;           // human key. ONLY admin can change policy.
    address public agent;           // the agent's EOA, only proposer. CANNOT change policy.
    bytes32 public policyHash;      // published mandate hash (keccak256 of canonical policy JSON)
    uint256 public maxPerAction;    // spending limit per action
    uint256 public maxPerDay;       // daily cap - hard limits are the primary enforcers
    uint256 public spentToday;
    uint256 public lastReset;       // ROLLING 24h window: a UTC-midnight reset would allow
                                    // 2x maxPerDay in 2 minutes (23:59 + 00:01) and could
                                    // silently reset mid-demo.
    bool public paused;             // admin pause, cheap insurance
    uint256 public actionCounter;   // action IDs = counter
    uint256 public riskThreshold;   // 0-100; score >= threshold => deny
    mapping(address => bool) public allowedTargets;  // venue/vault addresses; hard gate

    event ActionProposed(uint256 indexed id, address target, uint256 amount, uint256 riskScore);
    event ActionAllowed(uint256 indexed id, bytes32 decisionHash);
    event PolicyChanged(bytes32 oldHash, bytes32 newHash);
    event Paused(bool paused);

    modifier onlyAgent() { require(msg.sender == agent, "not agent"); _; }
    modifier onlyAdmin() { require(msg.sender == admin, "not admin"); _; }

    /// @dev Explicit admin (not msg.sender): on Tachi the human key cannot pay
    ///      gas before it holds VTXOs, so the agent key deploys and the human key
    ///      is still the policy admin from block zero. Constructor args do not
    ///      change runtime bytecode: the two-chain bytecode-match badge stands.
    ///      Policy + first allowlisted target are set here so a fresh deployment
    ///      is fully configured in ONE transaction (deploy -> publish hash).
    constructor(address admin_, address agent_, bytes32 policyHash_, uint256 maxPer_, uint256 maxDay_, uint256 threshold_, address firstTarget_) {
        require(admin_ != address(0) && agent_ != address(0), "zero addr");
        admin = admin_;
        agent = agent_;
        lastReset = block.timestamp;
        if (policyHash_ != bytes32(0)) { emit PolicyChanged(bytes32(0), policyHash_); policyHash = policyHash_; }
        maxPerAction = maxPer_;
        maxPerDay = maxDay_;
        riskThreshold = threshold_;
        if (firstTarget_ != address(0)) allowedTargets[firstTarget_] = true;
    }

    /// @notice The ONLY path to funds. riskScore is an ATTESTATION self-reported
    ///         by the agent; it is pinned to HCS BEFORE this tx and decisionHash
    ///         BINDS it (sha256 of canonical(decision + riskScore + reasoning)),
    ///         so a mismatched score is publicly detectable. Hard limits
    ///         (allowlist, caps) are the real enforcers.
    /// @dev DENIAL MODEL: REVERT on denial, identical style on both chains.
    ///      Events roll back with the revert, so denials are read from tx STATUS
    ///      (failed tx on the explorer) + the HCS log, never from events.
    ///      A reverting tx is never broadcast if eth_estimateGas runs first, so
    ///      denied demo attempts MUST set a MANUAL gasLimit.
    function proposeAndExecute(
        address target,
        uint256 amount,
        bool toStrategyB,
        uint256 riskScore,
        bytes32 decisionHash
    ) external onlyAgent returns (bool) {
        require(!paused, "paused");
        if (block.timestamp > lastReset + 1 days) { lastReset = block.timestamp; spentToday = 0; }
        uint256 id = ++actionCounter;
        emit ActionProposed(id, target, amount, riskScore);

        require(allowedTargets[target], "deny:target");
        require(riskScore < riskThreshold, "deny:risk");
        require(amount <= maxPerAction, "deny:limit");
        require(spentToday + amount <= maxPerDay, "deny:daily");
        spentToday += amount;

        // The guard BUILDS the calldata (bound selector + bound amount); there is
        // nothing to mismatch. Target is required to be allowlisted above.
        (bool ok, ) = target.call(abi.encodeWithSignature("rebalance(uint256,bool)", amount, toStrategyB));
        require(ok, "vault call failed");
        emit ActionAllowed(id, decisionHash);
        return true;
    }

    function setPolicy(bytes32 hash_, uint256 maxPer, uint256 maxDay, uint256 threshold) external onlyAdmin {
        emit PolicyChanged(policyHash, hash_);
        policyHash = hash_;
        maxPerAction = maxPer;
        maxPerDay = maxDay;
        riskThreshold = threshold;
    }

    function setTarget(address t, bool ok) external onlyAdmin { allowedTargets[t] = ok; }

    function setPaused(bool p) external onlyAdmin { paused = p; emit Paused(p); }
}
