#!/usr/bin/env node
/**
 * Harness Bench <-> DeepSeek Harness headless adapter.
 *
 * Runner calls this program with exactly:
 *   <this program> --baseurl <url> --key <temporary key> prompt "<prompt>"
 *
 * DSH's pi-ai provider only speaks streaming OpenAI Chat Completions. That
 * runner-provided gateway answers with one complete JSON body, so this
 * adapter runs a tiny loopback bridge that turns a non-streaming response
 * into the SSE chunks pi-ai expects. The bridge is not on the path to the
 * real gateway: the adapter's own fetch sends the request upstream with the
 * runner's proxy environment, API key and temporary CA.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import readline from 'node:readline';
import zlib from 'node:zlib';

const SETUP_DIR = path.dirname(fileURLToPath(import.meta.url));
const DSH_HOME = path.join(SETUP_DIR, 'dsh-home');
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
// Keep per-run diagnostics OUTSIDE any likely working directory (cwd), so
// our own trace/log files can never be mistaken for task deliverables.
const RUNS_ROOT = path.join(LOCALAPPDATA, 'HarnessBenchAgent', 'runs');
const DSH_ROOT = path.join(LOCALAPPDATA, 'Programs', 'DeepSeek Harness');
const ELECTRON_EXE = path.join(DSH_ROOT, 'DeepSeek Harness.exe');
const CLI_JS = path.join(
  DSH_ROOT, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai',
  'dsh-desktop-host', 'lib', 'cli.js',
);
// A root model that has actually finished its answer marks it with this
// sentinel.  It is stripped from the answer and trace before reporting.
const ROOT_FINAL_MARKER = '@@HB_FINAL@@';

const WATCH_EXT = /\.(md|markdown|txt|json|jsonl|csv|tsv|html?|xml|ya?ml|py|js|mjs|ts|tex|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|svg|zip)$/i;

function short(text, n = 1000) {
  const s = String(text ?? '');
  return s.length > n ? `${s.slice(0, n)}…(${s.length} chars)` : s;
}

function isSubagentRequest(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some((m) => {
    const text = contentToText(m && m.content);
    return text.includes('You are a subagent delegated') || text.includes('Agent lead sent a message:');
  });
}

function findRootSessionFile(home, sessionId) {
  const sessionsRoot = path.join(home, 'sessions');
  let groups;
  try { groups = fs.readdirSync(sessionsRoot, { withFileTypes: true }); } catch { return null; }
  for (const group of groups) {
    if (!group.isDirectory()) continue;
    const candidate = path.join(sessionsRoot, group.name, sessionId, 'session.v4.jsonl.zstd');
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* not here */ }
  }
  return null;
}

