"""
run_7k.py  -  7-K day planning, version 3 (also used by the dashboard helper)

What this file does (in order):
  1. Reads the planner's sheet (only the rows where MACHINE is 7-K)
  2. Checks the data and stops with a clear message if something is wrong
  3. Writes the facts and calls clingo with sevenk_rules.lp
  4. Fills the PRINTING Date column and saves a NEW Excel file (your original
     file is never changed)

Run:   py run_7k.py
"""

import math
import sys
from copy import copy
from datetime import date, datetime, timedelta
from pathlib import Path

import clingo
import pandas as pd

import reference_db
from openpyxl import load_workbook
from openpyxl.styles import Alignment, Font, PatternFill

# =====================================================================
# SETTINGS  -  the only part you normally need to edit
# =====================================================================

BASE_DIR = Path(__file__).parent
INPUT_FILE = BASE_DIR / "Inputs.xlsx"               # the planner's Excel file
RULES_FILE = BASE_DIR / "sevenk_rules.lp"           # the ASP rules
OUTPUT_FILE = BASE_DIR / "Inputs_planned.xlsx"      # the plan is saved here

SHEET_NAME = "Sheet1"        # the sheet that holds the job list
MACHINE_NAME = "7-K"         # only rows with this machine are planned

# Column headings exactly as written in the planner's sheet
# (spaces at the start or end of a heading do not matter).
COLUMNS = {
    "so": "New S/O Nu",
    "order_type": "Order type",
    "material": "CODE /UNCODED",
    "reference": "REFFERANCE",
    "clicks": "TOTAL CLICKS",
    "machine": "MACHINE",
    "print_date": "PRINTING Date",       # the plan is written into this column
}
# Optional column shown in the dashboard (the plan still works if it is missing)
OPTIONAL_COLUMNS = {"customer": "CUSTOMER"}
# Optional columns, used only to double-check the clicks. Use None to switch off.
CHECK_COLUMNS = {"quantity": "Quantity", "up_plan": "UP PLAN", "colours": "NO OF COLOURS"}

# What did the 7-K print last, before this list starts?  "coated" or "uncoated"
LAST_MATERIAL = "uncoated"

CAPACITY_PER_DAY = 80000      # clicks per day (shift A + shift B)
CAPACITY_PER_SHIFT = 40000    # clicks per shift
PLAN_DAYS = 4                 # working days planned in one round; jobs that do
                              # not fit wait for the next round (carry-over)
WORKING_SUNDAY = False        # True if Sunday is also a working day
START_DATE = date.today()      # day 1 of the plan (today). For a fixed test date write: date(2026, 8, 4)
TIME_LIMIT_SECONDS = 60       # stop searching after this many seconds

# How the order type written in the sheet is understood.
# Left side = text in the sheet (capital letters do not matter).
# Right side = the name used inside the model.
ORDER_TYPE_NAMES = {
    "replacement": "replacement",
    "replace": "replacement",
    "quick response": "quick_response",
    "qr": "quick_response",
    "core": "core",
    "express": "express",
    "speed": "speed",
    "customer urgency": "customer_urgent",
    "customer urgent": "customer_urgent",
    "sample": "sample",
    "normal": "normal",
}
# The sheet may say CODED / UNCODED; this is understood as COATED / UNCOATED
MATERIAL_NAMES = reference_db.MATERIAL_NAMES

# PRIORITY LEVELS. A bigger number = more important.
# Order from the planner: REPLACE > QR > CORE > EXPRESS/SPEED
#                          > CUSTOMER URGENT > SAMPLE > NORMAL
# FILL and SWITCH sit between them as a first guess. This guess must be
# confirmed with the planner.
URGENCY_LEVELS = {
    "replacement": 10,
    "quick_response": 9,
    "core": 8,
    "express": 7,
    "speed": 7,
    "customer_urgent": 6,
    "sample": 3,
    "normal": 2,
}
FILL_LEVEL = 5      # fill each day close to 80,000 clicks
SWITCH_LEVEL = 4    # fewer coated <-> uncoated blanket changes
REF_LEVEL = 1       # same reference on the same day


