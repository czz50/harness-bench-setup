---
name: statistical-data-analysis
description: 统计、时间序列、排名、榜单、指标、百分比、同口径比较和可复现计算。先确认数据源/期间/定义/单位，再用脚本计算并交叉核对。
---

# Statistical & Data Analysis

Use when the question involves rates, totals, rankings, time series, growth/differences, percentages, per-capita/ratio comparisons or official statistics.

## Source & definition gate

- Identify the exact requested **indicator, population/entity set, geography, period/year, currency/unit and ranking vs cumulative definition**.
- Prefer the named data source first (BLS, World Bank, Eurostat, database.earth, official statistical yearbooks, Box Office Mojo, etc.). If using an alternative, verify same indicator/period/definition and say it is an alternative.
- Exact-year gate: a source explicitly labeled for the target year counts; a current/old-year list does not substitute for a historical year. If no authoritative target-year data exists, give the best candidate in the first line and state the missing year/source after it; never silently switch years.
- Fetch raw API/JSON/CSV or official tables when available; save them to the working directory with the retrieval date/URL.

## Computation & ranking discipline

- Put observations into a table (`entity, period, value, unit, source, definition`), then compute with Python/pandas rather than mental arithmetic.
- For top-N: first fix the ranking metric and tie rule; rank by that metric. If a different lifetime/cumulative value is requested as a display column, keep it separate and never reorder by it.
- Check exactly N rows per requested year/group, descending/ascending as asked, no duplicates/homonyms, and no entries from outside the requested period.
- For counts: obtain the complete authoritative list; dedupe by canonical ID/name; check boundary dates and tie rows. Cross-check totals with the source's own reported total or a second count.
- Compare like with like (same denominator/definition/units); normalize units deliberately and state conversions. Round only at the end to the requested precision.
- For time series/trend, distinguish nominal/real, calendar/fiscal, annual/quarterly, and preliminary/revised. Note missing values/NA only after checking.

## Verification and answer

- Use a second script or a subagent as an independent check for a high-impact table/ranking/statistic; record any discrepancy rather than forcing agreement.
- Final: first line = clean result/value(s) or the complete requested table; after it, give the source, definition/period and brief caveat if any. Do not put “约/低置信/Answer:” inside exact answer values unless the question asks for an estimate.
- If data cannot be obtained after targeted attempts, give the best concrete candidate and clearly state the missing field/year after it; never fabricate numbers or claim a source you did not read.
