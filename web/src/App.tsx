import React, { useCallback, useEffect, useMemo, useState } from "react";
import { parseEther, type Address, type Hex } from "viem";
import {
  ArrowDownRight,
  ArrowsClockwise,
  ArrowsLeftRight,
  ArrowSquareOut,
  ArrowUpRight,
  Check,
  Coins,
  Copy,
  Flame,
  Hammer,
  Lightning,
  ShieldCheck,
  ShieldWarning,
  Wallet,
} from "@phosphor-icons/react";
import { motion, AnimatePresence } from "motion/react";
import deployments from "./deployments.json";
import {
  ANVIL_HOOK_ABI,
  ANVIL_NFT_POOL_ABI,
  ANVIL_REACTIVE_ABI,
  ANVIL_ROUTER_ABI,
  ERC20_ABI,
  PAYABLE_DEBT_ABI,
} from "./abis";
import {
  baseClient,
  baseSepolia,
  connectInjectedWallet,
  disconnectWallet,
  ensureWalletChain,
  fmtNum,
  formatWalletError,
  getConnectedWalletSilent,
  getInjectedProvider,
  isUnauthorizedError,
  lasnaClient,
  listWalletOptions,
  reconnectWallet,
  shortAddr,
  subscribeWallets,
  unichainClient,
  unichainSepolia,
  type WalletOption,
} from "./lib/wallet";
import { AnvilForgeCanvas } from "./components/AnvilForgeCanvas";
import { MechanismStage } from "./components/MechanismStage";
import { BrokerNftCard } from "./components/BrokerNftCard";

const UNI = deployments.chains.unichain_sepolia;
const BASE = deployments.chains.base_sepolia;
const LASNA = deployments.chains.reactive_lasna;
const SHAKEDOWN = deployments.shakedown;

interface OwnedNft {
  id: bigint;
  clockedIn: boolean;
  pendingYield: bigint;
}

interface ChainSnapshot {
  loaded: boolean;
  uniBlock: bigint;
  hookFeePips: number;
  hookDefenseMode: boolean;
  hookSwapCount: bigint;
  hookLastPrice: bigint;
  uniDebt: bigint;
  lasnaBlock: bigint;
  lasnaPendingFees: bigint;
  lasnaDivergenceBps: bigint;
  lasnaDefenseMode: boolean;
  lasnaUniEvents: bigint;
  lasnaBaseEvents: bigint;
  lasnaFlywheels: bigint;
  lasnaDefenses: bigint;
  lasnaDebt: bigint;
  baseBlock: bigint;
  baseFloor: bigint;
  baseBuyQuote: bigint;
  baseSellQuote: bigint;
  basePoolNftCount: bigint;
  baseReserve: bigint;
  baseActiveNfts: bigint;
  baseFlywheelCount: bigint;
  baseYieldDistributed: bigint;
  baseFloorBoosted: bigint;
  baseDebt: bigint;
  uniAnvlBal: bigint;
  uniAusdBal: bigint;
  baseAusdBal: bigint;
  ownedNfts: OwnedNft[];
}

interface ActionFeedback {
  kind: "pending" | "success" | "error";
  label: string;
  txHash?: string;
  explorerUrl?: string;
  needsReconnect?: boolean;
}

const INITIAL_SNAP: ChainSnapshot = {
  loaded: false,
  uniBlock: 0n,
  hookFeePips: 3000,
  hookDefenseMode: false,
  hookSwapCount: 0n,
  hookLastPrice: 10n ** 18n,
  uniDebt: 0n,
  lasnaBlock: 0n,
  lasnaPendingFees: 0n,
  lasnaDivergenceBps: 0n,
  lasnaDefenseMode: false,
  lasnaUniEvents: 0n,
  lasnaBaseEvents: 0n,
  lasnaFlywheels: 0n,
  lasnaDefenses: 0n,
  lasnaDebt: 0n,
  baseBlock: 0n,
  baseFloor: 100n * 10n ** 18n,
  baseBuyQuote: 111n * 10n ** 18n,
  baseSellQuote: 90n * 10n ** 18n,
  basePoolNftCount: 10n,
  baseReserve: 1000n * 10n ** 18n,
  baseActiveNfts: 1n,
  baseFlywheelCount: 0n,
  baseYieldDistributed: 0n,
  baseFloorBoosted: 0n,
  baseDebt: 0n,
  uniAnvlBal: 0n,
  uniAusdBal: 0n,
  baseAusdBal: 0n,
  ownedNfts: [],
};