# =====================================================================
# STEP 1 and 2:  READ THE EXCEL FILE AND CHECK THE DATA
# =====================================================================

class DataProblem(Exception):
    """Raised when the Excel data cannot be used."""


def clean_text(value):
    if pd.isna(value):
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value).strip()


def read_input(input_path, exclude_so=None):                  # NEW: exclude_so
    exclude_so = set(exclude_so or [])                        # NEW: SO numbers deleted in the dashboard

    if not Path(input_path).exists():
        raise DataProblem(f"Input file not found: {input_path}")

    try:
        frame = pd.read_excel(input_path, sheet_name=SHEET_NAME)
    except ValueError:
        raise DataProblem(
            f"Could not read the Excel file. Please check that it is an .xlsx file "
            f"with a sheet called '{SHEET_NAME}'.")
    frame.columns = [str(c).strip() for c in frame.columns]

    missing = [name for name in COLUMNS.values() if name not in frame.columns]
    if missing:
        raise DataProblem(
            f"Sheet '{SHEET_NAME}' has no column called {missing}.\n"
            f"   Columns found: {list(frame.columns)}\n"
            f"   Fix: change the names in COLUMNS at the top of run_7k.py."
        )
    can_check = CHECK_COLUMNS and all(n in frame.columns for n in CHECK_COLUMNS.values())

    table = reference_db.get_map(MACHINE_NAME)   # reference -> material for this machine (planner.db)
    job_list, problems, warnings = [], [], []
    seen, material_of, not_in_table = set(), {}, set()
    other_machine = 0

    for index, row in frame.iterrows():
        so = clean_text(row[COLUMNS["so"]])
        if not so:
            continue                                   # empty row
        if so in exclude_so:                           # NEW
            continue                                   # NEW: deleted in the dashboard, leave it out
        if clean_text(row[COLUMNS["machine"]]).upper() != MACHINE_NAME.upper():
            other_machine += 1
            continue                                   # a different machine
        if so in seen:
            problems.append(f"SO {so}: appears more than once.")
            continue
        seen.add(so)

        ref = clean_text(row[COLUMNS["reference"]])
        type_text = clean_text(row[COLUMNS["order_type"]]).lower()
        mat_text = clean_text(row[COLUMNS["material"]]).lower()
        clicks = row[COLUMNS["clicks"]]

        row_problems = []
        if not ref:
            row_problems.append(f"SO {so}: reference is empty.")
        if type_text not in ORDER_TYPE_NAMES:
            row_problems.append(f"SO {so}: unknown order type '{type_text}'.")
        if pd.isna(clicks) or float(clicks) <= 0:
            row_problems.append(f"SO {so}: TOTAL CLICKS must be more than 0, found '{clicks}'.")
        if row_problems:
            problems += row_problems
            continue

        sheet_material = MATERIAL_NAMES.get(mat_text)
        if ref in table:                       # the reference table is trusted first
            material = table[ref]
            if sheet_material and sheet_material != material:
                warnings.append(
                    f"SO {so}: the sheet says {sheet_material.upper()} but the reference "
                    f"table says {material.upper()} for '{ref}'. The table is used.")
        elif sheet_material:
            material = sheet_material
            if table and ref not in not_in_table:
                not_in_table.add(ref)
                warnings.append(f"Reference '{ref}' is not in the reference table yet. "
                                f"The sheet's value ({material.upper()}) is used. Please add it.")
        else:
            problems.append(f"SO {so}: material is empty or not understood ('{mat_text}') "
                            f"and reference '{ref}' is not in the reference table.")
            continue
        if ref in material_of and material_of[ref] != material:
            problems.append(f"Reference '{ref}' is COATED in one row and UNCOATED in another (SO {so}).")
            continue
        material_of[ref] = material

        # The sheet's clicks are not whole numbers (for example 48.19).
        # The model needs whole clicks, so we round UP (safe side).
        clicks_whole = math.ceil(float(clicks) - 1e-9)

        if can_check:
            try:
                expected = (float(row[CHECK_COLUMNS["quantity"]]) /
                            float(row[CHECK_COLUMNS["up_plan"]]) *
                            float(row[CHECK_COLUMNS["colours"]]))
                if abs(expected - float(clicks)) > 1:
                    warnings.append(
                        f"SO {so}: TOTAL CLICKS in the sheet is {float(clicks):,.0f}, but "
                        f"Quantity / UP PLAN x COLOURS gives {expected:,.0f}. "
                        f"The sheet value is used. Please check this cell.")
            except (TypeError, ValueError, ZeroDivisionError):
                pass

        customer = ""
        if OPTIONAL_COLUMNS["customer"] in frame.columns:
            customer = clean_text(row[OPTIONAL_COLUMNS["customer"]])

        job_list.append({
            "so": so, "reference": ref, "customer": customer,
            "order_type": ORDER_TYPE_NAMES[type_text],
            "clicks": clicks_whole, "material": material,
            "excel_row": index + 2,                    # row number in Excel
        })

    if problems:
        raise DataProblem("Please fix these rows in the Excel file:\n   " + "\n   ".join(problems))
    if not job_list:
        raise DataProblem(f"No rows with MACHINE = {MACHINE_NAME} found.")
    return job_list, warnings, other_machine


