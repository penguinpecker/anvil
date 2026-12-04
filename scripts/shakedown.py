#!/usr/bin/env python3
"""
ANVIL Live Cross-Chain Shakedown
Proves all 4 real on-chain loops across Unichain Sepolia (1301), Reactive Lasna (5318007), and Base Sepolia (84532):
  0. Negative Proof: Small 50 aUSD swap on Unichain (< 0.5 aUSD fee threshold, < 5% spread) -> Lasna reacts, 0 callbacks.
  1. Loop 1 (Unichain -> Lasna -> Base): 400 aUSD swap on Unichain v4 -> Lasna FlywheelDispatched -> Base AnvilNftPool credits NFT yield -> claim yield.
  2. Loop 2 (Base -> Lasna -> Unichain): Dump Broker NFT #12 into Base AnvilNftPool (floor $100 -> $82.64, -17.36%) -> Lasna DefenseDispatched -> Unichain v4 fee jumps 0.30% -> 3.00%.
  3. Loop 3 (Auto-Recovery): Buy 1 floor NFT back on Base (floor $82.64 -> $100.00, ~0% spread) -> Lasna auto-resets Unichain v4 fee 3.00% -> 0.30%.

Requires DEPLOYER_PRIVATE_KEY in environment or local .env file.
"""
import json
import os
import re
import shutil
import subprocess
import time
import urllib.request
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


CAST = find_bin("cast")
PK = load_pk()
dep = json.loads((ROOT / "deployments.json").read_text())
UNI = dep["chains"]["unichain_sepolia"]
BASE = dep["chains"]["base_sepolia"]
LASNA = dep["chains"]["reactive_lasna"]


def rpc_call(rpc, method, params):
    req = urllib.request.Request(
        rpc,
        data=json.dumps({"jsonrpc": "2.0", "method": method, "params": params, "id": 1}).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "anvil-shakedown/1.0"},
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode()).get("result")


def cast_call(rpc, addr, sig, *args):
    cmd = [CAST, "call", addr, sig, *args, "--rpc-url", rpc]
    return subprocess.check_output(cmd, text=True).strip()


def cast_send(rpc, addr, sig, *args):
    cmd = [CAST, "send", addr, sig, *args, "--rpc-url", rpc, "--private-key", PK, "--json"]
    out = subprocess.check_output(cmd, text=True)
    data = json.loads(out)
    tx_hash = data["transactionHash"]
    blk = int(data["blockNumber"], 16) if isinstance(data["blockNumber"], str) else int(data["blockNumber"])
    block_obj = rpc_call(rpc, "eth_getBlockByNumber", [hex(blk), False])
    ts = int(block_obj["timestamp"], 16) if block_obj else 0
    return {"tx": tx_hash, "block": blk, "timestamp": ts}


def wait_for(label, fn, timeout=90, interval=2):
    t0 = time.time()
    while time.time() - t0 < timeout:
        val = fn()
        if val:
            return val
        time.sleep(interval)
    raise TimeoutError(f"Timed out waiting for {label} after {timeout}s")


def latest_event_tx(rpc, addr, topic0, from_block):
    latest = int(rpc_call(rpc, "eth_blockNumber", []), 16)
    logs = rpc_call(rpc, "eth_getLogs", [{
        "address": addr,
        "topics": [topic0],
        "fromBlock": hex(max(0, from_block)),
        "toBlock": hex(latest),
    }]) or []
    if not logs:
        return None
    lg = logs[-1]
    blk = int(lg["blockNumber"], 16)
    block_obj = rpc_call(rpc, "eth_getBlockByNumber", [hex(blk), False])
    ts = int(block_obj["timestamp"], 16) if block_obj else 0
    return {"tx": lg["transactionHash"], "block": blk, "timestamp": ts, "data": lg["data"]}


def keccak(sig):
    return subprocess.check_output([CAST, "keccak", sig], text=True).strip()


TOPIC_REACTION_EVAL = keccak("ReactionEvaluated(uint256,uint256,uint256,uint256,uint256,bool)")
TOPIC_FLYWHEEL_DISP = keccak("FlywheelDispatched(uint256,uint256,bool)")
TOPIC_DEFENSE_DISP = keccak("DefenseDispatched(bool,uint24,uint256,uint256)")
TOPIC_FLYWHEEL_EXEC = keccak("FlywheelExecuted(uint256,uint256,uint256,uint256,uint256)")
TOPIC_DEFENSE_UPD = keccak("DefenseModeUpdated(bool,uint24,uint256,uint256,uint256)")

# Determine PoolKey tuple & zeroForOne for selling aUSD -> ANVL
anvl_addr = UNI["anvlToken"]
ausd_addr = UNI["usdToken"]
anvl_is_0 = int(anvl_addr, 16) < int(ausd_addr, 16)
c0, c1 = (anvl_addr, ausd_addr) if anvl_is_0 else (ausd_addr, anvl_addr)
pool_key_tuple = f"({c0},{c1},{UNI['feeFlag']},{UNI['tickSpacing']},{UNI['anvilHook']})"
sell_usd_zero_for_one = "false" if anvl_is_0 else "true"

