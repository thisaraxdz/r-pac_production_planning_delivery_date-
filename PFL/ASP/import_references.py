"""
import_references.py  -  loads references from an Excel file into PostgreSQL (PFL_Planner)

Run from the ASP folder:
    py import_references.py check      -> only checks the file, saves NOTHING
    py import_references.py            -> checks and then saves

The file must be called References_template.xlsx and sit in the same folder as this script.
Safe to run again and again: empty boxes in Excel never erase what is already saved.
"""

import sys
from pathlib import Path

import pandas as pd

FILE = Path(__file__).parent / "References_template.xlsx"
CUT_TYPES = ["hot", "cool", "sonic"]


def clean(value):
    """Empty cell -> None, otherwise the value."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    text = str(value).strip()
    return text if text and text.lower() != "nan" else None


def number(value, name, row, problems, whole=False, low=0):
    text = clean(value)
    if text is None:
        return None
    try:
        n = float(text)
    except ValueError:
        problems.append(f"Row {row}: {name} must be a number, found '{text}'.")
        return None
    if n < low or (whole and not n.is_integer()):
        problems.append(f"Row {row}: {name} is not allowed: '{text}'.")
        return None
    return int(n) if whole else n


def read_rows():
    if not FILE.exists():
        sys.exit(f"File not found: {FILE}")
    frame = pd.read_excel(FILE, sheet_name="References")
    frame.columns = [str(c).strip() for c in frame.columns]
    need = ["Reference", "Brand", "Length_mm", "Ups", "Front colours", "Back colours",
            "Cut type", "Oven minutes"]
    missing = [c for c in need if c not in frame.columns]
    if missing:
        sys.exit(f"The file has no column(s): {missing}")

    rows, problems, seen = [], [], set()
    for index, line in frame.iterrows():
        excel_row = index + 2
        ref = clean(line["Reference"])
        if not ref:
            continue
        if ref in seen:
            problems.append(f"Row {excel_row}: the reference appears twice: {ref}")
            continue
        seen.add(ref)
        cut = clean(line["Cut type"])
        cut = cut.lower() if cut else None
        if cut is not None and cut not in CUT_TYPES:
            problems.append(f"Row {excel_row}: cut type must be hot, cool or sonic, found '{cut}'.")
            cut = None
        rows.append({
            "ref": ref,
            "brand": clean(line["Brand"]),
            "length": number(line["Length_mm"], "Length_mm", excel_row, problems, low=0.0001),
            "ups": number(line["Ups"], "Ups", excel_row, problems, whole=True, low=1),
            "front": number(line["Front colours"], "Front colours", excel_row, problems, whole=True),
            "back": number(line["Back colours"], "Back colours", excel_row, problems, whole=True),
            "cut": cut,
            "oven": number(line["Oven minutes"], "Oven minutes", excel_row, problems, low=0.0001),
            "excel_row": excel_row,
        })
    return rows, problems


SQL = """
INSERT INTO pfl_references
    (reference, brand, front_colours, back_colours, length_mm, ups, cut_type, oven_minutes, updated_at)
VALUES
    (%(ref)s, %(brand)s, COALESCE(%(front)s::int, 0), COALESCE(%(back)s::int, 0),
     %(length)s::numeric, COALESCE(%(ups)s::int, 1), %(cut)s, %(oven)s::numeric, now())
ON CONFLICT (reference) DO UPDATE SET
    brand = COALESCE(%(brand)s, pfl_references.brand),
    front_colours = CASE WHEN COALESCE(%(front)s::int, 0) + COALESCE(%(back)s::int, 0) > 0
                         THEN COALESCE(%(front)s::int, 0) ELSE pfl_references.front_colours END,
    back_colours  = CASE WHEN COALESCE(%(front)s::int, 0) + COALESCE(%(back)s::int, 0) > 0
                         THEN COALESCE(%(back)s::int, 0) ELSE pfl_references.back_colours END,
    length_mm = COALESCE(%(length)s::numeric, pfl_references.length_mm),
    ups = COALESCE(%(ups)s::int, pfl_references.ups),
    cut_type = COALESCE(%(cut)s, pfl_references.cut_type),
    oven_minutes = COALESCE(%(oven)s::numeric, pfl_references.oven_minutes),
    updated_at = now()
"""


def main():
    check_only = len(sys.argv) > 1 and sys.argv[1].lower() == "check"
    rows, problems = read_rows()

    complete = [r for r in rows if (r["front"] or 0) + (r["back"] or 0) > 0 and r["cut"] and r["length"]]
    print(f"References in the file: {len(rows)}")
    print(f"  complete (colours, cut type and length given): {len(complete)}")
    print(f"  still need data: {len(rows) - len(complete)}")

    if not check_only:
        # Only now do we talk to the database
        import reference_db
        reference_db.setup_tables()
        for r in rows:
            if (r["front"] or 0) + (r["back"] or 0) > 0 and \
                    not reference_db.machines_that_fit(r["front"] or 0, r["back"] or 0):
                problems.append(f"Row {r['excel_row']}: no printing machine can print "
                                f"{r['front']} front and {r['back']} back colours.")

    if problems:
        print("\nPLEASE FIX THESE FIRST (nothing was saved):")
        for p in problems[:40]:
            print("  -", p)
        if len(problems) > 40:
            print(f"  ... and {len(problems) - 40} more")
        sys.exit(1)

    if check_only:
        print("\nCheck finished: no problems. Run again without 'check' to save.")
        return

    with reference_db.session() as conn:
        for r in rows:
            conn.execute(SQL, r)
    print(f"\nSaved {len(rows)} references to the database.")


if __name__ == "__main__":
    main()