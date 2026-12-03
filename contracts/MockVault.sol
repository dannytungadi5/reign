// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24; // compiled with evmVersion: "cancun"

/// @title MockVault - storage-accounting vault, guard-only-path.
/// @notice SAME SOURCE on Hedera testnet and Tachi Signet. The agent key
///         CANNOT call this contract directly (onlyGuard). Honest framing:
///         the execution venue is a mock; decision logic, live data and
///         money movement are real.
contract MockVault {
    address public guard;
    uint256 public balStrategyA;  // "hold HBAR"
    uint256 public balStrategyB;  // "hold USDC-equivalent"
    // NO apy storage onchain: APY is computed off-chain, recorded in HCS,
    // and the dashboard reads it from HCS.

    modifier onlyGuard() { require(msg.sender == guard, "guard only"); _; }

    /// @dev PAYABLE receive(): on HEDERA the vault holds REAL testnet HBAR (the
    ///      "real money movement" claim); on TACHI the same bytecode simply never
    ///      receives value. Identical source -> identical runtime bytecode.
    receive() external payable {}

    /// @dev SEED VIA CONSTRUCTOR ARGS: constructor args do NOT change runtime
    ///      bytecode, so the bytecode-match badge stays valid.
    constructor(uint256 seedA, uint256 seedB) { balStrategyA = seedA; balStrategyB = seedB; }

    function setGuard(address g) external { require(guard == address(0), "guard set"); guard = g; } // one-time, at deploy

    function rebalance(uint256 amount, bool toB) external onlyGuard {
        if (toB) {
            require(balStrategyA >= amount, "insufficient A");
            balStrategyA -= amount;
            balStrategyB += amount;
        } else {
            require(balStrategyB >= amount, "insufficient B");
            balStrategyB -= amount;
            balStrategyA += amount;
        }
    }

    function totalValue() external view returns (uint256) { return balStrategyA + balStrategyB; }
}
