#!/usr/bin/env python3
"""Fetch BLS state labor-market data through DBnomics (works when api.bls.gov is 403).

Example:
  python bls_state_labor.py --states AL,GA,LA,MS --start 2024-01 --end 2024-06 --csv bls_labor.csv

Metrics (all Not Seasonally Adjusted):
  * LAUS unemployment rate: LAUST{ss}000000000000003
  * LAUS labor force participation rate: LAUST{ss}000000000000008
  * CES total nonfarm, all employees (thousands): SMU{ss}00000 000000 00 01
  * CES manufacturing, all employees (thousands): SMU{ss}00000 300000 00 01
  * CES private total average hourly earnings: SMU{ss}00000 050000 00 03
  * CES manufacturing average hourly earnings: SMU{ss}00000 300000 00 03

DBnomics: https://api.db.nomics.world/v22/series/BLS/{la|sm}/{series_code}?observations=1
"""
from __future__ import annotations

import argparse
import calendar
import csv
import datetime as dt
import json
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

STATES = {
    "AL": ("01", "Alabama"), "AK": ("02", "Alaska"), "AZ": ("04", "Arizona"),
    "AR": ("05", "Arkansas"), "CA": ("06", "California"), "CO": ("08", "Colorado"),
    "CT": ("09", "Connecticut"), "DE": ("10", "Delaware"), "DC": ("11", "District of Columbia"),
    "FL": ("12", "Florida"), "GA": ("13", "Georgia"), "HI": ("15", "Hawaii"),
    "ID": ("16", "Idaho"), "IL": ("17", "Illinois"), "IN": ("18", "Indiana"),
    "IA": ("19", "Iowa"), "KS": ("20", "Kansas"), "KY": ("21", "Kentucky"),
    "LA": ("22", "Louisiana"), "ME": ("23", "Maine"), "MD": ("24", "Maryland"),
    "MA": ("25", "Massachusetts"), "MI": ("26", "Michigan"), "MN": ("27", "Minnesota"),
    "MS": ("28", "Mississippi"), "MO": ("29", "Missouri"), "MT": ("30", "Montana"),
    "NE": ("31", "Nebraska"), "NV": ("32", "Nevada"), "NH": ("33", "New Hampshire"),
    "NJ": ("34", "New Jersey"), "NM": ("35", "New Mexico"), "NY": ("36", "New York"),
    "NC": ("37", "North Carolina"), "ND": ("38", "North Dakota"), "OH": ("39", "Ohio"),
    "OK": ("40", "Oklahoma"), "OR": ("41", "Oregon"), "PA": ("42", "Pennsylvania"),
    "RI": ("44", "Rhode Island"), "SC": ("45", "South Carolina"), "SD": ("46", "South Dakota"),
    "TN": ("47", "Tennessee"), "TX": ("48", "Texas"), "UT": ("49", "Utah"),
    "VT": ("50", "Vermont"), "VA": ("51", "Virginia"), "WA": ("53", "Washington"),
    "WV": ("54", "West Virginia"), "WI": ("55", "Wisconsin"), "WY": ("56", "Wyoming"),
}
FIPS_TO_STATE = {f: (a, n) for a, (f, n) in STATES.items()}

COLUMNS = [
    ("unemp_rate", "Unadjusted Unemployment Rate(%)"),
    ("lfpr", "Labor Force Participation Rate(%)"),
    ("nonfarm", "All Employees – Total Nonfarm (in thousands)"),
    ("manufacturing", "All Employees – Manufacturing (in thousands)"),
    ("ahe_private", "Average Hourly Earnings of All Employees (Total Private)"),
    ("ahe_manufacturing", "Average Hourly Earnings of All Employees (Manufacturing)"),
]


def resolve_state(value: str):
    v = value.strip().upper()
    if v in STATES:
        return v, STATES[v][0], STATES[v][1]
    if v in FIPS_TO_STATE:
        abbr, name = FIPS_TO_STATE[v]
        return abbr, v, name
    raise ValueError(f"unknown state {value!r}; use a postal abbreviation (AL, GA, ...) or 2-digit FIPS")


def month_range(start: str, end: str):
    def parse(x: str):
        bits = x.split("-")
        if len(bits) != 2:
            raise ValueError(f"month must be YYYY-MM: {x!r}")
        return dt.date(int(bits[0]), int(bits[1]), 1)
    cur, last = parse(start), parse(end)
    if cur > last:
        raise ValueError("start must be <= end")
    out = []
    while cur <= last:
        out.append(f"{cur.year:04d}-{cur.month:02d}")
        cur = dt.date(cur.year + (cur.month == 12), 1 if cur.month == 12 else cur.month + 1, 1)
    return out