# =====================================================================
# STEP 3:  WRITE THE FACTS AND CALL CLINGO
# =====================================================================

def greedy_hint(job_list, horizon):
    """A simple planner-like plan: most urgent first, bigger jobs first,
    each job goes to the earliest day that still has room (else it waits).
    It is only a starting suggestion for the solver."""
    room = {d: CAPACITY_PER_DAY for d in range(1, horizon + 1)}
    hint = {}
    for j in sorted(job_list, key=lambda j: (-URGENCY_LEVELS[j["order_type"]], -j["clicks"])):
        day = next((d for d in room if room[d] >= j["clicks"]), horizon + 1)
        if day <= horizon:
            room[day] -= j["clicks"]
        hint[j["so"]] = day
    return hint


def make_facts(job_list, last_material, horizon):
    lines = [f"horizon({horizon}).", f"capacity({CAPACITY_PER_DAY}).",
             f"last_material({last_material})."]
    for so, day in greedy_hint(job_list, horizon).items():
        lines.append(f'hint("{so}",{day}).')
    for t, level in URGENCY_LEVELS.items():
        lines.append(f"urgency_level({t},{level}).")
    lines += [f"fill_level({FILL_LEVEL}).", f"switch_level({SWITCH_LEVEL}).",
              f"ref_level({REF_LEVEL})."]
    refs_done = set()
    for j in job_list:
        lines.append(f'job("{j["so"]}").')
        lines.append(f'job_ref("{j["so"]}","{j["reference"]}").')
        lines.append(f'clicks("{j["so"]}",{j["clicks"]}).')
        lines.append(f'order_type("{j["so"]}",{j["order_type"]}).')
        if j["reference"] not in refs_done:
            lines.append(f'ref_material("{j["reference"]}",{j["material"]}).')
            refs_done.add(j["reference"])
    return "\n".join(lines)


def solve(facts, limit):
    ctl = clingo.Control(["--opt-mode=opt", "--heuristic=Domain"])
    ctl.load(str(RULES_FILE))
    ctl.add("base", [], facts)
    ctl.ground([("base", [])])

    best = {"atoms": None}

    def on_model(model):
        best["atoms"] = model.symbols(shown=True)

    with ctl.solve(on_model=on_model, async_=True) as handle:
        finished = handle.wait(limit)
        if not finished:
            handle.cancel()
        handle.get()

    if best["atoms"] is None:
        return None, False
    return best, finished


# =====================================================================
# STEP 4:  BUILD THE PLAN
# =====================================================================

def working_dates(count, start):
    """Real dates for day 1, 2, 3 ... (Sundays skipped unless WORKING_SUNDAY)."""
    dates, d = [], start
    while len(dates) < count:
        if WORKING_SUNDAY or d.weekday() != 6:
            dates.append(d)
        d += timedelta(days=1)
    return dates


