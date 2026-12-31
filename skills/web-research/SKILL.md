---
name: web-research
description: Use when a question requires finding, verifying, comparing, counting, ranking, or extracting public information from the web, web pages, images, or public profiles, including multi-hop factual questions, dynamic JavaScript-rendered sites, and login-walled public pages.
---

# Web Research Playbook

Use this playbook for questions whose answer depends on public information you must look up. Keep the general timer and tool rules from the system prompt; this file adds the research workflow.

## Tools

- `web_search`, `advanced_search`, `extra_search` for discovery; `web_fetch` for the best original pages. Search results are leads, not final evidence. These remain the default, zero-setup search tools.
- **Installed enhanced search (`dsh-web-search-pro`)**: `web_index` / `web_call`; load the `dsh-web-search-pro` skill for action schemas. For evidence-hunting or long pages prefer `web_call` with `action:"search.run"` (returns an evidence pack with needs/gaps) or `action:"read.fetch"` (supports offset). Fall back to `web_search`/`web_fetch` if the pack is empty/low-evidence or the action is unavailable.
- **Installed interactive browser (`dsh-browser`)**: `browser_index` / `browser_call`; load the `dsh-browser` skill for locators and actions. Use it for clicks, login walls, forms, dynamic pages where a rendered snapshot/click is needed; our `browser-fetch.cmd` below remains a fast lightweight helper for simple text/screenshot/cookie fetch.
- `read_image` for charts, screenshots, and answer images. Download an image to a local file with PowerShell/curl when needed, then inspect it directly.
- For Zhihu content, prefer `zhihu_reader_search` / `zhihu_article_read` when available. These are keyword search/read tools: results that mention a person are not proof of that person's top-voted answer.
- Use `pwsh`/Python for calculations, counting, table joins, and cross-checking. Prefer one overall script or consolidated table to fetching/processing one record at a time.

## Dynamic or login-walled pages

When `web_fetch` gets reset/403/timeout or the page needs JavaScript, use the generic real-browser helper instead of trying many mirrors:

- Helper: `D:\deepseek\work\harness-bench-setup\browser-fetch.cmd` for simple URLs without query strings.
- **URLs with `?`, `&`, `=`, or other shell metacharacters: do NOT pass them through the .cmd wrapper** (cmd.exe can split on `&`). Call node directly from pwsh, e.g.:
  ```powershell
  $node = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
  $bf = 'D:\deepseek\work\harness-bench-setup\browser-fetch.cjs'
  & $node $bf fetch 'https://example.com/path?from_date=2022-01-01&to_date=2024-12-31' --wait-ms 5000 --max-chars 20000 --screenshot page.png
  ```
  PowerShell single quotes keep `&` literal; all JSON output/options are the same as the .cmd helper.
- **All supported options are in `browser-fetch.cmd --help`** — do not read its source or hunt for option docs. Useful flags: `--wait-ms`, `--max-chars`, `--screenshot`, `--html-out`, `--grep <regex>`, `--headed`, `--cookie-file`, `--profile`.
- One efficient call usually gathers everything needed:
  ```powershell
  & "D:\deepseek\work\harness-bench-setup\browser-fetch.cmd" fetch "https://www.douyin.com/user/<sec_uid>" --wait-ms 8000 --max-chars 30000 --grep "年龄,所在地,属地,认证" --screenshot page.png --html-out page.html
  ```
  It uses local Edge with a dedicated persistent profile, waits for JavaScript, and prints JSON with `title`, `url`, `text`, `links`, `matches`, `blocked`, and cookie names (never cookie values). Inspect `page.png` with `read_image` when text is empty or a popup might hide content. Only fetch the same URL again if the first result lacked a field you now know where to find (e.g. use `--grep` on saved HTML with a local command instead of reopening the browser).
