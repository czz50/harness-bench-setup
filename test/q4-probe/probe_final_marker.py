#!/usr/bin/env python3
"""Local-only mock-gateway lifecycle regression for hb_agent final settling.

No Runner, API key, or network model calls: the adapter talks to this loopback
server, and the child runs only a harmless Start-Sleep in the probe directory.
"""
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SETUP = Path(__file__).resolve().parents[2]
NODE = Path(os.environ["HB_NODE_EXE"]) if os.environ.get("HB_NODE_EXE") else Path("node")
PROBE_CWD = Path(__file__).resolve().parent
MARK = "@@HB_FINAL@@"
SCENARIO = sys.argv[1] if len(sys.argv) > 1 else "early"


def completion(content=None, tool_calls=None, reasoning=None, finish=None, usage=None):
    msg = {"role": "assistant", "content": content}
    if tool_calls:
        msg["tool_calls"] = tool_calls
    if reasoning:
        msg["reasoning_content"] = reasoning
    return {
        "id": "chatcmpl-probe",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": "probe-model",
        "choices": [{"index": 0, "message": msg, "finish_reason": finish or ("tool_calls" if tool_calls else "stop")}],
        "usage": usage or {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
    }


state = {"root": 0, "child": 0, "events": []}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_json(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.rstrip("/") == "/v1/models":
            self.send_json({"object": "list", "data": [{"id": "probe-model"}]})
        else:
            self.send_json({"error": {"message": "not found"}}, 404)

    def do_POST(self):
        n = int(self.headers.get("content-length", "0"))
        raw = self.rfile.read(n).decode("utf-8", "replace")
        body = json.loads(raw)
        child = ("You are a subagent delegated" in raw) or ("Agent lead sent a message:" in raw)
        msgs = body.get("messages", [])
        last = msgs[-1] if msgs else {}
        last_text = json.dumps(last.get("content", ""), ensure_ascii=False)
        tools = [t.get("function", {}).get("name") or t.get("name") for t in body.get("tools", [])]
        if child:
            state["child"] += 1
            c = state["child"]
            state["events"].append({"at": round(time.time(), 2), "who": "child", "n": c, "last": last_text[:100]})
            print(f"[probe] child request {c}; last={last_text[:90]}", flush=True)
            if c == 1:
                sleep_s = 4 if SCENARIO == "waiting" else 45
                arg = json.dumps({"description": "Harmless lifecycle probe sleep", "command": f"Start-Sleep -Seconds {sleep_s}; Write-Output child-done"}, ensure_ascii=False)
                self.send_json(completion(tool_calls=[{"id": f"call_child_{c}", "type": "function", "function": {"name": "pwsh", "arguments": arg}}]))
            else:
                self.send_json(completion(content="CHILD_FINISHED_OK"))
            return
        state["root"] += 1
        r = state["root"]
        state["events"].append({"at": round(time.time(), 2), "who": "root", "n": r, "last": last_text[:100], "tools": tools})
        print(f"[probe] root request {r}; tools={len(tools)} first={tools[:3]} last={last_text[:90]}", flush=True)
        if SCENARIO == "empty" and r == 1:
            # Mirror Q6: a reasoning-only completion cut after 8192 tokens,
            # with a misleading "stop" finish label and no visible output.
            self.send_json(completion(content=None, reasoning="long internal reasoning " * 200, finish="stop", usage={"prompt_tokens": 7000, "completion_tokens": 8192, "total_tokens": 15192}))
            return
        if r == 1:
            assert tools == ["subagent"], f"expected one-time orchestration narrowing, got {tools}"
            arg = json.dumps({"description": "Harmless slow probe", "name": "slow-probe", "prompt": "Run the harmless Start-Sleep probe command, then report completion."}, ensure_ascii=False)
            self.send_json(completion(tool_calls=[{"id": "call_root_1", "type": "function", "function": {"name": "subagent", "arguments": arg}}]))
        elif r == 2 and SCENARIO == "waiting":
            # Deliberately mirror Q1: this is a progress note, NOT an answer.
            self.send_json(completion(content="I've launched a slow-probe subagent. Waiting for its report."))
        else:
            label = "AFTER_CHILD_FINAL_OK" if SCENARIO == "waiting" and r >= 3 else "PROBE_FINAL_OK"
            self.send_json(completion(content=f"{MARK}\n{label}\n\nProbe evidence only."))


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    env = os.environ.copy()
    env["HB_AGENT_MODEL"] = "probe-model"
    prompt = "Lifecycle probe: this synthetic prompt is deliberately longer than two hundred and fifty characters so the one-time orchestration path is exercised. It is not a benchmark question. Please delegate one harmless slow probe and report the mock answer. Additional neutral words follow to remove any doubt about the length threshold used by this local regression test: lifecycle, background, committed, sentinel, completion, evidence, final, answer."
    t0 = time.monotonic()
    cmd = [str(NODE), str(SETUP / "hb_agent.mjs"), "--baseurl", f"http://127.0.0.1:{port}/v1", "--key", "probe-dummy-key", "prompt", prompt]
    timeout = 40 if SCENARIO in ("early", "empty") else 70
    proc = subprocess.Popen(cmd, cwd=str(PROBE_CWD), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    try:
        out, err = proc.communicate(timeout=timeout)
        elapsed = time.monotonic() - t0
    except subprocess.TimeoutExpired:
        elapsed = time.monotonic() - t0
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
        out, err = proc.communicate(timeout=10)
        print(f"TIMEOUT after {elapsed:.1f}s")
        print("STDERR", err[-2500:])
        server.shutdown()
        return 99
    print(f"elapsed={elapsed:.2f}s exit={proc.returncode}")
    print("STDERR_TAIL", err[-1200:])
    marker = "<hb_result>"
    if marker in out:
        payload = out.split(marker, 1)[1].split("</hb_result>", 1)[0].strip()
        result = json.loads(payload)
        answer = result.get("answer", "")
        print("ANSWER=", repr(answer))
        print("TRACE=", result.get("trace"))
        assert MARK not in answer, "sentinel leaked into reported answer"
        trace_path = Path(result["trace"])
        assert MARK not in trace_path.read_text(encoding="utf-8"), "sentinel leaked into trace"
        meta_path = trace_path.parent / "meta.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        print("META", json.dumps({k: meta.get(k) for k in ("success", "durationMs", "settledEarly", "settledBy", "rootFinalTurn", "completionProtocolInjected", "exitCode", "signal", "timeContextInjected", "orchestrationForced")}, ensure_ascii=False))
        if SCENARIO == "empty":
            assert answer.startswith("PROBE_FINAL_OK"), answer
            assert meta.get("success") is True, meta
            assert meta.get("lengthContinuationCount") == 1, meta
            assert meta.get("lengthContinuationReasons"), meta
            assert state["root"] == 2, state
        elif SCENARIO == "early":
            assert answer.startswith("PROBE_FINAL_OK"), answer
            assert meta.get("settledEarly") is True, meta
            assert meta.get("success") is True, meta
            assert elapsed < 35, f"child detach did not settle promptly: {elapsed}"
            assert state["root"] == 2, state
        else:
            assert answer.startswith("AFTER_CHILD_FINAL_OK"), answer
            assert meta.get("success") is True, meta
            assert state["root"] == 3, state
    else:
        print("NO_RESULT stdout=", out[-1500:])
        server.shutdown()
        return 1
    server.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