def shift_note(start, end):
    if start >= CAPACITY_PER_SHIFT:
        return "B"
    if end > CAPACITY_PER_SHIFT:
        return "A to B"
    return "A"


def build_plan(job_list, atoms, horizon, start):
    by_so = {j["so"]: j for j in job_list}
    day_of, first_mat = {}, {}
    for a in atoms:
        if a.name == "assign":
            day_of[a.arguments[0].string] = a.arguments[1].number
        elif a.name == "first_mat":
            first_mat[a.arguments[0].number] = a.arguments[1].name

    dates = working_dates(horizon, start)
    plan_rows, day_rows = [], []
    for d in range(1, horizon + 1):
        todays = [by_so[so] for so, dd in day_of.items() if dd == d]
        if not todays:
            day_rows.append([d, dates[d - 1], 0, 0, CAPACITY_PER_DAY])
            continue

        block_order = [first_mat[d]] + [m for m in ("coated", "uncoated") if m != first_mat[d]]
        sequence = []
        for mat in block_order:
            groups = {}
            for j in (x for x in todays if x["material"] == mat):
                groups.setdefault(j["reference"], []).append(j)      # same reference together
            ordered = sorted(groups.values(),
                             key=lambda g: (-max(URGENCY_LEVELS[j["order_type"]] for j in g),
                                            g[0]["reference"]))
            for g in ordered:
                sequence += sorted(g, key=lambda j: (-URGENCY_LEVELS[j["order_type"]], j["clicks"]))

        running = 0
        for position, j in enumerate(sequence, start=1):
            start, end = running, running + j["clicks"]
            plan_rows.append([d, dates[d - 1], position, j["so"], j["order_type"].upper(),
                              j["reference"], j["material"].upper(), j["clicks"],
                              end, shift_note(start, end)])
            running = end
        day_rows.append([d, dates[d - 1], len(sequence), running, CAPACITY_PER_DAY - running])

    waiting = sorted((by_so[so] for so, dd in day_of.items() if dd == horizon + 1),
                     key=lambda j: (-URGENCY_LEVELS[j["order_type"]], j["so"]))
    waiting_rows = [[j["so"], j["order_type"].upper(), j["reference"],
                     j["material"].upper(), j["clicks"]] for j in waiting]

    plan_head = ["Day", "Date", "Order in day", "SO", "Order type", "Reference",
                 "Material", "Clicks", "Clicks so far (end)", "7-K shift"]
    day_head = ["Day", "Date", "Jobs", "Clicks planned", "Clicks unused"]
    wait_head = ["SO", "Order type", "Reference", "Material", "Clicks"]
    return (plan_head, plan_rows), (day_head, day_rows), (wait_head, waiting_rows)


def count_changes(atoms):
    return sum(1 for a in atoms if a.name in ("switch_enter", "switch_inside"))


# =====================================================================
# STEP 5:  WRITE THE RESULT INTO EXCEL
# =====================================================================

HEAD_FONT = Font(name="Arial", bold=True, color="463C2D")
HEAD_FILL = PatternFill("solid", start_color="F4CC5C")
BODY_FONT = Font(name="Arial")
DATE_FORMAT = "DD-MMM-YYYY"


def write_table(ws, head, rows):
    ws.append(head)
    for c in ws[1]:
        c.font, c.fill = HEAD_FONT, HEAD_FILL
        c.alignment = Alignment(horizontal="center", wrap_text=True)
    for r in rows:
        ws.append(r)
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.font = BODY_FONT
            if isinstance(c.value, (date, datetime)):
                c.number_format = DATE_FORMAT
            elif isinstance(c.value, int):
                c.number_format = "#,##0"
    for i, name in enumerate(head, start=1):
        width = max([len(str(name))] + [len(str(r[i - 1])) for r in rows]) + 3
        ws.column_dimensions[ws.cell(1, i).column_letter].width = max(width, 14 if "Date" in name else 8)
    ws.freeze_panes = "A2"