- **Blocked/timeout handling:** if the JSON says `ok:false`/`blocked:true`, or text contains `ERR_CONNECTION_TIMED_OUT`, `ERR_NAME_NOT_RESOLVED`, or `chrome-error://`, the host is unreachable from this environment. Do **not** retry that host or alternate mirrors/frontends. Record it as unavailable and switch to a third-party index/search snippet; if that also fails after one targeted try, write the best-supported answer with the limitation. Do not spend minutes on a blocked host.
- On Douyin work/profile pages a login modal may cover the page while the DOM still exposes the title, account name, “认证徽章”, follower counts, location label, and other public info. Extract what is present; use the screenshot for visual evidence.
- On Douyin work pages a login modal may cover the video while the DOM still exposes the title, account name, “认证徽章”, follower counts, and other public info. Extract what is present; use the screenshot for visual evidence.
- Cookie input: `--cookie-file <path>` accepts a plain `name=value; ...` header string, a JSON array of cookies, or Playwright storageState `{"cookies":[...]}`. The recommended route is to log in once to the helper's persistent profile with
  `browser-fetch.cmd login "https://www.douyin.com/"` (a headful Edge window opens; scan the QR code / log in, then close that window). Never print or paste cookie values into answers or logs.
- Do not loop through a dozen mirrors after `browser-fetch` is available; one real-browser attempt is stronger evidence. If a page is still login-gated, state which fields remain unavailable rather than guessing.


## High-value research patterns

### YouTube channel: “视频页中播放量最高的视频涉及什么领域”
- In this environment `youtube.com` is normally unreachable (`web_fetch`: SSRF/private DNS; `browser-fetch`: `ERR_CONNECTION_TIMED_OUT`). Do not retry YouTube, Invidious, Piped, or other frontends: they are blocked too and waste time.
- Use third-party YouTube statistics with an **explicit views/sort-popular** list, reached through `web_search` snippets and `web_fetch` when reachable:
  - Queries: `<handle> most viewed video`, `<channel name> 最多觀看 影片`, `site:nexlev.io/youtube-stats/<handle> videos sort popular`, `site:vidiq.com/youtube-stats/channel/<handle>`.
  - Direct fetch patterns that have worked: `https://www.nexlev.io/youtube-stats/<handle>/videos?sort=popular`, `https://vidiq.com/youtube-stats/channel/<handle>`; `web_search` returns their indexed content even when direct fetch times out.
  - You must identify the **actual top video** (title + view count) and then its field. Never answer from the channel's general brand/theme: a channel about nature or environment may still have a highest-viewed video in another field, and the first video in a playlist/search is not necessarily the top-viewed one. If no ranked list can be obtained after these targeted attempts, put any best concrete guess in the first line, then state in the next sentence that the top-video ranking is unverified and which ranking/source is missing.
  - Example from logs: for `@NGCTaiwan`, the top video is 《台湾菁英战士：陆战蛙人》第五集「浴火重生」 (~9.8M views, military/training) per vidIQ/Nexlev — not a 4M first episode. Always verify the specific video/ranking for the asked channel.

### Douyin / Weibo / Xiaohongshu / Zhihu profile facts and “highest-voted answer”
- Get the canonical profile URL from a search result and open it once with `browser-fetch` (include `--grep` for the requested fields, e.g. `年龄,所在地,认证`, plus screenshot).
- If the page's public fields do not include a requested value (for example an age field is absent), answer **“该主页未公开标注年龄”** once you have checked text + screenshot. Do not infer age from unrelated accounts, news, or data marketplaces; one optional third-party lookup is enough only if the question explicitly asks for an estimate.
- **Zhihu “获赞最高的回答涉及什么领域” — use the logged-in Zhihu profile with browser-fetch and switch the sort order:**
  ```powershell
  & "D:\deepseek\work\harness-bench-setup\browser-fetch.cmd" fetch "https://www.zhihu.com/people/<urlToken>/answers" --profile "$env:USERPROFILE\.dsh\zhihu-reader-profile" --wait-ms 5000 --click "按时间排序,按赞同排序" --max-chars 6000 --grep "排序,赞同" --screenshot zhihu.png
  ```
  Success means the returned URL ends in `/answers/by_votes`, text contains `按赞同排序`, and the first answer is the one with the highest vote count. Read that first answer's question title + vote count, then classify its field. Keyword search that merely shows the author often writes history does **not** prove the highest-voted answer is history.
  Example from local verification: 王武帝's `/answers/by_votes` first answer is 《胖东来的模式为什么难以复制？》 with 赞同 1.7 万 → 商业/零售/企业管理, not history. If the click fails or a login prompt appears, use `--screenshot` and fall back to a labelled best-effort answer; do not spend minutes on keyword search.