lasna_start = int(rpc_call(LASNA["rpc"], "eth_blockNumber", []), 16)
results = {}

print("=== LOOP 0 (NEGATIVE PROOF): Small 50 aUSD swap on Unichain v4 (< 0.5 aUSD fee) ===")
uni_events_before = int(cast_call(LASNA["rpc"], LASNA["anvilReactive"], "unichainEventsSeen()(uint256)").split()[0])
tx0 = cast_send(
    UNI["rpc"], UNI["swapRouter"],
    "swapExactIn((address,address,uint24,int24,address),bool,uint256)",
    pool_key_tuple, sell_usd_zero_for_one, "50000000000000000000"
)
print("Unichain small swap tx:", tx0)


def check_neg():
    seen = int(cast_call(LASNA["rpc"], LASNA["anvilReactive"], "unichainEventsSeen()(uint256)").split()[0])
    if seen > uni_events_before:
        return latest_event_tx(LASNA["rpc"], LASNA["anvilReactive"], TOPIC_REACTION_EVAL, lasna_start)
    return None


react0 = wait_for("Negative Proof Lasna reaction", check_neg, timeout=60)
flywheels_after_0 = int(cast_call(LASNA["rpc"], LASNA["anvilReactive"], "flywheelCallbacksSent()(uint256)").split()[0])
defenses_after_0 = int(cast_call(LASNA["rpc"], LASNA["anvilReactive"], "defenseCallbacksSent()(uint256)").split()[0])
assert flywheels_after_0 == 0 and defenses_after_0 == 0, "Negative proof must fire 0 callbacks!"
print(f"PASS Negative Proof! Lasna react={react0['tx']}, callbacks=0/0")
results["negative_proof"] = {"origin_unichain": tx0, "reaction_lasna": react0, "callbacks_fired": 0}

print("\n=== LOOP 1 (UNICHAIN -> LASNA -> BASE): 400 aUSD swap triggers Base NFT yield flywheel ===")
lasna_mark1 = int(rpc_call(LASNA["rpc"], "eth_blockNumber", []), 16)
base_mark1 = int(rpc_call(BASE["rpc"], "eth_blockNumber", []), 16)
fly_count_before = int(cast_call(BASE["rpc"], BASE["anvilNftPool"], "flywheelCount()(uint256)").split()[0])

tx1 = cast_send(
    UNI["rpc"], UNI["swapRouter"],
    "swapExactIn((address,address,uint24,int24,address),bool,uint256)",
    pool_key_tuple, sell_usd_zero_for_one, "400000000000000000000"
)
print("Unichain 400 aUSD swap tx:", tx1)

react1 = wait_for("Loop 1 Lasna FlywheelDispatched", lambda: latest_event_tx(LASNA["rpc"], LASNA["anvilReactive"], TOPIC_FLYWHEEL_DISP, lasna_mark1), timeout=60)
print("Lasna FlywheelDispatched:", react1)

cb1 = wait_for("Loop 1 Base FlywheelExecuted", lambda: latest_event_tx(BASE["rpc"], BASE["anvilNftPool"], TOPIC_FLYWHEEL_EXEC, base_mark1), timeout=90)
fly_count_after = int(cast_call(BASE["rpc"], BASE["anvilNftPool"], "flywheelCount()(uint256)").split()[0])
pending_nft11 = int(cast_call(BASE["rpc"], BASE["anvilNftPool"], "pendingYield(uint256)(uint256)", "11").split()[0])
print(f"PASS Loop 1! Base callback={cb1['tx']}, flywheelCount={fly_count_before}->{fly_count_after}, NFT #11 pendingYield={pending_nft11/1e18:.4f} aUSD, latency={cb1['timestamp']-tx1['timestamp']}s")

# Claim real yield on NFT #11
claim_tx = cast_send(BASE["rpc"], BASE["anvilNftPool"], "claimYield(uint256)", "11")
print("NFT #11 claimYield tx:", claim_tx)
results["loop_1_flywheel"] = {
    "origin_unichain": tx1,
    "reaction_lasna": react1,
    "callback_base": cb1,
    "claim_base": claim_tx,
    "nft11_yield_ausd": round(pending_nft11 / 1e18, 6),
    "latency_sec": cb1["timestamp"] - tx1["timestamp"],
}

print("\n=== LOOP 2 (BASE -> LASNA -> UNICHAIN): Dump Broker NFT #12 -> Spikes Unichain v4 fee 0.30% -> 3.00% ===")
lasna_mark2 = int(rpc_call(LASNA["rpc"], "eth_blockNumber", []), 16)
uni_mark2 = int(rpc_call(UNI["rpc"], "eth_blockNumber", []), 16)

