---
name: structured-output
description: 大表格、完整枚举、名单、清单、JSON/CSV、严格列名/行数/格式。先建骨架并逐项填，脚本生成和完整性校验；不省略行/列，不把一个表拆成多个。
---

# Structured Output & Complete Enumerations

Use when the task asks for a complete table/list/roster, strict JSON/CSV, all items in a dated set, or a long multi-row output.

## Build before the deadline

1. Parse exact required rows (entities/years/events), columns, column order, units, date formats, language and output wrapper (e.g. one Markdown code block).
2. Create a work skeleton immediately in the current working directory (`rows.json`, `table.md`, CSV, etc.), with all required row slots and column names. Fill it incrementally as sources confirm values.
3. Use official/primary sources per row/cell. Record source URL/quote alongside each row or in a sidecar evidence file. Use `N/A` only after checking the value; never guess or omit a cell silently.
4. For enumerations/counts: get the authoritative complete list, include every eligible alias/name/period/tie, exclude out-of-scope years/entities, dedupe, and check row count and boundaries with a script. Do not build a “complete” table from memory only.
5. Before finalizing, read the work file back with Python and verify:
   - exact column names/order;
   - all required rows × columns present, no duplicates/ellipsis/blank placeholder;
   - units/currency/scale/date format/decimal places as asked;
   - ordering/top-N count is exactly what was requested.
6. Assemble the final output from the verified work file in **one** complete table/list/JSON block (do not split into multiple Markdown tables). No commentary inside the data cells unless a requested field needs it.

## Quality / fallback

- If a source is blocked or slow, switch once to another official source; do not stall on one host. For any cell that cannot be verified, still give the best-supported value if the task demands the table; mark the limitation after the table if allowed, not by omitting rows.
- For long tables, time management is critical: skeleton early, verified rows by roughly 60–70% of the task, complete output before FINAL CONTEXT. Never leave the whole table until the last minute.
- Final answer: the complete structured block first; a brief source/uncertainty note after only if the required output contract permits it. Never upload task files to third-party hosts.