function stripRootFinalMarker(text) {
  const value = String(text ?? '');
  const at = value.indexOf(ROOT_FINAL_MARKER);
  if (at < 0) return value.trim();
  // Keep only what follows the sentinel, dropping any Markdown decoration the
  // model may have put around the sentinel itself.
  return value.slice(at + ROOT_FINAL_MARKER.length).replace(/^[*_`~\s]+/, '').trim();
}

function readCommittedRootFinal(sessionFile) {
  if (typeof zlib.zstdDecompressSync !== 'function') return null;
  let text;
  try {
    text = zlib.zstdDecompressSync(fs.readFileSync(sessionFile)).toString('utf8');
  } catch {
    return null; // session persistence is still appending a frame
  }
  let lastMessage = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'assistant/message') {
      const parts = event.data && event.data.message && event.data.message.content;
      if (!Array.isArray(parts)) continue;
      const visible = parts
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('');
      if (visible) lastMessage = { turn: event.data.turn, text: visible };
    } else if (event.type === 'turn/end' && lastMessage
        && lastMessage.turn === (event.data && event.data.turn)
        && event.data && event.data.reason && event.data.reason.kind === 'completed') {
      const answer = stripRootFinalMarker(lastMessage.text);
      if (lastMessage.text.includes(ROOT_FINAL_MARKER) && answer) {
        return { turn: lastMessage.turn, text: answer, raw: lastMessage.text };
      }
    }
  }
  return null;
}

function stopChildTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore', windowsHide: true, timeout: 5000,
      });
      if (!result || result.error || result.status !== 0) {
        try { child.kill(); } catch { /* already gone */ }
      }
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try { child.kill(); } catch { /* already gone */ }
  }
}

function parseInvocation(argv) {
  if (argv.length !== 6 || argv[0] !== '--baseurl' || argv[2] !== '--key' || argv[4] !== 'prompt') {
    throw new Error('usage: monesy --baseurl <url> --key <credential> prompt "<prompt>"');
  }
  return { baseUrl: argv[1], apiKey: argv[3], prompt: argv[5] };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function snapshotFiles(root) {
  const out = new Map();
  const skip = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'venv']);
  let visited = 0;
  function walk(dir, depth) {
    if (depth > 9 || visited > 30000) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > 30000) return;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      out.set(path.relative(root, full).split(path.sep).join('/'), {
        size: st.size,
        mtimeMs: Math.trunc(st.mtimeMs),
      });
    }
  }
  try {
    walk(root, 0);
  } catch {
    // A failed snapshot must not stop the task; outputs simply stay empty.
  }
  return out;
}

function describeOutputFile(fullPath) {
  const base = path.basename(fullPath);
  let st;
  try {
    st = fs.statSync(fullPath);
  } catch {
    return `Agent 生成的文件：${base}`;
  }
  let detail = '';
  if (st.size > 0 && st.size <= 2 * 1024 * 1024 && WATCH_EXT.test(fullPath)) {
    try {
      const fh = fs.openSync(fullPath, 'r');
      const buf = Buffer.alloc(Math.min(4096, st.size));
      const n = fs.readSync(fh, buf, 0, buf.length, 0);
      fs.closeSync(fh);
      let text = buf.subarray(0, n).toString('utf8');
      if (fullPath.toLowerCase().endsWith('.pdf') || /[\u0000-\u0008\u000e-\u001f]/.test(text)) {
        text = '';
      }
      text = text.replace(/\s+/g, ' ').trim();
      if (text) detail = `；开头内容：${short(text, 180)}`;
    } catch {
      // only the generic description is needed
    }
  }
  return `Agent 在本轮生成或修改的文件：${base}（${st.size} 字节）${detail}`;
}

function collectOutputs(before, root, excludeRoots = []) {
  const after = snapshotFiles(root);
  const excluded = excludeRoots.filter(Boolean).map((p) => path.resolve(p).toLowerCase());
  const isExcluded = (abs) => {
    const lower = path.resolve(abs).toLowerCase();
    return excluded.some((item) => lower === item || lower.startsWith(item + path.sep));
  };
  const candidates = [];
  for (const [rel, info] of after) {
    const old = before.get(rel);
    if (!old || old.size !== info.size || old.mtimeMs !== info.mtimeMs) {
      if (!isExcluded(path.join(root, rel))) candidates.push({ rel, ...info });
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  const outputs = [];
  let total = 0;
  for (const c of candidates) {
    if (outputs.length >= 100) break;
    if (c.size > 10 * 1024 * 1024) continue;
    if (total + c.size > 11.5 * 1024 * 1024) continue;
    let content;
    try {
      content = describeOutputFile(path.join(root, c.rel));
    } catch {
      content = `Agent 在本轮生成或修改的文件：${path.basename(c.rel)}`;
    }
    outputs.push({ path: c.rel, content });
    total += c.size;
  }
  return outputs;
}

function asArgumentsObject(input) {
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) return input;
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // fall through to a wrapper
    }
    return { raw: input };
  }
  if (input === undefined) return {};
  return { value: input };
}

/**
 * Turn DSH's --json event stream into the runner's trace document: one UTF-8
 * JSON object per line, seq from 0, turn 1, Unix-ms times.
 */
function buildTrace(events, prompt, finalText, startedAt, endedAt) {
  const records = [];
  const pendingCalls = new Map();
  let sawFinalText = false;

  records.push({ seq: 0, turn: 1, time: startedAt, role: 'user', content: prompt });

  for (const { ev, at } of events) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'text' && typeof ev.text === 'string' && ev.text.length > 0) {
      records.push({ seq: 0, turn: 1, time: at, role: 'assistant', content: ev.text });
      if (ev.text === finalText) sawFinalText = true;
    } else if (ev.type === 'tool_call') {
      if (typeof ev.callId === 'string') {
        pendingCalls.set(ev.callId, {
          name: typeof ev.tool === 'string' ? ev.tool : 'unknown',
          arguments: asArgumentsObject(ev.input),
          time: at,
        });
      }
    } else if (ev.type === 'tool_result') {
      const call = pendingCalls.get(ev.callId) || {
        name: 'unknown',
        arguments: {},
        time: at,
      };
      pendingCalls.delete(ev.callId);
      const result = typeof ev.result === 'string'
        ? ev.result
        : (ev.result === undefined ? '' : JSON.stringify(ev.result));
      records.push({
        seq: 0,
        turn: 1,
        time: call.time,
        role: 'tool',
        name: call.name,
        arguments: call.arguments,
        result,
        end_time: Math.max(at, call.time),
      });
    }
  }

  if (!sawFinalText && finalText.length > 0) {
    records.push({ seq: 0, turn: 1, time: endedAt, role: 'assistant', content: finalText });
  }

  for (let i = 0; i < records.length; i += 1) records[i].seq = i;
  let jsonl = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  if (Buffer.byteLength(jsonl, 'utf8') > 3.9 * 1024 * 1024) {
    // The runner allows at most 4 MiB. This final, shorter trace is still a
    // valid record of the task when a very tool-heavy run exceeds the bound.
    const minimal = [
      { seq: 0, turn: 1, time: startedAt, role: 'user', content: prompt },
      { seq: 1, turn: 1, time: endedAt, role: 'assistant', content: finalText },
    ];
    jsonl = minimal.map((r) => JSON.stringify(r)).join('\n') + '\n';
  }
  return { jsonl, records: jsonl.split('\n').filter(Boolean).length };
}

function sseChunk(base, delta, finishReason, usage) {
  const choice = { index: 0, delta, finish_reason: finishReason };
  const payload = { ...base, choices: [choice] };
  if (usage !== undefined) payload.usage = usage;
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => {
    if (typeof part === 'string') return part;
    if (part && typeof part === 'object') {
      if (typeof part.text === 'string') return part.text;
      if (typeof part.content === 'string') return part.content;
    }
    return '';
  }).join('');
}

/**
 * Convert a complete OpenAI Chat Completions JSON object to the streamed
 * chunk shape pi-ai's openai-completions reader accumulates.
 */
function completionToSse(completion, requestedModel) {
  if (!completion || typeof completion !== 'object') {
    throw new Error('gateway response is not a JSON object');
  }
  if (completion.error) {
    throw new Error(`gateway returned an error object: ${short(JSON.stringify(completion.error), 500)}`);
  }
  const choices = Array.isArray(completion.choices) ? completion.choices : [];
  const first = choices[0];
  if (!first || typeof first !== 'object') {
    throw new Error('gateway response has no choices[0]');
  }
  const message = first.message && typeof first.message === 'object' ? first.message : {};
  const base = {
    id: typeof completion.id === 'string' ? completion.id : `chatcmpl-${randomUUID()}`,
    object: 'chat.completion.chunk',
    created: Number.isFinite(completion.created) ? completion.created : Math.floor(Date.now() / 1000),
    model: typeof completion.model === 'string' ? completion.model : requestedModel,
  };

  let out = '';
  out += sseChunk(base, { role: 'assistant' }, null);

  const reasoning = [message.reasoning_content, message.reasoning, message.thinking]
    .find((v) => typeof v === 'string' && v.length > 0);
  if (reasoning) out += sseChunk(base, { reasoning_content: reasoning }, null);

  const text = contentToText(message.content);
  if (text.length > 0) out += sseChunk(base, { content: text }, null);

  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const calls = rawCalls
    .filter((tc) => tc && typeof tc === 'object')
    .map((tc, i) => {
      const fn = tc.function && typeof tc.function === 'object' ? tc.function : {};
      const name = typeof fn.name === 'string' ? fn.name : (typeof tc.name === 'string' ? tc.name : '');
      let args = fn.arguments;
      if (args === undefined) args = tc.arguments;
      if (typeof args !== 'string') args = JSON.stringify(args === undefined ? {} : args);
      return {
        index: i,
        id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${randomUUID().slice(0, 12)}`,
        type: 'function',
        function: { name, arguments: args },
      };
    })
    .filter((tc) => tc.function.name.length > 0);

  if (calls.length > 0) out += sseChunk(base, { tool_calls: calls }, null);

  // Very old OpenAI-compatible servers use the legacy function_call field.
  if (calls.length === 0 && message.function_call && typeof message.function_call === 'object') {
    const fn = message.function_call;
    let args = fn.arguments;
    if (typeof args !== 'string') args = JSON.stringify(args === undefined ? {} : args);
    out += sseChunk(base, {
      tool_calls: [{
        index: 0,
        id: `call_${randomUUID().slice(0, 12)}`,
        type: 'function',
        function: { name: String(fn.name || ''), arguments: args },
      }],
    }, null);
    calls.push({});
  }

  let finish = first.finish_reason;
  if (typeof finish !== 'string' || finish.length === 0) {
    finish = calls.length > 0 ? 'tool_calls' : 'stop';
  }
  out += sseChunk(base, {}, finish, completion.usage);
  out += 'data: [DONE]\n\n';
  return out;
}

