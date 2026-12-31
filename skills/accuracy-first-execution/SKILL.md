---
name: accuracy-first-execution
description: 总执行原则：准确率优先、先并行委派、充分取证、证据分层、只读 verifier 复核、不猜填。适用于所有非密码研究题；密码题仍先走 crypto-analysis solver-first。
---

# Accuracy-First Execution

Accuracy comes before speed and token saving. A plausible story is not evidence; a submitted value must survive the literal clues.

## 1. Parse and plan first

- List every sub-question, required field, unit, date format and output shape (scalar / list / table / JSON).
- Classify the task and load the matching skills before acting. Unknown factual tasks default to `web-research`.
- Turn requirements into a checklist: `clue -> candidate -> source -> satisfied?`. Keep it short and concrete.

## 2. Delegate early, in parallel

- For multi-hop, multi-source, identity, image, counting, ranking or full-table tasks, launch **2–3 independent subagents** as early as possible (`subagent`; `subagent_fork` only when inherited context is useful for a read-only verification).
- Assign disjoint branches, for example: (a) primary entity/official page; (b) second source/date/profession/qualification; (c) independent count or counter-example.
- Give each child: the exact question, files/paths, what it owns exclusively, what evidence to return (URLs/quotes), and what counts as a negative result.
- Continue the main thread yourself; never block indefinitely on `wait_agent`. At FINAL CONTEXT or when time is short, stop waiting and answer from available evidence.

## 3. Evidence before narrative

- Prefer primary/official sources, primary papers, official profiles, original PDFs/datasets/archives. Search snippets are leads; fetch the source when the detail matters.
- Use memory for **hypotheses and search terms**, not as verified proof. Label evidence internally: DIRECT (tool result supports it), PARTIAL (some clues only), MEMORY_ONLY (only model knowledge/guess).
- Direct evidence overrides memory. A candidate contradicting any literal clue (year, date, count, name, relation, exact title) is wrong; never explain it away as coincidence/conflation.
- If only PARTIAL/MEMORY_ONLY and time remains: make one focused verification attempt on the missing clue or a more official source. Do not present memory as confirmed.

## 4. Search/read efficiently

- Start with 2–5 rare tokens. If two consecutive results are irrelevant or generic, drop common words, add exact phrases/site:domain or switch language/provider/official source.
- Do not repeat an identical query or URL in a loop. A failed/JS-shell URL gets at most one different-mode retry; then switch source. Stop a host after repeated timeouts/502s.
- Use the installed tools when appropriate: `web_index`/`web_call` for evidence packs/long pages, `web_search` for discovery, `web_fetch`/browser tools for source text, `browser_index`/`browser_call` or `browser-fetch.cmd/cjs` for JS/login pages.
- For data tasks save sources/rows in the working directory and compute with Python/pwsh; do not count from memory or a few snippets.

## 5. Read-only verification before submitting

- When time is still sufficient and a candidate exists, launch **one independent read-only verifier** via `subagent_fork` (or `subagent` if fork is unavailable). Give it: original question + every literal constraint, candidate answer, and the key tool results/URLs. Tell it: **do not modify files, do not do broad new research, only audit**; return `VERIFIER: PASS` or `VERIFIER: NEEDS_MORE: <missing clue/source>`.
- If `PASS`, submit. If `NEEDS_MORE` and time remains, fix that one gap or do one targeted search, then finalize. If time is nearly gone or FINAL CONTEXT appears, do not wait for a verifier: output the best concrete candidate and a short unverified note after it.
- Crypto tasks do not need this extra verifier after a successful solver + one quick re-encryption/plaintext check.

## 6. Final answer discipline

- First line: the clean answer value(s) or the complete table itself. Do not put “Answer:”, “最佳候选：”, “约/低置信/未验证/根据”, or citations inside the answer value (unless the question explicitly asks for an estimate).
- Put brief evidence, sources and any confidence caveat **after** the answer. Never fabricate a source, quote, number or link.
- For tables/lists: all requested rows × columns, exact names/numbers/units/dates, no arbitrary omissions, no “...”, one complete Markdown block.
- Never upload task images/files to third-party hosts; never search benchmark answer datasets. Only use the current task's files or files you created.
