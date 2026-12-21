"""
planner_api.py  -  the helper program between the dashboard and the ASP planner

Start it with:   py planner_api.py
Then open:       http://127.0.0.1:5000        (a small preview page)

The dashboard talks to it through these addresses:
  GET  /api/health         -> {"ok": true}   (is the helper running?)
  POST /api/plan           -> runs the planner and returns the plan as JSON
                              (optional form fields: file, last_material, start_date,
                               exclude_so = a JSON list of SO numbers to leave out)
  GET  /api/plan/latest    -> the last plan that was made (no new run)
  GET  /api/plan/source    -> which Excel sheet the planner is using (the last one uploaded)
"""

import inspect
import json
import os
import shutil
import tempfile
import threading
from datetime import date, datetime
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

import reference_db
import run_7k
import monte_carlo_7k
import sm_db
import sm_import

BASE_DIR = Path(__file__).parent
LATEST_FILE = BASE_DIR / "last_plan.json"

# The last Excel sheet the planner uploaded is kept here, so the plan can be run again
# (for example after deleting a job) without uploading the sheet again.
DATA_DIR = BASE_DIR / "data"
SOURCE_FILE = DATA_DIR / "last_upload.xlsx"
SOURCE_INFO = DATA_DIR / "last_upload.json"

app = Flask(__name__)
busy = threading.Lock()          # only one plan is made at a time


@app.after_request
def allow_dashboard(response):
    """Lets the React dashboard (another address on the same laptop) call this helper."""
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    return response


@app.route("/")
def preview_page():
    return send_from_directory(BASE_DIR, "planner_preview.html")


@app.route("/api/health")
def health():
    return jsonify({"ok": True})


@app.route("/api/references", methods=["GET", "POST", "DELETE", "OPTIONS"])
def references():
    """GET = list all (optional filter: ?machine=SM-A).
    POST {reference, machine, material} = add or change one.
    DELETE {reference, machine} = remove one.
    If machine is not given it is 7-K. Material is "coated" or "uncoated"
    (required for the 7-K, optional for other machines)."""
    if request.method == "OPTIONS":
        return ("", 204)
    if request.method == "GET":
        return jsonify({"references": reference_db.list_references(request.args.get("machine"))})

    body = request.get_json(silent=True) or {}
    if request.method == "POST":
        try:
            return jsonify(reference_db.save_reference(
                body.get("reference"), body.get("machine"), body.get("material")))
        except ValueError as problem:
            return jsonify({"error": str(problem)}), 400
    if reference_db.delete_reference(body.get("reference"), body.get("machine")):
        return jsonify({"deleted": str(body.get("reference")).strip(),
                        "machine": reference_db.normal_machine(body.get("machine")) or reference_db.DEFAULT_MACHINE})
    return jsonify({"error": "That reference is not in the table for this machine."}), 404


@app.route("/api/sm-fields", methods=["GET", "POST", "DELETE", "OPTIONS"])
def sm_fields():
    """The columns of the SM-52 table. They are copied from the Excel sheets that are uploaded.
    GET    = list the columns [ {key, label, data_type: "number"|"text", sort_order} ]
    POST   {label, data_type?} = add one more column by hand
           (send "key" too to change the title of an existing column)
    DELETE {key} = hide a column (its stored values are kept)"""
    if request.method == "OPTIONS":
        return ("", 204)
    if request.method == "GET":
        return jsonify({"fields": sm_db.list_fields()})
    body = request.get_json(silent=True) or {}
    try:
        if request.method == "POST":
            return jsonify(sm_db.save_field(body.get("label"), body.get("data_type", "text"),
                                            body.get("key")))
        if sm_db.remove_field(str(body.get("key") or "")):
            return jsonify({"removed": body.get("key")})
        return jsonify({"error": "That column does not exist."}), 404
    except ValueError as problem:
        return jsonify({"error": str(problem)}), 400