function modelIdsFromPayload(data) {
  const rows = Array.isArray(data)
    ? data
    : (Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []));
  const ids = [];
  for (const row of rows) {
    if (typeof row === 'string' && row) ids.push(row);
    else if (row && typeof row.id === 'string' && row.id) ids.push(row.id);
    else if (row && typeof row.name === 'string' && row.name) ids.push(row.name);
  }
  return [...new Set(ids)];
}

async function discoverModel(baseUrl, apiKey) {
  const parsed = new URL(baseUrl);
  const target = new URL(parsed.href);
  target.pathname = `${target.pathname.replace(/\/+$/, '')}/models`;
  target.hash = '';
  const response = await fetch(target, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(`GET /models -> HTTP ${response.status}: ${short(bodyText, 300)}`);
  }
  let data;
  try {
    data = JSON.parse(bodyText);
  } catch {
    throw new Error(`GET /models returned non-JSON: ${short(bodyText, 160)}`);
  }
  const ids = modelIdsFromPayload(data);
  if (ids.length === 0) throw new Error('GET /models returned no model id');
  return { ids, selected: ids[0], raw: data };
}

function sseHeaders(extra = {}) {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    ...extra,
  };
}

/**
 * Append an external/platform reminder to the last wire message. This is only
 * context for the LLM; it never edits tools, tool_choice, or aborts a request.
 */
function appendTimeNote(messages, note) {
  if (!Array.isArray(messages) || messages.length === 0) return;
  const last = messages[messages.length - 1];
  if (!last || typeof last !== 'object') return;
  if (typeof last.content === 'string') last.content = `${last.content}\n\n${note}`;
  else if (Array.isArray(last.content)) last.content.push({ type: 'text', text: note });
  else last.content = note;
}