def series_map(fips: str):
    def ces(industry: str, dtype: str) -> str:
        # SMU + state(2) + area(5) + industry(6) + "00" + datatype(2) = 20 chars
        return f"SMU{fips}00000{industry}00{dtype}"

    return {
        "unemp_rate": ("la", f"LAUST{fips}{'0' * 12}3"),
        "lfpr": ("la", f"LAUST{fips}{'0' * 12}8"),
        "nonfarm": ("sm", ces("000000", "01")),
        "manufacturing": ("sm", ces("300000", "01")),
        "ahe_private": ("sm", ces("050000", "03")),
        "ahe_manufacturing": ("sm", ces("300000", "03")),
    }


def fetch_series(dataset: str, code: str, attempts: int = 4):
    url = f"https://api.db.nomics.world/v22/series/BLS/{dataset}/{code}?observations=1"
    last = None
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (state-labor-helper)"})
            with urllib.request.urlopen(req, timeout=35) as r:
                j = json.load(r)
            docs = j.get("series", {}).get("docs", [])
            if not docs:
                raise ValueError("empty series docs")
            d = docs[0]
            periods = d.get("period") or []
            values = d.get("value") or []
            if not isinstance(periods, list) or not isinstance(values, list):
                raise ValueError("unexpected observation shape")
            return dict(zip(periods, values)), d.get("series_name", "")
        except Exception as e:  # noqa: BLE001
            last = e
            if attempt + 1 < attempts:
                time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"{dataset}/{code}: {last}")


def fmt(v):
    if v is None or v == "" or v == "." or v == "NA":
        return "NA"
    if isinstance(v, bool):
        return str(v)
    if isinstance(v, (int, float)):
        # keep the source precision but drop pointless trailing zeros for integers
        if float(v).is_integer():
            return str(int(v))
        return str(v)
    return str(v)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--states", required=True, help="comma-separated postal codes or FIPS, e.g. AL,GA,LA,MS")
    ap.add_argument("--start", required=True, help="YYYY-MM")
    ap.add_argument("--end", required=True, help="YYYY-MM")
    ap.add_argument("--csv-out", default="")
    ap.add_argument("--json-out", default="")
    args = ap.parse_args()
    states = [resolve_state(s) for s in args.states.split(",") if s.strip()]
    months = month_range(args.start, args.end)
    jobs = []
    for abbr, fips, name in states:
        for metric, (dataset, code) in series_map(fips).items():
            jobs.append((abbr, name, metric, dataset, code))
    data = {}
    names = {}
    errors = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = {pool.submit(fetch_series, ds, code): (abbr, metric, ds, code) for abbr, name, metric, ds, code in jobs}
        for fut in as_completed(futs):
            abbr, metric, ds, code = futs[fut]
            try:
                data[(abbr, metric)], names[(abbr, metric)] = fut.result()
            except Exception as e:  # noqa: BLE001
                errors.append(f"{abbr} {metric} {ds}/{code}: {e}")
    if errors:
        print("ERRORS:", *errors, sep="\n  ", file=sys.stderr)
        if not data:
            return 1
    headers = ["States", "Statistical Month"] + [h for k, h in COLUMNS]
    rows = []
    for abbr, fips, name in states:
        for month in months:
            vals = []
            for metric, _ in COLUMNS:
                d = data.get((abbr, metric), {})
                vals.append(fmt(d.get(month)))
            rows.append([name, month] + vals)
    print("| " + " | ".join(headers) + " |")
    print("|" + "|".join("---" for _ in headers) + "|")
    for row in rows:
        print("| " + " | ".join(row) + " |")
    print(f"\nSource: DBnomics mirror of BLS LAUS/CES, Not Seasonally Adjusted; retrieved {dt.date.today().isoformat()}.")
    print("Series IDs per state:", ", ".join(f"{a}:{c}" for a, _, metric, ds, c in jobs if a == states[0][0]))
    if args.csv_out:
        with open(args.csv_out, "w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f); w.writerow(headers); w.writerows(rows)
        print("CSV:", args.csv_out)
    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as f:
            json.dump({"headers": headers, "rows": rows, "errors": errors}, f, ensure_ascii=False, indent=2)
        print("JSON:", args.json_out)
    return 0 if not errors else 2


if __name__ == "__main__":
    raise SystemExit(main())
