#!/usr/bin/env python3
"""
Deploy the complete Anvil 3-chain stack:
  1. AnvilReactive on Reactive Lasna (5318007)
  2. AnvilToken (ANVL/aUSD), AnvilSwapRouter, and CREATE2-mined AnvilHook on Unichain Sepolia (1301)
  3. AnvilToken (aUSD) and AnvilNftPool on Base Sepolia (84532)
  4. Wire and subscribe cross-chain events on Reactive Lasna

Requires DEPLOYER_PRIVATE_KEY in environment or local .env file.
"""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_env_file() -> None:
    env_file = ROOT / ".env"
    if not env_file.exists():
        return
    for raw in env_file.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def find_bin(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    candidate = Path.home() / ".foundry" / "bin" / name
    if candidate.exists():
        return str(candidate)
    raise RuntimeError(f"Could not find `{name}` in PATH or ~/.foundry/bin")


def load_pk() -> str:
    load_env_file()
    pk = os.environ.get("DEPLOYER_PRIVATE_KEY", "").strip()
    if not re.fullmatch(r"(0x)?[0-9a-fA-F]{64}", pk):
        raise RuntimeError("DEPLOYER_PRIVATE_KEY must be set in environment or .env")
    return pk if pk.startswith("0x") else "0x" + pk


FORGE = find_bin("forge")
CAST = find_bin("cast")
PK = load_pk()


def run_forge(script: str, rpc: str, extra_env: dict | None = None) -> str:
    env = os.environ.copy()
    env["DEPLOYER_PRIVATE_KEY"] = PK
    if extra_env:
        env.update(extra_env)
    cmd = [FORGE, "script", script, "--rpc-url", rpc, "--broadcast", "-vv"]
    print(f"\n=== Running {script} on {rpc} ===", flush=True)
    proc = subprocess.run(cmd, cwd=ROOT, env=env, text=True, capture_output=True)
    print(proc.stdout)
    if proc.returncode != 0:
        print(proc.stderr, file=sys.stderr)
        raise RuntimeError(f"{script} failed with exit {proc.returncode}")
    return proc.stdout


def extract(out: str, key: str) -> str:
    m = re.search(rf"{key}:\s*(0x[0-9a-fA-F]{{40,64}}|\d+)", out)
    if not m:
        raise RuntimeError(f"Could not find {key} in output")
    return m.group(1)


deployer = subprocess.check_output([CAST, "wallet", "address", "--private-key", PK], text=True).strip()
print("Deployer:", deployer)

# 1. Reactive Lasna (reuse if ANVIL_REACTIVE_ADDRESS env is set)
if os.environ.get("ANVIL_REACTIVE_ADDRESS"):
    reactive_addr = os.environ["ANVIL_REACTIVE_ADDRESS"]
    print("Reusing existing ANVIL_REACTIVE:", reactive_addr)
else:
    out1 = run_forge("script/01_DeployReactive.s.sol:DeployReactive", "https://lasna-rpc.rnk.dev/")
    reactive_addr = extract(out1, "ANVIL_REACTIVE")

# 2. Unichain Sepolia
out2 = run_forge(
    "script/02_DeployUnichain.s.sol:DeployUnichain",
    "https://unichain-sepolia-rpc.publicnode.com",
    {"ANVIL_REACTIVE_ADDRESS": reactive_addr},
)
uni_anvl = extract(out2, "UNICHAIN_ANVL")
uni_ausd = extract(out2, "UNICHAIN_AUSD")
uni_router = extract(out2, "UNICHAIN_ROUTER")
uni_hook = extract(out2, "UNICHAIN_HOOK")
pool_id_m = re.search(r"(0x[0-9a-fA-F]{64})", out2.split("UNICHAIN_HOOK")[1])
uni_pool_id = pool_id_m.group(1) if pool_id_m else ""

# 3. Base Sepolia
out3 = run_forge(
    "script/03_DeployBase.s.sol:DeployBase",
    "https://base-sepolia-rpc.publicnode.com",
    {"ANVIL_REACTIVE_ADDRESS": reactive_addr},
)
base_ausd = extract(out3, "BASE_AUSD")
base_nft_pool = extract(out3, "BASE_NFT_POOL")

# 4. Wire & Subscribe on Reactive Lasna
run_forge(
    "script/04_WireReactive.s.sol:WireReactive",
    "https://lasna-rpc.rnk.dev/",
    {
        "ANVIL_REACTIVE_ADDRESS": reactive_addr,
        "UNICHAIN_HOOK_ADDRESS": uni_hook,
        "BASE_NFT_POOL_ADDRESS": base_nft_pool,
    },
)

deployments = {
    "deployer": deployer,
    "chains": {
        "reactive_lasna": {
            "chainId": 5318007,
            "rpc": "https://lasna-rpc.rnk.dev/",
            "explorer": "https://lasna.reactscan.net",
            "systemContract": "0x8888888888888888888888888888888888888888",
            "anvilReactive": reactive_addr,
        },
        "unichain_sepolia": {
            "chainId": 1301,
            "rpc": "https://unichain-sepolia-rpc.publicnode.com",
            "explorer": "https://sepolia.uniscan.xyz",
            "poolManager": "0x00b036b58a818b1bc34d502d3fe730db729e62ac",
            "callbackProxy": "0x775c9B990ADe401060B78D0e98684eEf8d2466C1",
            "anvlToken": uni_anvl,
            "usdToken": uni_ausd,
            "swapRouter": uni_router,
            "anvilHook": uni_hook,
            "poolId": uni_pool_id,
            "tickSpacing": 60,
            "feeFlag": 8388608,
        },
        "base_sepolia": {
            "chainId": 84532,
            "rpc": "https://base-sepolia-rpc.publicnode.com",
            "explorer": "https://sepolia.basescan.org",
            "callbackProxy": "0x476F44b11F5C942c58f4c8E3d0300E5710743585",
            "usdToken": base_ausd,
            "anvilNftPool": base_nft_pool,
        },
    },
    "shakedown": {},
}

(ROOT / "deployments.json").write_text(json.dumps(deployments, indent=2) + "\n")
print("\nSaved deployments.json:")
print(json.dumps(deployments, indent=2))