export default function App() {
  const [snap, setSnap] = useState<ChainSnapshot>(INITIAL_SNAP);
  const [refreshing, setRefreshing] = useState(false);

  const [account, setAccount] = useState<Address | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [walletName, setWalletName] = useState<string>("");
  const [walletOptions, setWalletOptions] = useState<WalletOption[]>(() => listWalletOptions());
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);

  const [swapDirection, setSwapDirection] = useState<"ausd_to_anvl" | "anvl_to_ausd">("ausd_to_anvl");
  const [swapAmount, setSwapAmount] = useState<string>("400");
  const [selectedSellNft, setSelectedSellNft] = useState<string>("");

  const activeAddress = account ?? (deployments.deployer as Address);

  const poolKey = useMemo(() => {
    const anvl = UNI.anvlToken as Address;
    const usd = UNI.usdToken as Address;
    const anvlIs0 = BigInt(anvl) < BigInt(usd);
    return {
      currency0: anvlIs0 ? anvl : usd,
      currency1: anvlIs0 ? usd : anvl,
      fee: UNI.feeFlag,
      tickSpacing: UNI.tickSpacing,
      hooks: UNI.anvilHook as Address,
      anvlIs0,
    };
  }, []);

  const fetchAllChains = useCallback(async (userAddr: Address) => {
    setRefreshing(true);
    try {
      const [
        uniBlock,
        hookFee,
        hookDef,
        hookSwaps,
        hookLastPrice,
        uniDebt,
        uniAnvlBal,
        uniAusdBal,
        lasnaBlock,
        lasnaPendingFees,
        lasnaDiv,
        lasnaDef,
        lasnaUniEvents,
        lasnaBaseEvents,
        lasnaFlywheels,
        lasnaDefenses,
        lasnaDebt,
        baseBlock,
        baseFloor,
        baseBuyQuote,
        baseSellQuote,
        basePoolNftCount,
        baseReserve,
        baseActiveNfts,
        baseFlywheelCount,
        baseYieldDistributed,
        baseFloorBoosted,
        baseNextTokenId,
        baseDebt,
        baseAusdBal,
      ] = await Promise.all([
        unichainClient.getBlockNumber(),
        unichainClient.readContract({ address: UNI.anvilHook as Address, abi: ANVIL_HOOK_ABI, functionName: "currentFee" }),
        unichainClient.readContract({ address: UNI.anvilHook as Address, abi: ANVIL_HOOK_ABI, functionName: "defenseMode" }),
        unichainClient.readContract({ address: UNI.anvilHook as Address, abi: ANVIL_HOOK_ABI, functionName: "swapCount" }),
        unichainClient.readContract({ address: UNI.anvilHook as Address, abi: ANVIL_HOOK_ABI, functionName: "lastTokenPriceE18" }),
        unichainClient.readContract({ address: UNI.callbackProxy as Address, abi: PAYABLE_DEBT_ABI, functionName: "debt", args: [UNI.anvilHook as Address] }),
        unichainClient.readContract({ address: UNI.anvlToken as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [userAddr] }),
        unichainClient.readContract({ address: UNI.usdToken as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [userAddr] }),
        lasnaClient.getBlockNumber(),
        lasnaClient.readContract({ address: LASNA.anvilReactive as Address, abi: ANVIL_REACTIVE_ABI, functionName: "pendingFeeLedger" }),
        lasnaClient.readContract({ address: LASNA.anvilReactive as Address, abi: ANVIL_REACTIVE_ABI, functionName: "lastDivergenceBps" }),
        lasnaClient.readContract({ address: LASNA.anvilReactive as Address, abi: ANVIL_REACTIVE_ABI, functionName: "defenseMode" }),
        lasnaClient.readContract({ address: LASNA.anvilReactive as Address, abi: ANVIL_REACTIVE_ABI, functionName: "unichainEventsSeen" }),
        lasnaClient.readContract({ address: LASNA.anvilReactive as Address, abi: ANVIL_REACTIVE_ABI, functionName: "baseEventsSeen" }),
        lasnaClient.readContract({ address: LASNA.anvilReactive as Address, abi: ANVIL_REACTIVE_ABI, functionName: "flywheelCallbacksSent" }),
        lasnaClient.readContract({ address: LASNA.anvilReactive as Address, abi: ANVIL_REACTIVE_ABI, functionName: "defenseCallbacksSent" }),
        lasnaClient.readContract({ address: LASNA.systemContract as Address, abi: PAYABLE_DEBT_ABI, functionName: "debt", args: [LASNA.anvilReactive as Address] }),
        baseClient.getBlockNumber(),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "floorPriceE18" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "quoteBuyPrice" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "quoteSellPayout" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "poolNftCount" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "usdcReserve" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "activeNftCount" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "flywheelCount" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "totalYieldDistributed" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "totalFloorBoosted" }),
        baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "nextTokenId" }),
        baseClient.readContract({ address: BASE.callbackProxy as Address, abi: PAYABLE_DEBT_ABI, functionName: "debt", args: [BASE.anvilNftPool as Address] }),
        baseClient.readContract({ address: BASE.usdToken as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [userAddr] }),
      ]);

      const maxId = Number(baseNextTokenId > 41n ? 41n : baseNextTokenId);
      const tokenIds: bigint[] = [];
      for (let i = 1; i < maxId; i++) tokenIds.push(BigInt(i));

      const owners = await Promise.all(
        tokenIds.map((id) =>
          baseClient
            .readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "ownerOf", args: [id] })
            .catch(() => "0x0000000000000000000000000000000000000000" as Address),
        ),
      );

      const userIds = tokenIds.filter((_, idx) => owners[idx].toLowerCase() === userAddr.toLowerCase());
      const ownedNfts: OwnedNft[] = await Promise.all(
        userIds.map(async (id) => {
          const [isClocked, yieldVal] = await Promise.all([
            baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "clockedIn", args: [id] }),
            baseClient.readContract({ address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "pendingYield", args: [id] }),
          ]);
          return { id, clockedIn: Boolean(isClocked), pendingYield: yieldVal as bigint };
        }),
      );

      setSnap({
        loaded: true,
        uniBlock,
        hookFeePips: Number(hookFee),
        hookDefenseMode: Boolean(hookDef),
        hookSwapCount: hookSwaps,
        hookLastPrice: hookLastPrice > 0n ? hookLastPrice : 10n ** 18n,
        uniDebt,
        lasnaBlock,
        lasnaPendingFees,
        lasnaDivergenceBps: lasnaDiv,
        lasnaDefenseMode: Boolean(lasnaDef),
        lasnaUniEvents,
        lasnaBaseEvents,
        lasnaFlywheels,
        lasnaDefenses,
        lasnaDebt,
        baseBlock,
        baseFloor,
        baseBuyQuote,
        baseSellQuote,
        basePoolNftCount,
        baseReserve,
        baseActiveNfts,
        baseFlywheelCount,
        baseYieldDistributed,
        baseFloorBoosted,
        baseDebt,
        uniAnvlBal,
        uniAusdBal,
        baseAusdBal,
        ownedNfts,
      });

      if (ownedNfts.length > 0) {
        setSelectedSellNft((prev) =>
          ownedNfts.some((n) => n.id.toString() === prev) ? prev : ownedNfts[0].id.toString(),
        );
      } else {
        setSelectedSellNft("");
      }
    } catch {
      // Keep last valid state on transient public RPC hiccup
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchAllChains(activeAddress);
    const id = setInterval(() => void fetchAllChains(activeAddress), 5000);
    return () => clearInterval(id);
  }, [activeAddress, fetchAllChains]);

  useEffect(() => {
    const syncWallets = () => setWalletOptions(listWalletOptions());
    const unsub = subscribeWallets(syncWallets);
    const t = setTimeout(syncWallets, 400);
    return () => {
      unsub();
      clearTimeout(t);
    };
  }, []);

  useEffect(() => {
    void getConnectedWalletSilent().then((res) => {
      if (res) {
        setAccount(res.address);
        setWalletChainId(res.chainId);
        setWalletName(res.walletName);
      }
    });
    const provider = getInjectedProvider();
    if (!provider?.on) return;
    const onAccounts = (accs: unknown) => setAccount((accs as Address[])?.[0] ?? null);
    const onChain = (hex: unknown) => {
      if (typeof hex === "string") setWalletChainId(parseInt(hex, 16));
    };
    provider.on("accountsChanged", onAccounts);
    provider.on("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, [walletName]);

  const handleConnect = async (chosen?: WalletOption) => {
    setWalletMenuOpen(false);
    try {
      const res = await connectInjectedWallet(chosen);
      setAccount(res.address);
      setWalletChainId(res.chainId);
      setWalletName(res.walletName);
      setFeedback({ kind: "success", label: `Connected ${shortAddr(res.address)}` });
    } catch (err: unknown) {
      setFeedback({ kind: "error", label: formatWalletError(err), needsReconnect: isUnauthorizedError(err) });
    }
  };

  const handleWalletButtonClick = () => {
    if (account) {
      setWalletMenuOpen((o) => !o);
      return;
    }
    const opts = listWalletOptions();
    setWalletOptions(opts);
    if (opts.length > 1) {
      setWalletMenuOpen((o) => !o);
    } else {
      void handleConnect(opts[0]);
    }
  };

  const handleReconnect = async () => {
    setWalletMenuOpen(false);
    try {
      setFeedback({ kind: "pending", label: "Re-authorizing wallet…" });
      const res = await reconnectWallet();
      setAccount(res.address);
      setWalletChainId(res.chainId);
      setWalletName(res.walletName);
      setFeedback({ kind: "success", label: `Reconnected ${shortAddr(res.address)}` });
    } catch (err: unknown) {
      setFeedback({ kind: "error", label: formatWalletError(err) });
    }
  };

  const handleDisconnect = async () => {
    setWalletMenuOpen(false);
    await disconnectWallet();
    setAccount(null);
    setWalletChainId(null);
    setFeedback({ kind: "success", label: "Disconnected" });
  };

  const handleSwitchChain = async (target: typeof unichainSepolia | typeof baseSepolia) => {
    try {
      const res = await ensureWalletChain(target);
      setAccount(res.address);
      setWalletChainId(res.chainId);
      setWalletName(res.walletName);
      setFeedback({ kind: "success", label: target.name });
    } catch (err: unknown) {
      setFeedback({ kind: "error", label: formatWalletError(err), needsReconnect: isUnauthorizedError(err) });
    }
  };

  const runWalletTx = async (
    actionKey: string,
    targetChain: typeof unichainSepolia | typeof baseSepolia,
    label: string,
    exec: (wallet: Awaited<ReturnType<typeof ensureWalletChain>>["wallet"], user: Address) => Promise<Hex>,
  ) => {
    setBusyAction(actionKey);
    try {
      setFeedback({ kind: "pending", label });
      const { wallet, address: user, chainId, walletName: wName } = await ensureWalletChain(targetChain);
      setAccount(user);
      setWalletChainId(chainId);
      setWalletName(wName);
      const hash = await exec(wallet, user);
      const explorer = `${targetChain.blockExplorers.default.url}/tx/${hash}`;
      setFeedback({ kind: "pending", label: `${label}…`, txHash: hash, explorerUrl: explorer });

      const client = targetChain.id === unichainSepolia.id ? unichainClient : baseClient;
      await client.waitForTransactionReceipt({ hash });

      setFeedback({ kind: "success", label: `${label} confirmed`, txHash: hash, explorerUrl: explorer });
      await fetchAllChains(user);
      setTimeout(() => void fetchAllChains(user), 3500);
    } catch (err: unknown) {
      setFeedback({ kind: "error", label: formatWalletError(err), needsReconnect: isUnauthorizedError(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const estimateSafeGas = async (
    client: typeof unichainClient | typeof baseClient,
    req: Parameters<typeof unichainClient.estimateContractGas>[0],
    fallbackGas: bigint,
  ): Promise<bigint> => {
    const clamp = (g: bigint) => {
      const buffered = (g * 135n) / 100n;
      if (buffered < 120_000n) return 120_000n;
      if (buffered > 2_500_000n) return 2_500_000n;
      return buffered;
    };
    try {
      const est = await client.estimateContractGas(req);
      return clamp(est);
    } catch {
      // Retry once after brief settle in case approve receipt just landed on public RPC
      await new Promise((r) => setTimeout(r, 1200));
      try {
        const est = await client.estimateContractGas(req);
        return clamp(est);
      } catch {
        return fallbackGas;
      }
    }
  };

  const handleUnichainFaucet = () =>
    runWalletTx("uni_faucet", unichainSepolia, "Mint ANVL + aUSD", async (wallet, user) => {
      setFeedback({ kind: "pending", label: "1/2 Minting ANVL…" });
      const g1 = await estimateSafeGas(
        unichainClient,
        { address: UNI.anvlToken as Address, abi: ERC20_ABI, functionName: "faucet", account: user },
        150_000n,
      );
      const h1 = await wallet.writeContract({
        address: UNI.anvlToken as Address,
        abi: ERC20_ABI,
        functionName: "faucet",
        account: user,
        chain: unichainSepolia,
        gas: g1,
      });
      await unichainClient.waitForTransactionReceipt({ hash: h1 });
      setFeedback({ kind: "pending", label: "2/2 Minting aUSD…" });
      const g2 = await estimateSafeGas(
        unichainClient,
        { address: UNI.usdToken as Address, abi: ERC20_ABI, functionName: "faucet", account: user },
        150_000n,
      );
      return wallet.writeContract({
        address: UNI.usdToken as Address,
        abi: ERC20_ABI,
        functionName: "faucet",
        account: user,
        chain: unichainSepolia,
        gas: g2,
      });
    });

  const handleUnichainSwap = () => {
    const parsed = Number(swapAmount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setFeedback({ kind: "error", label: "Invalid amount" });
      return;
    }
    const amountWei = parseEther(swapAmount);
    const sellingAusd = swapDirection === "ausd_to_anvl";
    const tokenIn = (sellingAusd ? UNI.usdToken : UNI.anvlToken) as Address;
    const tokenSymbol = sellingAusd ? "aUSD" : "ANVL";
    const zeroForOne = sellingAusd ? !poolKey.anvlIs0 : poolKey.anvlIs0;

    void runWalletTx(
      "uni_swap",
      unichainSepolia,
      `Swap ${swapAmount} ${sellingAusd ? "aUSD → ANVL" : "ANVL → aUSD"}`,
      async (wallet, user) => {
        const [bal, allowance] = await Promise.all([
          unichainClient.readContract({
            address: tokenIn,
            abi: ERC20_ABI,
            functionName: "balanceOf",
            args: [user],
          }),
          unichainClient.readContract({
            address: tokenIn,
            abi: ERC20_ABI,
            functionName: "allowance",
            args: [user, UNI.swapRouter as Address],
          }),
        ]);
        if (bal < amountWei) {
          throw new Error(`Insufficient Unichain ${tokenSymbol} — click Faucet first`);
        }
        if (allowance < amountWei) {
          setFeedback({ kind: "pending", label: `Approving ${tokenSymbol}…` });
          const appGas = await estimateSafeGas(
            unichainClient,
            { address: tokenIn, abi: ERC20_ABI, functionName: "approve", args: [UNI.swapRouter as Address, 2n ** 255n], account: user },
            120_000n,
          );
          const appHash = await wallet.writeContract({
            address: tokenIn,
            abi: ERC20_ABI,
            functionName: "approve",
            args: [UNI.swapRouter as Address, 2n ** 255n],
            account: user,
            chain: unichainSepolia,
            gas: appGas,
          });
          await unichainClient.waitForTransactionReceipt({ hash: appHash });
        }
        const swapArgs = [
          {
            currency0: poolKey.currency0,
            currency1: poolKey.currency1,
            fee: poolKey.fee,
            tickSpacing: poolKey.tickSpacing,
            hooks: poolKey.hooks,
          },
          zeroForOne,
          amountWei,
        ] as const;
        const swapGas = await estimateSafeGas(
          unichainClient,
          { address: UNI.swapRouter as Address, abi: ANVIL_ROUTER_ABI, functionName: "swapExactIn", args: swapArgs, account: user },
          650_000n,
        );
        return wallet.writeContract({
          address: UNI.swapRouter as Address,
          abi: ANVIL_ROUTER_ABI,
          functionName: "swapExactIn",
          args: swapArgs,
          account: user,
          chain: unichainSepolia,
          gas: swapGas,
        });
      },
    );
  };

  const handleBaseFaucet = () =>
    runWalletTx("base_faucet", baseSepolia, "Mint Base aUSD", async (wallet, user) => {
      const gas = await estimateSafeGas(
        baseClient,
        { address: BASE.usdToken as Address, abi: ERC20_ABI, functionName: "faucet", account: user },
        150_000n,
      );
      return wallet.writeContract({
        address: BASE.usdToken as Address,
        abi: ERC20_ABI,
        functionName: "faucet",
        account: user,
        chain: baseSepolia,
        gas,
      });
    });

  const handleMintNft = () =>
    runWalletTx("base_mint_nft", baseSepolia, "Mint NFT", async (wallet, user) => {
      const gas = await estimateSafeGas(
        baseClient,
        { address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "mintBrokerNft", account: user },
        280_000n,
      );
      return wallet.writeContract({
        address: BASE.anvilNftPool as Address,
        abi: ANVIL_NFT_POOL_ABI,
        functionName: "mintBrokerNft",
        account: user,
        chain: baseSepolia,
        gas,
      });
    });

  const handleBuyFloorNft = () =>
    runWalletTx("base_buy_nft", baseSepolia, "Buy Floor NFT", async (wallet, user) => {
      const [liveQuote, bal, allowance] = await Promise.all([
        baseClient.readContract({
          address: BASE.anvilNftPool as Address,
          abi: ANVIL_NFT_POOL_ABI,
          functionName: "quoteBuyPrice",
        }),
        baseClient.readContract({
          address: BASE.usdToken as Address,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [user],
        }),
        baseClient.readContract({
          address: BASE.usdToken as Address,
          abi: ERC20_ABI,
          functionName: "allowance",
          args: [user, BASE.anvilNftPool as Address],
        }),
      ]);
      if (liveQuote === 0n) {
        throw new Error("Pool has minimum liquidity — sell an NFT first");
      }
      const maxPrice = (liveQuote * 105n) / 100n;
      if (bal < liveQuote) {
        throw new Error(`Insufficient Base aUSD (need ${fmtNum(liveQuote, 18, 2)} aUSD) — click aUSD faucet first`);
      }
      if (allowance < maxPrice) {
        setFeedback({ kind: "pending", label: "Approving Base aUSD…" });
        const appGas = await estimateSafeGas(
          baseClient,
          { address: BASE.usdToken as Address, abi: ERC20_ABI, functionName: "approve", args: [BASE.anvilNftPool as Address, 2n ** 255n], account: user },
          120_000n,
        );
        const appHash = await wallet.writeContract({
          address: BASE.usdToken as Address,
          abi: ERC20_ABI,
          functionName: "approve",
          args: [BASE.anvilNftPool as Address, 2n ** 255n],
          account: user,
          chain: baseSepolia,
          gas: appGas,
        });
        await baseClient.waitForTransactionReceipt({ hash: appHash });
      }
      const buyGas = await estimateSafeGas(
        baseClient,
        { address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "buyFloorNft", args: [maxPrice], account: user },
        450_000n,
      );
      return wallet.writeContract({
        address: BASE.anvilNftPool as Address,
        abi: ANVIL_NFT_POOL_ABI,
        functionName: "buyFloorNft",
        args: [maxPrice],
        account: user,
        chain: baseSepolia,
        gas: buyGas,
      });
    });

  const handleSellNft = () => {
    if (!account) {
      void handleConnect();
      return;
    }
    if (!selectedSellNft) {
      setFeedback({ kind: "error", label: "No NFT selected" });
      return;
    }
    const tokenId = BigInt(selectedSellNft);
    void runWalletTx("base_sell_nft", baseSepolia, `Sell NFT #${selectedSellNft}`, async (wallet, user) => {
      const gas = await estimateSafeGas(
        baseClient,
        { address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "sellNftToPool", args: [tokenId, 0n], account: user },
        450_000n,
      );
      return wallet.writeContract({
        address: BASE.anvilNftPool as Address,
        abi: ANVIL_NFT_POOL_ABI,
        functionName: "sellNftToPool",
        args: [tokenId, 0n],
        account: user,
        chain: baseSepolia,
        gas,
      });
    });
  };

  const handleToggleClock = (tokenId: bigint) => {
    if (!account) {
      void handleConnect();
      return;
    }
    void runWalletTx(`clock_${tokenId}`, baseSepolia, `Toggle NFT #${tokenId}`, async (wallet, user) => {
      const gas = await estimateSafeGas(
        baseClient,
        { address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "toggleClockIn", args: [tokenId], account: user },
        220_000n,
      );
      return wallet.writeContract({
        address: BASE.anvilNftPool as Address,
        abi: ANVIL_NFT_POOL_ABI,
        functionName: "toggleClockIn",
        args: [tokenId],
        account: user,
        chain: baseSepolia,
        gas,
      });
    });
  };

  const handleClaimYield = (tokenId: bigint) => {
    if (!account) {
      void handleConnect();
      return;
    }
    void runWalletTx(`claim_${tokenId}`, baseSepolia, `Claim NFT #${tokenId}`, async (wallet, user) => {
      const gas = await estimateSafeGas(
        baseClient,
        { address: BASE.anvilNftPool as Address, abi: ANVIL_NFT_POOL_ABI, functionName: "claimYield", args: [tokenId], account: user },
        250_000n,
      );
      return wallet.writeContract({
        address: BASE.anvilNftPool as Address,
        abi: ANVIL_NFT_POOL_ABI,
        functionName: "claimYield",
        args: [tokenId],
        account: user,
        chain: baseSepolia,
        gas,
      });
    });
  };

  const copyToClipboard = (val: string) => {
    void navigator.clipboard.writeText(val);
    setCopiedAddr(val);
    setTimeout(() => setCopiedAddr(null), 1500);
  };

  const estimatedSwapFee = useMemo(() => {
    const amt = Number(swapAmount);
    if (!Number.isFinite(amt) || amt <= 0) return 0;
    return (amt * snap.hookFeePips) / 1_000_000;
  }, [swapAmount, snap.hookFeePips]);

  const tokenPriceStr = fmtNum(snap.hookLastPrice, 18, 4);
  const activeFeePctStr = (snap.hookFeePips / 10_000).toFixed(2);
  const divergencePctStr = (Number(snap.lasnaDivergenceBps) / 100).toFixed(2);
  const nftFloorStr = fmtNum(snap.baseFloor, 18, 2);
  const zeroDebt = snap.uniDebt === 0n && snap.lasnaDebt === 0n && snap.baseDebt === 0n;

  const contractRows = [
    { name: "AnvilReactive", chain: "Lasna · 5318007", addr: LASNA.anvilReactive, url: `${LASNA.explorer}/address/${LASNA.anvilReactive}` },
    { name: "AnvilHook", chain: "Unichain · 1301", addr: UNI.anvilHook, url: `${UNI.explorer}/address/${UNI.anvilHook}` },
    { name: "AnvilSwapRouter", chain: "Unichain · 1301", addr: UNI.swapRouter, url: `${UNI.explorer}/address/${UNI.swapRouter}` },
    { name: "ANVL", chain: "Unichain · 1301", addr: UNI.anvlToken, url: `${UNI.explorer}/address/${UNI.anvlToken}` },
    { name: "aUSD", chain: "Unichain · 1301", addr: UNI.usdToken, url: `${UNI.explorer}/address/${UNI.usdToken}` },
    { name: "AnvilNftPool", chain: "Base · 84532", addr: BASE.anvilNftPool, url: `${BASE.explorer}/address/${BASE.anvilNftPool}` },
    { name: "aUSD", chain: "Base · 84532", addr: BASE.usdToken, url: `${BASE.explorer}/address/${BASE.usdToken}` },
  ];

  const scrollToForge = () => {
    document.getElementById("forge")?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <div className="relative min-h-[100dvh] overflow-x-clip bg-[#050507] text-[#F2F4F8]">
      {/* Ambient architectural forge light field */}
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background: snap.hookDefenseMode
            ? "radial-gradient(60% 45% at 72% 14%, rgba(255,107,43,0.14) 0%, rgba(5,5,7,0) 70%), radial-gradient(45% 40% at 18% 68%, rgba(255,107,43,0.06) 0%, rgba(5,5,7,0) 70%)"
            : "radial-gradient(60% 45% at 72% 14%, rgba(255,107,43,0.10) 0%, rgba(5,5,7,0) 70%), radial-gradient(45% 40% at 18% 68%, rgba(40,209,140,0.06) 0%, rgba(5,5,7,0) 70%)",
        }}
      />

      {/* Floating Detached Island Pill Navigation */}
      <div className="sticky top-4 z-40 mx-auto max-w-[1320px] px-4">
        <header className="flex h-[58px] items-center justify-between gap-3 rounded-full border border-white/10 bg-[#0B0C10]/85 px-3 shadow-[0_18px_50px_-18px_rgba(0,0,0,0.95)] backdrop-blur-2xl sm:px-4">
          <div className="flex items-center gap-4">
            <a href="#" className="flex items-center gap-2.5 pl-1">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#FF6B2B] text-[#050507]">
                <Hammer size={16} weight="bold" />
              </div>
              <span className="font-[Space_Grotesk] text-[17px] font-bold tracking-[-0.03em] text-[#F2F4F8]">
                Anvil
              </span>
            </a>

            <nav className="hidden items-center gap-1 md:flex">
              <a href="#mechanism" className="rounded-full px-3 py-1.5 text-xs font-medium text-[#8E97A8] transition-colors hover:bg-white/5 hover:text-[#F2F4F8]">
                Mechanism
              </a>
              <a href="#forge" className="rounded-full px-3 py-1.5 text-xs font-medium text-[#8E97A8] transition-colors hover:bg-white/5 hover:text-[#F2F4F8]">
                Forge
              </a>
              <a href="#proofs" className="rounded-full px-3 py-1.5 text-xs font-medium text-[#8E97A8] transition-colors hover:bg-white/5 hover:text-[#F2F4F8]">
                Proofs
              </a>
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => handleSwitchChain(unichainSepolia)}
              className={`btn-magnetic hidden h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-[11px] lg:inline-flex ${
                walletChainId === 1301
                  ? "border-[#FF6B2B] bg-[#FF6B2B]/15 text-[#FFF2EB]"
                  : "border-white/10 bg-white/[0.03] text-[#8E97A8] hover:border-white/20 hover:text-[#F2F4F8]"
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#28D18C]" />
              Unichain #{snap.uniBlock > 0n ? snap.uniBlock.toString() : "…"}
            </button>

            <button
              type="button"
              onClick={() => handleSwitchChain(baseSepolia)}
              className={`btn-magnetic hidden h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-[11px] lg:inline-flex ${
                walletChainId === 84532
                  ? "border-[#FF6B2B] bg-[#FF6B2B]/15 text-[#FFF2EB]"
                  : "border-white/10 bg-white/[0.03] text-[#8E97A8] hover:border-white/20 hover:text-[#F2F4F8]"
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#FF6B2B]" />
              Base #{snap.baseBlock > 0n ? snap.baseBlock.toString() : "…"}
            </button>

            <span className="hidden h-8 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 font-mono text-[11px] text-[#8E97A8] xl:inline-flex">
              Lasna #{snap.lasnaBlock > 0n ? snap.lasnaBlock.toString() : "…"}
            </span>

            <button
              type="button"
              onClick={() => void fetchAllChains(activeAddress)}
              disabled={refreshing}
              aria-label="Refresh"
              className="btn-magnetic inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-[#F2F4F8] hover:border-white/25 disabled:opacity-50"
            >
              <ArrowsClockwise size={15} className={refreshing ? "animate-spin" : ""} />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={handleWalletButtonClick}
                className="btn-magnetic group inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-full bg-[#F2F4F8] pl-4 pr-1.5 text-xs font-semibold text-[#050507] hover:bg-white"
              >
                <span>{account ? shortAddr(account) : "Connect Wallet"}</span>
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#050507] text-[#F2F4F8] transition-transform duration-200 group-hover:scale-105">
                  <Wallet size={12} weight="bold" />
                </span>
              </button>

              {walletMenuOpen && (
                <div className="absolute right-0 top-12 z-50 w-60 rounded-2xl border border-white/12 bg-[#0D0F14]/98 p-2 shadow-2xl backdrop-blur-2xl">
                  {account ? (
                    <div className="space-y-1">
                      <div className="px-3 py-2">
                        <div className="font-mono text-[11px] font-semibold text-[#F2F4F8]">{walletName || "Connected"}</div>
                        <div className="font-mono text-[10px] text-[#8E97A8]">{shortAddr(account)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleReconnect()}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium text-[#28D18C] hover:bg-white/6"
                      >
                        <span>Re-authorize Wallet</span>
                        <ArrowsClockwise size={13} />
                      </button>
                      {walletOptions.length > 1 && (
                        <div className="border-t border-white/8 pt-1">
                          {walletOptions.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => void handleConnect(opt)}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-xs text-[#8E97A8] hover:bg-white/6 hover:text-[#F2F4F8]"
                            >
                              {opt.icon && <img src={opt.icon} alt="" className="h-4 w-4 rounded-sm" />}
                              <span className="truncate">{opt.name}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDisconnect()}
                        className="flex w-full items-center justify-between rounded-xl border-t border-white/8 px-3 py-2 text-left text-xs font-medium text-[#E05252] hover:bg-white/6"
                      >
                        <span>Disconnect</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <div className="px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-[#8E97A8]">
                        Select Wallet
                      </div>
                      {walletOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => void handleConnect(opt)}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[#F2F4F8] hover:bg-white/8"
                        >
                          {opt.icon ? (
                            <img src={opt.icon} alt="" className="h-4 w-4 rounded-sm" />
                          ) : (
                            <Wallet size={14} className="text-[#FF6B2B]" />
                          )}
                          <span className="truncate">{opt.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>
      </div>

      {/* Inline Floating Feedback Pill */}
      <AnimatePresence>
        {feedback && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
            className="fixed bottom-5 right-5 z-50 max-w-md"
          >
            <div
              className={`flex items-center gap-3 rounded-full border px-4 py-2.5 text-xs shadow-2xl backdrop-blur-xl ${
                feedback.kind === "error"
                  ? "border-[#E05252]/50 bg-[#1B0D10]/95 text-[#FECACA]"
                  : feedback.kind === "success"
                    ? "border-[#28D18C]/50 bg-[#0B1B14]/95 text-[#A7F3D0]"
                    : "border-[#FF6B2B]/50 bg-[#1C110B]/95 text-[#FFD8C7]"
              }`}
            >
              <span className="font-medium">{feedback.label}</span>
              {feedback.explorerUrl && feedback.txHash && (
                <a
                  href={feedback.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline underline-offset-4 hover:opacity-80"
                >
                  {shortAddr(feedback.txHash)}
                  <ArrowSquareOut size={12} />
                </a>
              )}
              {feedback.needsReconnect && (
                <button
                  type="button"
                  onClick={() => void handleReconnect()}
                  className="rounded-full bg-[#FF6B2B] px-2.5 py-0.5 text-[10px] font-semibold text-[#050507] hover:bg-[#FF834D]"
                >
                  Reconnect
                </button>
              )}
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] hover:bg-white/20"
              >
                Dismiss
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <main className="relative z-10 mx-auto max-w-[1320px] space-y-16 px-4 pb-20 pt-8 sm:space-y-20">
        {/* HERO: Editorial Asymmetric Split + Interactive 3D Forged Monolith */}
        <section className="grid grid-cols-1 items-center gap-8 pt-4 lg:grid-cols-12 lg:gap-6">
          <div className="space-y-7 lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1 font-mono text-[11px] text-[#F2F4F8]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: snap.hookDefenseMode ? "#FF6B2B" : "#28D18C" }}
              />
              {snap.hookDefenseMode ? "DEFENSE · 3.00%" : "NORMAL · 0.30%"}
              <span className="text-white/25">|</span>
              <span className="text-[#28D18C]">{zeroDebt ? "0 Debt" : "Debt"}</span>
            </div>

            <h1 className="font-[Space_Grotesk] text-5xl font-bold leading-[0.98] tracking-[-0.04em] text-[#F2F4F8] sm:text-6xl lg:text-[72px]">
              Two chains.
              <br />
              One anvil.
            </h1>

            {/* Compact high-contrast metrics strip */}
            <div className="grid max-w-md grid-cols-3 gap-4 border-y border-white/10 py-4 font-mono tabular">
              <div>
                <div className="text-[11px] text-[#8E97A8]">Flywheel</div>
                <div className="mt-0.5 text-xl font-bold text-[#28D18C]">1s</div>
              </div>
              <div>
                <div className="text-[11px] text-[#8E97A8]">Defense</div>
                <div className="mt-0.5 text-xl font-bold text-[#FF6B2B]">2s</div>
              </div>
              <div>
                <div className="text-[11px] text-[#8E97A8]">Yield Paid</div>
                <div className="mt-0.5 text-xl font-bold text-[#F2F4F8]">
                  {fmtNum(snap.baseYieldDistributed + snap.baseFloorBoosted, 18, 2)}
                </div>
              </div>
            </div>

            {/* Magnetic Button-in-Button CTA */}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={scrollToForge}
                className="btn-magnetic group inline-flex h-12 items-center gap-3 rounded-full bg-[#FF6B2B] pl-6 pr-2 text-sm font-semibold text-[#050507] hover:bg-[#FF834D]"
              >
                <span>Open Forge</span>
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#050507] text-[#F2F4F8] transition-transform duration-300 group-hover:translate-x-0.5 group-hover:translate-y-0.5">
                  <ArrowDownRight size={15} weight="bold" />
                </span>
              </button>

              <a
                href="#mechanism"
                className="btn-magnetic inline-flex h-12 items-center gap-2 rounded-full border border-white/15 bg-white/[0.03] px-6 text-sm font-medium text-[#F2F4F8] hover:border-white/30 hover:bg-white/[0.06]"
              >
                Watch Mechanics
              </a>
            </div>
          </div>

          <div className="lg:col-span-6">
            <AnvilForgeCanvas
              defenseMode={snap.hookDefenseMode}
              tokenPrice={tokenPriceStr}
              feePct={activeFeePctStr}
              nftFloor={nftFloorStr}
              spreadPct={divergencePctStr}
            />
          </div>
        </section>

        {/* SECTION 2: Interactive Visual Mechanism Theater */}
        <MechanismStage
          liveTokenPrice={tokenPriceStr}
          liveFeePct={activeFeePctStr}
          liveNftFloor={nftFloorStr}
          liveSpreadPct={divergencePctStr}
          liveDefenseMode={snap.hookDefenseMode}
          onJumpToForge={scrollToForge}
        />

        {/* SECTION 3: Machined Double-Bezel Asymmetrical Live Forge */}
        <section id="forge" className="scroll-mt-24 space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <h2 className="font-[Space_Grotesk] text-3xl font-bold tracking-[-0.03em] text-[#F2F4F8]">
              Live Forge
            </h2>
            <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-[#8E97A8] tabular">
              <span>
                ANVL <strong className="text-[#F2F4F8]">${tokenPriceStr}</strong>
              </span>
              <span>·</span>
              <span>
                Floor <strong className="text-[#F2F4F8]">${nftFloorStr}</strong>
              </span>
              <span>·</span>
              <span>
                Spread <strong className={snap.hookDefenseMode ? "text-[#FF6B2B]" : "text-[#28D18C]"}>{divergencePctStr}%</strong>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* LEFT (5 cols): Unichain v4 Swap Turbine */}
            <div className="bezel-outer lg:col-span-5">
              <div className="bezel-inner flex h-full flex-col justify-between p-5 sm:p-6">
                <div className="space-y-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#28D18C]" />
                      <h3 className="font-[Space_Grotesk] text-lg font-semibold tracking-[-0.02em] text-[#F2F4F8]">
                        Unichain v4 Swap
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={handleUnichainFaucet}
                      disabled={busyAction !== null}
                      className="btn-magnetic inline-flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3.5 text-xs font-medium text-[#F2F4F8] hover:border-[#FF6B2B] disabled:opacity-50"
                    >
                      <Coins size={14} className="text-[#FF6B2B]" />
                      {busyAction === "uni_faucet" ? "Minting…" : "Faucet"}
                    </button>
                  </div>

                  {/* Live Balances */}
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-[16px] border border-white/8 bg-[#07080B] px-4 py-3">
                      <div className="text-[#8E97A8]">aUSD</div>
                      <div className="mt-1 font-mono text-base font-semibold text-[#F2F4F8] tabular">
                        {fmtNum(snap.uniAusdBal, 18, 2)}
                      </div>
                    </div>
                    <div className="rounded-[16px] border border-white/8 bg-[#07080B] px-4 py-3">
                      <div className="text-[#8E97A8]">ANVL</div>
                      <div className="mt-1 font-mono text-base font-semibold text-[#F2F4F8] tabular">
                        {fmtNum(snap.uniAnvlBal, 18, 2)}
                      </div>
                    </div>
                  </div>

                  {/* Amount Input + Flip + Presets */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="swap-amount" className="font-mono text-xs font-medium text-[#F2F4F8]">
                        {swapDirection === "ausd_to_anvl" ? "aUSD → ANVL" : "ANVL → aUSD"}
                      </label>
                      <button
                        type="button"
                        onClick={() => setSwapDirection((d) => (d === "ausd_to_anvl" ? "anvl_to_ausd" : "ausd_to_anvl"))}
                        className="btn-magnetic inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3 py-1 text-[11px] font-medium text-[#F2F4F8] hover:border-white/25"
                      >
                        <ArrowsLeftRight size={13} />
                        Flip
                      </button>
                    </div>

                    <input
                      id="swap-amount"
                      type="number"
                      min="1"
                      step="10"
                      value={swapAmount}
                      onChange={(e) => setSwapAmount(e.target.value)}
                      className="h-12 w-full rounded-[14px] border border-white/12 bg-[#07080B] px-4 font-mono text-base font-semibold text-[#F2F4F8] placeholder:text-[#555E6F]"
                      placeholder="400"
                    />

                    <div className="flex flex-wrap gap-2">
                      {["50", "400", "1000"].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setSwapAmount(amt)}
                          className={`btn-magnetic rounded-full border px-3.5 py-1 font-mono text-xs font-medium ${
                            swapAmount === amt
                              ? "border-[#FF6B2B] bg-[#FF6B2B]/18 text-[#FFF2EB]"
                              : "border-white/10 bg-white/[0.03] text-[#8E97A8] hover:text-[#F2F4F8]"
                          }`}
                        >
                          {amt}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Live Fee Strip */}
                  <div className="space-y-2 rounded-[16px] border border-white/8 bg-[#07080B] p-4 font-mono text-xs tabular">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[#8E97A8]">Hook Fee</span>
                      <span className={`font-semibold ${snap.hookDefenseMode ? "text-[#FF6B2B]" : "text-[#28D18C]"}`}>
                        {activeFeePctStr}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[#8E97A8]">Est. Fee</span>
                      <span className="text-[#F2F4F8]">{estimatedSwapFee.toFixed(3)} aUSD</span>
                    </div>
                  </div>
                </div>

                {/* Magnetic Button-in-Button Swap CTA */}
                <button
                  type="button"
                  onClick={handleUnichainSwap}
                  disabled={busyAction !== null}
                  className="btn-magnetic group mt-6 inline-flex h-12 w-full items-center justify-between rounded-full bg-[#FF6B2B] pl-5 pr-2 text-sm font-semibold text-[#050507] hover:bg-[#FF834D] disabled:opacity-50"
                >
                  <span className="inline-flex items-center gap-2">
                    <Lightning size={16} weight="bold" />
                    {busyAction === "uni_swap" ? "Swapping…" : "Swap on Unichain"}
                  </span>
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#050507] text-[#F2F4F8] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5">
                    <ArrowUpRight size={14} weight="bold" />
                  </span>
                </button>
              </div>
            </div>

            {/* RIGHT (7 cols): Base Anvil NFT AMM + 3D Holographic Broker NFT Gallery */}
            <div className="bezel-outer lg:col-span-7">
              <div className="bezel-inner flex h-full flex-col justify-between p-5 sm:p-6">
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#FF6B2B]" />
                      <h3 className="font-[Space_Grotesk] text-lg font-semibold tracking-[-0.02em] text-[#F2F4F8]">
                        Base NFT AMM
                      </h3>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleBaseFaucet}
                        disabled={busyAction !== null}
                        className="btn-magnetic inline-flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3 text-xs font-medium text-[#F2F4F8] hover:border-[#FF6B2B] disabled:opacity-50"
                      >
                        <Coins size={14} className="text-[#FF6B2B]" />
                        {busyAction === "base_faucet" ? "Minting…" : "aUSD"}
                      </button>
                      <button
                        type="button"
                        onClick={handleMintNft}
                        disabled={busyAction !== null}
                        className="btn-magnetic inline-flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3 text-xs font-medium text-[#F2F4F8] hover:border-[#28D18C] disabled:opacity-50"
                      >
                        <Flame size={14} className="text-[#28D18C]" />
                        {busyAction === "base_mint_nft" ? "Minting…" : "Mint NFT"}
                      </button>
                    </div>
                  </div>

                  {/* AMM Buy / Sell Bay */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col justify-between rounded-[18px] border border-white/8 bg-[#07080B] p-4">
                      <div className="flex items-baseline justify-between">
                        <span className="text-xs font-medium text-[#8E97A8]">Buy Floor</span>
                        <span className="font-mono text-lg font-bold text-[#28D18C] tabular">
                          {fmtNum(snap.baseBuyQuote, 18, 2)} aUSD
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={handleBuyFloorNft}
                        disabled={busyAction !== null}
                        className="btn-magnetic mt-4 inline-flex h-10 w-full items-center justify-center rounded-full border border-[#28D18C]/45 bg-[#28D18C]/15 text-xs font-semibold text-[#A7F3D0] hover:bg-[#28D18C]/25 disabled:opacity-50"
                      >
                        {busyAction === "base_buy_nft" ? "Buying…" : "Buy Floor NFT"}
                      </button>
                    </div>

                    <div className="flex flex-col justify-between rounded-[18px] border border-white/8 bg-[#07080B] p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-[#8E97A8]">Sell NFT</span>
                          {snap.ownedNfts.length > 0 && (
                            <select
                              aria-label="Select NFT"
                              value={selectedSellNft}
                              onChange={(e) => setSelectedSellNft(e.target.value)}
                              className="rounded-full border border-white/15 bg-[#12141A] px-2.5 py-0.5 font-mono text-[11px] text-[#F2F4F8]"
                            >
                              {snap.ownedNfts.map((n) => (
                                <option key={n.id.toString()} value={n.id.toString()}>
                                  #{n.id.toString()}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                        <span className="font-mono text-lg font-bold text-[#FF6B2B] tabular">
                          {fmtNum(snap.baseSellQuote, 18, 2)} aUSD
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={handleSellNft}
                        disabled={busyAction !== null || snap.ownedNfts.length === 0}
                        className="btn-magnetic mt-4 inline-flex h-10 w-full items-center justify-center rounded-full border border-[#FF6B2B]/50 bg-[#FF6B2B]/15 text-xs font-semibold text-[#FFD8C7] hover:bg-[#FF6B2B]/25 disabled:opacity-45"
                      >
                        {busyAction === "base_sell_nft" ? "Selling…" : "Sell NFT"}
                      </button>
                    </div>
                  </div>

                  {/* Holographic Broker NFT Gallery */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between font-mono text-xs">
                      <span className="text-[#8E97A8]">Broker Vault ({snap.ownedNfts.length})</span>
                      <span className="text-[#F2F4F8] tabular">{fmtNum(snap.baseAusdBal, 18, 2)} aUSD</span>
                    </div>

                    {snap.ownedNfts.length === 0 ? (
                      <div className="rounded-[18px] border border-dashed border-white/12 bg-[#07080B] px-4 py-8 text-center text-xs text-[#8E97A8]">
                        No Broker NFTs
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {snap.ownedNfts.slice(0, 6).map((nft) => (
                          <BrokerNftCard
                            key={nft.id.toString()}
                            id={nft.id}
                            clockedIn={nft.clockedIn}
                            pendingYieldFormatted={fmtNum(nft.pendingYield, 18, 4)}
                            hasYield={nft.pendingYield > 0n}
                            busy={busyAction !== null}
                            onToggleClock={() => handleToggleClock(nft.id)}
                            onClaim={() => handleClaimYield(nft.id)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 4: Verified Shakedown Proofs + Verified Contracts */}
        <section id="proofs" className="scroll-mt-24 space-y-6">
          <div className="bezel-outer">
            <div className="bezel-inner p-5 sm:p-7">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="font-[Space_Grotesk] text-xl font-bold tracking-[-0.02em] text-[#F2F4F8]">
                  Shakedown Proofs
                </h2>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#28D18C]/40 bg-[#28D18C]/10 px-3 py-0.5 font-mono text-[11px] font-semibold text-[#28D18C]">
                  <ShieldCheck size={14} />
                  4 / 4
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[660px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[11px] font-medium text-[#8E97A8]">
                      <th className="py-2.5 pr-4">Loop</th>
                      <th className="py-2.5 pr-4">Origin</th>
                      <th className="py-2.5 pr-4">Lasna</th>
                      <th className="py-2.5 pr-4">Callback</th>
                      <th className="py-2.5 text-right">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8 font-mono tabular">
                    <tr>
                      <td className="py-3 pr-4 font-sans font-medium text-[#F2F4F8]">Negative Proof</td>
                      <td className="py-3 pr-4">
                        <a href={`${UNI.explorer}/tx/${SHAKEDOWN.negative_proof.origin_unichain.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#FF6B2B] hover:underline">
                          {shortAddr(SHAKEDOWN.negative_proof.origin_unichain.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4">
                        <a href={`${LASNA.explorer}/tx/${SHAKEDOWN.negative_proof.reaction_lasna.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#F2F4F8] hover:underline">
                          {shortAddr(SHAKEDOWN.negative_proof.reaction_lasna.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4 text-[#8E97A8]">—</td>
                      <td className="py-3 text-right text-[#28D18C]">0 callbacks</td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 font-sans font-medium text-[#F2F4F8]">Flywheel</td>
                      <td className="py-3 pr-4">
                        <a href={`${UNI.explorer}/tx/${SHAKEDOWN.loop_1_flywheel.origin_unichain.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#FF6B2B] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_1_flywheel.origin_unichain.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4">
                        <a href={`${LASNA.explorer}/tx/${SHAKEDOWN.loop_1_flywheel.reaction_lasna.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#F2F4F8] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_1_flywheel.reaction_lasna.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4">
                        <a href={`${BASE.explorer}/tx/${SHAKEDOWN.loop_1_flywheel.callback_base.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#28D18C] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_1_flywheel.callback_base.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 text-right text-[#28D18C]">
                        +{SHAKEDOWN.loop_1_flywheel.nft11_yield_ausd} aUSD · {SHAKEDOWN.loop_1_flywheel.latency_sec}s
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 font-sans font-medium text-[#F2F4F8]">Defense Trip</td>
                      <td className="py-3 pr-4">
                        <a href={`${BASE.explorer}/tx/${SHAKEDOWN.loop_2_defense_trip.origin_base.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#FF6B2B] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_2_defense_trip.origin_base.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4">
                        <a href={`${LASNA.explorer}/tx/${SHAKEDOWN.loop_2_defense_trip.reaction_lasna.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#F2F4F8] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_2_defense_trip.reaction_lasna.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4">
                        <a href={`${UNI.explorer}/tx/${SHAKEDOWN.loop_2_defense_trip.callback_unichain.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#FF6B2B] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_2_defense_trip.callback_unichain.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 text-right text-[#FF6B2B]">
                        0.30% → 3.00% · {SHAKEDOWN.loop_2_defense_trip.latency_sec}s
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 font-sans font-medium text-[#F2F4F8]">Auto-Reset</td>
                      <td className="py-3 pr-4">
                        <a href={`${BASE.explorer}/tx/${SHAKEDOWN.loop_3_defense_reset.origin_base.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#28D18C] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_3_defense_reset.origin_base.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4">
                        <a href={`${LASNA.explorer}/tx/${SHAKEDOWN.loop_3_defense_reset.reaction_lasna.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#F2F4F8] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_3_defense_reset.reaction_lasna.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 pr-4">
                        <a href={`${UNI.explorer}/tx/${SHAKEDOWN.loop_3_defense_reset.callback_unichain.tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#28D18C] hover:underline">
                          {shortAddr(SHAKEDOWN.loop_3_defense_reset.callback_unichain.tx)}<ArrowSquareOut size={12} />
                        </a>
                      </td>
                      <td className="py-3 text-right text-[#28D18C]">
                        3.00% → 0.30% · {SHAKEDOWN.loop_3_defense_reset.latency_sec}s
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Verified Contract Chips */}
              <div className="mt-6 border-t border-white/10 pt-5">
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-[Space_Grotesk] text-sm font-semibold text-[#F2F4F8]">
                    Verified Contracts
                  </span>
                  <span className="font-mono text-[11px] text-[#28D18C]">7 / 7 Etherscan &amp; Sourcify</span>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  {contractRows.map((row) => (
                    <div
                      key={`${row.name}-${row.chain}-${row.addr}`}
                      className="flex items-center justify-between gap-2 rounded-[14px] border border-white/8 bg-[#07080B] px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[#F2F4F8]">{row.name}</div>
                        <div className="font-mono text-[10px] text-[#8E97A8]">{row.chain}</div>
                      </div>
                      <div className="flex items-center gap-1 font-mono text-[11px]">
                        <a href={row.url} target="_blank" rel="noreferrer" className="text-[#FF6B2B] hover:underline">
                          {shortAddr(row.addr)}
                        </a>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(row.addr)}
                          aria-label={`Copy ${row.name}`}
                          className="rounded-full p-1 text-[#8E97A8] hover:bg-white/10 hover:text-[#F2F4F8]"
                        >
                          {copiedAddr === row.addr ? <Check size={12} className="text-[#28D18C]" /> : <Copy size={12} />}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