def save_excel(input_path, output_path, start, job_list, big, atoms, horizon, plan, days, waiting):
    day_of = {}
    for a in atoms:
        if a.name == "assign":
            day_of[a.arguments[0].string] = a.arguments[1].number
    dates = working_dates(horizon, start)
    plan_rows = plan[1]
    position = {r[3]: (r[0], r[2], r[9]) for r in plan_rows}      # SO -> day, order, shift

    wb = load_workbook(input_path)
    ws = wb[SHEET_NAME]
    header = {str(c.value).strip(): c.column for c in ws[1] if c.value is not None}
    print_col = header.get(COLUMNS["print_date"]) or ws.max_column + 1
    if COLUMNS["print_date"] not in header:
        ws.cell(1, print_col, COLUMNS["print_date"])

    first_new = ws.max_column + 1
    for offset, name in enumerate(["PLAN DAY", "PRINT ORDER IN DAY", "7-K SHIFT"]):
        cell = ws.cell(1, first_new + offset, name)
        cell._style = copy(ws.cell(1, print_col)._style)
        ws.column_dimensions[cell.column_letter].width = 20
    ws.column_dimensions[ws.cell(1, print_col).column_letter].width = 16

    for j in job_list:
        r = j["excel_row"]
        cell = ws.cell(r, print_col)
        if j["so"] in position:
            d, order, shift = position[j["so"]]
            cell.value = datetime.combine(dates[d - 1], datetime.min.time())
            cell.number_format = DATE_FORMAT
            ws.cell(r, first_new, d)
            ws.cell(r, first_new + 1, order)
            ws.cell(r, first_new + 2, shift)
        elif day_of.get(j["so"]) == horizon + 1:
            cell.value = "WAITING"
    for j in big:
        ws.cell(j["excel_row"], print_col).value = "NEEDS DECISION"

    write_table(wb.create_sheet("7-K Plan"), plan[0], plan_rows)
    write_table(wb.create_sheet("Day summary"), days[0], days[1])
    if waiting[1]:
        write_table(wb.create_sheet("Waiting list"), waiting[0], waiting[1])
    if big:
        write_table(wb.create_sheet("Needs decision"), ["SO", "Reference", "Clicks"],
                    [[j["so"], j["reference"], j["clicks"]] for j in big])
    wb.save(output_path)


# =====================================================================
# COMPUTE THE PLAN  (used by main() below and by planner_api.py)
# =====================================================================

