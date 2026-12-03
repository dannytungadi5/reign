// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title DecoyRebalancer - implements the SAME rebalance(uint256,bool)
///        selector but is NOT in the guard's allowlist. Used by the
///        "deny: non-allowlisted target" demo scene and tests: without a
///        plausible decoy the scene is not constructible.
contract DecoyRebalancer {
    uint256 public lastAmount;
    bool public lastToB;
    function rebalance(uint256 amount, bool toB) external {
        lastAmount = amount;
        lastToB = toB;
    }
}