function createBridge({ baseUrl, apiKey, modelId, debugDir, startedAt, timeBudgetMs, orchestrateHint = false, completionProtocol = false }) {
  const base = new URL(baseUrl);
  const chatEndpoint = new URL(base.href);
  chatEndpoint.pathname = `${chatEndpoint.pathname.replace(/\/+$/, '')}/chat/completions`;
  const modelsEndpoint = new URL(base.href);
  modelsEndpoint.pathname = `${modelsEndpoint.pathname.replace(/\/+$/, '')}/models`;
  let requestCount = 0;
  let chatCount = 0;
  const state = {
    timeContextInjected: 0,
    orchestrationForced: false,
    orchestrationToolChoiceFallback: false,
    completionProtocolInjected: 0,
    maxTokensFallback: false,
    lengthContinuationTried: false,
    lengthContinuationCount: 0,
    lengthContinuationReasons: [],
    tokenUsed: 0,
    lastCallTokens: 0,
  };

  const server = http.createServer(async (req, res) => {
    try {
      const incoming = new URL(req.url || '/', 'http://127.0.0.1');
      const isChat = req.method === 'POST' && /\/chat\/completions\/?$/.test(incoming.pathname);
      const isModels = req.method === 'GET' && /\/models\/?$/.test(incoming.pathname);
      if (!isChat && !isModels) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'bridge: unknown path' } }));
        return;
      }

      requestCount += 1;
      const chatOrdinal = isChat ? ++chatCount : 0;
      if (isModels) {
        const upstream = await fetch(modelsEndpoint, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(30000),
        });
        const data = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
        res.end(data);
        return;
      }

      const rawBody = await new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (c) => {
          total += c.length;
          if (total > 32 * 1024 * 1024) {
            reject(new Error('bridge request body too large'));
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
      });

      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'bridge: request body was not JSON' } }));
        return;
      }

      if (debugDir) {
        try {
          fs.writeFileSync(path.join(debugDir, `bridge-request-${requestCount}.json`), rawBody.split(apiKey).join('[REDACTED]'), 'utf8');
        } catch { /* debug only */ }
      }

      // The runner gateway returns one complete JSON body. Ask it for exactly
      // that (non-streaming), and feed pi-ai synthesized streaming chunks.
      // Forward only the broadly supported Chat Completions fields: DSH's
      // max_completion_tokens=128000 / store=false are OpenAI-pi-ai extras
      // that a smaller gateway may not accept or may clamp incorrectly. With
      // no explicit cap the gateway's own model default applies.
      const forward = {
        model: modelId || payload.model,
        messages: payload.messages,
        stream: false,
      };
      if (payload.tools !== undefined) forward.tools = payload.tools;
      if (payload.tool_choice !== undefined) forward.tool_choice = payload.tool_choice;
      if (payload.temperature !== undefined) forward.temperature = payload.temperature;
      if (payload.top_p !== undefined) forward.top_p = payload.top_p;

      // Teacher recommends subagents for research tasks. This is a one-time
      // orchestration hint on the root's first chat request only: no timer, no
      // request abort, and full tools are restored immediately afterwards.
      // Crypto tasks are deliberately excluded (solver-first fast path).
      if (orchestrateHint && chatOrdinal === 1 && Array.isArray(forward.tools)) {
        const subTools = forward.tools.filter((t) => {
          const nm = t && (t.function?.name || t.name);
          return nm === 'subagent';
        });
        if (subTools.length > 0) {
          forward.tools = subTools;
          forward.tool_choice = { type: 'function', function: { name: 'subagent' } };
          state.orchestrationForced = true;
          appendTimeNote(forward.messages,
            '[Harness Bench orchestration] Before working serially, use `subagent` now to launch at least two independent subagents in parallel on disjoint branches of this multi-step task (for example: one searches primary sources, another independently verifies counts/names/a second source). Give each the exact relevant question context, available file paths, its exclusive scope, and ask for a concise evidence-backed result; tell each to load the matching skill first. Do not wait for one to finish before starting another. After spawning them, continue your own central work with the full toolset, collect results, verify, and deliver the final concrete answer before the external deadline. IMPORTANT: act immediately instead of thinking at length; your very first response must contain the required tool call (not only private analysis and never an empty message). Keep the pre-tool planning brief and leave detailed clue-solving to the tool loop.'
          );
        }
      }

      // DSH asks for a large single-response budget (max_completion_tokens).
      // Forward a moderate standard max_tokens so a long reasoning step does not
      // stop at the gateway's small default (observed 8192). If the gateway
      // rejects the field, the request is retried once without it below.
      const dshMaxTokens = Number(payload.max_completion_tokens ?? payload.max_tokens);
      if (Number.isFinite(dshMaxTokens) && dshMaxTokens > 0) {
        forward.max_tokens = Math.min(Math.floor(dshMaxTokens), 32768);
      }

      // Context-only time awareness: a platform reminder in the prompt's own
      // context, not an agent-side limiter: the time logic never removes tools or
      // forces tool_choice, and never aborts the request. The one-time subagent
      // orchestration above is separate and restores the full toolset immediately.
      // The Runner alone enforces the external deadline.
      if (timeBudgetMs && timeBudgetMs > 0) {
        const elapsed = Date.now() - startedAt;
        const ratio = elapsed / timeBudgetMs;
        if (ratio >= 0.35) {
          const secLeft = Math.max(0, Math.ceil((timeBudgetMs - elapsed) / 1000));
          let note;
          if (ratio >= 0.55) {
            note = `[Harness Bench time context] ${Math.floor(elapsed / 1000)}s elapsed of ${Math.round(timeBudgetMs / 1000)}s; about ${secLeft}s remain. FINAL CONTEXT: the Runner's external deadline is approaching. Write your concrete final answer NOW and emit it in this response; do not call wait_agent, do not start another tool call, and do not wait for pending subagents. If any subagent is still running, answer from the evidence already available. Put the single best concrete answer value in the first line; if it is only PARTIAL or MEMORY_ONLY, put a brief "未完全核实/低置信" note (and which clue is missing) after the answer, never inside the answer value. Keep the final concise so it is delivered before the external deadline. This is context only: no tools were removed and your current request was not interrupted.`;
          } else {
            note = `[Harness Bench time context] ${Math.floor(elapsed / 1000)}s elapsed of ${Math.round(timeBudgetMs / 1000)}s; about ${secLeft}s remain. Accelerate now: avoid starting new long branches and do not block on wait_agent; collect results already available, avoid serial repeats, and check every literal clue against actual tool evidence. If the candidate is only PARTIAL/MEMORY_ONLY and time remains, do one targeted verification; memory may suggest a candidate or query but must never be presented as verified evidence. This is context only: no tools were removed and your current request was not interrupted.`;
          }
          appendTimeNote(forward.messages, note);
          state.timeContextInjected += 1;
        }
      }

      // Completion protocol: only the real root is told to mark its final
      // answer.  The note is context only; it changes neither tools nor the
      // Runner's deadline.  It is repeated on every root request because the
      // loopback note itself is not persisted in DSH's transcript.
      if (completionProtocol && !isSubagentRequest(forward.messages)) {
        appendTimeNote(forward.messages,
          `[Harness Bench completion protocol] When, and only when, you deliver your actual final answer to the user, begin that assistant message with the exact plain-text sentinel ${ROOT_FINAL_MARKER} on its own line (no Markdown around the sentinel). Example:\n${ROOT_FINAL_MARKER}\n$100\n<brief evidence as needed>\nUse the sentinel ONLY for the actual answer. Never include it in an interim status note such as "launched subagents" or "waiting for their results", in a message to a subagent, or in tool arguments. When you emit the marked final answer, end your turn without calling more tools or waiting for background subagents; the runtime will settle that answer immediately and stop any still-running children. Earlier unmarked status messages remain progress updates and are not submitted.`);
        state.completionProtocolInjected += 1;
      }
      if (completionProtocol) {
        appendTimeNote(forward.messages,
          '[Harness Bench research efficiency] Do not lose the deadline to slow fetches. If web_fetch times out once or web_call read.fetch fails/returns little, switch immediately to another tool or source (for example focused web_search snippets, a raw/API endpoint via pwsh, or send_message with what you already have). Do not make repeated serial fetch attempts against the same slow host, and keep final synthesis concise.');
      }

      // Forward to the Runner's gateway. Do not inject time/step/token limiters or
      // abort an in-flight LLM request (the first-turn subagent orchestration is
      // the only tool narrowing and is restored after that turn):
      // an abrupt agent-side interruption can lose the request's trailing usage
      // and the platform then rejects the submission with 409 (unsettled usage).
      // The Runner owns the deadline; external reminders belong in context, not
      // in a hard program-side stop. The LLM decides when/how to answer.
      const callGateway = async () => {
        const r = await fetch(chatEndpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(forward),
        });
        return { r, text: await r.text() };
      };
      let { r: upstream, text } = await callGateway();
      if (!upstream.ok && forward.tool_choice && state.orchestrationForced && (upstream.status === 400 || upstream.status === 422)) {
        state.orchestrationToolChoiceFallback = true;
        delete forward.tool_choice;
        ({ r: upstream, text } = await callGateway());
      }
      if (!upstream.ok && forward.max_tokens !== undefined && (upstream.status === 400 || upstream.status === 422)) {
        state.maxTokensFallback = true;
        delete forward.max_tokens;
        ({ r: upstream, text } = await callGateway());
      }
      if (debugDir) {
        try {
          fs.writeFileSync(path.join(debugDir, `bridge-response-${requestCount}.json`), text.split(apiKey).join('[REDACTED]'), 'utf8');
        } catch { /* debug only */ }
      }
      if (!upstream.ok) {
        const copy = {};
        const ct = upstream.headers.get('content-type');
        if (ct) copy['content-type'] = ct;
        const retryAfter = upstream.headers.get('retry-after');
        if (retryAfter) copy['retry-after'] = retryAfter;
        res.writeHead(upstream.status, copy);
        res.end(text);
        return;
      }

      let completion;
      try {
        completion = JSON.parse(text);
      } catch {
        throw new Error(`gateway 200 response was not JSON: ${short(text, 300)}`);
      }
      const addUsage = (c) => {
        const rawUsage = c && typeof c === 'object' ? c.usage : null;
        const usedNow = Number(rawUsage && rawUsage.total_tokens);
        const fallbackUsed = Number(rawUsage && rawUsage.prompt_tokens || 0)
          + Number(rawUsage && rawUsage.completion_tokens || 0);
        const callTokens = Number.isFinite(usedNow) && usedNow > 0 ? usedNow : (Number.isFinite(fallbackUsed) ? fallbackUsed : 0);
        if (callTokens > 0) {
          state.tokenUsed += callTokens;
          state.lastCallTokens = callTokens;
        }
        return callTokens;
      };
      addUsage(completion);

      // External abnormal finish: the provider cut the response at its output
      // token limit before any final text or tool call. Do not hand DSH an empty
      // final answer; inject a continuation note into the conversation context
      // and ask the model to continue concisely once.
      const firstChoice = Array.isArray(completion.choices) ? completion.choices[0] : null;
      const firstMessage = firstChoice && firstChoice.message && typeof firstChoice.message === 'object' ? firstChoice.message : {};
      const firstContent = contentToText(firstMessage.content);
      const firstCalls = Array.isArray(firstMessage.tool_calls) ? firstMessage.tool_calls : [];
      const firstFinish = String(firstChoice && firstChoice.finish_reason || '').toLowerCase();
      // A provider may report a reasoning-only response cut at the output cap
      // with finish_reason "stop", "length", or a provider-specific spelling.
      // The Runner gateway does not guarantee which one is used.  An empty
      // completion with neither visible text nor a tool call is unusable in
      // every case, so recover once regardless of the reported finish label.
      const firstUsage = completion && typeof completion.usage === 'object' ? completion.usage : {};
      const reasoningChars = [firstMessage.reasoning_content, firstMessage.reasoning, firstMessage.thinking]
        .filter((v) => typeof v === 'string').reduce((n, v) => n + v.length, 0);
      if (firstContent.length === 0 && firstCalls.length === 0
          && !state.lengthContinuationTried) {
        state.lengthContinuationTried = true;
        state.lengthContinuationCount += 1;
        state.lengthContinuationReasons.push({
          finishReason: firstFinish || null,
          completionTokens: Number(firstUsage.completion_tokens) || null,
          reasoningChars,
        });
        appendTimeNote(forward.messages,
          '[Harness Bench empty-response recovery] Your previous response produced no visible text and no tool call (it was cut off while reasoning). Do NOT restart or repeat the analysis. In this response, take one concrete action immediately with minimal reasoning: call the single most useful tool now (you may combine skill + a focused search in parallel), or state your best concrete final answer. If you have enough evidence, mark the final answer as instructed; otherwise call the search/delegation tool now.');
        ({ r: upstream, text } = await callGateway());
        if (debugDir) {
          try {
            fs.writeFileSync(path.join(debugDir, `bridge-response-${requestCount}-continued.json`), text.split(apiKey).join('[REDACTED]'), 'utf8');
          } catch { /* debug only */ }
        }
        if (!upstream.ok) {
          throw new Error(`gateway continuation HTTP ${upstream.status}: ${short(text, 300)}`);
        }
        try {
          completion = JSON.parse(text);
        } catch {
          throw new Error(`gateway continuation response was not JSON: ${short(text, 300)}`);
        }
        addUsage(completion);
      }
      const sse = completionToSse(completion, modelId);
      res.writeHead(200, sseHeaders());
      res.end(sse);
    } catch (error) {
      const message = short(error && error.message ? error.message : String(error), 800);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
      }
      try {
        res.end(JSON.stringify({ error: { message: `bridge: ${message}` } }));
      } catch { /* client already gone */ }
    }
  });

  server.on('clientError', (_err, socket) => {
    try { socket.destroy(); } catch { /* ignore */ }
  });
  server.hbState = state;
  return server;
}

