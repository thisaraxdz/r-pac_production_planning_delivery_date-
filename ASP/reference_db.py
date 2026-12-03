"""
reference_db.py  -  the reference -> material table (SQLite file: planner.db)

One row per reference number. Material is always "coded" or "uncoded".
(COATED / UNCOATED in the planner's lists mean the same as coded / uncoded.)
"""

import sqlite3
from datetime import datetime
from pathlib import Path

DB_FILE = Path(__file__).parent / "planner.db"

MATERIAL_NAMES = {"coated": "coated", "coated": "coated",
                  "uncoated": "uncoated", "uncoated": "uncoated"}


def normal_material(text):
    """'COATED' -> 'coated', 'Uncoated ' -> 'uncoated', anything else -> None."""
    return MATERIAL_NAMES.get(str(text).strip().lower())


def connect():
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    conn.execute("""CREATE TABLE IF NOT EXISTS reference_material (
                        reference  TEXT PRIMARY KEY,
                        material   TEXT NOT NULL CHECK (material IN ('coded','uncoded')),
                        updated_at TEXT NOT NULL)""")
    return conn


def list_references():
    with connect() as conn:
        rows = conn.execute("SELECT reference, material, updated_at FROM reference_material "
                            "ORDER BY reference").fetchall()
    return [dict(r) for r in rows]


def get_map():
    """{reference: material}. Empty if the database file does not exist yet."""
    if not DB_FILE.exists():
        return {}
    with connect() as conn:
        return {r["reference"]: r["material"]
                for r in conn.execute("SELECT reference, material FROM reference_material")}


def save_reference(reference, material):
    """Adds a reference, or changes its material. Returns the saved row."""
    reference = str(reference or "").strip()
    material = normal_material(material)
    if not reference:
        raise ValueError("The reference number is empty.")
    if material is None:
        raise ValueError("Material must be coded or uncoded (coated / uncoated also work).")
    stamp = datetime.now().isoformat(timespec="seconds")
    with connect() as conn:
        conn.execute("""INSERT INTO reference_material (reference, material, updated_at)
                        VALUES (?, ?, ?)
                        ON CONFLICT(reference) DO UPDATE SET
                            material = excluded.material, updated_at = excluded.updated_at""",
                     (reference, material, stamp))
    return {"reference": reference, "material": material, "updated_at": stamp}


def delete_reference(reference):
    """Deletes one reference. Returns True if it existed."""
    with connect() as conn:
        cursor = conn.execute("DELETE FROM reference_material WHERE reference = ?",
                              (str(reference or "").strip(),))
    return cursor.rowcount > 0