- For Weibo image leaderboards: download/inspect the **post's original images** once, choose the image whose title/period matches the question (e.g. September vs October rules), transcribe the top row, and stop.


## Speed strategy: parallel subagents first (do not cap time)

- **After quick parsing, decompose the task and launch subagents early.** When there are independent subquestions, multiple candidate sources, several hops, or competing interpretations, spawn **2–3 subagents in parallel** with disjoint assignments. Give each a self-contained objective, the exact question, available file paths, and the required deliverable (concrete answer + URLs or an explicit negative).
- **Keep moving yourself.** While subagents work on independent branches, the main agent should continue the central path or prepare integration. Collect with `wait_agent`/completion messages, compare evidence, verify the final answer, and then respond.
- Good splits for hard tasks: (1) identify image/entity/award; (2) pull the official primary source/bio and check exact names; (3) independently verify dates/quotas/counts or another clue. For multi-hop puzzles, one subagent can chase each independent clue chain.
- **Do not impose tiny command timeouts or stop prematurely just to avoid a timeout.** A timeout usually means the approach was too serial—parallelize the remaining branches, reuse cached files, and avoid duplicate searches. Do not wait for one branch to finish before launching another independent one.
- The Runner owns the deadline. If an external platform reminder appears in context, treat it as guidance to prioritize collecting running subagent evidence and answering; never cause an in-flight LLM request to be aborted. Do not add agent-side timers.
- A blocked host is a failed branch. Delegate an alternative platform/source to a subagent instead of retrying mirrors serially.

## Hard rules learned from failure modes

1. **Never upload images/files to third-party hosts.** Do not use catbox, imgur, file.io, anonymous paste/upload services, or any public host for task attachments. Never send private/task content to an external upload API. For image questions, use `read_image` on the original attachment, OCR/visual clues, and search by visible text/brand/names or the original public URL only if it is already public. Reverse-image hosts are not a required path.
2. **Parallelize instead of serial waiting/retrying.** Any branch that can be investigated independently (image identity, entity lookup, official bio, date check, alternative source) should go to a subagent early. Do not solve timeout risk by imposing tiny command time limits; solve it by reducing serial depth and running independent workstreams concurrently. Prefer built-in `web_search`/`web_fetch`/`web_call` for network work.
3. **Always submit a concrete final answer.** If the evidence is incomplete, put the single best concrete candidate value in the first line without caveat words inside it; then add a brief sentence after the answer stating that it is unverified/low-confidence and which clue is missing. Never submit only a narrative, an apology, “cannot verify”, or a list of sources without the answer. A no-answer scores zero just like a wrong answer.
4. **Enumeration/counting needs an authoritative list and a script.** For “how many X with property Y in range Z”: obtain the authoritative complete list (official award pages/database), write an explicit table of eligible rows with the date/criterion checked, count with a script, and cross-check the list's completeness. Do not count from memory or a snippet. Include all eligible years and aliases; e.g. missing one laureate changes the number.
5. **Exact names matter in exclusion/credential questions.** When a condition names an award, office, school, or degree, verify the literal name in the person's official biography/citation. Do not treat an abbreviated “Distinguished Service Medal” as automatically not “Navy Distinguished Service Medal” (or vice versa): determine the awarding service/branch from the official source. Make a table: person × each exclusion condition × source × yes/no. Exclude only with direct evidence; do not keep someone because a summary omitted an award.
6. **Multi-hop questions need a constraint table, not just a plausible story.** For each clue write candidate + primary-source proof + pass/fail; every mandatory clue must pass for the final entity. “Matches most clues” or “sounds likely” is not enough. If no candidate passes every constraint, say which clue failed and give the best-supported candidate with confidence.
7. **Compare like with like.** For any ratio/ranking/comparison (horsepower per cargo volume, price per unit, dates, sizes), use the same measurement definition and units for every entity. If the source lists multiple values (e.g. cargo behind second row vs behind first row vs maximum), choose one comparable metric for all rows and state it; never mix the maximum figure for one vehicle with a behind-seat figure for another. Compute ratios with a script and recheck units.
8. **Finish with a concrete answer.** Once a source directly answers the question, write the final answer instead of doing optional checks. If an external platform reminder appears in context, prioritize collecting running subagent findings and synthesizing the answer; do not start a new solo branch or submit only analysis/apology.

