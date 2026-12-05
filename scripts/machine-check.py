"""Is this machine computing correctly? Run before building a release.

Deterministic work, pinned to one logical CPU at a time. The same input must
give the same output every time, so every exception, wrong result or crashed
child is a machine fault (CPU, memory or something corrupting them), not a bug
in the code.

    python scripts/machine-check.py [seconds_per_cpu] [rounds]    # default 9 2

Exit 0: no fault seen. Exit 1: at least one. Windows only.

A FAIL is conclusive. A PASS is not: faults can be rare. After a hardware or
firmware change, also run a bootable memory test and a long CPU stress test.

Added 2026-12-05, when an unchanged secret scanner raised a different
impossible TypeError on each run and this check reproduced it by core.
"""
import ctypes
import hashlib
import json
import os
import re
import subprocess
import sys
import time

RULES = [(f"rule{i}", re.compile(rf"\bkey{i}[0-9a-f]{{16,}}")) for i in range(11)]
ALLOW = [(f"token-{i}", "reason") for i in range(6)]
LINES = [f"line {i} value {hashlib.sha256(str(i).encode()).hexdigest()} key{i % 11}" for i in range(4000)]
BLOB = bytes(range(256)) * 4096


def once():
    hits = 0
    for line in LINES:
        if any(tok in line for tok, _ in ALLOW):
            continue
        for _name, rx in RULES:
            if rx.search(line):
                hits += 1
    doc = [{"i": i, "s": LINES[i], "t": (i, str(i))} for i in range(1500)]
    return (hits, hashlib.sha256(BLOB).hexdigest(),
            hashlib.sha256(json.dumps(json.loads(json.dumps(doc))).encode()).hexdigest())


def child(cpu, seconds):
    k = ctypes.windll.kernel32
    k.GetCurrentProcess.restype = ctypes.c_void_p
    k.SetProcessAffinityMask.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
    if not k.SetProcessAffinityMask(k.GetCurrentProcess(), 1 << cpu):
        sys.exit(3)
    errors = 0
    seen = {}
    end = time.time() + seconds
    while time.time() < end:
        try:
            r = repr(once())
            seen[r] = seen.get(r, 0) + 1
        except Exception:
            errors += 1
    ref = max(seen, key=seen.get) if seen else ""
    wrong = sum(n for r, n in seen.items() if r != ref)
    print(json.dumps({"iters": sum(seen.values()) + errors, "errors": errors, "wrong": wrong,
                      "ref": hashlib.sha256(ref.encode()).hexdigest()[:12]}))


def main():
    seconds = sys.argv[1] if len(sys.argv) > 1 else "9"
    rounds = int(sys.argv[2]) if len(sys.argv) > 2 else 2
    cpus = os.cpu_count() or 1
    faults, refs, iters = {}, {}, 0
    for rnd in range(1, rounds + 1):
        for cpu in range(min(cpus, 64)):
            p = subprocess.run([sys.executable, "-I", "-B", os.path.abspath(__file__), "--child", str(cpu), seconds],
                               capture_output=True, text=True)
            try:
                r = json.loads(p.stdout.strip().splitlines()[-1])
                iters += r["iters"]
                refs.setdefault(r["ref"], []).append(cpu)
                found = [f"{r[k]} {k}" for k in ("errors", "wrong") if r[k]]
            except Exception:
                found = [f"crashed ({p.returncode & 0xffffffff:#x})"]
            if found:
                faults.setdefault(cpu, []).extend(found)
                print(f"round {rnd} logical CPU {cpu}: {', '.join(found)}", flush=True)
        print(f"round {rnd}/{rounds} done", flush=True)
    if len(refs) > 1:
        common = max(refs, key=lambda k: len(refs[k]))
        for ref, who in refs.items():
            if ref != common:
                for cpu in who:
                    faults.setdefault(cpu, []).append("result differs from other CPUs")
    print(f"{iters} iterations on {cpus} logical CPUs")
    if faults:
        print("FAIL: faults on logical CPU(s) " + ", ".join(str(c) for c in sorted(faults)))
        sys.exit(1)
    print("PASS: no fault seen (not proof of a healthy machine)")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--child":
        child(int(sys.argv[2]), float(sys.argv[3]))
    else:
        main()