@app.route("/api/sm-details", methods=["GET", "POST", "OPTIONS"])
def sm_details():
    """The rows of the SM-52 table (one row per reference number).
    GET  = { fields: [...columns], details: [ {reference, machine, values: {...}, updated_at} ] }
    POST {reference, values: {column key: value, ...}}
         = add a row, or change only the values that are sent (null clears a value).
    To delete a row use DELETE /api/references with the reference (and machine "SM-52")."""
    if request.method == "OPTIONS":
        return ("", 204)
    if request.method == "GET":
        return jsonify({"fields": sm_db.list_fields(),
                        "details": sm_db.list_details(request.args.get("machine"))})
    body = request.get_json(silent=True) or {}
    try:
        return jsonify(sm_db.save_details(body.get("reference"), body.get("values"), body.get("machine")))
    except ValueError as problem:
        return jsonify({"error": str(problem)}), 400


@app.route("/api/references/import", methods=["POST", "OPTIONS"])
def import_sm_sheet():
    """Upload an Excel sheet; the chosen columns become columns of the SM-52 table. Form fields:
         file       = the .xlsx file
         mode       = "preview" (default, saves nothing) or "save"
         columns    = (optional) JSON list of the sheet's column titles to keep, e.g.
                      ["UP Plan", "No of Colours"]. If missing, the columns that never differ
                      for the same reference are used (see columns_available in the answer).
         machines   = (optional) JSON list of machine names, taken from machines_in_sheet.
                      If missing, the rows of machines starting with "SM" are used.
         duplicates = (optional) "error" (default) | "first" | "last": what to do when the
                      same reference has different values in different rows.
         key_column = (optional) the title of the reference column, if it is not found automatically
    (A "machine" field may still be sent; it is ignored, everything goes to SM-52.)"""
    if request.method == "OPTIONS":
        return ("", 204)
    upload = request.files.get("file")
    if not upload or not upload.filename:
        return jsonify({"error": "Please choose an Excel file."}), 400
    try:
        selected = json.loads(request.form["columns"]) if request.form.get("columns") else None
        machines = json.loads(request.form["machines"]) if request.form.get("machines") else None
        if (selected is not None and not isinstance(selected, list)) or \
           (machines is not None and not isinstance(machines, list)):
            raise ValueError
    except (ValueError, TypeError):
        return jsonify({"error": "columns and machines must be lists written as JSON."}), 400
    temp = tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False)
    upload.save(temp.name)
    temp.close()
    save = (request.form.get("mode") or "preview").lower() == "save"
    result = sm_import.run_import(temp.name, request.form.get("key_column") or None, save=save,
                                  selected=selected, machines=machines,
                                  duplicates=(request.form.get("duplicates") or "error").lower())
    if save and result["problems"]:
        result["error"] = "Nothing was saved. Please fix the problems first."
        return jsonify(result), 400
    return jsonify(result)


@app.route("/api/plan/source")
def plan_source():
    if SOURCE_FILE.exists() and SOURCE_INFO.exists():
        return jsonify({"has_file": True, **json.loads(SOURCE_INFO.read_text(encoding="utf-8"))})
    return jsonify({"has_file": False})


@app.route("/api/plan/latest")
def latest_plan():
    if not LATEST_FILE.exists():
        return jsonify({"error": "No plan has been made yet."}), 404
    return jsonify(json.loads(LATEST_FILE.read_text(encoding="utf-8")))

@app.route("/api/monte-carlo")
def monte_carlo_latest():
    file = BASE_DIR / "monte_carlo_7k.json"
    if not file.exists():
        return jsonify({"error": "No Monte Carlo result yet."}), 404
    return jsonify(json.loads(file.read_text(encoding="utf-8")))
@app.route("/api/plan/clear", methods=["POST", "OPTIONS"])
def clear_plan():
    """Deletes the kept Excel sheet, the last plan and the Monte Carlo result."""
    if request.method == "OPTIONS":
        return ("", 204)
    if not busy.acquire(blocking=False):
        return jsonify({"error": "A plan is being made. Please wait."}), 409
    try:
        for file in (SOURCE_FILE, SOURCE_INFO, LATEST_FILE, BASE_DIR / "monte_carlo_7k.json"):
            try:
                file.unlink()
            except FileNotFoundError:
                pass
            except OSError:
                return jsonify({"error": f"Could not delete {file.name}. Please close it and try again."}), 500
        return jsonify({"cleared": True})
    finally:
        busy.release()
        