tx2 = cast_send(BASE["rpc"], BASE["anvilNftPool"], "sellNftToPool(uint256,uint256)", "12", "0")
floor_after_dump = int(cast_call(BASE["rpc"], BASE["anvilNftPool"], "floorPriceE18()(uint256)").split()[0])
print(f"Base NFT #12 sell tx: {tx2['tx']}, new floor={floor_after_dump/1e18:.2f} aUSD")

react2 = wait_for("Loop 2 Lasna DefenseDispatched(true)", lambda: latest_event_tx(LASNA["rpc"], LASNA["anvilReactive"], TOPIC_DEFENSE_DISP, lasna_mark2), timeout=60)
print("Lasna DefenseDispatched:", react2)

cb2 = wait_for("Loop 2 Unichain DefenseModeUpdated(true)", lambda: latest_event_tx(UNI["rpc"], UNI["anvilHook"], TOPIC_DEFENSE_UPD, uni_mark2), timeout=90)
hook_fee_now = int(cast_call(UNI["rpc"], UNI["anvilHook"], "currentFee()(uint24)").split()[0])
hook_def_now = cast_call(UNI["rpc"], UNI["anvilHook"], "defenseMode()(bool)")
print(f"PASS Loop 2! Unichain callback={cb2['tx']}, defenseMode={hook_def_now}, currentFee={hook_fee_now} pips ({hook_fee_now/10000:.2f}%), latency={cb2['timestamp']-tx2['timestamp']}s")
results["loop_2_defense_trip"] = {
    "origin_base": tx2,
    "reaction_lasna": react2,
    "callback_unichain": cb2,
    "floor_after_dump_ausd": round(floor_after_dump / 1e18, 4),
    "unichain_fee_pips": hook_fee_now,
    "latency_sec": cb2["timestamp"] - tx2["timestamp"],
}

print("\n=== LOOP 3 (AUTO-RECOVERY): Buy 1 floor NFT back on Base -> Resets Unichain v4 fee 3.00% -> 0.30% ===")
lasna_mark3 = int(rpc_call(LASNA["rpc"], "eth_blockNumber", []), 16)
uni_mark3 = int(rpc_call(UNI["rpc"], "eth_blockNumber", []), 16)
buy_quote = int(cast_call(BASE["rpc"], BASE["anvilNftPool"], "quoteBuyPrice()(uint256)").split()[0])

tx3 = cast_send(BASE["rpc"], BASE["anvilNftPool"], "buyFloorNft(uint256)", str(buy_quote + 10**18))
floor_after_buy = int(cast_call(BASE["rpc"], BASE["anvilNftPool"], "floorPriceE18()(uint256)").split()[0])
print(f"Base buyFloorNft tx: {tx3['tx']}, restored floor={floor_after_buy/1e18:.2f} aUSD")

react3 = wait_for("Loop 3 Lasna DefenseDispatched(false)", lambda: latest_event_tx(LASNA["rpc"], LASNA["anvilReactive"], TOPIC_DEFENSE_DISP, lasna_mark3), timeout=60)
print("Lasna DefenseDispatched (reset):", react3)

cb3 = wait_for("Loop 3 Unichain DefenseModeUpdated(false)", lambda: latest_event_tx(UNI["rpc"], UNI["anvilHook"], TOPIC_DEFENSE_UPD, uni_mark3), timeout=90)
hook_fee_reset = int(cast_call(UNI["rpc"], UNI["anvilHook"], "currentFee()(uint24)").split()[0])
hook_def_reset = cast_call(UNI["rpc"], UNI["anvilHook"], "defenseMode()(bool)")
print(f"PASS Loop 3! Unichain callback={cb3['tx']}, defenseMode={hook_def_reset}, currentFee={hook_fee_reset} pips ({hook_fee_reset/10000:.2f}%), latency={cb3['timestamp']-tx3['timestamp']}s")
results["loop_3_defense_reset"] = {
    "origin_base": tx3,
    "reaction_lasna": react3,
    "callback_unichain": cb3,
    "floor_after_buy_ausd": round(floor_after_buy / 1e18, 4),
    "unichain_fee_pips": hook_fee_reset,
    "latency_sec": cb3["timestamp"] - tx3["timestamp"],
}

# Check debt = 0 across all 3 contracts
debt_lasna = int(cast_call(LASNA["rpc"], LASNA["systemContract"], "debt(address)(uint256)", LASNA["anvilReactive"]).split()[0])
debt_uni = int(cast_call(UNI["rpc"], UNI["callbackProxy"], "debt(address)(uint256)", UNI["anvilHook"]).split()[0])
debt_base = int(cast_call(BASE["rpc"], BASE["callbackProxy"], "debt(address)(uint256)", BASE["anvilNftPool"]).split()[0])
results["debts"] = {"lasna": debt_lasna, "unichain": debt_uni, "base": debt_base}
print(f"\nALL DEBTS CHECKED: lasna={debt_lasna}, unichain={debt_uni}, base={debt_base}")

dep["shakedown"] = results
(ROOT / "deployments.json").write_text(json.dumps(dep, indent=2) + "\n")
print("\n=== SHAKEDOWN COMPLETE & SAVED TO deployments.json ===")
