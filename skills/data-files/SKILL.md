---
name: data-files
description: Use when a question depends on local files or structured data such as spreadsheets, CSV, JSON, databases, documents, logs, archives, images or scanned pages; use for counting, filtering, comparing, joining or extracting fields from provided data.
---

# Local Data and Files Playbook

Use this playbook when the answer must be computed, counted, extracted, or compared from files or structured local data. General `pwsh`/Python + read/write are sufficient; use a specialized tool only when it clearly helps.

## First pass

1. Inspect only files explicitly supplied by the current task or created by you in this task. Ignore preflight artifacts and files left by earlier attempts. Check names, sizes, timestamps, and real format/magic bytes before parsing.
2. Prefer reading a small sample or schema/header first. Do not dump a large file into the conversation; print row counts, columns, top values, or summaries instead.
3. Preserve the originals. Write scripts/outputs under the current working directory (or a temp subdirectory) and mention the relative result path in the final answer.

## Installed Python libraries (already available — do not reinstall)

- **Tabular**: `pandas`, `numpy`, `openpyxl`, `xlrd`, `XlsxWriter` — read `.xlsx/.xls/.csv` with `pandas.read_excel/read_csv`; use `openpyxl` for formulas/styles/merged cells.
- **PDF**: `pymupdf` (preferred; `fitz` still works but is deprecated), `pdfplumber`, `pypdf` — `pymupdf.open(path)` for page text/render; `pdfplumber` for word/table coordinates. If one extractor returns garbage, compare page image or another extractor.
- **Office documents**: `python-pptx` for PowerPoint slides/titles/tables; `python-docx` for Word paragraphs/tables.
- **HTML/structured text**: `beautifulsoup4` + `lxml`, `PyYAML`, standard-library `json`/`csv`/`sqlite3`.
- **Images/audio**: `PIL`, `cv2`; `ffmpeg/ffprobe` are on PATH. Use `read_image` for visual reading unless OCR/code is required.

Examples:
```python
import pandas as pd
df = pd.read_excel("data.xlsx", sheet_name=None)   # dict of all sheets
import pymupdf
with pymupdf.open("doc.pdf") as doc:
    text = "\\n".join(page.get_text() for page in doc)
```

## Working with data

- **Tables / CSV / Excel / JSON / SQLite**: parse with Python or PowerShell; check encoding/delimiter/schema first. Count rows with a script and cross-check totals, date boundaries, duplicates, null values, and pagination. For JSON arrays use the same item unit consistently. For multi-file joins, reconcile keys and units and report unmatched rows.
- **Documents (PDF/Word/text)**: extract text with the available local libraries; quote the exact passage used for the answer and note any page/section. If extraction is corrupted, inspect a different extractor or page image.
- **Images and scanned pages**: use `read_image`; near-equal chart values are a tie, not strictly higher. Avoid repeated low-level pixel counting when a direct read suffices. Do not assume a filename or thumbnail is the actual figure; check dimensions/content.
- **Archives/logs**: list contents before extracting; never overwrite user files. For large files, stream/sample and save progress; do not print every record.
- **Counting/filtering/comparison**: implement the requested predicate literally, then verify with a second count, examples of included/excluded rows, and boundary cases. If a source's own total conflicts, report the discrepancy.

## Safety and budget

- Do not install packages or run builds during a task. Do not use background jobs. Resume from saved state for long work; when there are independent files/datasets to inspect, use parallel subagents early instead of adding arbitrary time limits.
- If the required data or schema is missing after reasonable attempts, give the best-supported concrete candidate in the first line and state clearly what is missing or unverified after it; do not invent data, cells, or a schema.
- Final answer: put the direct result in the first line and include all requested units/labels; add the method and source files briefly.

## BLS state labor tables (working mirror)

When a task asks for monthly state BLS data (unadjusted unemployment rate, labor force participation rate, CES nonfarm/manufacturing employment, private/manufacturing average hourly earnings), use:
```powershell
python D:\deepseek\work\harness-bench-setup\dsh-home\skills\data-files\scripts\bls_state_labor.py --states AL,GA,LA,MS --start 2024-01 --end 2024-06
```
It uses the DBnomics BLS mirror (works when api.bls.gov is 403 and FRED resets) and prints all six metrics in Markdown (plus optional `--csv-out`). Supports state postal codes/FIPS and any YYYY-MM range. Never answer a BLS state table with all NA without trying this helper first.

## Full tables and long enumerations (updated 2026-12-27)

- As soon as the task clearly requires a full table/list, create a working draft (rows.json/CSV/Markdown) in the current working directory and fill it incrementally as sources are confirmed. Do not keep the entire table only in reasoning until the final round.
- Verify each requested column/row from an official/primary source; use `N/A` only after checking. Keep exact units, currency, scale and decimal places specified by the question; normalize dates/units deliberately.
- Before the final deadline, read the draft back with a script, check all required rows × columns are present and no row/cell is omitted or duplicated, then emit the complete Markdown table in one block. If a source is blocked, switch source quickly and record uncertainty after the answer, not inside requested cells.

