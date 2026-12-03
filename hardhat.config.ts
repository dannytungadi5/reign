import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

// COMPILE ONCE, DEPLOY THE SAME ARTIFACT TO BOTH CHAINS. Two toolchains
// (Hardhat vs the Tachi SDK script) can drift on solc/optimizer/metadata and
// silently kill the bytecode-match badge, so the Tachi deploy script CONSUMES
// this artifact and never recompiles.
const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.30",
    settings: {
      evmVersion: "cancun", // Tachi requirement; Hedera Cancun support verified in spike A
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    // NO Tachi network config: the Tachi RPC is a custom daemon (VTXO in/out,
    // Schnorr x-only keys, getEvmNonce). Tachi deploys via scripts/deploy-tachi.ts
    // using @tachibtc/tachi-sdk-ts ONLY.
    hederaTestnet: {
      url: process.env.HEDERA_RPC ?? "https://testnet.hashio.io/api",
      accounts: process.env.AGENT_PRIVATE_KEY ? [process.env.AGENT_PRIVATE_KEY] : [],
      chainId: 296,
    },
  },
};

export default config;
