import { createPublicClient, createWalletClient, custom, defineChain, http, type Address, type PublicClient, type WalletClient } from "viem";

export const unichainSepolia = defineChain({
  id: 1301,
  name: "Unichain Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://unichain-sepolia-rpc.publicnode.com"] } },
  blockExplorers: { default: { name: "Uniscan", url: "https://sepolia.uniscan.xyz" } },
  testnet: true,
});

export const baseSepolia = defineChain({
  id: 84532,
  name: "Base Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://base-sepolia-rpc.publicnode.com"] } },
  blockExplorers: { default: { name: "Basescan", url: "https://sepolia.basescan.org" } },
  testnet: true,
});

export const reactiveLasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: ["https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "ReactScan", url: "https://lasna.reactscan.net" } },
  testnet: true,
});

export const unichainClient: PublicClient = createPublicClient({
  chain: unichainSepolia,
  transport: http("https://unichain-sepolia-rpc.publicnode.com"),
});

export const baseClient: PublicClient = createPublicClient({
  chain: baseSepolia,
  transport: http("https://base-sepolia-rpc.publicnode.com"),
});

export const lasnaClient: PublicClient = createPublicClient({
  chain: reactiveLasna,
  transport: http("https://lasna-rpc.rnk.dev/"),
});

export interface Eip1193Provider {
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  isPhantom?: boolean;
  providers?: Eip1193Provider[];
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

export interface WalletOption {
  id: string;
  name: string;
  rdns: string;
  icon?: string;
  provider: Eip1193Provider;
}

interface Eip6963ProviderDetail {
  info: { uuid: string; name: string; icon?: string; rdns: string };
  provider: Eip1193Provider;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

const STORAGE_WALLET_KEY = "anvil_selected_wallet_rdns";
const discoveredWallets: WalletOption[] = [];
const walletListeners = new Set<() => void>();
let activeWallet: WalletOption | null = null;

function notifyWalletListeners() {
  walletListeners.forEach((fn) => fn());
}

function registerWallet(opt: WalletOption) {
  if (discoveredWallets.some((w) => w.id === opt.id || (opt.rdns && w.rdns === opt.rdns))) return;
  discoveredWallets.push(opt);
  // Restore user's previously chosen wallet automatically if announced
  try {
    const savedRdns = window.localStorage.getItem(STORAGE_WALLET_KEY);
    if (savedRdns && (opt.rdns === savedRdns || opt.id === savedRdns)) {
      activeWallet = opt;
    }
  } catch {
    // Ignore storage access errors
  }
  notifyWalletListeners();
}

if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (event: Event) => {
    const detail = (event as CustomEvent<Eip6963ProviderDetail>).detail;
    if (!detail?.provider) return;
    registerWallet({
      id: detail.info.uuid,
      name: detail.info.name,
      rdns: detail.info.rdns,
      icon: detail.info.icon,
      provider: detail.provider,
    });
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

export function subscribeWallets(listener: () => void): () => void {
  walletListeners.add(listener);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("eip6963:requestProvider"));
  }
  return () => walletListeners.delete(listener);
}

export function listWalletOptions(): WalletOption[] {
  if (discoveredWallets.length > 0) {
    // Put MetaMask and Rabby first (best support for custom EVM testnets like Unichain Sepolia)
    return [...discoveredWallets].sort((a, b) => {
      const score = (w: WalletOption) => {
        if (/rabby/i.test(w.name) || /rabby/i.test(w.rdns)) return 0;
        if (/metamask/i.test(w.name) || /metamask/i.test(w.rdns)) return 1;
        if (/coinbase|rainbow|okx/i.test(w.name)) return 2;
        if (/phantom/i.test(w.name)) return 5;
        return 3;
      };
      return score(a) - score(b);
    });
  }

  if (typeof window === "undefined" || !window.ethereum) return [];
  const eth = window.ethereum;

  if (Array.isArray(eth.providers) && eth.providers.length > 0) {
    return eth.providers.map((p, idx) => ({
      id: `legacy-${idx}`,
      name: p.isRabby ? "Rabby Wallet" : p.isMetaMask && !p.isCoinbaseWallet ? "MetaMask" : p.isCoinbaseWallet ? "Coinbase Wallet" : p.isPhantom ? "Phantom" : `Browser Wallet ${idx + 1}`,
      rdns: p.isRabby ? "io.rabby" : p.isMetaMask ? "io.metamask" : `legacy-${idx}`,
      provider: p,
    }));
  }

  return [
    {
      id: "injected-default",
      name: eth.isRabby ? "Rabby Wallet" : eth.isMetaMask ? "MetaMask" : eth.isCoinbaseWallet ? "Coinbase Wallet" : eth.isPhantom ? "Phantom" : "Browser Wallet",
      rdns: eth.isRabby ? "io.rabby" : eth.isMetaMask ? "io.metamask" : "injected-default",
      provider: eth,
    },
  ];
}

export function getActiveWalletOption(): WalletOption | null {
  if (activeWallet) return activeWallet;
  const options = listWalletOptions();
  if (options.length === 0) return null;

  try {
    const savedRdns = window.localStorage.getItem(STORAGE_WALLET_KEY);
    if (savedRdns) {
      const match = options.find((w) => w.rdns === savedRdns || w.id === savedRdns);
      if (match) {
        activeWallet = match;
        return activeWallet;
      }
    }
  } catch {
    // Ignore storage errors
  }

  activeWallet = options[0];
  return activeWallet;
}

export function selectWalletOption(opt: WalletOption): void {
  activeWallet = opt;
  try {
    window.localStorage.setItem(STORAGE_WALLET_KEY, opt.rdns || opt.id);
  } catch {
    // Ignore storage errors
  }
  notifyWalletListeners();
}

export function getInjectedProvider(): Eip1193Provider | null {
  return getActiveWalletOption()?.provider ?? null;
}

function getRpcErrorCode(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as {
    code?: number;
    cause?: { code?: number; data?: { originalError?: { code?: number } } };
    data?: { originalError?: { code?: number } };
  };
  return e.code ?? e.cause?.code ?? e.data?.originalError?.code ?? e.cause?.data?.originalError?.code;
}

function isUnknownChainError(err: unknown): boolean {
  const code = getRpcErrorCode(err);
  if (code === 4902) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /unrecognized chain|unknown chain|not been added|wallet_addEthereumChain/i.test(msg);
}

export function isUnauthorizedError(err: unknown): boolean {
  const code = getRpcErrorCode(err);
  if (code === 4100) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /not been authorized|unauthorized/i.test(msg);
}

export function formatWalletError(err: unknown): string {
  const code = getRpcErrorCode(err);
  if (code === 4001) return "Rejected in wallet";
  if (code === -32002) return "Check wallet — request already pending";
  if (isUnauthorizedError(err)) {
    const wName = getActiveWalletOption()?.name ?? "Wallet";
    return `${wName} did not authorize this chain/account — click Reconnect`;
  }
  if (err && typeof err === "object" && "shortMessage" in err && typeof (err as { shortMessage?: unknown }).shortMessage === "string") {
    return (err as { shortMessage: string }).shortMessage;
  }
  if (err instanceof Error) return err.message.split("\n")[0];
  return "Transaction failed";
}

export async function getConnectedWalletSilent(): Promise<{ address: Address; chainId: number; walletName: string } | null> {
  const opt = getActiveWalletOption();
  if (!opt) return null;
  try {
    const accounts = (await opt.provider.request({ method: "eth_accounts" })) as Address[];
    if (!accounts || accounts.length === 0) return null;
    const chainHex = (await opt.provider.request({ method: "eth_chainId" })) as string;
    return { address: accounts[0], chainId: parseInt(chainHex, 16), walletName: opt.name };
  } catch {
    return null;
  }
}

export async function connectInjectedWallet(chosen?: WalletOption): Promise<{ address: Address; chainId: number; walletName: string }> {
  if (chosen) {
    selectWalletOption(chosen);
  }
  const opt = chosen ?? getActiveWalletOption();
  if (!opt) {
    throw new Error("No browser wallet detected. Install MetaMask or Rabby.");
  }
  const accounts = (await opt.provider.request({ method: "eth_requestAccounts" })) as Address[];
  if (!accounts || accounts.length === 0) {
    throw new Error("Wallet connection was rejected.");
  }
  const chainHex = (await opt.provider.request({ method: "eth_chainId" })) as string;
  return { address: accounts[0], chainId: parseInt(chainHex, 16), walletName: opt.name };
}

/**
 * Forces a clean permission refresh (handles MetaMask v13 Issue #47773 where adding a custom chain
 * via wallet_addEthereumChain leaves eth_accounts unauthorized on the newly added network scope).
 */
export async function forceReauthorizeWallet(provider: Eip1193Provider): Promise<Address> {
  // 1. Revoke stale MetaMask permission scope (EIP-2255 / MIP-2) so eth_requestAccounts actually prompts fresh scope
  try {
    await provider.request({
      method: "wallet_revokePermissions",
      params: [{ eth_accounts: {} }],
    });
  } catch {
    // Non-MetaMask wallets may not implement wallet_revokePermissions
  }

  // 2. Request fresh eth_accounts permission on the currently active chain
  try {
    await provider.request({
      method: "wallet_requestPermissions",
      params: [{ eth_accounts: {} }],
    });
  } catch (err: unknown) {
    if (getRpcErrorCode(err) === 4001) throw err;
    // Fallback to eth_requestAccounts below
  }

  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
  if (!accounts || accounts.length === 0) {
    throw new Error("Authorize your wallet account to continue.");
  }
  return accounts[0];
}

export async function reconnectWallet(): Promise<{ address: Address; chainId: number; walletName: string }> {
  const opt = getActiveWalletOption();
  if (!opt) throw new Error("No browser wallet detected.");
  const address = await forceReauthorizeWallet(opt.provider);
  const chainHex = (await opt.provider.request({ method: "eth_chainId" })) as string;
  return { address, chainId: parseInt(chainHex, 16), walletName: opt.name };
}

export async function disconnectWallet(): Promise<void> {
  const opt = getActiveWalletOption();
  if (!opt) return;
  try {
    await opt.provider.request({
      method: "wallet_revokePermissions",
      params: [{ eth_accounts: {} }],
    });
  } catch {
    // Ignore if wallet does not support revoke
  }
}

async function ensureAuthorizedAccount(provider: Eip1193Provider): Promise<Address> {
  try {
    const existing = (await provider.request({ method: "eth_accounts" })) as Address[];
    if (existing && existing.length > 0) return existing[0];
  } catch {
    // Fall through to explicit authorization
  }
  const requested = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
  if (!requested || requested.length === 0) {
    throw new Error("Authorize your wallet account to continue.");
  }
  return requested[0];
}

async function addChain(provider: Eip1193Provider, target: typeof unichainSepolia | typeof baseSepolia): Promise<void> {
  const hexId = `0x${target.id.toString(16)}`;
  await provider.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: hexId,
        chainName: target.name,
        nativeCurrency: target.nativeCurrency,
        rpcUrls: target.rpcUrls.default.http,
        blockExplorerUrls: [target.blockExplorers.default.url],
      },
    ],
  });
}