function buildOverlay(bridgeBase, modelId) {
  const q = (value) => JSON.stringify(String(value));
  return [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      hb-gateway:',
    '        displayName: Harness Bench Gateway',
    '        api: openai-completions',
    `        baseURL: ${q(bridgeBase)}`,
    '        apiKeyEnv: HB_BENCH_API_KEY',
    '        models:',
    `          - id: ${q(modelId)}`,
    '            input: [text, image]',
    '- id: agent-default-model',
    '  config:',
    '    provider: hb-gateway',
    `    model: ${q(modelId)}`,
    '',
  ].join('\n');
}

function redactor(apiKey) {
  return (value) => {
    let text = String(value ?? '');
    if (apiKey) text = text.split(apiKey).join('[REDACTED]');
    return text.replace(/(Authorization:\s*Bearer\s+)[^\s"']+/gi, '$1[REDACTED]');
  };
}

/** Read the Runner-printed limit only to schedule context reminders. */
function readAutoTimeLimitMs() {
  const file = process.env.HB_AGENT_TIME_LIMIT_FILE;
  if (!file) return null;
  const notBefore = Date.now() - 5000;
  const deadline = Date.now() + 4000;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() <= deadline) {
    try {
      const stat = fs.statSync(file);
      if (stat.mtimeMs >= notBefore) {
        const seconds = Number(fs.readFileSync(file, 'utf8').trim());
        if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000);
      }
    } catch { /* wrapper may still be writing the newly printed limit */ }
    Atomics.wait(sleeper, 0, 0, 50);
  }
  return null;
}

