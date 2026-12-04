// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { AbstractReactive } from "reactive-lib-omni/base/AbstractReactive.sol";
import { IReactive } from "reactive-lib-omni/interfaces/IReactive.sol";
import { ISystemContract } from "reactive-lib-omni/interfaces/ISystemContract.sol";

/// @title AnvilReactive
/// @notice Bidirectional Cross-Chain Reactive Omni Brain coordinating Unichain Sepolia (Uniswap v4 Hook)
///         and Base Sepolia (Anvil NFT AMM + Broker NFTs) with ~1-2s autonomous execution.
/// @dev Two cross-chain loops impossible on a single chain:
///      1. Unichain -> Base: When v4 swap fees cross feeThreshold, triggers Base NFT yield & floor boost.
///      2. Base <-> Unichain: When Base NFT floor diverges >= defenseTriggerBps from Unichain 100*ANVL par,
///         spikes Unichain v4 swap fee 0.30% -> 3.00%; resets back to 0.30% when spread recovers <= defenseResetBps.
contract AnvilReactive is AbstractReactive {
    error NotOwner();
    error AlreadyWired();
    error NotWired();
    error ZeroAddress();
    error InvalidThresholds();

    uint64 public constant CALLBACK_GAS_LIMIT = 700_000;
    uint24 public constant NORMAL_FEE = 3_000;   // 0.30%
    uint24 public constant DEFENSE_FEE = 30_000; // 3.00%
    uint256 public constant PAR_TOKEN_UNITS = 100;

    // Event topic0 signatures
    // AnvilSwap(uint256 indexed swapId, uint256 tokenPriceE18, uint256 swapFeeAmount, uint256 accruedFees, uint24 activeFeePips, bool defenseMode)
    uint256 public constant ANVIL_SWAP_TOPIC0 =
        uint256(keccak256("AnvilSwap(uint256,uint256,uint256,uint256,uint24,bool)"));

    // NftFloorUpdated(uint256 indexed eventId, uint256 floorPriceE18, uint256 poolNftCount, uint256 usdcReserve, uint256 activeNftCount)
    uint256 public constant NFT_FLOOR_TOPIC0 =
        uint256(keccak256("NftFloorUpdated(uint256,uint256,uint256,uint256,uint256)"));

    address public immutable OWNER;
    uint256 public immutable UNICHAIN_CHAIN_ID;
    uint256 public immutable BASE_CHAIN_ID;

    uint256 public immutable FEE_THRESHOLD;        // e.g. 1e18 (1 aUSD)
    uint256 public immutable DEFENSE_TRIGGER_BPS;  // e.g. 500 (5.0%)
    uint256 public immutable DEFENSE_RESET_BPS;    // e.g. 200 (2.0%)

    address public unichainHook;
    address public baseNftPool;
    bool public wired;
    bool public paused;

    // Cross-chain mirrored state
    uint256 public unichainTokenPriceE18;
    uint256 public baseNftFloorE18;
    uint256 public pendingFeeLedger;
    uint256 public lastDivergenceBps;
    bool public defenseMode;

    // Telemetry counters
    uint256 public unichainEventsSeen;
    uint256 public baseEventsSeen;
    uint256 public flywheelCallbacksSent;
    uint256 public defenseCallbacksSent;

    mapping(bytes32 => bool) public processedLogs;

    event WiredAndSubscribed(address indexed unichainHook, address indexed baseNftPool);
    event Paused(bool paused);
    event FlywheelDispatched(uint256 indexed swapId, uint256 amount, bool sweepFloor);
    event DefenseDispatched(bool indexed active, uint24 feePips, uint256 divergenceBps, uint256 sourceBlock);
    event ReactionEvaluated(
        uint256 indexed sourceChainId,
        uint256 tokenPriceE18,
        uint256 nftFloorE18,
        uint256 divergenceBps,
        uint256 pendingFees,
        bool actionTaken
    );

    modifier onlyOwner() {
        if (msg.sender != OWNER) revert NotOwner();
        _;
    }

    constructor(
        uint256 unichainChainId_,
        uint256 baseChainId_,
        uint256 feeThreshold_,
        uint256 defenseTriggerBps_,
        uint256 defenseResetBps_
    ) payable {
        if (defenseTriggerBps_ == 0 || defenseResetBps_ >= defenseTriggerBps_) revert InvalidThresholds();
        OWNER = msg.sender;
        UNICHAIN_CHAIN_ID = unichainChainId_;
        BASE_CHAIN_ID = baseChainId_;
        FEE_THRESHOLD = feeThreshold_;
        DEFENSE_TRIGGER_BPS = defenseTriggerBps_;
        DEFENSE_RESET_BPS = defenseResetBps_;
    }

    /// @notice Wires both destination contracts and registers live Reactive Omni subscriptions on Lasna.
    function wireAndSubscribe(address unichainHook_, address baseNftPool_) external onlyOwner {
        if (wired) revert AlreadyWired();
        if (unichainHook_ == address(0) || baseNftPool_ == address(0)) revert ZeroAddress();

        unichainHook = unichainHook_;
        baseNftPool = baseNftPool_;
        wired = true;

        _subscribeAll();
        emit WiredAndSubscribed(unichainHook_, baseNftPool_);
    }

    /// @notice Pauses reactions by unsubscribing at the Reactive system contract (stops billing).
    function pause() external onlyOwner {
        if (!wired) revert NotWired();
        if (paused) return;
        paused = true;
        _unsubscribeAll();
        emit Paused(true);
    }

    /// @notice Resumes reactions by re-subscribing with identical criteria.
    function resume() external onlyOwner {
        if (!wired) revert NotWired();
        if (!paused) return;
        paused = false;
        _subscribeAll();
        emit Paused(false);
    }

    /// @notice Covers any outstanding debt at the Reactive system contract.
    function coverDebt() external {
        _coverDebt();
    }

    /// @inheritdoc IReactive
    /// @dev Never reverts on business logic — reverting reactions are still billed in full on Reactive Omni.
    function react(LogRecord calldata log_) external override onlySystem {
        if (!wired || paused) return;

        bytes32 logKey = keccak256(abi.encode(log_.chainId, log_.txHash, log_.logIndex));
        if (processedLogs[logKey]) return;
        processedLogs[logKey] = true;

        bool actionTaken = false;

        if (log_.chainId == UNICHAIN_CHAIN_ID && log_.contractAddress == unichainHook && log_.topic0 == ANVIL_SWAP_TOPIC0)
        {
            uint256 swapId = log_.topic1;
            (uint256 tokenPriceE18, uint256 swapFeeAmount,,,) =
                abi.decode(log_.data, (uint256, uint256, uint256, uint24, bool));

            unichainEventsSeen += 1;
            if (tokenPriceE18 > 0) {
                unichainTokenPriceE18 = tokenPriceE18;
            }
            pendingFeeLedger += swapFeeAmount;

            // Rule 1: Unichain v4 swap fees cross threshold -> trigger Base NFT yield & floor boost
            if (pendingFeeLedger >= FEE_THRESHOLD) {
                uint256 amountToDeploy = pendingFeeLedger;
                pendingFeeLedger = 0;

                uint256 impliedPar = unichainTokenPriceE18 * PAR_TOKEN_UNITS;
                bool sweepFloor = (baseNftFloorE18 > 0 && impliedPar > 0 && baseNftFloorE18 < impliedPar);

                flywheelCallbacksSent += 1;
                actionTaken = true;

                bytes memory payload = abi.encodeWithSignature(
                    "executeFlywheel(address,uint256,bool,uint256)",
                    address(0),
                    amountToDeploy,
                    sweepFloor,
                    swapId
                );
                SYSTEM.requestCallbackV_1_0(
                    ISystemContract.CallbackConfiguration_V_1_0({
                        chainId: BASE_CHAIN_ID,
                        recipient: baseNftPool,
                        gasLimit: CALLBACK_GAS_LIMIT,
                        payload: payload
                    })
                );
                emit FlywheelDispatched(swapId, amountToDeploy, sweepFloor);
            }

            if (_evaluatePegDefense(log_.blockNumber)) {
                actionTaken = true;
            }
        } else if (
            log_.chainId == BASE_CHAIN_ID && log_.contractAddress == baseNftPool && log_.topic0 == NFT_FLOOR_TOPIC0
        ) {
            (uint256 floorPriceE18,,,) = abi.decode(log_.data, (uint256, uint256, uint256, uint256));

            baseEventsSeen += 1;
            if (floorPriceE18 > 0) {
                baseNftFloorE18 = floorPriceE18;
            }

            if (_evaluatePegDefense(log_.blockNumber)) {
                actionTaken = true;
            }
        }

        emit ReactionEvaluated(
            log_.chainId, unichainTokenPriceE18, baseNftFloorE18, lastDivergenceBps, pendingFeeLedger, actionTaken
        );
    }

    function _evaluatePegDefense(uint256 sourceBlock_) internal returns (bool dispatched) {
        if (unichainTokenPriceE18 == 0 || baseNftFloorE18 == 0) return false;

        uint256 impliedPar = unichainTokenPriceE18 * PAR_TOKEN_UNITS;
        uint256 diff = impliedPar >= baseNftFloorE18 ? impliedPar - baseNftFloorE18 : baseNftFloorE18 - impliedPar;
        uint256 divergenceBps = (diff * 10_000) / impliedPar;
        lastDivergenceBps = divergenceBps;

        if (!defenseMode && divergenceBps >= DEFENSE_TRIGGER_BPS) {
            defenseMode = true;
            defenseCallbacksSent += 1;
            _sendDefenseCallback(true, DEFENSE_FEE, divergenceBps, sourceBlock_);
            return true;
        }

        if (defenseMode && divergenceBps <= DEFENSE_RESET_BPS) {
            defenseMode = false;
            defenseCallbacksSent += 1;
            _sendDefenseCallback(false, NORMAL_FEE, divergenceBps, sourceBlock_);
            return true;
        }

        return false;
    }

    function _sendDefenseCallback(bool active_, uint24 feePips_, uint256 divergenceBps_, uint256 sourceBlock_) internal {
        bytes memory payload = abi.encodeWithSignature(
            "setDefenseMode(address,bool,uint24,uint256,uint256)",
            address(0),
            active_,
            feePips_,
            divergenceBps_,
            sourceBlock_
        );
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: UNICHAIN_CHAIN_ID,
                recipient: unichainHook,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: payload
            })
        );
        emit DefenseDispatched(active_, feePips_, divergenceBps_, sourceBlock_);
    }

    function _subscribeAll() internal {
        SYSTEM.subscribe(
            UNICHAIN_CHAIN_ID, unichainHook, ANVIL_SWAP_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        SYSTEM.subscribe(
            BASE_CHAIN_ID, baseNftPool, NFT_FLOOR_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
    }

    function _unsubscribeAll() internal {
        SYSTEM.unsubscribe(
            UNICHAIN_CHAIN_ID, unichainHook, ANVIL_SWAP_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        SYSTEM.unsubscribe(
            BASE_CHAIN_ID, baseNftPool, NFT_FLOOR_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
    }
}