async function switchOrAddChain(
  provider: Eip1193Provider,
  target: typeof unichainSepolia | typeof baseSepolia,
): Promise<{ chainAdded: boolean }> {
  const hexId = `0x${target.id.toString(16)}`;
  try {
    const currentHex = (await provider.request({ method: "eth_chainId" })) as string;
    if (parseInt(currentHex, 16) === target.id) return { chainAdded: false };
  } catch {
    // Proceed to switch
  }

  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: hexId }],
    });
    return { chainAdded: false };
  } catch (err: unknown) {
    if (isUnknownChainError(err)) {
      await addChain(provider, target);
      return { chainAdded: true };
    }
    if (isUnauthorizedError(err)) {
      await forceReauthorizeWallet(provider);
      try {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: hexId }],
        });
        return { chainAdded: false };
      } catch (err2: unknown) {
        if (isUnknownChainError(err2)) {
          await addChain(provider, target);
          return { chainAdded: true };
        }
        throw err2;
      }
    }
    throw err;
  }
}

export async function ensureWalletChain(
  target: typeof unichainSepolia | typeof baseSepolia,
): Promise<{ wallet: WalletClient; address: Address; chainId: number; walletName: string }> {
  const opt = getActiveWalletOption();
  if (!opt) {
    throw new Error("No browser wallet detected.");
  }
  const provider = opt.provider;

  // 1. Ensure account is connected before switching chains
  let address = await ensureAuthorizedAccount(provider);

  // 2. Switch to or add Unichain Sepolia / Base Sepolia
  const { chainAdded } = await switchOrAddChain(provider, target);

  // Brief settle delay if wallet just added a brand-new network
  if (chainAdded) {
    await new Promise((r) => setTimeout(r, 200));
  }

  // 3. Re-read active authorized account after chain switch
  const postAccounts = (await provider.request({ method: "eth_accounts" }).catch(() => [])) as Address[];
  if (postAccounts && postAccounts.length > 0) {
    address = postAccounts[0];
  } else {
    address = await forceReauthorizeWallet(provider);
  }

  // 4. Wrap provider so ANY 4100 (including MetaMask v13 #47773 after wallet_addEthereumChain)
  //    automatically revokes stale scope, re-authorizes on the target chain, updates `from`, and retries once.
  const safeProvider: Eip1193Provider = {
    request: async (args) => {
      try {
        return await provider.request(args);
      } catch (err: unknown) {
        if (
          isUnauthorizedError(err) &&
          args.method !== "eth_requestAccounts" &&
          args.method !== "wallet_requestPermissions" &&
          args.method !== "wallet_revokePermissions"
        ) {
          const freshAddr = await forceReauthorizeWallet(provider);
          await switchOrAddChain(provider, target);

          let retryParams = args.params;
          if (args.method === "eth_sendTransaction" && Array.isArray(args.params) && args.params[0] && typeof args.params[0] === "object") {
            retryParams = [{ ...(args.params[0] as Record<string, unknown>), from: freshAddr }, ...args.params.slice(1)];
          }
          return provider.request({ ...args, params: retryParams });
        }
        throw err;
      }
    },
    on: provider.on?.bind(provider),
    removeListener: provider.removeListener?.bind(provider),
  };

  const wallet = createWalletClient({
    account: address,
    chain: target,
    transport: custom(safeProvider),
  });

  return { wallet, address, chainId: target.id, walletName: opt.name };
}

export function fmtNum(val: bigint, decimals = 18, digits = 2): string {
  const num = Number(val) / 10 ** decimals;
  if (!Number.isFinite(num)) return "0.00";
  return num.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}
