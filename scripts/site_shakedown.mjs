/**
 * End-to-end headless browser shakedown for the Anvil web app.
 * Exercises UI hydration, interactive controls, and live EIP-1193 testnet transactions.
 *
 * Usage:
 *   DEPLOYER_PRIVATE_KEY=0x... CHROME_BIN=/path/to/chrome node scripts/site_shakedown.mjs
 *
 * Optional env vars:
 *   SITE_URL        - Defaults to https://anvil-reactive.vercel.app
 *   SCREENSHOT_DIR  - Defaults to ./tmp-shakedown
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const webRequire = createRequire(path.join(ROOT, "web", "package.json"));
const { createPublicClient, createWalletClient, defineChain, http } = webRequire("viem");
const { privateKeyToAccount } = webRequire("viem/accounts");
const { chromium } = await import("playwright-core");

const SITE_URL = process.env.SITE_URL || "https://anvil-reactive.vercel.app";
const SCREENSHOT_DIR = path.resolve(ROOT, process.env.SCREENSHOT_DIR || "tmp-shakedown");
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function loadPrivateKey() {
  let raw = (process.env.DEPLOYER_PRIVATE_KEY || "").trim();
  if (!raw && fs.existsSync(path.join(ROOT, ".env"))) {
    const envTxt = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
    const m = envTxt.match(/DEPLOYER_PRIVATE_KEY\s*=\s*["']?(0x[0-9a-fA-F]{64}|[0-9a-fA-F]{64})/);
    if (m) raw = m[1];
  }
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error("DEPLOYER_PRIVATE_KEY must be set in environment or .env");
  }
  return raw.startsWith("0x") ? raw : `0x${raw}`;
}

const account = privateKeyToAccount(loadPrivateKey());
const shortExpectedAddr = `${account.address.slice(0, 6)}...${account.address.slice(-4)}`;

const unichainSepolia = defineChain({
  id: 1301,
  name: "Unichain Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://unichain-sepolia-rpc.publicnode.com"] } },
});
const baseSepolia = defineChain({
  id: 84532,
  name: "Base Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://base-sepolia-rpc.publicnode.com"] } },
});

const clients = {
  1301: {
    pub: createPublicClient({ chain: unichainSepolia, transport: http("https://unichain-sepolia-rpc.publicnode.com") }),
    wal: createWalletClient({ account, chain: unichainSepolia, transport: http("https://unichain-sepolia-rpc.publicnode.com") }),
  },
  84532: {
    pub: createPublicClient({ chain: baseSepolia, transport: http("https://base-sepolia-rpc.publicnode.com") }),
    wal: createWalletClient({ account, chain: baseSepolia, transport: http("https://base-sepolia-rpc.publicnode.com") }),
  },
};

let currentChainId = 1301;

const launchOpts = process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {};
const browser = await chromium.launch(launchOpts);
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const consoleErrors = [];
const pageErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});
page.on("pageerror", (err) => pageErrors.push(err.message));

// Real live EIP-1193 wallet bridge backed by viem testnet signer
await page.exposeFunction("__liveEthRequest", async ({ method, params }) => {
  if (method === "eth_requestAccounts" || method === "eth_accounts") {
    return [account.address];
  }
  if (method === "eth_chainId") {
    return `0x${currentChainId.toString(16)}`;
  }
  if (method === "wallet_switchEthereumChain") {
    currentChainId = parseInt(params[0].chainId, 16);
    return null;
  }
  if (method === "wallet_addEthereumChain") {
    return null;
  }
  if (method === "eth_sendTransaction") {
    const tx = params[0];
    const c = clients[currentChainId];
    if (!c) throw new Error(`Unsupported chain ${currentChainId}`);
    return c.wal.sendTransaction({
      account,
      to: tx.to,
      data: tx.data,
      value: tx.value ? BigInt(tx.value) : 0n,
    });
  }
  const c = clients[currentChainId] || clients[1301];
  return c.pub.request({ method, params });
});

await page.addInitScript(() => {
  const listeners = {};
  window.ethereum = {
    request: (args) => window.__liveEthRequest(args),
    on: (ev, fn) => {
      listeners[ev] = listeners[ev] || [];
      listeners[ev].push(fn);
    },
    removeListener: () => {},
  };
});

async function waitForConfirmed(label, timeoutMs = 60000) {
  await page.waitForFunction(
    (expected) => document.body.innerText.includes(expected),
    label,
    { timeout: timeoutMs },
  );
}

const report = { site: SITE_URL, deployer: account.address, web2: {}, web3: {} };

console.log(`Opening ${SITE_URL}...`);
const resp = await page.goto(SITE_URL, { waitUntil: "networkidle" });
await page.waitForTimeout(4500);

// --- WEB2 CHECKS ---
const initialText = await page.innerText("body");
report.web2.httpStatus = resp.status();
report.web2.liveBlocksHydrated =
  /Unichain #\d{6,}/.test(initialText) &&
  /Base #\d{6,}/.test(initialText) &&
  /Lasna #\d{6,}/.test(initialText);
report.web2.zeroDebtVisible = initialText.includes("0 Debt");
report.web2.shakedownTableRendered = initialText.includes("Shakedown Proofs") && initialText.includes("4 / 4");

const canvasBox = await page.locator("canvas").first().boundingBox();
report.web2.hero3dCanvasRendered = Boolean(canvasBox && canvasBox.width > 200 && canvasBox.height > 200);

await page.getByRole("button", { name: /Floor Dump/ }).click();
await page.waitForTimeout(250);
const mechDefense = (await page.locator("#mechanism").innerText()).includes("FEE 0.30% → 3.00%");
await page.getByRole("button", { name: /Buyback/ }).click();
await page.waitForTimeout(250);
const mechReset = (await page.locator("#mechanism").innerText()).includes("FEE 3.00% → 0.30%");
await page.getByRole("button", { name: /Swap → NFT Yield/ }).click();
await page.waitForTimeout(250);
const mechFlywheel = (await page.locator("#mechanism").innerText()).includes("+0.675 aUSD / NFT");
report.web2.mechanismScenesInteractive = mechDefense && mechReset && mechFlywheel;

await page.getByRole("button", { name: "50", exact: true }).click();
report.web2.preset50 = (await page.locator("#swap-amount").inputValue()) === "50";
await page.getByRole("button", { name: "Flip", exact: true }).click();
report.web2.flipWorked = (await page.locator('label[for="swap-amount"]').innerText()).includes("ANVL → aUSD");
await page.getByRole("button", { name: "Flip", exact: true }).click();
await page.getByRole("button", { name: "400", exact: true }).click();
report.web2.preset400 = (await page.locator("#swap-amount").inputValue()) === "400";
await page.getByRole("button", { name: "Copy AnvilHook" }).click();
await page.getByRole("button", { name: "Refresh" }).click();
await page.waitForTimeout(1000);

report.web2.externalLinksCount = await page.locator('a[target="_blank"]').count();

await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(500);
report.web2.desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
await page.screenshot({ path: path.join(SCREENSHOT_DIR, "anvil_live_fold.png"), fullPage: false });
await page.screenshot({ path: path.join(SCREENSHOT_DIR, "anvil_live_desktop.png"), fullPage: true });
await page.setViewportSize({ width: 390, height: 844 });
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(400);
report.web2.mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
await page.screenshot({ path: path.join(SCREENSHOT_DIR, "anvil_live_mobile.png"), fullPage: true });
await page.setViewportSize({ width: 1440, height: 900 });
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(300);

// --- WEB3 LIVE INTERACTION SHAKEDOWN ---
await page.getByRole("button", { name: "Connect Wallet" }).click();
await page.waitForTimeout(500);
report.web3.connectWallet = (await page.locator("header").innerText()).includes(shortExpectedAddr);
console.log("1. Connect Wallet:", report.web3.connectWallet);

await page.locator("header button", { hasText: "Base #" }).click();
await page.waitForTimeout(300);
report.web3.switchBase = currentChainId === 84532;
await page.locator("header button", { hasText: "Unichain #" }).click();
await page.waitForTimeout(300);
report.web3.switchUnichain = currentChainId === 1301;
console.log("2. Chain switches:", report.web3.switchBase, report.web3.switchUnichain);

await page.getByRole("button", { name: "Faucet", exact: true }).click();
await waitForConfirmed("Mint ANVL + aUSD confirmed");
report.web3.unichainFaucet = true;
console.log("3. Unichain Faucet confirmed");

await page.getByRole("button", { name: "400", exact: true }).click();
await page.getByRole("button", { name: "Swap on Unichain" }).click();
await waitForConfirmed("Swap 400 aUSD → ANVL confirmed");
report.web3.unichainSwap = true;
console.log("4. Unichain Swap 400 aUSD confirmed — waiting for autonomous Lasna -> Base yield...");

let yieldLanded = false;
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.waitForTimeout(1000);
  const claimBtn = page.getByRole("button", { name: "Claim", exact: true }).first();
  if (!(await claimBtn.isDisabled())) {
    yieldLanded = true;
    break;
  }
}
report.web3.reactiveFlywheelYieldLandedInUI = yieldLanded;
console.log("4b. Autonomous Reactive Flywheel yield visible in UI:", yieldLanded);

if (yieldLanded) {
  await page.getByRole("button", { name: "Claim", exact: true }).first().click();
  await waitForConfirmed("confirmed");
  report.web3.baseClaimYield = true;
  console.log("5. Base Claim Yield confirmed");
}

await page.getByRole("button", { name: "aUSD", exact: true }).click();
await waitForConfirmed("Mint Base aUSD confirmed");
report.web3.baseFaucet = true;
console.log("6a. Base aUSD faucet confirmed");

await page.getByRole("button", { name: "Mint NFT", exact: true }).click();
await waitForConfirmed("Mint NFT confirmed");
report.web3.baseMintNft = true;
console.log("6b. Base Mint NFT confirmed");

await page.getByRole("button", { name: "Pause", exact: true }).first().click();
await waitForConfirmed("confirmed");
await page.getByRole("button", { name: "Activate", exact: true }).first().click();
await waitForConfirmed("confirmed");
report.web3.toggleClockInOut = true;
console.log("6c. Base NFT Pause/Activate toggle confirmed");

await page.getByRole("button", { name: "Sell NFT", exact: true }).click();
await waitForConfirmed("confirmed");
report.web3.baseSellNft = true;
console.log("7. Base Sell NFT confirmed — waiting for autonomous Lasna -> Unichain 3.00% fee...");

let defenseTrippedInUI = false;
for (let i = 0; i < 15; i++) {
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.waitForTimeout(1000);
  const txt = await page.innerText("body");
  if (txt.includes("DEFENSE · 3.00%")) {
    defenseTrippedInUI = true;
    break;
  }
}
report.web3.reactiveDefenseTrippedInUI = defenseTrippedInUI;
console.log("7b. Autonomous Defense Mode 3.00% visible in live UI:", defenseTrippedInUI);

await page.getByRole("button", { name: "Buy Floor NFT", exact: true }).click();
await waitForConfirmed("Buy Floor NFT confirmed");
report.web3.baseBuyFloorNft = true;
console.log("8. Base Buy Floor NFT confirmed — waiting for autonomous Lasna -> Unichain 0.30% reset...");

let defenseResetInUI = false;
for (let i = 0; i < 15; i++) {
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.waitForTimeout(1000);
  const txt = await page.innerText("body");
  if (txt.includes("NORMAL · 0.30%")) {
    defenseResetInUI = true;
    break;
  }
}
report.web3.reactiveDefenseResetInUI = defenseResetInUI;
console.log("8b. Autonomous Defense Reset 0.30% visible in live UI:", defenseResetInUI);

report.consoleErrors = consoleErrors;
report.pageErrors = pageErrors;

console.log("\n=== LIVE SITE SHAKEDOWN REPORT ===");
console.log(JSON.stringify(report, null, 2));

await browser.close();
if (consoleErrors.length > 0 || pageErrors.length > 0 || !defenseTrippedInUI || !defenseResetInUI || !yieldLanded) {
  process.exit(1);
}
