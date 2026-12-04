#!/usr/bin/env python3
"""
Verify all deployed Anvil contracts on Etherscan v2 and Sourcify.
Optional: set ETHERSCAN_API_KEY in environment or .env for Etherscan verification.
"""
import os
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def find_bin(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    candidate = Path.home() / ".foundry" / "bin" / name
    if candidate.exists():
        return str(candidate)
    raise RuntimeError(f"Could not find `{name}` in PATH or ~/.foundry/bin")


FORGE = find_bin("forge")
CAST = find_bin("cast")
API_KEY = os.environ.get("ETHERSCAN_API_KEY", "")


def abi_enc(sig: str, *args: str) -> str:
    return subprocess.check_output([CAST, "abi-encode", sig, *args], text=True).strip()


contracts = [
    {
        "label": "Unichain ANVL",
        "chain": "1301",
        "addr": "0x90811A7A8bDAd2A5B9B064187450f2674cd790a6",
        "path": "src/AnvilToken.sol:AnvilToken",
        "args": abi_enc("constructor(string,string,uint256)", "Anvil Token", "ANVL", "1000000000000000000000000"),
        "verifiers": ["etherscan", "sourcify"],
    },
    {
        "label": "Unichain aUSD",
        "chain": "1301",
        "addr": "0x3F46E4674121e6fd5cA855CBF3840C9Db7134DE7",
        "path": "src/AnvilToken.sol:AnvilToken",
        "args": abi_enc("constructor(string,string,uint256)", "Anvil USD", "aUSD", "1000000000000000000000000"),
        "verifiers": ["etherscan", "sourcify"],
    },
    {
        "label": "Unichain AnvilSwapRouter",
        "chain": "1301",
        "addr": "0x1649c7A3E72a5B05d303D0cE887c3A3a7d54f1b7",
        "path": "src/AnvilSwapRouter.sol:AnvilSwapRouter",
        "args": abi_enc("constructor(address)", "0x00B036B58a818B1BC34d502D3fE730Db729e62AC"),
        "verifiers": ["etherscan", "sourcify"],
    },
    {
        "label": "Unichain AnvilHook",
        "chain": "1301",
        "addr": "0x4c1089d6a0C166A92c1F41470150e6B9272b40c0",
        "path": "src/AnvilHook.sol:AnvilHook",
        "args": abi_enc(
            "constructor(address,address,address,address,address)",
            "0x00B036B58a818B1BC34d502D3fE730Db729e62AC",
            "0x775c9B990ADe401060B78D0e98684eEf8d2466C1",
            "0x90811A7A8bDAd2A5B9B064187450f2674cd790a6",
            "0x90811A7A8bDAd2A5B9B064187450f2674cd790a6",
            "0x3F46E4674121e6fd5cA855CBF3840C9Db7134DE7",
        ),
        "verifiers": ["etherscan", "sourcify"],
    },
    {
        "label": "Base aUSD",
        "chain": "84532",
        "addr": "0x90811A7A8bDAd2A5B9B064187450f2674cd790a6",
        "path": "src/AnvilToken.sol:AnvilToken",
        "args": abi_enc("constructor(string,string,uint256)", "Anvil USD", "aUSD", "1000000000000000000000000"),
        "verifiers": ["etherscan", "sourcify"],
    },
    {
        "label": "Base AnvilNftPool",
        "chain": "84532",
        "addr": "0x3F46E4674121e6fd5cA855CBF3840C9Db7134DE7",
        "path": "src/AnvilNftPool.sol:AnvilNftPool",
        "args": abi_enc(
            "constructor(address,address,address)",
            "0x90811A7A8bDAd2A5B9B064187450f2674cd790a6",
            "0x476F44b11F5C942c58f4c8E3d0300E5710743585",
            "0x90811A7A8bDAd2A5B9B064187450f2674cd790a6",
        ),
        "verifiers": ["etherscan", "sourcify"],
    },
    {
        "label": "Lasna AnvilReactive",
        "chain": "5318007",
        "addr": "0x90811A7A8bDAd2A5B9B064187450f2674cd790a6",
        "path": "src/AnvilReactive.sol:AnvilReactive",
        "args": abi_enc(
            "constructor(uint256,uint256,uint256,uint256,uint256)",
            "1301", "84532", "500000000000000000", "500", "200",
        ),
        "verifiers": ["sourcify"],
    },
]

for c in contracts:
    label = c["label"]
    for v in c["verifiers"]:
        cmd = [
            FORGE, "verify-contract",
            "--chain-id", c["chain"],
            "--compiler-version", "v0.8.29+commit.ab55807c",
            "--num-of-optimizations", "200",
            "--via-ir",
            "--constructor-args", c["args"],
            "--verifier", v,
            "--watch",
        ]
        if v == "etherscan":
            if not API_KEY:
                print(f"[SKIP] {label} (etherscan): missing ETHERSCAN_API_KEY")
                continue
            cmd += ["--etherscan-api-key", API_KEY]
        cmd += [c["addr"], c["path"]]
        p = subprocess.run(cmd, cwd=ROOT, text=True, capture_output=True)
        status = "OK" if p.returncode == 0 else "ERR"
        lines = [line.strip() for line in (p.stdout + "\n" + p.stderr).splitlines() if line.strip()]
        tail = " | ".join(lines[-3:])
        print(f"[{status}] {label:24s} ({v:9s}): {tail}", flush=True)