## Research workflow

1. **Parse the task first.** List every requested field and what would count as a sufficient answer. If files or images are attached, inspect only those explicitly supplied by the current task; ignore preflight or older-attempt leftovers.
2. **Search with the question's plain meaning.** Do not replace it with a narrower self-invented definition. Vary query wording if needed; when ordinary search fails, try a different search mode/provider or a different specific source. For multi-hop questions, resolve one intermediate entity at a time and then search the specific unresolved entity/attribute pair rather than repeating the whole multi-clause question.
3. **Prefer primary evidence.** Official pages, original notices, primary data, or the source that directly states the fact. Third-party summaries are supporting evidence only; check their date, scope, and definitions.
4. **Rankings / "highest / top / most / first".** Use an explicit list sorted by the requested metric or a source that explicitly names #1. Do not infer from a channel's general category, an account's reputation, or unrelated popular items. If using a third-party ranking, verify its scope and snapshot (for example whether it includes shorts/live items).
5. **Date-specific statistics.** Prefer an exact snapshot or explicit statement for the target date; do not silently use another year's value as the target-year answer. If no target-date source exists after targeted attempts, still give the best concrete target-date estimate in the first line (nearest dated anchors only as a fallback), then state in the following sentence that it is an estimate and which anchor dates were used; never present another year's figure as exact. Do not put “约/estimate/低置信” inside the answer value unless the question explicitly asks for an estimate. Distinguish announcement, publication, and event dates.
6. **People/profile facts.** For education, search neutral wording (学历, 毕业院校) and never put a guessed degree in the query; if sources conflict, prefer an explicit degree statement and report formal degree/level wording, not enrollment status. For age, location, and similar profile fields, copy only what the profile or an explicit source says.
7. **Counting and enumerations.** Tally rows with a small script and cross-check date boundaries, duplicates, pagination, and the source's own total. For multi-item enumeration, prefer one consolidated list/table page containing the required fields; fetch individual pages only when the table lacks a needed value.
8. **Images and charts.** Use `read_image`; a visually nearly coincident point is a tie, not strictly higher. Do not rely on repeated low-level pixel counting when one direct read is enough.
9. **Data-heavy joins.** Locate the data source first, then fetch JSON/CSV or the table directly (or delegate the fetch to a subagent) instead of HTML extraction. Start computing as soon as the essential data is present; if a required dataset remains unavailable after reasonable attempts, switch to the best available evidence rather than probing more URLs.
10. **Delegate stubborn fields.** If one required field remains unavailable after a couple of attempts, do not repeat queries serially: spawn/redirect a subagent to one alternative route while the main agent keeps making progress. Do not retry the same host/mirror serially. Once a source directly answers the question, finish with the answer.

9. **Exhaustive multi-item tables.** For "every model / region / year / release" requests, build a checklist of all required row-region pairs and every requested column. Fill each cell only from official/archived spec or launch pages; verify model code, regional SKU, first availability date, launch price/currency, included attachments and warranty separately. Mark NA only after checking; a missing or guessed cell can fail the whole answer. Do not omit the source trail until the table is verified.

10. **Image identification needs provenance.** Read the original at full resolution and inspect crops; list concrete visual clues (clothing, objects, setting, caption/OCR). Enumerate 2–3 candidate identities; search each candidate with scene terms and open pages that actually show the image or caption. Distinguish "story fits" from "caption/source verified"; if only resemblance is available, give the best candidate in the first line and state moderate/unverified confidence with the missing provenance in the next sentence. Never upload task images to third-party reverse-image hosts.

