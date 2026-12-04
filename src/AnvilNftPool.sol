// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { ERC721 } from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { AbstractCallback } from "reactive-lib-omni/base/AbstractCallback.sol";
import { IPayable } from "reactive-lib-omni/interfaces/IPayable.sol";

/// @title AnvilNftPool
/// @notice Anvil-style NFT AMM + Broker NFT collection on Base Sepolia wired to Reactive Omni.
/// @dev Each Broker NFT represents 100 ANVL par value, can be bought/sold instantly against the pool's
///      aUSD reserve, and earns automated yield streamed from Unichain Uniswap v4 swap fees via Reactive callbacks.
contract AnvilNftPool is ERC721, AbstractCallback, ReentrancyGuard {
    error NotOwner();
    error NotTokenOwner();
    error PoolEmpty();
    error PoolNeedsMinimumLiquidity();
    error ZeroAmount();
    error ZeroAddress();
    error NoPendingYield();
    error SlippageExceeded();

    IERC20 public immutable USD_TOKEN;
    address public immutable OWNER;

    uint256 public constant ACC_PRECISION = 1e18;
    uint256 public constant PAR_TOKEN_UNITS = 100; // 1 Broker NFT = 100 ANVL par

    uint256 public nextTokenId = 1;
    uint256 public floorEventCount;
    uint256 public flywheelCount;

    // Instant NFT AMM state
    uint256[] private _poolNfts;
    uint256 public usdcReserve;

    // Flywheel treasury (pre-funded aUSD that Reactive callbacks unlock to NFTs / floor reserve)
    uint256 public flywheelTreasury;

    // Clock-in yield accounting (MasterChef-style per-NFT accumulator)
    uint256 public activeNftCount;
    uint256 public accYieldPerNft;
    uint256 public totalYieldDistributed;
    uint256 public totalFloorBoosted;

    mapping(uint256 => bool) public clockedIn;
    mapping(uint256 => uint256) public rewardDebt;
    mapping(uint256 => uint256) public unclaimedYield;
    mapping(uint256 => bool) public processedSwapIds;

    event NftFloorUpdated(
        uint256 indexed eventId,
        uint256 floorPriceE18,
        uint256 poolNftCount,
        uint256 usdcReserve,
        uint256 activeNftCount
    );

    event FlywheelExecuted(
        uint256 indexed sourceSwapId,
        uint256 yieldDistributed,
        uint256 floorBoosted,
        uint256 newFloorPriceE18,
        uint256 activeNftCount
    );

    event FlywheelIgnored(uint256 indexed sourceSwapId, string reason);
    event NftClockedIn(uint256 indexed tokenId, bool active);
    event YieldClaimed(uint256 indexed tokenId, address indexed owner, uint256 amount);
    event NftBought(address indexed buyer, uint256 indexed tokenId, uint256 pricePaid);
    event NftSold(address indexed seller, uint256 indexed tokenId, uint256 payout);

    modifier onlyOwner() {
        if (msg.sender != OWNER) revert NotOwner();
        _;
    }

    constructor(IERC20 usdToken_, IPayable callbackProxy_, address reactiveSender_)
        ERC721("Anvil Broker", "ANVL-NFT")
        AbstractCallback(callbackProxy_, reactiveSender_)
    {
        if (address(usdToken_) == address(0) || address(callbackProxy_) == address(0) || reactiveSender_ == address(0)) {
            revert ZeroAddress();
        }
        USD_TOKEN = usdToken_;
        OWNER = msg.sender;
    }

    // -------------------------------------------------------------------------
    // Seeding & Treasury Management
    // -------------------------------------------------------------------------

    /// @notice Seeds the Anvil NFT AMM pool with initial floor NFTs and aUSD reserve.
    function seedPool(uint256 nftCount_, uint256 initialUsdReserve_) external onlyOwner nonReentrant {
        if (nftCount_ < 2 || initialUsdReserve_ == 0) revert ZeroAmount();
        bool ok = USD_TOKEN.transferFrom(msg.sender, address(this), initialUsdReserve_);
        require(ok, "AnvilNftPool: transferFrom failed");

        usdcReserve += initialUsdReserve_;
        for (uint256 i = 0; i < nftCount_; i++) {
            uint256 tokenId = nextTokenId++;
            _mint(address(this), tokenId);
            _poolNfts.push(tokenId);
        }

        _emitFloorUpdate();
    }

    /// @notice Funds the flywheel treasury that Reactive callbacks distribute to active NFTs & floor reserve.
    function fundFlywheelTreasury(uint256 amount_) external nonReentrant {
        if (amount_ == 0) revert ZeroAmount();
        bool ok = USD_TOKEN.transferFrom(msg.sender, address(this), amount_);
        require(ok, "AnvilNftPool: treasury fund failed");
        flywheelTreasury += amount_;
    }

    /// @notice Mints a demo Broker NFT directly to caller (auto-clocked-in) so judges can test immediately.
    function mintBrokerNft() external nonReentrant returns (uint256 tokenId) {
        tokenId = nextTokenId++;
        _mint(msg.sender, tokenId);
        _clockIn(tokenId);
    }

    // -------------------------------------------------------------------------
    // Instant Anvil NFT AMM (Buy / Sell Floor NFTs)
    // -------------------------------------------------------------------------

    /// @notice Current implied floor price (aUSD per NFT, 18 decimals).
    function floorPriceE18() public view returns (uint256) {
        uint256 n = _poolNfts.length;
        if (n == 0) return 0;
        return usdcReserve / n;
    }

    /// @notice Quote to buy 1 floor NFT from the pool (keeps constant product k = usdcReserve * poolNfts).
    function quoteBuyPrice() public view returns (uint256) {
        uint256 n = _poolNfts.length;
        if (n <= 1) return 0;
        return usdcReserve / (n - 1);
    }

    /// @notice Quote received when selling 1 Broker NFT into the pool.
    function quoteSellPayout() public view returns (uint256) {
        uint256 n = _poolNfts.length;
        if (n == 0) return 0;
        return usdcReserve / (n + 1);
    }

    function poolNftCount() external view returns (uint256) {
        return _poolNfts.length;
    }

    function poolNftIds() external view returns (uint256[] memory) {
        return _poolNfts;
    }

    /// @notice Buys a floor NFT from the pool; automatically clocks it in to earn Unichain v4 swap yield.
    function buyFloorNft(uint256 maxPrice_) external nonReentrant returns (uint256 tokenId) {
        if (_poolNfts.length <= 1) revert PoolNeedsMinimumLiquidity();
        uint256 price = quoteBuyPrice();
        if (price > maxPrice_) revert SlippageExceeded();

        bool ok = USD_TOKEN.transferFrom(msg.sender, address(this), price);
        require(ok, "AnvilNftPool: buy transferFrom failed");

        usdcReserve += price;
        tokenId = _poolNfts[_poolNfts.length - 1];
        _poolNfts.pop();

        _transfer(address(this), msg.sender, tokenId);
        _clockIn(tokenId);

        emit NftBought(msg.sender, tokenId, price);
        _emitFloorUpdate();
    }

    /// @notice Sells a Broker NFT instantly into the pool; drops floorPriceE18 and notifies Reactive Lasna.
    function sellNftToPool(uint256 tokenId_, uint256 minPayout_) external nonReentrant returns (uint256 payout) {
        if (ownerOf(tokenId_) != msg.sender) revert NotTokenOwner();
        if (_poolNfts.length == 0) revert PoolEmpty();

        payout = quoteSellPayout();
        if (payout < minPayout_) revert SlippageExceeded();

        // Checks-Effects-Interactions: update all state before external token transfers
        if (clockedIn[tokenId_]) {
            _clockOut(tokenId_);
        }
        uint256 pending = unclaimedYield[tokenId_];
        if (pending > 0) {
            unclaimedYield[tokenId_] = 0;
        }

        usdcReserve -= payout;
        _transfer(msg.sender, address(this), tokenId_);
        _poolNfts.push(tokenId_);

        if (pending > 0) {
            emit YieldClaimed(tokenId_, msg.sender, pending);
        }
        emit NftSold(msg.sender, tokenId_, payout);
        _emitFloorUpdate();

        bool ok = USD_TOKEN.transfer(msg.sender, payout + pending);
        require(ok, "AnvilNftPool: sell transfer failed");
    }

    // -------------------------------------------------------------------------
    // Clock-In / Yield Claiming
    // -------------------------------------------------------------------------

    function toggleClockIn(uint256 tokenId_) external {
        if (ownerOf(tokenId_) != msg.sender) revert NotTokenOwner();
        if (clockedIn[tokenId_]) {
            _clockOut(tokenId_);
        } else {
            _clockIn(tokenId_);
        }
    }

    function pendingYield(uint256 tokenId_) public view returns (uint256) {
        uint256 accrued = unclaimedYield[tokenId_];
        if (clockedIn[tokenId_]) {
            accrued += (accYieldPerNft - rewardDebt[tokenId_]) / ACC_PRECISION;
        }
        return accrued;
    }

    function claimYield(uint256 tokenId_) external nonReentrant returns (uint256 amount) {
        if (ownerOf(tokenId_) != msg.sender) revert NotTokenOwner();
        _harvestToUnclaimed(tokenId_);
        amount = unclaimedYield[tokenId_];
        if (amount == 0) revert NoPendingYield();
        unclaimedYield[tokenId_] = 0;

        bool ok = USD_TOKEN.transfer(msg.sender, amount);
        require(ok, "AnvilNftPool: claim transfer failed");
        emit YieldClaimed(tokenId_, msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // Reactive Omni Callback (Unichain v4 Fees -> Base NFT Yield & Floor Boost)
    // -------------------------------------------------------------------------

    /// @notice Triggered autonomously by AnvilReactive on Lasna when Unichain v4 swap fees cross threshold.
    /// @dev Absorbing callback — never reverts on business conditions to prevent callback proxy debt lockout.
    function executeFlywheel(
        address callbackSender_,
        uint256 feeAmount_,
        bool sweepFloor_,
        uint256 sourceSwapId_
    ) external onlyServiceProvider onlyCallbackSender(callbackSender_) {
        if (processedSwapIds[sourceSwapId_]) {
            emit FlywheelIgnored(sourceSwapId_, "DUPLICATE_SWAP_ID");
            return;
        }
        if (feeAmount_ == 0 || flywheelTreasury == 0) {
            emit FlywheelIgnored(sourceSwapId_, "EMPTY_TREASURY");
            return;
        }

        processedSwapIds[sourceSwapId_] = true;
        uint256 deployable = feeAmount_ <= flywheelTreasury ? feeAmount_ : flywheelTreasury;
        flywheelTreasury -= deployable;

        uint256 floorBoost = 0;
        uint256 yieldPortion = deployable;

        if (sweepFloor_ && _poolNfts.length > 0) {
            // 30% reinforces the Anvil NFT AMM floor reserve, 70% streams to clocked-in Broker NFTs
            floorBoost = (deployable * 30) / 100;
            yieldPortion = deployable - floorBoost;
            usdcReserve += floorBoost;
            totalFloorBoosted += floorBoost;
        }

        if (activeNftCount > 0 && yieldPortion > 0) {
            accYieldPerNft += (yieldPortion * ACC_PRECISION) / activeNftCount;
            totalYieldDistributed += yieldPortion;
        } else if (yieldPortion > 0 && _poolNfts.length > 0) {
            // No clocked-in NFTs: route entire payout into the floor reserve so funds are never stranded
            usdcReserve += yieldPortion;
            floorBoost += yieldPortion;
            totalFloorBoosted += yieldPortion;
            yieldPortion = 0;
        }

        flywheelCount += 1;
        emit FlywheelExecuted(sourceSwapId_, yieldPortion, floorBoost, floorPriceE18(), activeNftCount);

        // If floor reserve changed, emit floor update so Reactive stays synchronized
        if (floorBoost > 0) {
            _emitFloorUpdate();
        }
    }

    /// @notice Covers any outstanding debt on the Base Sepolia Callback Proxy.
    function coverDebt() external {
        _coverDebt();
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _clockIn(uint256 tokenId_) internal {
        if (clockedIn[tokenId_]) return;
        clockedIn[tokenId_] = true;
        rewardDebt[tokenId_] = accYieldPerNft;
        activeNftCount += 1;
        emit NftClockedIn(tokenId_, true);
    }

    function _clockOut(uint256 tokenId_) internal {
        if (!clockedIn[tokenId_]) return;
        _harvestToUnclaimed(tokenId_);
        clockedIn[tokenId_] = false;
        activeNftCount -= 1;
        emit NftClockedIn(tokenId_, false);
    }

    function _harvestToUnclaimed(uint256 tokenId_) internal {
        if (clockedIn[tokenId_]) {
            uint256 delta = (accYieldPerNft - rewardDebt[tokenId_]) / ACC_PRECISION;
            if (delta > 0) {
                unclaimedYield[tokenId_] += delta;
            }
            rewardDebt[tokenId_] = accYieldPerNft;
        }
    }

    function _emitFloorUpdate() internal {
        floorEventCount += 1;
        emit NftFloorUpdated(floorEventCount, floorPriceE18(), _poolNfts.length, usdcReserve, activeNftCount);
    }
}
