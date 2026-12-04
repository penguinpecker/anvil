// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Test } from "forge-std/Test.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { Hooks } from "@uniswap/v4-core/src/libraries/Hooks.sol";
import { LPFeeLibrary } from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { ModifyLiquidityParams, SwapParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { IPayable } from "reactive-lib-omni/interfaces/IPayable.sol";
import { IReactive } from "reactive-lib-omni/interfaces/IReactive.sol";
import { ISystemContract } from "reactive-lib-omni/interfaces/ISystemContract.sol";
import { AbstractPayer } from "reactive-lib-omni/base/AbstractPayer.sol";
import { AbstractCallback } from "reactive-lib-omni/base/AbstractCallback.sol";

import { AnvilToken } from "../src/AnvilToken.sol";
import { AnvilHook } from "../src/AnvilHook.sol";
import { AnvilSwapRouter } from "../src/AnvilSwapRouter.sol";
import { AnvilNftPool } from "../src/AnvilNftPool.sol";
import { AnvilReactive } from "../src/AnvilReactive.sol";
import { HookMiner } from "../src/HookMiner.sol";

/// @notice Minimal mock of Reactive Omni System Contract + Callback Proxy for deterministic full-loop testing.
contract MockReactiveSystem is ISystemContract {
    struct QueuedCallback {
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    uint256 public subscriptionCount;
    uint256 public unsubscriptionCount;
    QueuedCallback[] public callbacks;

    receive() external payable override {}

    function debt(address) external pure override returns (uint256) {
        return 0;
    }

    function subscribe(uint256, address, uint256, uint256, uint256, uint256) external override {
        subscriptionCount += 1;
    }

    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external override {
        unsubscriptionCount += 1;
    }

    function requestCallback(CallbackVersion, bytes memory) external override {}

    function requestCallbackV_1_0(CallbackConfiguration_V_1_0 memory config_) external override {
        callbacks.push(
            QueuedCallback({
                chainId: config_.chainId,
                recipient: config_.recipient,
                gasLimit: config_.gasLimit,
                payload: config_.payload
            })
        );
    }

    function callbackCount() external view returns (uint256) {
        return callbacks.length;
    }

    function getCallback(uint256 idx_) external view returns (QueuedCallback memory) {
        return callbacks[idx_];
    }

    /// @notice Delivers queued callback `idx_` to destination, injecting `reactiveSender_` into the 1st arg slot.
    function deliverCallback(uint256 idx_, address reactiveSender_) external returns (bool ok) {
        QueuedCallback memory cb = callbacks[idx_];
        bytes memory injected = cb.payload;
        // Overwrite first ABI parameter (bytes 4..36) with reactiveSender_, matching Reactive Callback Proxy behavior
        assembly {
            mstore(add(injected, 36), reactiveSender_)
        }
        (ok,) = cb.recipient.call{ gas: cb.gasLimit }(injected);
    }

    /// @notice Invokes react() on a reactive contract as SYSTEM.
    function dispatchReact(address reactiveContract_, IReactive.LogRecord calldata log_) external {
        IReactive(payable(reactiveContract_)).react(log_);
    }
}

contract AnvilFullLoopTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 internal constant UNICHAIN_ID = 1301;
    uint256 internal constant BASE_ID = 84532;
    uint160 internal constant SQRT_PRICE_1_1 = 79228162514264337593543950336; // 2^96

    MockReactiveSystem internal sys;
    IPoolManager internal poolManager;
    AnvilSwapRouter internal router;

    AnvilToken internal anvl;
    AnvilToken internal usdUni;
    AnvilToken internal usdBase;

    AnvilReactive internal reactive;
    AnvilHook internal hook;
    AnvilNftPool internal nftPool;

    PoolKey internal poolKey;
    bool internal anvlIsToken0;

    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);

    function setUp() public {
        // Etch MockReactiveSystem at the exact Reactive Omni SYSTEM address (0x8888...8888)
        MockReactiveSystem impl = new MockReactiveSystem();
        vm.etch(SYSTEM_ADDR, address(impl).code);
        sys = MockReactiveSystem(payable(SYSTEM_ADDR));

        // 1. Deploy Reactive Brain (Lasna)
        reactive = new AnvilReactive(UNICHAIN_ID, BASE_ID, 0.5 ether, 500, 200);

        // 2. Deploy Unichain side: real Uniswap v4 PoolManager (compiled at 0.8.26) + tokens + mined AnvilHook + router
        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        router = new AnvilSwapRouter(poolManager);

        anvl = new AnvilToken("Anvil Token", "ANVL", 1_000_000 ether);
        usdUni = new AnvilToken("Anvil USD", "aUSD", 1_000_000 ether);

        uint160 flags = Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;
        bytes memory constructorArgs =
            abi.encode(IPoolManager(address(poolManager)), IPayable(payable(SYSTEM_ADDR)), address(reactive), address(anvl), address(usdUni));
        (address expectedHook, bytes32 salt) =
            HookMiner.find(address(this), flags, type(AnvilHook).creationCode, constructorArgs);

        hook = new AnvilHook{ salt: salt }(
            IPoolManager(address(poolManager)),
            IPayable(payable(SYSTEM_ADDR)),
            address(reactive),
            address(anvl),
            address(usdUni)
        );
        assertEq(address(hook), expectedHook, "mined hook address mismatch");

        // Sort currencies for Uniswap v4 PoolKey
        if (address(anvl) < address(usdUni)) {
            anvlIsToken0 = true;
            poolKey = PoolKey({
                currency0: Currency.wrap(address(anvl)),
                currency1: Currency.wrap(address(usdUni)),
                fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
                tickSpacing: 60,
                hooks: IHooks(address(hook))
            });
        } else {
            anvlIsToken0 = false;
            poolKey = PoolKey({
                currency0: Currency.wrap(address(usdUni)),
                currency1: Currency.wrap(address(anvl)),
                fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
                tickSpacing: 60,
                hooks: IHooks(address(hook))
            });
        }

        poolManager.initialize(poolKey, SQRT_PRICE_1_1);

        // Seed deep v4 liquidity at 1 ANVL = 1 aUSD
        anvl.approve(address(router), type(uint256).max);
        usdUni.approve(address(router), type(uint256).max);
        router.modifyLiquidity(
            poolKey,
            ModifyLiquidityParams({ tickLower: -6000, tickUpper: 6000, liquidityDelta: 200_000 ether, salt: bytes32(0) })
        );

        // 3. Deploy Base side: aUSD + AnvilNftPool (seeded with 10 NFTs + 1,000 aUSD -> $100 floor = 100 ANVL par)
        usdBase = new AnvilToken("Anvil USD", "aUSD", 1_000_000 ether);
        nftPool = new AnvilNftPool(usdBase, IPayable(payable(SYSTEM_ADDR)), address(reactive));

        usdBase.approve(address(nftPool), type(uint256).max);
        nftPool.seedPool(10, 1_000 ether);
        nftPool.fundFlywheelTreasury(5_000 ether);

        // 4. Wire Reactive subscriptions
        reactive.wireAndSubscribe(address(hook), address(nftPool));
        assertEq(sys.subscriptionCount(), 2, "must subscribe to both chains");

        // Fund Alice & Bob for interactive flows
        anvl.mint(alice, 50_000 ether);
        usdUni.mint(alice, 50_000 ether);
        usdBase.mint(alice, 50_000 ether);
        usdBase.mint(bob, 50_000 ether);
    }

    // -------------------------------------------------------------------------
    // Helper: Build LogRecord & Deliver through MockReactiveSystem
    // -------------------------------------------------------------------------

    function _relaySwapLog(uint256 swapId, uint256 priceE18, uint256 feeAmt, uint256 accrued, uint24 feePips, bool def, uint256 txHash_)
        internal
    {
        IReactive.LogRecord memory rec = IReactive.LogRecord({
            chainId: UNICHAIN_ID,
            contractAddress: address(hook),
            topic0: reactive.ANVIL_SWAP_TOPIC0(),
            topic1: swapId,
            topic2: 0,
            topic3: 0,
            data: abi.encode(priceE18, feeAmt, accrued, feePips, def),
            blockNumber: block.number,
            opCode: 0,
            blockHash: 1,
            txHash: txHash_,
            logIndex: 0
        });
        sys.dispatchReact(address(reactive), rec);
    }

    function _relayFloorLog(uint256 eventId, uint256 floorE18, uint256 nfts, uint256 reserve, uint256 active, uint256 txHash_)
        internal
    {
        IReactive.LogRecord memory rec = IReactive.LogRecord({
            chainId: BASE_ID,
            contractAddress: address(nftPool),
            topic0: reactive.NFT_FLOOR_TOPIC0(),
            topic1: eventId,
            topic2: 0,
            topic3: 0,
            data: abi.encode(floorE18, nfts, reserve, active),
            blockNumber: block.number,
            opCode: 0,
            blockHash: 2,
            txHash: txHash_,
            logIndex: 0
        });
        sys.dispatchReact(address(reactive), rec);
    }

    // -------------------------------------------------------------------------
    // Test 1: Negative Proof (Small Swap Below Threshold -> Zero Callbacks)
    // -------------------------------------------------------------------------

    function test_NegativeProof_SmallSwapTriggersZeroCallbacks() public {
        // Seed initial Base floor = $100 (matches $1.00 * 100 par)
        _relayFloorLog(1, nftPool.floorPriceE18(), 10, 1_000 ether, 0, 1001);
        assertEq(sys.callbackCount(), 0);

        // Execute real swap on Uniswap v4: 50 aUSD -> ANVL (0.30% fee = 0.15 aUSD < 0.5 aUSD threshold)
        vm.startPrank(alice);
        usdUni.approve(address(router), type(uint256).max);
        bool zeroForOne = !anvlIsToken0; // selling aUSD for ANVL
        router.swapExactIn(poolKey, zeroForOne, 50 ether);
        vm.stopPrank();

        assertEq(hook.swapCount(), 1);
        assertLt(hook.accruedFees(), 0.5 ether, "fee must be below threshold");

        _relaySwapLog(1, hook.lastTokenPriceE18(), hook.accruedFees(), hook.accruedFees(), hook.currentFee(), false, 1002);
        assertEq(sys.callbackCount(), 0, "small swap must dispatch zero callbacks");
        assertEq(reactive.flywheelCallbacksSent(), 0);
        assertFalse(reactive.defenseMode());
    }

    // -------------------------------------------------------------------------
    // Test 2: Full Loop 1 — Unichain v4 Swap Fees -> Base Broker NFT Yield
    // -------------------------------------------------------------------------

    function test_FullLoop_UnichainSwapTriggersBaseNftYield() public {
        // Bob mints a Broker NFT (auto-clocked-in) on Base
        vm.prank(bob);
        uint256 bobNft = nftPool.mintBrokerNft();
        assertTrue(nftPool.clockedIn(bobNft));
        assertEq(nftPool.activeNftCount(), 1);

        // Sync initial Base floor ($100)
        _relayFloorLog(1, nftPool.floorPriceE18(), 10, 1_000 ether, 1, 2001);

        // Alice swaps 400 aUSD -> ANVL on Unichain v4 (0.30% fee = ~1.2 aUSD >= 0.5 aUSD threshold)
        vm.startPrank(alice);
        usdUni.approve(address(router), type(uint256).max);
        router.swapExactIn(poolKey, !anvlIsToken0, 400 ether);
        vm.stopPrank();

        uint256 feeGen = hook.accruedFees();
        assertGe(feeGen, 0.5 ether, "swap fee must cross threshold");

        // Reactive evaluates swap -> dispatches Base flywheel callback
        _relaySwapLog(1, hook.lastTokenPriceE18(), feeGen, feeGen, hook.currentFee(), false, 2002);
        assertEq(sys.callbackCount(), 1, "must dispatch flywheel callback");
        assertEq(reactive.flywheelCallbacksSent(), 1);

        // Deliver callback on Base Sepolia AnvilNftPool
        bool ok = sys.deliverCallback(0, address(reactive));
        assertTrue(ok, "flywheel callback delivery failed");
        assertEq(nftPool.flywheelCount(), 1);

        // Bob's NFT now has real claimable aUSD yield
        uint256 pending = nftPool.pendingYield(bobNft);
        assertGt(pending, 0, "clocked-in NFT must receive yield");

        uint256 balBefore = usdBase.balanceOf(bob);
        vm.prank(bob);
        nftPool.claimYield(bobNft);
        assertEq(usdBase.balanceOf(bob) - balBefore, pending, "claimed yield mismatch");
        assertEq(nftPool.pendingYield(bobNft), 0);
    }

    // -------------------------------------------------------------------------
    // Test 3: Full Loop 2 & 3 — Base NFT Dump -> Unichain 3% Defense -> Recovery
    // -------------------------------------------------------------------------

    function test_FullLoop_BaseNftDumpSpikesUnichainFeeAndAutoResets() public {
        // Initialize both sides at par ($1.00 ANVL on Unichain, $100 floor on Base)
        _relaySwapLog(1, 1 ether, 0.1 ether, 0.1 ether, 3_000, false, 3001);
        _relayFloorLog(1, 100 ether, 10, 1_000 ether, 0, 3002);
        assertFalse(hook.defenseMode());
        assertEq(hook.currentFee(), 3_000);

        // Alice mints an NFT and dumps it into the Base Anvil NFT pool -> floor drops $100 -> $82.64 (-17.36%)
        vm.startPrank(alice);
        uint256 dumpedNft = nftPool.mintBrokerNft();
        uint256 expectedPayout = nftPool.quoteSellPayout();
        nftPool.sellNftToPool(dumpedNft, expectedPayout);
        vm.stopPrank();

        uint256 droppedFloor = nftPool.floorPriceE18();
        assertLt(droppedFloor, 85 ether, "floor must drop below 85 aUSD");

        // Reactive detects >5% divergence -> dispatches Defense Mode callback to Unichain
        _relayFloorLog(2, droppedFloor, nftPool.poolNftCount(), nftPool.usdcReserve(), nftPool.activeNftCount(), 3003);
        assertTrue(reactive.defenseMode(), "reactive must trip defense mode");
        assertEq(sys.callbackCount(), 1);

        // Deliver callback on Unichain AnvilHook
        assertTrue(sys.deliverCallback(0, address(reactive)));
        assertTrue(hook.defenseMode(), "hook must enter defense mode");
        assertEq(hook.currentFee(), 30_000, "v4 dynamic fee must jump to 3.00%");

        // Verify next Unichain v4 swap actually runs with 3.00% defense fee (10x normal!)
        uint256 feesBefore = hook.totalFeesGenerated();
        vm.startPrank(alice);
        usdUni.approve(address(router), type(uint256).max);
        router.swapExactIn(poolKey, !anvlIsToken0, 100 ether);
        vm.stopPrank();
        uint256 defenseSwapFee = hook.totalFeesGenerated() - feesBefore;
        assertGt(defenseSwapFee, 2.5 ether, "defense swap must generate ~3% fee");

        // Now Bob buys 1 floor NFT back on Base -> floor restores to $100.00 (0% divergence <= 2% hysteresis)
        vm.startPrank(bob);
        usdBase.approve(address(nftPool), type(uint256).max);
        uint256 buyPrice = nftPool.quoteBuyPrice();
        nftPool.buyFloorNft(buyPrice);
        vm.stopPrank();

        uint256 restoredFloor = nftPool.floorPriceE18();
        assertApproxEqRel(restoredFloor, 100 ether, 0.01e18, "floor must restore to ~$100");

        // Reactive auto-resets Defense Mode -> sends 0.30% callback back to Unichain
        _relayFloorLog(3, restoredFloor, nftPool.poolNftCount(), nftPool.usdcReserve(), nftPool.activeNftCount(), 3004);
        assertFalse(reactive.defenseMode(), "reactive must auto-reset defense mode");
        assertEq(sys.callbackCount(), 2);

        assertTrue(sys.deliverCallback(1, address(reactive)));
        assertFalse(hook.defenseMode(), "hook must exit defense mode");
        assertEq(hook.currentFee(), 3_000, "v4 fee must reset to 0.30%");
    }

    // -------------------------------------------------------------------------
    // Test 4: Security & Auth Guards (Both Layers on Both Destination Chains)
    // -------------------------------------------------------------------------

    function test_Security_CallbackAuthAndSystemGuards() public {
        // Non-proxy calling Unichain hook callback reverts NotAuthorized
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, alice, SYSTEM_ADDR));
        hook.setDefenseMode(address(reactive), true, 30_000, 1000, 1);

        // Right proxy, wrong injected callbackSender reverts CallbackNotAuthorized
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, alice, address(reactive)));
        hook.setDefenseMode(alice, true, 30_000, 1000, 1);

        // Non-proxy calling Base NFT pool callback reverts NotAuthorized
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, alice, SYSTEM_ADDR));
        nftPool.executeFlywheel(address(reactive), 10 ether, true, 1);

        // Right proxy, wrong injected callbackSender on Base reverts CallbackNotAuthorized
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, bob, address(reactive)));
        nftPool.executeFlywheel(bob, 10 ether, true, 1);

        // Non-system calling react() reverts NotAuthorized
        IReactive.LogRecord memory emptyLog;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, alice, SYSTEM_ADDR));
        reactive.react(emptyLog);
    }

    // -------------------------------------------------------------------------
    // Test 5: Absorbing Callbacks & Duplicate Log Deduplication
    // -------------------------------------------------------------------------

    function test_AbsorbingCallbacksAndLogDedupe() public {
        // Invalid fee (> MAX_LP_FEE) does NOT revert; emits CallbackIgnored
        vm.prank(SYSTEM_ADDR);
        hook.setDefenseMode(address(reactive), true, 2_000_000, 1000, 1);
        assertFalse(hook.defenseMode());
        assertEq(hook.currentFee(), 3_000);

        // Duplicate sourceSwapId on Base does NOT revert; ignored on 2nd call
        vm.prank(bob);
        nftPool.mintBrokerNft();

        vm.prank(SYSTEM_ADDR);
        nftPool.executeFlywheel(address(reactive), 10 ether, false, 77);
        assertEq(nftPool.flywheelCount(), 1);

        vm.prank(SYSTEM_ADDR);
        nftPool.executeFlywheel(address(reactive), 10 ether, false, 77);
        assertEq(nftPool.flywheelCount(), 1, "duplicate swapId must be absorbed without state change");

        // Duplicate log in AnvilReactive (same txHash + logIndex) is deduped cleanly
        _relaySwapLog(10, 1 ether, 1 ether, 1 ether, 3_000, false, 9999);
        assertEq(reactive.unichainEventsSeen(), 1);
        assertEq(reactive.flywheelCallbacksSent(), 1);

        _relaySwapLog(10, 1 ether, 1 ether, 1 ether, 3_000, false, 9999);
        assertEq(reactive.unichainEventsSeen(), 1, "duplicate log must be ignored");
        assertEq(reactive.flywheelCallbacksSent(), 1);
    }

    // -------------------------------------------------------------------------
    // Test 6: Pause / Resume & Clock-In / Clock-Out Isolation
    // -------------------------------------------------------------------------

    function test_PauseResumeAndClockOutIsolation() public {
        reactive.pause();
        assertTrue(reactive.paused());
        assertEq(sys.unsubscriptionCount(), 2);

        // Events while paused are ignored
        _relaySwapLog(1, 1 ether, 5 ether, 5 ether, 3_000, false, 5001);
        assertEq(reactive.unichainEventsSeen(), 0);

        reactive.resume();
        assertFalse(reactive.paused());
        assertEq(sys.subscriptionCount(), 4);

        // Alice & Bob mint NFTs; Alice clocks out before flywheel
        vm.prank(alice);
        uint256 aliceNft = nftPool.mintBrokerNft();
        vm.prank(bob);
        uint256 bobNft = nftPool.mintBrokerNft();

        vm.prank(alice);
        nftPool.toggleClockIn(aliceNft);
        assertFalse(nftPool.clockedIn(aliceNft));
        assertEq(nftPool.activeNftCount(), 1);

        // Flywheel fires -> 100% goes to Bob, 0 to Alice
        vm.prank(SYSTEM_ADDR);
        nftPool.executeFlywheel(address(reactive), 20 ether, false, 88);
        assertEq(nftPool.pendingYield(aliceNft), 0, "clocked-out NFT must earn 0");
        assertEq(nftPool.pendingYield(bobNft), 20 ether, "clocked-in NFT must earn full share");
    }

    // -------------------------------------------------------------------------
    // Test 7: Fuzz Divergence Math & Hysteresis Safety
    // -------------------------------------------------------------------------

    function testFuzz_DivergenceThresholdAndFloorSweep(uint96 rawFloor) public {
        uint256 floorE18 = bound(uint256(rawFloor), 10 ether, 200 ether);
        _relaySwapLog(1, 1 ether, 0.1 ether, 0.1 ether, 3_000, false, 7001);
        _relayFloorLog(1, floorE18, 10, 1_000 ether, 1, 7002);

        uint256 par = 100 ether;
        uint256 diff = par >= floorE18 ? par - floorE18 : floorE18 - par;
        uint256 expectedBps = (diff * 10_000) / par;

        assertEq(reactive.lastDivergenceBps(), expectedBps);
        assertEq(reactive.defenseMode(), expectedBps >= 500);
    }

    // -------------------------------------------------------------------------
    // Test 8: Discounted Floor Triggers 30% Floor Boost + 70% NFT Yield Split
    // -------------------------------------------------------------------------

    function test_DiscountedFloorRoutes30PctToFloorBoostAnd70PctToHolders() public {
        vm.prank(alice);
        uint256 nftA = nftPool.mintBrokerNft();
        vm.prank(bob);
        uint256 nftB = nftPool.mintBrokerNft();

        // Dump another NFT to discount floor below $100 par
        vm.startPrank(alice);
        uint256 dumpId = nftPool.mintBrokerNft();
        nftPool.sellNftToPool(dumpId, nftPool.quoteSellPayout());
        vm.stopPrank();

        uint256 floorBefore = nftPool.floorPriceE18();
        uint256 reserveBefore = nftPool.usdcReserve();
        assertLt(floorBefore, 90 ether);

        // Sync discounted floor -> Unichain swap crosses fee threshold -> sweepFloor = true
        _relayFloorLog(2, floorBefore, nftPool.poolNftCount(), reserveBefore, nftPool.activeNftCount(), 8001);
        _relaySwapLog(5, 1 ether, 10 ether, 10 ether, 30_000, true, 8002);

        // In one react() tx: Callback 0 = Base flywheel (sweepFloor=true), Callback 1 = Unichain defense mode
        assertEq(sys.callbackCount(), 2);
        assertTrue(sys.deliverCallback(0, address(reactive)));
        assertTrue(sys.deliverCallback(1, address(reactive)));
        assertTrue(hook.defenseMode(), "Unichain defense mode must also activate");

        assertEq(nftPool.totalFloorBoosted(), 3 ether, "30% of 10 aUSD must boost floor");
        assertEq(nftPool.totalYieldDistributed(), 7 ether, "70% of 10 aUSD must go to clocked-in NFTs");
        assertGt(nftPool.floorPriceE18(), floorBefore, "floor price must rise after boost");
        assertEq(nftPool.pendingYield(nftA), 3.5 ether, "equal split across 2 active NFTs");
        assertEq(nftPool.pendingYield(nftB), 3.5 ether, "equal split across 2 active NFTs");
    }

    // -------------------------------------------------------------------------
    // Test 9: Zero Active NFTs Routes 100% of Flywheel Safely to Floor Reserve
    // -------------------------------------------------------------------------

    function test_ZeroActiveNftsRoutesAllFlywheelToFloorReserve() public {
        uint256 reserveBefore = nftPool.usdcReserve();
        vm.prank(SYSTEM_ADDR);
        nftPool.executeFlywheel(address(reactive), 10 ether, false, 901);

        assertEq(nftPool.usdcReserve(), reserveBefore + 10 ether, "100% must reinforce floor when no active NFTs");
        assertEq(nftPool.totalFloorBoosted(), 10 ether);
    }

    // -------------------------------------------------------------------------
    // Test 10: Slippage & Ownership Guards on AnvilNftPool
    // -------------------------------------------------------------------------

    function test_NftPoolSlippageAndOwnershipGuards() public {
        vm.prank(alice);
        uint256 nftId = nftPool.mintBrokerNft();

        // Bob cannot toggle clock-in or sell Alice's NFT
        vm.prank(bob);
        vm.expectRevert(AnvilNftPool.NotTokenOwner.selector);
        nftPool.toggleClockIn(nftId);

        vm.prank(bob);
        vm.expectRevert(AnvilNftPool.NotTokenOwner.selector);
        nftPool.sellNftToPool(nftId, 0);

        // Slippage check on buy & sell
        vm.startPrank(bob);
        usdBase.approve(address(nftPool), type(uint256).max);
        vm.expectRevert(AnvilNftPool.SlippageExceeded.selector);
        nftPool.buyFloorNft(1 ether);
        vm.stopPrank();

        vm.prank(alice);
        vm.expectRevert(AnvilNftPool.SlippageExceeded.selector);
        nftPool.sellNftToPool(nftId, 10_000 ether);
    }

    // -------------------------------------------------------------------------
    // Test 11: Public Testnet Faucet & Both Swap Directions
    // -------------------------------------------------------------------------

    function test_PublicFaucetAndBidirectionalV4Swaps() public {
        address carol = address(0xCA201);
        vm.startPrank(carol);
        anvl.faucet();
        usdUni.faucet();
        assertEq(anvl.balanceOf(carol), 1_000 ether);
        assertEq(usdUni.balanceOf(carol), 1_000 ether);

        anvl.approve(address(router), type(uint256).max);
        usdUni.approve(address(router), type(uint256).max);

        // Swap ANVL -> aUSD and then aUSD -> ANVL
        router.swapExactIn(poolKey, anvlIsToken0, 200 ether);
        uint256 priceAfterSell = hook.lastTokenPriceE18();
        assertLt(priceAfterSell, 1 ether, "selling ANVL lowers ANVL price");

        router.swapExactIn(poolKey, !anvlIsToken0, 400 ether);
        uint256 priceAfterBuy = hook.lastTokenPriceE18();
        assertGt(priceAfterBuy, priceAfterSell, "buying ANVL raises ANVL price");
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // Test 12: Hook Rejects Direct Non-PoolManager Hook Calls
    // -------------------------------------------------------------------------

    function test_HookRejectsDirectCaller() public {
        vm.prank(alice);
        vm.expectRevert(AnvilHook.NotPoolManager.selector);
        hook.beforeSwap(alice, poolKey, SwapParams({ zeroForOne: true, amountSpecified: -1e18, sqrtPriceLimitX96: 0 }), "");
    }
}
