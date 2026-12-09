"""
reference_db.py  -  the reference table (SQLite file: planner.db)

One row per reference number AND machine. The same reference can be on two
machines (for example the front on SM-A and the back on the 7-K).

Material is "coated" or "uncoated". It is required for the 7-K (it decides
the blanket changes) and optional for the other machines.
The older spellings coded / uncoded are still understood and are stored as
coated / uncoated.
"""

import shutil
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

DB_FILE = Path(__file__).parent / "planner.db"

DEFAULT_MACHINE = "7-K"              # used when a request does not say the machine
MATERIAL_REQUIRED_FOR = {"7-K"}      # machines where the material must be given

SM_MACHINES = {"SM-52"}              # the SM machine (the SM details tables belong to it)
# SM-A, SM-B and SM-C are not separate machines in the system: which one an
# order uses is decided later, when the schedule is made. They all mean SM-52.
MACHINE_ALIASES = {"SM-A": "SM-52", "SM-B": "SM-52", "SM-C": "SM-52"}

MATERIAL_NAMES = {"coated": "coated", "uncoated": "uncoated",
                  "coded": "coated", "uncoded": "uncoated"}

TABLE_SQL = """CREATE TABLE IF NOT EXISTS reference_material (
                   reference  TEXT NOT NULL,
                   machine    TEXT NOT NULL,
                   material   TEXT CHECK (material IS NULL OR material IN ('coated','uncoated')),
                   updated_at TEXT NOT NULL,
                   PRIMARY KEY (reference, machine))"""


# SM-52: the columns (fields) are NOT fixed. They are copied from the Excel sheet
# that the planner uploads and stored in the database (see sm_db.py).
SM_FIELDS_SQL = """CREATE TABLE IF NOT EXISTS sm_fields (
                       key        TEXT PRIMARY KEY,
                       label      TEXT NOT NULL,
                       data_type  TEXT NOT NULL CHECK (data_type IN ('whole_number','number','text')),
                       required   INTEGER NOT NULL DEFAULT 0,
                       minimum    REAL,
                       headings   TEXT NOT NULL DEFAULT '[]',
                       sort_order INTEGER NOT NULL DEFAULT 0,
                       active     INTEGER NOT NULL DEFAULT 1)"""
SM_DETAILS_SQL = """CREATE TABLE IF NOT EXISTS sm_reference_details (
                        reference  TEXT NOT NULL,
                        machine    TEXT NOT NULL,
                        data       TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        PRIMARY KEY (reference, machine))"""


def normal_material(text):
    """'COATED' -> 'coated', 'Uncoded ' -> 'uncoated', anything else -> None."""
    return MATERIAL_NAMES.get(str(text).strip().lower())


def normal_machine(text):
    name = str(text or "").strip().upper()
    return MACHINE_ALIASES.get(name, name)


def _upgrade_old_table(conn):
    """Old table (reference + material only) -> new table with a machine column.
    Every old row becomes machine 7-K, and coded/uncoded become coated/uncoated."""
    conn.execute("ALTER TABLE reference_material RENAME TO reference_material_old")
    conn.execute(TABLE_SQL)
    for row in conn.execute("SELECT reference, material, updated_at "
                            "FROM reference_material_old").fetchall():
        conn.execute("INSERT OR IGNORE INTO reference_material "
                     "(reference, machine, material, updated_at) VALUES (?, ?, ?, ?)",
                     (row["reference"], DEFAULT_MACHINE,
                      MATERIAL_NAMES.get(str(row["material"]).lower()), row["updated_at"]))
    conn.execute("DROP TABLE reference_material_old")
    conn.commit()


def _merge_old_sm_names(conn):
    """Rows saved earlier as SM-A / SM-B / SM-C become SM-52 (a row that already
    exists for SM-52 is kept, the duplicate is dropped)."""
    for table in ("reference_material", "sm_reference_details"):
        for old, new in MACHINE_ALIASES.items():
            conn.execute(f"UPDATE OR IGNORE {table} SET machine = ? WHERE machine = ?", (new, old))
            conn.execute(f"DELETE FROM {table} WHERE machine = ?", (old,))


@contextmanager
def session():
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    try:
        columns = [r["name"] for r in conn.execute("PRAGMA table_info(reference_material)")]
        if columns and "machine" not in columns:
            _upgrade_old_table(conn)
        conn.execute(TABLE_SQL)
        conn.execute(SM_FIELDS_SQL)
        conn.execute(SM_DETAILS_SQL)
        _merge_old_sm_names(conn)
        yield conn
        conn.commit()
    finally:
        conn.close()


def list_references(machine=None):
    """All rows (or only one machine): [{reference, machine, material, updated_at}]."""
    sql = "SELECT reference, machine, material, updated_at FROM reference_material"
    args = ()
    if machine:
        sql += " WHERE machine = ?"
        args = (normal_machine(machine),)
    with session() as conn:
        rows = conn.execute(sql + " ORDER BY machine, reference", args).fetchall()
    return [dict(r) for r in rows]


def get_map(machine=DEFAULT_MACHINE):
    """{reference: material} for one machine (rows without a material are left out).
    Empty if the database file does not exist yet."""
    if not DB_FILE.exists():
        return {}
    with session() as conn:
        return {r["reference"]: r["material"] for r in conn.execute(
            "SELECT reference, material FROM reference_material "
            "WHERE machine = ? AND material IS NOT NULL", (normal_machine(machine),))}


def save_reference(reference, machine=None, material=None):
    """Adds a reference for a machine, or changes its material. Returns the saved row."""
    reference = str(reference or "").strip()
    machine = normal_machine(machine) or DEFAULT_MACHINE
    material_text = "" if material is None else str(material).strip()
    material_name = normal_material(material_text) if material_text else None

    if not reference:
        raise ValueError("The reference number is empty.")
    if material_text and material_name is None:
        raise ValueError("Material must be coated or uncoated.")
    if material_name is None and machine in MATERIAL_REQUIRED_FOR:
        raise ValueError(f"Material (coated or uncoated) is required for {machine}.")

    stamp = datetime.now().isoformat(timespec="seconds")
    with session() as conn:
        conn.execute("""INSERT INTO reference_material (reference, machine, material, updated_at)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(reference, machine) DO UPDATE SET
                            material = excluded.material, updated_at = excluded.updated_at""",
                     (reference, machine, material_name, stamp))
    return {"reference": reference, "machine": machine,
            "material": material_name, "updated_at": stamp}


def delete_reference(reference, machine=None):
    """Deletes one reference of one machine. Returns True if it existed."""
    ref = str(reference or "").strip()
    mach = normal_machine(machine) or DEFAULT_MACHINE
    with session() as conn:
        cursor = conn.execute("DELETE FROM reference_material WHERE reference = ? AND machine = ?",
                              (ref, mach))
        conn.execute("DELETE FROM sm_reference_details WHERE reference = ? AND machine = ?",
                     (ref, mach))                       # the SM numbers go with it
    return cursor.rowcount > 0


def backup_database():
    """Copies planner.db to planner_backup_<date_time>.db. Returns the file name (or None)."""
    if not DB_FILE.exists():
        return None
    target = DB_FILE.with_name(f"planner_backup_{datetime.now():%Y%m%d_%H%M%S}.db")
    shutil.copy2(DB_FILE, target)
    return target.name