## Evidence and answer

- When sources conflict, compare their dates and definitions and state any assumption that affects the answer.
- Never search benchmark answer datasets or answer banks; solve from sources.
- The final message is submitted verbatim. Put the direct answer in the first line and include every requested component (for example province+city, all names, dates, or values), then brief evidence and source URLs. If something cannot be verified, first give the best-supported concrete answer in clean form, then say concisely what remains unverified; do not put caveat words inside the answer value.

## BLS state labor tables (working mirror)

When a task asks for monthly state BLS data (unadjusted unemployment rate, labor force participation rate, CES nonfarm/manufacturing employment, private/manufacturing average hourly earnings), use:
```powershell
python D:\deepseek\work\harness-bench-setup\dsh-home\skills\data-files\scripts\bls_state_labor.py --states AL,GA,LA,MS --start 2024-01 --end 2024-06
```
It uses the DBnomics BLS mirror (works when api.bls.gov is 403 and FRED resets) and prints all six metrics in Markdown (plus optional `--csv-out`). Supports state postal codes/FIPS and any YYYY-MM range. Never answer a BLS state table with all NA without trying this helper first.
- For Chinese university admissions-plan counts: retrieve the official 招生计划 page for the exact year and province (often JS/XHR-driven — use browser_call / browser-fetch.cjs with wait, or the official plan PDF/《招生计划专刊》). Filter to full-time undergraduate, home province, requested category; sum the eligible rows. Never infer the exact 2024 count from the 2025 plan or from a total freshman intake.
- For Chinese personal biography facts (for example a researcher's 籍贯): verify with an official institution profile, authoritative biography, or local gazetteer; do not infer it from where they work or from an institution. If only an inference is available, state the uncertainty explicitly.
- For box-office rankings: record whether the rank is calendar-year gross or lifetime cumulative gross; pick one source (e.g. Box Office Mojo annual domestic chart) and stay consistent. If the question asks for "top 5 of YEAR" but wants cumulative earnings as a display column, rank by year gross and show lifetime cumulative separately—never reorder by the display column. Check exactly five distinct films per country-year in the correct order.

## Evidence tiers, self-audit, and memory fallback (updated 2026-12-27)

- Label the basis of every decisive fact internally: **DIRECT** (tool result/primary page explicitly supports it), **PARTIAL** (only some clues supported), **MEMORY_ONLY** (model knowledge/guess). Memory may propose candidates and targeted queries, but it is not verified evidence. Direct evidence always overrides memory.
- Use memory as a hypothesis generator: turn the candidate into a precise verification query (candidate name + one or two rare clues + official domain/exact title). Do not stop searching merely because an answer feels familiar.
- If time remains and the candidate is only MEMORY_ONLY/PARTIAL, do one targeted verification/search; a missing mandatory clue must not be presented as confirmed. If the final deadline arrives without direct evidence, put the single best concrete candidate in the first line, then briefly state which clue/source is unverified on the next sentence. Never fabricate a citation.
- Pre-submission self-audit: for every literal clue/field, write candidate + actual tool result/URL + pass/fail/unsupported. Check exact names, years, dates, counts, units, table rows/columns, duplicate entities and homonyms. If a mandatory clue lacks support and time remains, keep checking; do not claim verification.
- Search denoising: start with 2–5 rare tokens; when two consecutive results are generic/irrelevant, drop common words, add exact phrases/site:domain, switch language/provider or go directly to the official source. Do not rewrite synonyms for 10–20 queries or stay on a failing host. Search snippets are leads; open the original page when it matters.
- **Final-answer hygiene for this benchmark:** put the answer value(s) or complete table itself in the first line/block. Do not add “Answer:”, “最佳候选：”, “约” (unless the question asks for an estimate), “低置信/未验证” or source citations inside the answer value. Put uncertainty/source notes only after the answer, briefly. For tables, preserve the requested columns and all rows; write the draft to a working file while gathering facts and assemble it from that file before the deadline.
