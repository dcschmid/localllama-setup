#!/usr/bin/env python3
"""Sample the memory, GPU and SSD use of llama-server until stopped; print or write the peaks as JSON.

    python3 tests/llama-resources.py --out peaks.json [--interval 1] -- command...

With a command the sampling lasts as long as the command runs. Peaks are maxima of the samples, not exact values.
The GPU is queried at most every GPU_INTERVAL seconds: frequent nvidia-smi calls during CUDA mapping and process exit
took part in a driver lock-up on 2026-12-08 (docs/QWEN4-UNBOUND.md).
Reads are the bytes the llama-server processes fetched from storage (/proc/<pid>/io, includes mmap page faults).
"""
import argparse
import json
import subprocess
import sys
import threading
import time
from pathlib import Path


GPU_INTERVAL = 5.0


def driver_errors(since):
    """NVIDIA kernel messages since the epoch time ``since``; any of them ends a test run."""
    try:
        done = subprocess.run(["journalctl", "-k", "--no-pager", "-o", "cat", f"--since=@{int(since)}"],
                              capture_output=True, text=True, timeout=20, check=True)
    except (OSError, subprocess.SubprocessError):
        return []
    return [line for line in done.stdout.splitlines() if "NVRM:" in line or "NVRM: Xid" in line]


def meminfo():
    values = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        key, rest = line.split(":", 1)
        values[key] = int(rest.split()[0]) // 1024
    return values


def servers():
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit():
            try:
                if (entry / "comm").read_text().strip() == "llama-server":
                    yield entry
            except OSError:
                continue


def fields(path):
    try:
        return dict(line.split(":", 1) for line in path.read_text().splitlines() if ":" in line)
    except OSError:
        return {}


def gpu_used():
    try:
        done = subprocess.run(["nvidia-smi", "--query-gpu=memory.used,utilization.gpu,power.draw", "--format=csv,noheader,nounits"],
                              capture_output=True, text=True, timeout=5, check=True)
        used, load, power = done.stdout.split(",")
        return int(used), int(load), float(power)
    except (OSError, ValueError, subprocess.SubprocessError):
        return 0, 0, 0.0


class Sampler(threading.Thread):
    def __init__(self, interval):
        super().__init__(daemon=True)
        self.interval, self.halt = interval, threading.Event()
        self.peaks = {"vram_mib": 0, "server_rss_mib": 0, "server_rss_anon_mib": 0, "server_rss_file_mib": 0,
                      "system_used_mib": 0, "swap_used_mib": 0, "gpu_percent": 0, "gpu_watt": 0.0}
        self.min_available_mib = meminfo()["MemAvailable"]
        self.first_read, self.last_read, self.samples = {}, {}, 0
        self.gpu, self.gpu_at = (0, 0, 0.0), float("-inf")
        self.swap_start = meminfo()["SwapTotal"] - meminfo()["SwapFree"]

    def top(self, key, value):
        self.peaks[key] = max(self.peaks[key], value)

    def sample(self):
        rss = anon = filed = 0
        for entry in servers():
            status, io = fields(entry / "status"), fields(entry / "io")
            rss += int(status.get("VmRSS", "0 kB").split()[0]) // 1024
            anon += int(status.get("RssAnon", "0 kB").split()[0]) // 1024
            filed += int(status.get("RssFile", "0 kB").split()[0]) // 1024
            if "read_bytes" in io:
                read = int(io["read_bytes"])
                self.first_read.setdefault(entry.name, read)
                self.last_read[entry.name] = read
        info = meminfo()
        if time.monotonic() - self.gpu_at >= GPU_INTERVAL:
            self.gpu_at = time.monotonic()
            self.gpu = gpu_used()
        used, load, power = self.gpu
        self.top("server_rss_mib", rss)
        self.top("server_rss_anon_mib", anon)
        self.top("server_rss_file_mib", filed)
        self.top("system_used_mib", info["MemTotal"] - info["MemAvailable"])
        self.top("swap_used_mib", info["SwapTotal"] - info["SwapFree"])
        self.top("vram_mib", used)
        self.top("gpu_percent", load)
        self.top("gpu_watt", power)
        self.min_available_mib = min(self.min_available_mib, info["MemAvailable"])
        self.samples += 1

    def run(self):
        while not self.halt.is_set():
            self.sample()
            self.halt.wait(self.interval)

    def report(self, seconds):
        read = sum(self.last_read[pid] - self.first_read[pid] for pid in self.last_read)
        return {"seconds": round(seconds, 1), "samples": self.samples, "peaks": self.peaks,
                "min_available_mib": self.min_available_mib, "swap_used_at_start_mib": self.swap_start,
                "server_read_mib": read // (1024 * 1024)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out")
    parser.add_argument("--interval", type=float, default=1.0)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("a command is required")
    sampler = Sampler(args.interval)
    sampler.sample()
    sampler.start()
    started = time.monotonic()
    code = subprocess.call(command)
    sampler.halt.set()
    sampler.join(timeout=10)
    text = json.dumps({**sampler.report(time.monotonic() - started), "exit_code": code}, indent=1)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
    print(text)
    sys.exit(code)


if __name__ == "__main__":
    main()
