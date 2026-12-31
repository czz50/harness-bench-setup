---
name: image-chart-analysis
description: 图片、海报、截图、地图、图表、古画/照片、视觉计数、人物/物体/场景识别和图表读数。先看原图/裁剪放大，再用视觉证据+权威图注/原文交叉核对；不盲猜。
---

# Image & Chart Analysis

Use for any task where the decisive information is in an image, screenshot, poster, map, chart, painting, product photo or visual scene.

## First pass: see the actual image

- Download the task image to the current working directory if it is only a URL; verify size/format; never rely on a thumbnail filename.
- Use `read_image` on the original. If it is too large or small, make deliberate crops/zooms and inspect each with `read_image`; preserve the original.
- For text-heavy images/screenshots, use OCR (`pwsh`/Python libraries available) and `read_image` for layout. For paintings/seal script/poetry, OCR may be garbled: treat the OCR as a clue, not truth; verify with visual reading and authoritative caption/museum pages.
- For charts/maps: read the title, axes, units, legend, date/period, geographic labels and footnotes. State the exact series/period; near-equal plotted values are a tie, not strictly higher.

## Image identification and visual questions

1. Write concrete visual clues first: objects, clothing, setting, architecture, caption/inscription, logos, color, spatial relations, count candidates.
2. Enumerate **2–3 candidate identities** if unsure; search each candidate with distinctive scene/title terms or the visible inscription. Open pages that actually show or caption the image; “story matches” is not proof. Prefer museum/catalog/official caption pages.
3. For counting: ask/read what counts (children, people, fruits, sunflowers, plants, objects). Count by explicit regions/rows, write numbers per region and sum with a small script; avoid double-counting items spanning regions. When possible, verify the count against an authoritative written description or a second independent view/crop.
4. For a visual comparison/difference: identify all compared items and counts separately, then compute with a script. Do not infer one side from the other.
5. If visual reading is genuinely unreliable (garbled, contradictory, too degraded): do not fabricate a count. Use the best-supported candidate in the first line and state the unverified clue in the following sentence. No third-party image upload.

## Charts / tables / diagrams

- Read rows/columns carefully; check whether the chart is counts, rates, percentages, per-capita or cumulative; verify units and time window before answering.
- If a chart is interactive/dynamic, use browser tools or the underlying data/API; screenshot the rendered state with the right filters and date. Save the source.
- For maps/admin regions, distinguish city/province/country names and boundaries; verify ambiguous labels with the original legend.

## Evidence tiers / answer hygiene

- DIRECT = the visible image itself or an authoritative caption/primary source supports the value; PARTIAL = some visual clues only; MEMORY_ONLY = only model recollection. Memory may suggest a candidate/search term, never a verified count.
- If candidate is only PARTIAL/MEMORY_ONLY and time remains, do one focused verification (museum page, original caption, alternate crop, authoritative description); don't stop because the image “looks famous”.
- Final: first line = clean answer value(s) (no “约/低置信/Answer:” inside the value unless the question asks for an estimate); brief evidence/source/caveat after. For tables/lists output the complete block.
- Never claim you inspected an image you only saw in a search snippet. Never upload the task image to public reverse-image/paste sites.