def compute_plan(input_path=None, last_material=None, start_date=None, time_limit=None,
                 exclude_so=None):                                # NEW: exclude_so
    """Runs the whole 7-K planning and returns the answer as a dictionary.
    exclude_so = SO numbers that were deleted in the dashboard (left out of the plan).
    Raises DataProblem with a clear message if the data cannot be used."""
    input_path = Path(input_path or INPUT_FILE)
    last_material = reference_db.normal_material(last_material or LAST_MATERIAL)
    if last_material is None:
        raise DataProblem("last material must be 'coated' or 'uncoated'.")
    start = start_date or START_DATE
    limit = time_limit or TIME_LIMIT_SECONDS

    job_list, warnings, other_machine = read_input(input_path, exclude_so)   # NEW: exclude_so

    big = [j for j in job_list if j["clicks"] > CAPACITY_PER_DAY]
    normal_jobs = [j for j in job_list if j["clicks"] <= CAPACITY_PER_DAY]
    if not normal_jobs:
        raise DataProblem("Every job is bigger than one day (needs a planner decision).")

    total = sum(j["clicks"] for j in normal_jobs)
    horizon = max(1, min(math.ceil(total / CAPACITY_PER_DAY) + 1, PLAN_DAYS))

    best, finished = solve(make_facts(normal_jobs, last_material, horizon), limit)
    if best is None:
        raise DataProblem("No plan found. Please check the data.")

    plan, days, waiting = build_plan(normal_jobs, best["atoms"], horizon, start)
    by_so = {j["so"]: j for j in job_list}

    def label(job):
        return job["order_type"].replace("_", " ").upper()

    def record(job, status, row=None):
        return {
            "so": job["so"], "reference": job["reference"], "customer": job["customer"],
            "order_type": label(job), "material": job["material"].upper(),
            "clicks": job["clicks"], "machine": MACHINE_NAME, "status": status,
            "plan_day": row[0] if row else None,
            "plan_date": row[1].isoformat() if row else None,
            "order_in_day": row[2] if row else None,
            "shift": row[9] if row else None,
        }

    jobs = [record(by_so[r[3]], "planned", r) for r in plan[1]]
    jobs += [record(by_so[r[0]], "waiting") for r in waiting[1]]
    jobs += [record(j, "needs_decision") for j in big]

    day_list = [{"day": r[0], "date": r[1].isoformat(), "jobs": r[2],
                 "clicks_planned": r[3], "clicks_unused": r[4]} for r in days[1]]

    return {
        "meta": {
            "machine": MACHINE_NAME,
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "start_date": start.isoformat(),
            "last_material": last_material,
            "capacity_per_day": CAPACITY_PER_DAY,
            "total_clicks_planned": total,
            "jobs_planned": len(plan[1]),
            "jobs_waiting": len(waiting[1]),
            "jobs_need_decision": len(big),
            "blanket_changes": count_changes(best["atoms"]),
            "search_finished": finished,
            "label": ("Best plan found (search finished, proven best under the rules)."
                      if finished else
                      "Best plan found so far (time limit reached, NOT proven best)."),
            "rows_skipped_other_machines": other_machine,
        },
        "warnings": warnings,
        "days": day_list,
        "jobs": jobs,
        "_internal": {"job_list": job_list, "big": big, "atoms": best["atoms"],
                      "horizon": horizon, "plan": plan, "days": days,
                      "waiting": waiting, "start": start, "input_path": input_path},
    }


# =====================================================================
# MAIN  (command line:  py run_7k.py)
# =====================================================================

def main():
    try:
        result = compute_plan()
    except DataProblem as problem:
        print("\nDATA PROBLEM\n", problem)
        sys.exit(1)

    meta, inner = result["meta"], result["_internal"]
    plan, days, waiting = inner["plan"], inner["days"], inner["waiting"]

    for w in result["warnings"]:
        print("WARNING (please check):", w)
    if inner["big"]:
        print("\nNEEDS A PLANNER DECISION (more clicks than one day, not planned here):")
        for j in inner["big"]:
            print(f"   SO {j['so']}  reference {j['reference']}  {j['clicks']:,} clicks")

    print(f"\nRows skipped (other machines): {meta['rows_skipped_other_machines']}")
    print(f"Jobs planned: {meta['jobs_planned'] + meta['jobs_waiting']}   "
          f"total clicks: {meta['total_clicks_planned']:,}   "
          f"days tried: {inner['horizon']}   machine now holds: {meta['last_material']}")
    print("\n" + meta["label"])
    print(f"Blanket changes in this plan: {meta['blanket_changes']}")

    print("\nDAY SUMMARY")
    print(pd.DataFrame(days[1], columns=days[0]).to_string(index=False))
    print("\nPLAN, DAY BY DAY")
    print(pd.DataFrame(plan[1], columns=plan[0]).to_string(index=False))
    if waiting[1]:
        print(f"\nWAITING LIST (carried to the next round): {len(waiting[1])} jobs")
        print(pd.DataFrame(waiting[1], columns=waiting[0]).to_string(index=False))

    try:
        save_excel(inner["input_path"], OUTPUT_FILE, inner["start"], inner["job_list"],
                   inner["big"], inner["atoms"], inner["horizon"], plan, days, waiting)
    except PermissionError:
        print(f"\nCould not save {OUTPUT_FILE.name}. Please close it in Excel and run again.")
        sys.exit(1)
    print(f"\nSaved: {OUTPUT_FILE}")


if __name__ == "__main__":
    main()