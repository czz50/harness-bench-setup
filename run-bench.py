#!/usr/bin/env python3
"""Run harness-bench while feeding its printed per-task limit to hb_agent.

The Runner prints lines containing ``限时 <number> s`` before each task.  This
wrapper passes the output through unchanged, extracts that number, and atomically
writes it to a small file.  hb_agent reads the freshly written value only when
HB_AGENT_TIME_LIMIT_FILE is present (set by this wrapper for its child only).
Nothing is written into the model's system prompt or tool definitions.
"""
import codecs
import os
import re
import subprocess
import sys
from pathlib import Path

LIMIT_RE = re.compile(r"限时\s+([0-9]+(?:\.[0-9]+)?)\s*s")


def write_limit(path: Path, seconds: float) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(str(seconds), encoding="ascii")
    os.replace(tmp, path)


def consume_limit_lines(text: str, limit_file: Path) -> str:
    """Write the latest limit in *new* text; return the unconsumed suffix.

    Every occurrence is written, even if the numeric limit equals the previous
    task (preflight and the real question often both say 180 s).  The fresh
    mtime is what lets hb_agent distinguish the current task from a stale file.
    """
    while True:
        m = LIMIT_RE.search(text)
        if not m:
            break
        write_limit(limit_file, float(m.group(1)))
        text = text[m.end():]
    return text


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: python run-bench.py <harness-bench arguments...>", file=sys.stderr)
        return 2
    base = Path(os.environ["LOCALAPPDATA"]) / "HarnessBenchAgent"
    limit_file = base / "current-time-limit.txt"
    try:
        if limit_file.exists():
            limit_file.unlink()
    except OSError:
        pass
    env = os.environ.copy()
    env["HB_AGENT_TIME_LIMIT_FILE"] = str(limit_file)
    argv = ["harness-bench"] + sys.argv[1:]
    out = sys.stdout.buffer
    try:
        proc = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except FileNotFoundError:
        print("harness-bench not found on PATH", file=sys.stderr)
        return 127
    assert proc.stdout is not None
    dec = codecs.getincrementaldecoder("utf-8")("replace")
    pending = ""
    fd = proc.stdout.fileno()
    try:
        while True:
            chunk = os.read(fd, 4096)
            if not chunk:
                break
            out.write(chunk)
            out.flush()
            pending += dec.decode(chunk)
            pending = consume_limit_lines(pending, limit_file)
            if len(pending) > 4096:
                pending = pending[-4096:]
        pending += dec.decode(b"", final=True)
        consume_limit_lines(pending, limit_file)
    except KeyboardInterrupt:
        try:
            proc.terminate()
        except OSError:
            pass
    finally:
        try:
            proc.stdout.close()
        except OSError:
            pass
    return proc.wait()


if __name__ == "__main__":
    raise SystemExit(main())