@app.route("/api/plan", methods=["POST", "OPTIONS"])
def make_plan():
    if request.method == "OPTIONS":                 # browser's pre-check
        return ("", 204)

    if not busy.acquire(blocking=False):
        return jsonify({"error": "A plan is already being made. Please wait."}), 409
    temp_path = None
    try:
        # 1. Which Excel file? The one uploaded now, else the last one uploaded.
        #    (Inputs.xlsx in this folder is only used if nothing was ever uploaded.)
        upload = request.files.get("file")
        new_upload = bool(upload and upload.filename)
        if new_upload:
            temp = tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False)
            upload.save(temp.name)
            temp.close()
            temp_path = Path(temp.name)
            input_path, source_name = temp_path, upload.filename
        elif SOURCE_FILE.exists():
            input_path = SOURCE_FILE
            info = json.loads(SOURCE_INFO.read_text(encoding="utf-8")) if SOURCE_INFO.exists() else {}
            source_name = info.get("filename", SOURCE_FILE.name)
        elif run_7k.INPUT_FILE.exists():
            input_path, source_name = run_7k.INPUT_FILE, run_7k.INPUT_FILE.name
        else:
            return jsonify({"error": "Please upload the planner's Excel sheet first."}), 400

        # 2. Optional settings from the dashboard
        last_material = request.form.get("last_material") or None
        start_text = request.form.get("start_date")
        try:
            start = date.fromisoformat(start_text) if start_text else date.today()
        except ValueError:
            return jsonify({"error": "start_date must look like 2026-11-26."}), 400

        # 2b. SO numbers the planner deleted in the dashboard (they must be left out of the plan)
        try:
            exclude_so = [str(so) for so in json.loads(request.form.get("exclude_so") or "[]")]
        except (ValueError, TypeError):
            return jsonify({"error": "exclude_so must be a list of SO numbers, written as JSON."}), 400

        # run_7k.compute_plan only gets the list if it knows how to use it
        options = {}
        knows_exclude = "exclude_so" in inspect.signature(run_7k.compute_plan).parameters
        if exclude_so and knows_exclude:
            options["exclude_so"] = set(exclude_so)

        # 3. Run the planner
        try:
            result = run_7k.compute_plan(input_path=input_path,
                                         last_material=last_material,
                                         start_date=start,
                                         **options)
        except run_7k.DataProblem as problem:
            return jsonify({"error": str(problem)}), 400
        except Exception as problem:
            return jsonify({"error": f"The planner stopped because of: {problem}"}), 500
        # Tell the dashboard what happened with the deleted jobs
        if exclude_so and not knows_exclude:
            result.setdefault("warnings", []).append(
                f"{len(exclude_so)} deleted job(s) could NOT be left out of this plan yet, "
                "because run_7k.py does not know exclude_so."
            )
        result.setdefault("meta", {})["jobs_excluded"] = len(options.get("exclude_so", []))

        # The upload worked, so it becomes the sheet the planner keeps using
        if new_upload:
            DATA_DIR.mkdir(exist_ok=True)
            shutil.copyfile(temp_path, SOURCE_FILE)
            stamp = datetime.now().isoformat(timespec="seconds")
            SOURCE_INFO.write_text(json.dumps({"filename": source_name, "uploaded_at": stamp}),
                                   encoding="utf-8")
        info = json.loads(SOURCE_INFO.read_text(encoding="utf-8")) if SOURCE_INFO.exists() else {}
        result["meta"]["source_file"] = source_name
        result["meta"]["source_uploaded_at"] = info.get("uploaded_at") if input_path != run_7k.INPUT_FILE else None

        result.pop("_internal", None)               # not needed by the dashboard
        LATEST_FILE.write_text(json.dumps(result, indent=2), encoding="utf-8")  
        try:
            monte_carlo_7k.main()          # makes monte_carlo_7k.json from the new plan
        except Exception as problem:
            print("Monte Carlo could not run:", problem)
        return jsonify(result)
    finally:
        if temp_path is not None:
            try:
                os.remove(temp_path)
            except OSError:
                pass
        busy.release()


if __name__ == "__main__":
    print("Planner helper running. Open http://127.0.0.1:5001 in your browser.")
    print("Keep this window open while you use the dashboard. Press Ctrl+C to stop.")
    app.run(host="127.0.0.1", port=5001, threaded=True)