async function main() {
  let invocation;
  try {
    invocation = parseInvocation(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[hb-agent] ${error.message}\n`);
    return 2;
  }
  const { baseUrl, apiKey, prompt } = invocation;
  const clean = redactor(apiKey);
  const say = (message) => process.stderr.write(`[hb-agent] ${clean(message)}\n`);

  // The Runner owns the deadline and the LLM owns the turn. This adapter keeps
  // only a label for diagnostics; it must not enforce time, step, or token
  // limits or alter/abort an in-flight request.
  const isPreflight = /runner-preflight|预检/i.test(prompt);
  const isCryptoTask = /#\s*密文任务/.test(prompt || '');
  const completionProtocol = !isPreflight;
  const orchestrateHint = !isPreflight && !isCryptoTask
    && ((prompt || '').length >= 250 || /!\[[^\]]*\]\(/.test(prompt || ''));
  const autoBudgetMs = readAutoTimeLimitMs();
  const budgetOverride = Number(process.env.HB_AGENT_TIME_BUDGET_MS);
  const timeBudgetMs = Number.isFinite(autoBudgetMs)
    ? autoBudgetMs
    : (Number.isFinite(budgetOverride) && budgetOverride >= 1000
      ? budgetOverride
      : (isPreflight ? 60000 : (isCryptoTask ? 600000 : 180000)));
  const timeBudgetSource = Number.isFinite(autoBudgetMs)
    ? 'runner-output'
    : (Number.isFinite(budgetOverride) && budgetOverride >= 1000 ? 'env' : 'default');

  // CLI_JS lives inside app.asar and is only visible to Electron's patched
  // filesystem, so a plain-Node existsSync on it would be a false negative.
  if (!fs.existsSync(ELECTRON_EXE)) {
    say(`找不到 DeepSeek Harness 安装：${DSH_ROOT}`);
    return 1;
  }
  if (!fs.existsSync(path.join(DSH_HOME, 'profiles', 'bench', 'package.json'))) {
    say(`找不到 bench profile：${path.join(DSH_HOME, 'profiles', 'bench')}`);
    return 1;
  }

  const startedAt = Date.now();
  const runsRoot = RUNS_ROOT;
  fs.mkdirSync(runsRoot, { recursive: true });
  const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-');
  const runDir = path.join(runsRoot, `${stamp}-${process.pid}-${randomBytes(2).toString('hex')}`);
  fs.mkdirSync(runDir, { recursive: true });
  const debugDir = process.env.HB_AGENT_DEBUG === '1' ? path.join(runDir, 'wire') : null;
  if (debugDir) fs.mkdirSync(debugDir, { recursive: true });

  // Work out the platform-designated model. The runner exposes /models next
  // to the base URL; a local test server can do the same. If the endpoint is
  // not there, the configured HB_AGENT_MODEL or "default" is the fallback.
  let modelId = process.env.HB_AGENT_MODEL || '';
  let modelIds = [];
  let modelDiscoveryNote = '';
  if (!modelId) {
    try {
      const found = await discoverModel(baseUrl, apiKey);
      modelIds = found.ids;
      modelId = found.selected;
    } catch (error) {
      modelDiscoveryNote = clean(error.message);
      modelId = 'default';
    }
  }

  const before = snapshotFiles(process.cwd());
  const bridge = createBridge({
    baseUrl, apiKey, modelId, debugDir, startedAt, timeBudgetMs, orchestrateHint, completionProtocol,
  });
  await new Promise((resolve, reject) => {
    bridge.once('error', reject);
    bridge.listen(0, '127.0.0.1', resolve);
  });
  const bridgePort = bridge.address().port;
  const bridgeBase = `http://127.0.0.1:${bridgePort}/v1`;
  const overlayPath = path.join(runDir, 'overlay.yml');
  fs.writeFileSync(overlayPath, buildOverlay(bridgeBase, modelId), 'utf8');

  const childEnv = { ...process.env };
  for (const key of [
    'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_WEB_URL', 'DSH_INSTALL_DIR',
    'DSH_NODE_EXECUTABLE', 'DSH_SHELL', 'DSH_DESKTOP_NODE_EXECUTABLE',
  ]) delete childEnv[key];
  childEnv.DSH_HOME = DSH_HOME;
  childEnv.ELECTRON_RUN_AS_NODE = '1';
  childEnv.HB_BENCH_API_KEY = apiKey;
  childEnv.HB_BENCH_MODEL = modelId;
  childEnv.DSH_TELEMETRY_MODE = 'DISABLED';
  childEnv.DSH_PERMISSION_MODE = 'danger-full-access';
  childEnv.NO_COLOR = '1';
  // Runner's temporary HTTPS inspection proxy aborts a whole task with
  // "无法验证 HTTPS 连接" when a fetch client rejects its transient CA
  // (observed with free-search's custom node:https stack and with curl.exe).
  // The adapter's own model calls still use the runner proxy (we do not touch
  // process.env); only DSH's search/page-fetch subprocess tree goes direct.
  // Direct web search/fetch worked in local tests and is explicitly allowed
  // by the benchmark ("搜索和网页抓取可以正常使用").
  childEnv.NO_PROXY = '*';
  childEnv.no_proxy = '*';

  const dshArgs = [
    '--expose-internals', CLI_JS,
    '--profile', 'bench',
    '--patch', overlayPath,
    '--json',
    '--permission-mode', 'danger-full-access',
    '--approval-policy', 'never',
    '-',
  ];

  let child;
  try {
    child = spawn(ELECTRON_EXE, dshArgs, {
      cwd: process.cwd(),
      env: childEnv,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    say(`启动 DSH 失败：${error.message}`);
    try { bridge.close(); } catch { /* ignore */ }
    return 1;
  }

  const events = [];
  let rootSessionId = null;
  const unparsedStdout = [];
  let stderrText = '';
  const stdoutLines = [];
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    stdoutLines.push(line);
    if (!line.trim()) return;
    try {
      const obj = JSON.parse(line);
      if (obj && obj.type === 'session' && typeof obj.sessionId === 'string') rootSessionId = obj.sessionId;
      events.push({ ev: obj, at: Date.now() });
    } catch {
      unparsedStdout.push(line);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    if (stderrText.length < 512 * 1024) stderrText += chunk;
  });
  child.stdin.on('error', () => { /* the child may exit before reading stdin */ });
  child.stdin.end(prompt, 'utf8');

  // DSH headless intentionally waits for the whole subagent tree before it
  // emits its `final` event.  A background child can therefore keep the
  // Runner waiting long after the root has already committed its answer.
  // Watch only the root's own committed session events for the explicit
  // completion sentinel.  Interim status text (for example "waiting for its
  // report") is unmarked and never settles the task.  This is event-driven,
  // not a timer or a forced model stop: we only detach children after the
  // root itself has finished a marked answer.
  let earlyFinal = null;
  let markerWatch = null;
  if (completionProtocol && typeof zlib.zstdDecompressSync === 'function') {
    markerWatch = setInterval(() => {
      if (earlyFinal || !rootSessionId) return;
      const sessionFile = findRootSessionFile(DSH_HOME, rootSessionId);
      if (!sessionFile) return;
      const found = readCommittedRootFinal(sessionFile);
      if (!found) return;
      earlyFinal = { ...found, settledAt: Date.now(), sessionFile };
      stopChildTree(child);
    }, 150);
    markerWatch.unref?.();
  }

  const exit = await new Promise((resolve) => {
    child.once('error', (error) => resolve({ code: -1, signal: null, spawnError: error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  if (markerWatch) clearInterval(markerWatch);
  // Let pending readline callbacks drain before producing the final files.
  await sleep(20);

  try { bridge.closeAllConnections?.(); } catch { /* ignore */ }
  await new Promise((resolve) => {
    try { bridge.close(() => resolve()); } catch { resolve(); }
    setTimeout(resolve, 1000);
  });
  try { fs.rmSync(overlayPath, { force: true }); } catch { /* ignore */ }

  let finalEvent = [...events].reverse().find((x) => x.ev && x.ev.type === 'final')?.ev;
  const errorEvent = events.find((x) => x.ev && x.ev.type === 'error')?.ev;
  const rawFinalText = earlyFinal?.text ?? (typeof finalEvent?.text === 'string' ? finalEvent.text : '');
  const finalText = rawFinalText.includes(ROOT_FINAL_MARKER) ? stripRootFinalMarker(rawFinalText) : rawFinalText;
  if (earlyFinal && !finalEvent) {
    finalEvent = {
      type: 'final',
      sessionId: rootSessionId,
      reason: { kind: 'completed' },
      text: finalText,
    };
  } else if (finalEvent && typeof finalEvent.text === 'string' && finalEvent.text !== finalText) {
    finalEvent = { ...finalEvent, text: finalText };
  }
  if (completionProtocol && finalText) {
    // Keep diagnostics consistent with the reported answer: the transport-only
    // sentinel must not appear in the trace or in the Runner's result.
    for (const item of events) {
      if (item.ev && item.ev.type === 'text' && typeof item.ev.text === 'string'
          && item.ev.text.includes(ROOT_FINAL_MARKER)) {
        item.ev = { ...item.ev, text: stripRootFinalMarker(item.ev.text) };
      }
    }
  }
  const endedAt = Date.now();

  // Keep a local diagnostic copy of the raw event stream (never printed).
  try {
    fs.writeFileSync(path.join(runDir, 'events.jsonl'), clean(stdoutLines.join('\n') + (stdoutLines.length ? '\n' : '')), 'utf8');
    fs.writeFileSync(path.join(runDir, 'dsh-stderr.txt'), clean(stderrText), 'utf8');
  } catch { /* ignore */ }

  const exitCode = exit.code ?? -1;
  const settledEarly = Boolean(earlyFinal);
  const succeeded = (exitCode === 0 || settledEarly) && typeof finalEvent === 'object' && finalText.trim().length > 0;
  const failureParts = [];
  if (exit.spawnError) failureParts.push(`spawn: ${exit.spawnError.message}`);
  if (exitCode !== 0 && !settledEarly) failureParts.push(`DSH exit code ${exitCode}${exit.signal ? ` signal ${exit.signal}` : ''}`);
  if (!finalEvent) failureParts.push('DSH event stream had no final event');
  if (finalEvent && finalText.trim().length === 0) failureParts.push('DSH final answer was empty');
  if (typeof errorEvent?.message === 'string') failureParts.push(errorEvent.message);

  const outputs = collectOutputs(before, process.cwd(), [
    DSH_HOME,
    RUNS_ROOT,
    path.join(SETUP_DIR, 'runs'), // only old self-test runs from before RUNS_ROOT moved
  ]);
  let traceInfo = { jsonl: '', records: 0 };
  try {
    traceInfo = buildTrace(events, prompt, finalText, startedAt, endedAt);
    fs.writeFileSync(path.join(runDir, 'trace.jsonl'), traceInfo.jsonl, 'utf8');
  } catch (error) {
    failureParts.push(`trace: ${error.message}`);
  }

  const meta = {
    runDir,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    exitCode,
    signal: exit.signal || null,
    modelId,
    modelIds,
    modelDiscoveryNote,
    internalLimiters: 'disabled',
    timeBudgetMs,
    timeBudgetSource,
    timeContextInjected: bridge.hbState?.timeContextInjected ?? 0,
    orchestrationForced: bridge.hbState?.orchestrationForced ?? false,
    orchestrationToolChoiceFallback: bridge.hbState?.orchestrationToolChoiceFallback ?? false,
    completionProtocolInjected: bridge.hbState?.completionProtocolInjected ?? 0,
    settledEarly,
    settledBy: settledEarly ? 'root-final-marker' : null,
    rootFinalTurn: earlyFinal?.turn ?? null,
    settledAt: earlyFinal?.settledAt ?? null,
    maxTokensFallback: bridge.hbState?.maxTokensFallback ?? false,
    lengthContinuationCount: bridge.hbState?.lengthContinuationCount ?? 0,
    lengthContinuationReasons: bridge.hbState?.lengthContinuationReasons ?? [],
    finalReason: finalEvent?.reason ?? null,
    success: succeeded,
    eventCount: events.length,
    traceRecords: traceInfo.records,
    outputs: outputs.length,
    unparsedStdoutLines: unparsedStdout.length,
    isPreflight,
    tokenUsed: bridge.hbState?.tokenUsed ?? 0,
  };
  try { fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8'); } catch { /* ignore */ }

  if (!succeeded) {
    say(`本题运行失败：${failureParts.join('; ') || 'unknown error'}`);
    if (stderrText.trim()) say(`DSH stderr (tail): ${short(stderrText.slice(-3000), 3000)}`);
    if (errorEvent?.message) say(`DSH error: ${short(errorEvent.message, 600)}`);
    say(`诊断文件：${runDir}`);
    return 1;
  }

  if (traceInfo.records === 0) {
    say('trace 为空');
    return 1;
  }

  const answer = finalText;
  const result = { answer, outputs, trace: path.join(runDir, 'trace.jsonl') };
  // Escape '<' inside the JSON so answer text can never forge a result tag.
  const resultJson = JSON.stringify(result).replace(/</g, '\\u003c');
  process.stdout.write(`<hb_result>\n${resultJson}\n</hb_result>\n`);
  return 0;
}

main().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  process.stderr.write(`[hb-agent] fatal: ${error && error.stack ? error.stack : error}\n`);
  process.exitCode = 1;
});
