# Anvil — Cross-Chain Uniswap v4 Hook & Reactive NFT Engine

[![Solidity 0.8.29](https://img.shields.io/badge/Solidity-0.8.29-363636?logo=solidity)](https://soliditylang.org/)
[![Foundry](https://img.shields.io/badge/Built%20with-Foundry-FFDB1C)](https://book.getfoundry.sh/)
[![Reactive Omni](https://img.shields.io/badge/Reactive-Omni%20Lasna-FF6B2B)](https://lasna.reactscan.net/)
[![Uniswap v4](https://img.shields.io/badge/Uniswap-v4%20Hook-FF007A)](https://docs.uniswap.org/contracts/v4/overview)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **Live App:** [https://anvil-reactive.vercel.app](https://anvil-reactive.vercel.app)  
> **Networks:** Unichain Sepolia (`1301`) ↔ Reactive Lasna (`5318007`) ↔ Base Sepolia (`84532`)

**Anvil** wires a live **Uniswap v4 Dynamic-Fee Hook** on **Unichain Sepolia** (`ANVL / aUSD`) directly to an **Instant NFT AMM & Broker NFT Vault** on **Base Sepolia** (`ANVL-NFT`) through a single autonomous **Reactive Omni** contract (`AnvilReactive`) on **Reactive Lasna**—with zero off-chain bots, keepers, cron jobs, or multisig intervention.

---

## Table of Contents

- [Why Reactive Omni Is Essential](#why-reactive-omni-is-essential)
- [Architecture & Autonomous Loops](#architecture--autonomous-loops)
- [Smart Contracts](#smart-contracts)
- [Security & Reliability Design](#security--reliability-design)
- [Deployed Contracts (Testnet)](#deployed-contracts-testnet)
- [Verified On-Chain Shakedown Proofs](#verified-on-chain-shakedown-proofs)
- [Interactive Web App](#interactive-web-app)
- [Getting Started](#getting-started)
- [Project Structure](#project-structure)
- [License](#license)

---

## Why Reactive Omni Is Essential

DeFi protocols frequently split liquidity across chains—high-velocity **ERC-20 trading on Unichain (Uniswap v4)** and **NFT / Vault liquidity on Base**. Because those chains cannot natively observe or mutate each other's state in real time, two critical loops break without Reactive Omni:

1. **Trapped cross-chain fee yield:** Swap fees earned on Unichain cannot automatically stream to active NFT holders or reinforce floor liquidity on Base.
2. **Slow peg defense & LVR bleeding:** When the Base NFT floor suddenly drops below par (`100 ANVL` per Broker NFT), arbitrageurs can exploit a static `0.30%` Unichain swap fee long before governance or off-chain keepers respond.

Remove `AnvilReactive` and both bidirectional cross-chain loops stop completely. With `AnvilReactive` subscribed to live event logs on both chains, Unichain and Base operate as a single self-defending, self-compounding system with **1–3 second** cross-chain execution.

---

## Architecture & Autonomous Loops

```mermaid
flowchart LR
    subgraph UNI["Unichain Sepolia (1301)"]
        R["AnvilSwapRouter"] --> PM["Uniswap v4 PoolManager"]
        PM <-->|"beforeSwap (dynamic fee)<br/>afterSwap (AnvilSwap)"| HOOK["AnvilHook<br/>(0.30% / 3.00%)"]
    end

    subgraph LASNA["Reactive Lasna (5318007)"]
        RX["AnvilReactive<br/>(AbstractReactive)"]
    end

    subgraph BASE["Base Sepolia (84532)"]
        NFT["AnvilNftPool<br/>(ERC-721 + Instant AMM + Vault)"]
    end

    HOOK -. "1. AnvilSwap event" .-> RX
    RX == "2. executeFlywheel() (~1s)<br/>70% NFT yield / 30% floor boost" ==> NFT
    NFT -. "3. NftFloorUpdated event" .-> RX
    RX == "4. setDefenseMode() (~2-3s)<br/>0.30% ↔ 3.00% (5% trip / 2% reset)" ==> HOOK
```

### Loop 1 — Fee-to-NFT Yield Flywheel (`Unichain → Lasna → Base`, ~1s)
- Every swap on the Unichain Uniswap v4 `ANVL / aUSD` pool invokes `AnvilHook.afterSwap`, which computes the USD volume, fee generated, and post-swap spot price and emits `AnvilSwap`.
- `AnvilReactive` accumulates swap fees in `pendingFeeLedger`. Once accumulated fees reach `FEE_THRESHOLD` (`0.5 aUSD`), it dispatches an authenticated `executeFlywheel` callback to `AnvilNftPool` on Base Sepolia.
- `AnvilNftPool` distributes real `aUSD` pro-rata to all **clocked-in** Broker NFTs via a MasterChef-style accumulator (`accYieldPerNft`).
- If the Base NFT floor is trading below `100 × ANVL` par (`sweepFloor = true`), **30%** of the flywheel payout is automatically routed into the NFT AMM `usdcReserve` to reinforce the floor and **70%** streams to clocked-in Broker NFT holders. If zero NFTs are clocked in, 100% safely reinforces the floor reserve.

### Loop 2 — Cross-Chain Peg Defense (`Base → Lasna → Unichain`, ~2s)
- Each Broker NFT represents **`100 ANVL`** par value.
- Whenever a user buys or sells an NFT against Base `AnvilNftPool`, it emits `NftFloorUpdated`.
- `AnvilReactive` compares `baseNftFloorE18` against `unichainTokenPriceE18 × 100`. If divergence reaches **`>= 5.00%` (`500 bps`)**, it immediately dispatches `setDefenseMode(true, 30000)` to `AnvilHook` on Unichain.
- `AnvilHook.beforeSwap` returns `30_000 | OVERRIDE_FEE_FLAG`—spiking the live Uniswap v4 dynamic swap fee **10× (`0.30% → 3.00%`)** so arbitrageurs pay directly into the NFT yield flywheel.

### Loop 3 — Hysteresis Auto-Recovery (`Base → Lasna → Unichain`, ~3s)
- When floor buyers push the Base NFT floor back within **`<= 2.00%` (`200 bps`)** of par, `AnvilReactive` automatically dispatches `setDefenseMode(false, 3000)`.
- `AnvilHook` resets the live Uniswap v4 fee back to **`0.30%`**. The 500 bps / 200 bps hysteresis band prevents fee oscillation around the threshold.

---

## Smart Contracts

| Contract | File | Chain | Responsibility |
|---|---|---|---|
| `AnvilReactive` | [src/AnvilReactive.sol](src/AnvilReactive.sol) | Reactive Lasna | Subscribes to `AnvilSwap` (Unichain) and `NftFloorUpdated` (Base), tracks mirrored prices/fees, enforces hysteresis, and dispatches authenticated cross-chain callbacks via `SYSTEM.requestCallbackV_1_0`. |
| `AnvilHook` | [src/AnvilHook.sol](src/AnvilHook.sol) | Unichain Sepolia | Uniswap v4 `beforeSwap` + `afterSwap` dynamic-fee hook (CREATE2-mined permission mask `0x00C0`) with absorbing `setDefenseMode` Reactive callback. |
| `AnvilSwapRouter` | [src/AnvilSwapRouter.sol](src/AnvilSwapRouter.sol) | Unichain Sepolia | Minimal Uniswap v4 `IUnlockCallback` router for liquidity provisioning and exact-input swaps. |
| `AnvilNftPool` | [src/AnvilNftPool.sol](src/AnvilNftPool.sol) | Base Sepolia | ERC-721 Broker NFTs (`ANVL-NFT`), instant constant-product NFT AMM (`buyFloorNft` / `sellNftToPool`), clock-in/clock-out yield vault, and absorbing `executeFlywheel` Reactive callback. |
| `AnvilToken` | [src/AnvilToken.sol](src/AnvilToken.sol) | Unichain & Base | Testnet ERC-20 (`ANVL` and `aUSD`) with a bounded public `faucet()` (`1,000` tokens/call) for interactive testing. |
| `HookMiner` | [src/HookMiner.sol](src/HookMiner.sol) | Library | Deterministic CREATE2 salt miner matching Uniswap v4 bottom-14-bit hook permission flags. |

---

## Security & Reliability Design

- **Native Reactive Omni SDK (`reactive-lib-omni`, Solc `0.8.29`, Cancun EVM):** Uses `AbstractReactive` (`SYSTEM.subscribe` / `SYSTEM.requestCallbackV_1_0`) and `AbstractCallback` on both destination chains.
- **Dual-Layer Callback Auth:** Both `AnvilHook.setDefenseMode` and `AnvilNftPool.executeFlywheel` enforce `onlyServiceProvider` (canonical Reactive Callback Proxy) and `onlyCallbackSender` (exact `AnvilReactive` contract address injected by the proxy).
- **Absorbing (Non-Reverting) Callbacks & `react()`:** Invalid fees, duplicate swap IDs, redundant defense transitions, and empty-treasury calls emit `CallbackIgnored` / `FlywheelIgnored` and return cleanly instead of reverting—eliminating Reactive billing debt-lockout risk.
- **Replay & Log Deduplication:** `processedLogs[keccak256(chainId, txHash, logIndex)]` in `AnvilReactive` plus `processedSwapIds[sourceSwapId]` in `AnvilNftPool`.
- **DeFi Safety:** `ReentrancyGuard` and Checks-Effects-Interactions on `AnvilNftPool`, slippage parameters (`maxPrice_` / `minPayout_`), `pause()` / `resume()` subscription circuit breakers, and `coverDebt()` helpers across all Reactive-connected contracts.
- **EIP-7825 Safe Frontend Transactions:** The web app estimates gas via synced chain RPCs with an explicit upper bound (`120,000 – 2,500,000`) well below the `16,777,216` per-tx cap, runs live pre-flight balance & quote checks before prompting the wallet, and supports EIP-6963 multi-wallet discovery with automatic MetaMask chain-authorization recovery.

---

## Deployed Contracts (Testnet)

All contracts are live and verified across all three networks (see also [`deployments.json`](deployments.json)):

| Contract | Network | Address | Explorer |
|---|---|---|---|
| `AnvilReactive` | Reactive Lasna (`5318007`) | `0x90811A7A8bDAd2A5B9B064187450f2674cd790a6` | [ReactScan](https://lasna.reactscan.net/address/0x90811A7A8bDAd2A5B9B064187450f2674cd790a6) |
| `AnvilHook` *(mask `0x00C0`)* | Unichain Sepolia (`1301`) | `0x4c1089d6a0C166A92c1F41470150e6B9272b40c0` | [Uniscan](https://sepolia.uniscan.xyz/address/0x4c1089d6a0C166A92c1F41470150e6B9272b40c0) |
| `AnvilSwapRouter` | Unichain Sepolia (`1301`) | `0x1649c7A3E72a5B05d303D0cE887c3A3a7d54f1b7` | [Uniscan](https://sepolia.uniscan.xyz/address/0x1649c7A3E72a5B05d303D0cE887c3A3a7d54f1b7) |
| `ANVL` Token | Unichain Sepolia (`1301`) | `0x90811A7A8bDAd2A5B9B064187450f2674cd790a6` | [Uniscan](https://sepolia.uniscan.xyz/address/0x90811A7A8bDAd2A5B9B064187450f2674cd790a6) |
| `aUSD` Token | Unichain Sepolia (`1301`) | `0x3F46E4674121e6fd5cA855CBF3840C9Db7134DE7` | [Uniscan](https://sepolia.uniscan.xyz/address/0x3F46E4674121e6fd5cA855CBF3840C9Db7134DE7) |
| `AnvilNftPool` (`ANVL-NFT`) | Base Sepolia (`84532`) | `0x3F46E4674121e6fd5cA855CBF3840C9Db7134DE7` | [Basescan](https://sepolia.basescan.org/address/0x3F46E4674121e6fd5cA855CBF3840C9Db7134DE7) |
| `aUSD` Token | Base Sepolia (`84532`) | `0x90811A7A8bDAd2A5B9B064187450f2674cd790a6` | [Basescan](https://sepolia.basescan.org/address/0x90811A7A8bDAd2A5B9B064187450f2674cd790a6) |

**Canonical Infrastructure:**
- Unichain Sepolia Uniswap v4 `PoolManager`: `0x00B036B58a818B1BC34d502D3fE730Db729e62AC`
- Unichain Sepolia Reactive Callback Proxy: `0x775c9B990ADe401060B78D0e98684eEf8d2466C1`
- Base Sepolia Reactive Callback Proxy: `0x476F44b11F5C942c58f4c8E3d0300E5710743585`
- Reactive Lasna System Contract: `0x8888888888888888888888888888888888888888`

---

## Verified On-Chain Shakedown Proofs

All four end-to-end scenarios were executed on live testnets with **`0` debt** across all three networks (`lasna = 0`, `unichain = 0`, `base = 0`):

| Scenario | Origin Tx | Reactive Lasna Tx | Destination Callback Tx | Outcome & Latency |
|---|---|---|---|---|
| **0. Negative Proof** (`50 aUSD` swap) | [`0x75bd97fb…`](https://sepolia.uniscan.xyz/tx/0x75bd97fb59eae6588e4a5d263ddf1d6aad74e229835d53e8aaa2e53cfa5c82fd) (Unichain) | [`0xfa69c9a6…`](https://lasna.reactscan.net/tx/0xfa69c9a6b87427e40ca8d6b08de0bfdb0045fc910ac882ba27d3afb2d35775db) | *None (0 callbacks)* | Fee below `0.5 aUSD` threshold; zero false triggers |
| **1. Flywheel** (`400 aUSD` swap) | [`0x2c84189f…`](https://sepolia.uniscan.xyz/tx/0x2c84189f6f0a10d188100eab5446e250b0237a72ed2daad7e38ec0843e03bddc) (Unichain) | [`0x82b544c4…`](https://lasna.reactscan.net/tx/0x82b544c440c561d935069684845b0eb8ea9860f8d111c0fe1d209161048c4e25) | [`0x056b6a0a…`](https://sepolia.basescan.org/tx/0x056b6a0ad309a077d3d7886e7311000a826d0e99ecb11011ea7dabc836ad637c) (Base) | **1s** · NFT `#11` earned `+0.675 aUSD`, claimed in [`0xa71f01b2…`](https://sepolia.basescan.org/tx/0xa71f01b2c73cc5b46f63ff92a0f273b9b5e37c95b177d92021f6e51026f7e6f4) |
| **2. Defense Trip** (Sell NFT `#12`) | [`0xffe5bf7e…`](https://sepolia.basescan.org/tx/0xffe5bf7eac8955dee6d24a41a7e857dabcd6858abdeeb5a2c6631c363407957a) (Base) | [`0x0451b3af…`](https://lasna.reactscan.net/tx/0x0451b3af05f17d87cf35970404f10b02c7062a4335bc052e4ce60957075391db) | [`0x9f4b13ee…`](https://sepolia.uniscan.xyz/tx/0x9f4b13ee6b760b6d91ca4e1058859d6ae5824374cbce726f4a2c6ac44dd8c638) (Unichain) | **2s** · Floor `$100 → $82.64`, v4 fee **`0.30% → 3.00%`** |
| **3. Auto-Reset** (Buy Floor NFT) | [`0xe4610936…`](https://sepolia.basescan.org/tx/0xe4610936f91017028922a958b33a412d5943994bab16a8b3389732f7dfb65cb7) (Base) | [`0xb62a0e32…`](https://lasna.reactscan.net/tx/0xb62a0e32e2e814a5a7106862739603e7d5a17d0d80383d7f6e69b8b134c77538) | [`0xfa2b4cda…`](https://sepolia.uniscan.xyz/tx/0xfa2b4cda9ba56f6be1bb54a63829c4eb7be8e418a1f0bcddd139954d4b4999e4) (Unichain) | **3s** · Floor `$82.64 → $100.00`, v4 fee **`3.00% → 0.30%`** |

---

## Interactive Web App

The live frontend at [https://anvil-reactive.vercel.app](https://anvil-reactive.vercel.app) connects directly to all three testnets via public RPCs and lets anyone test the full cross-chain loop from a browser wallet:

1. **Live 3-Chain Telemetry:** Streams live block numbers, active Uniswap v4 fee (`0.30%` vs `3.00%`), Base NFT floor price, Lasna divergence BPS, pending fee ledger, and callback debt across all 3 chains.
2. **Unichain v4 Swap Desk:** 1-click testnet `ANVL` + `aUSD` faucet, bidirectional swaps (`aUSD ↔ ANVL`), and presets (`50` for negative proof, `400` to trigger the cross-chain flywheel).
3. **Base NFT AMM & Broker Vault:** 1-click Base `aUSD` faucet, `Mint NFT`, `Buy Floor NFT`, `Sell NFT` (triggers live 3.00% defense mode on Unichain), `Pause`/`Activate` clock-in toggle, and `Claim` yield.
4. **Interactive Mechanism Visualizer:** Step through each cross-chain loop visually alongside live on-chain numbers.

---

## Getting Started

### Prerequisites
- [Foundry](https://book.getfoundry.sh/getting-started/installation) (`forge`, `cast`)
- Node.js `>= 20` and `npm`
- Python `>= 3.10` (only needed for deployment / shakedown / verification scripts)

### 1. Clone with Submodules

```bash
git clone --recurse-submodules https://github.com/penguinpecker/anvil.git
cd anvil
```

*(If you already cloned without `--recurse-submodules`, run `git submodule update --init --recursive`.)*

### 2. Run the Foundry Test Suite

Runs all **12 tests** (including a **256-run fuzz test**) against a real Uniswap v4 `PoolManager` and deterministic Reactive Omni system mock:

```bash
forge test -vv
```

### 3. Run the Frontend Locally

```bash
cd web
npm install
npm run dev
```

Build for production:

```bash
cd web
npm run build
```

### 4. Deploy, Shakedown, or Verify on Testnets (Optional)

Copy `.env.example` to `.env` and fill in your testnet deployer key (never commit `.env`):

```bash
cp .env.example .env
```

```bash
# Deploy all 3 chains and wire Reactive Lasna subscriptions
python3 scripts/deploy_all.py

# Run the live 4-scenario cross-chain testnet shakedown
python3 scripts/shakedown.py

# Verify contracts on Etherscan v2 / Sourcify
python3 scripts/verify_all.py
```

---

## Project Structure

```text
anvil/
├── src/
│   ├── AnvilReactive.sol          # Reactive Omni brain (Lasna)
│   ├── AnvilHook.sol              # Uniswap v4 dynamic-fee hook (Unichain)
│   ├── AnvilSwapRouter.sol        # Uniswap v4 unlock swap/LP router (Unichain)
│   ├── AnvilNftPool.sol           # Instant NFT AMM + Broker NFT yield vault (Base)
│   ├── AnvilToken.sol             # Testnet ERC-20 with public faucet
│   └── HookMiner.sol              # CREATE2 hook permission bitmask miner
├── test/
│   ├── AnvilFullLoop.t.sol        # 12 end-to-end, security & fuzz tests
│   └── helpers/V4PoolManagerHelper.sol
├── script/
│   ├── 01_DeployReactive.s.sol
│   ├── 02_DeployUnichain.s.sol
│   ├── 03_DeployBase.s.sol
│   └── 04_WireReactive.s.sol
├── scripts/
│   ├── deploy_all.py              # Orchestrates 3-chain deployment
│   ├── shakedown.py               # Live 4-loop on-chain shakedown script
│   ├── verify_all.py              # Etherscan v2 + Sourcify verifier
│   └── site_shakedown.mjs         # Headless Playwright E2E UI + wallet verifier
├── web/                           # React 19 + Vite + Tailwind v4 + viem frontend
├── deployments.json               # Live contract addresses & shakedown tx proofs
├── foundry.toml                   # Solc 0.8.29 + Cancun + remappings
└── .env.example                   # Environment variable template
```

---

## License

This project is licensed under the [MIT License](LICENSE).
