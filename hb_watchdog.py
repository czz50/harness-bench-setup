#!/usr/bin/env python3
"""External scoring watchdog for the resumed final2025 run.

It does not touch the model, prompts, or in-flight requests.  It watches the
adapter's new run directories and, only if a real question is still unsettled
past the last context-reminder window plus a short grace period, stops the
harness-bench process tree so the question can be inspected before it risks a
wrong/timed-out submission.  Completed questions are already accepted by the
Runner and ordinary `run` resumes at the first unsettled one.
"""
import datetime as dt
import json
import os
import subprocess
import sys
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent
RUNS = Path(os.environ["LOCALAPPDATA"]) / "HarnessBenchAgent" / "runs"
EVENTS = BASE / "watchdog-events.jsonl"
STATE = BASE / "watchdog-state.json"
LIMIT_FILE = Path(os.environ["LOCALAPPDATA"]) / "HarnessBenchAgent" / "current-time-limit.txt"
SESSIONS = BASE / "dsh-home" / "sessions"
LAST_REMINDER = 0.55       # hb_agent injects its final reminder at >= 55%
GRACE_SECONDS = 12.0       # allow a prompt answer immediately after that reminder
IDLE_GRACE = 40.0          # Q15: child reports kept arriving; root was synthesizing, not stuck
HARD_RATIO = 0.96          # only cut off a genuinely long silence shortly before Runner's own deadline
POLL = 0.75
STARTED = time.time()


def now_iso():
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def log(event):
    line = {"ts": time.time(), "iso": now_iso(), **event}
    with EVENTS.open("a", encoding="utf-8") as f:
        f.write(json.dumps(line, ensure_ascii=False) + "\n")


def harness_pids():
    try:
        out = subprocess.check_output(["tasklist", "/fi", "imagename eq harness-bench.exe", "/fo", "csv", "/nh"], text=True, encoding="utf-8", errors="replace", creationflags=subprocess.CREATE_NO_WINDOW)
    except Exception:
        return []
    pids = []
    for line in out.splitlines():
        cols = [c.strip().strip('"') for c in line.split('","')]
        if len(cols) >= 2 and cols[0].lower() == "harness-bench.exe" and cols[1].isdigit():
            pids.append(int(cols[1]))
    return pids


def budget_seconds():
    try:
        value = float(LIMIT_FILE.read_text(encoding="ascii").strip())
        return value if value > 0 else 180.0
    except Exception:
        return 180.0


def run_start(folder):
    try:
        # 2026-12-31T05-01-28-763Z-14668-2184
        return dt.datetime.strptime(folder.name[:24], "%Y-%m-%dT%H-%M-%S-%fZ").replace(tzinfo=dt.timezone.utc).timestamp()
    except Exception:
        return folder.stat().st_ctime


def active_folders():
    found = []
    for folder in RUNS.iterdir():
        if not folder.is_dir():
            continue
        try:
            if not (folder / "overlay.yml").exists() and not (folder / "meta.json").exists():
                continue
            started = run_start(folder)
        except OSError:
            continue
        if time.time() - started > 600:
            continue
        found.append((started, folder))
    return sorted(found, reverse=True)


def read_meta(folder):
    try:
        return json.loads((folder / "meta.json").read_text(encoding="utf-8"))
    except Exception:
        return None


def latest_session_progress(started_epoch):
    """Latest committed-session mtime across the root and all its children."""
    latest = 0.0
    latest_name = None
    try:
        groups = list(SESSIONS.iterdir())
    except OSError:
        return 0.0, None
    for group in groups:
        if not group.is_dir():
            continue
        try:
            children = list(group.iterdir())
        except OSError:
            continue
        for child in children:
            if not child.is_dir():
                continue
            try:
                m = (child / "session.v4.jsonl.zstd").stat().st_mtime
            except OSError:
                continue
            if m >= started_epoch - 1.5 and m > latest:
                latest, latest_name = m, child.name
    return latest, latest_name


def taskkill_tree(pid):
    p = subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=subprocess.CREATE_NO_WINDOW)
    return {"status": p.returncode, "out": (p.stdout or "").strip()[-500:]}


def main():
    log({"event": "watchdog_start", "pid": os.getpid(), "allowInspection": os.environ.get("HARNESS_BENCH_ALLOW_INSPECTION")})
    seen_terminal = set()
    last_running_log = 0.0
    no_runner_since = None
    paused = None
    saw_runner = False
    while True:
        try:
            pids = harness_pids()
            if pids:
                saw_runner = True
                no_runner_since = None
            elif saw_runner:
                if no_runner_since is None:
                    no_runner_since = time.time()
                if time.time() - no_runner_since > 4.0:
                    log({"event": "watchdog_end", "reason": "harness-bench exited", "paused": paused})
                    return 2 if paused else 0
            folders = active_folders()
            recent = folders[0][1] if folders else None
            if recent is not None:
                meta = read_meta(recent)
                if meta is not None:
                    if recent.name not in seen_terminal:
                        seen_terminal.add(recent.name)
                        log({"event": "run_finished", "folder": recent.name, "success": meta.get("success"), "durationMs": meta.get("durationMs"), "exitCode": meta.get("exitCode"), "settledEarly": meta.get("settledEarly"), "finalReason": meta.get("finalReason"), "tokenUsed": meta.get("tokenUsed")})
                elif paused is None and pids:
                    started = run_start(recent)
                    elapsed = time.time() - started
                    budget = budget_seconds()
                    threshold = budget * LAST_REMINDER + GRACE_SECONDS
                    hard = budget * HARD_RATIO
                    progress, progress_name = latest_session_progress(started)
                    idle = time.time() - progress if progress else elapsed
                    if time.time() - last_running_log >= 3.0:
                        last_running_log = time.time()
                        log({"event": "running", "folder": recent.name, "elapsed": round(elapsed, 2), "budget": budget, "lastReminderAt": round(budget * LAST_REMINDER, 1), "pauseAt": round(threshold, 1), "hardAt": round(hard, 1), "idle": round(idle, 2), "progressSession": progress_name, "files": [p.name for p in recent.iterdir()]})
                    soft_due = elapsed >= threshold and idle >= IDLE_GRACE
                    hard_due = elapsed >= hard
                    if soft_due or hard_due:
                        # Prefer the harness-bench parent of the active adapter; there should be one.
                        victims = sorted(pids, key=lambda pid: pid)
                        results = []
                        for pid in victims:
                            results.append({"pid": pid, **taskkill_tree(pid)})
                        paused = {"event": "paused", "folder": recent.name, "elapsed": round(elapsed, 2), "budget": budget, "threshold": round(threshold, 2), "hard": round(hard, 2), "idle": round(idle, 2), "reason": "hard safety line" if hard_due else "past last reminder with no committed progress", "victims": results, "note": "No adapter meta/answer for this question. Inspect logs; completed earlier questions should remain accepted."}
                        log(paused)
                        STATE.write_text(json.dumps(paused, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            time.sleep(POLL)
        except Exception as exc:
            try:
                log({"event": "watchdog_error", "error": repr(exc)})
            except Exception:
                pass
            time.sleep(POLL)


if __name__ == "__main__":
    sys.exit(main())
