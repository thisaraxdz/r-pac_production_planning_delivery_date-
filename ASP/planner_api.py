"""
planner_api.py  -  the helper program between the dashboard and the ASP planner

Start it with:   py planner_api.py
Then open:       http://127.0.0.1:5000        (a small preview page)

The dashboard talks to it through these addresses:
  GET  /api/health         -> {"ok": true}   (is the helper running?)
  POST /api/plan           -> runs the planner and returns the plan as JSON
                              (optional form fields: file, last_material, start_date)
  GET  /api/plan/latest    -> the last plan that was made (no new run)
"""

import json
import tempfile
import threading
from datetime import date, datetime
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

import run_7k

BASE_DIR = Path(__file__).parent
LATEST_FILE = BASE_DIR / "last_plan.json"

app = Flask(__name__)
busy = threading.Lock()          # only one plan is made at a time


@app.after_request
def allow_dashboard(response):
    """Lets the React dashboard (another address on the same laptop) call this helper."""
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return response


@app.route("/")
def preview_page():
    return send_from_directory(BASE_DIR, "planner_preview.html")


@app.route("/api/health")
def health():
    return jsonify({"ok": True})


@app.route("/api/plan/latest")
def latest_plan():
    if not LATEST_FILE.exists():
        return jsonify({"error": "No plan has been made yet."}), 404
    return jsonify(json.loads(LATEST_FILE.read_text(encoding="utf-8")))


@app.route("/api/plan", methods=["POST", "OPTIONS"])
def make_plan():
    if request.method == "OPTIONS":                 # browser's pre-check
        return ("", 204)

    if not busy.acquire(blocking=False):
        return jsonify({"error": "A plan is already being made. Please wait."}), 409
    try:
        # 1. Which Excel file? The uploaded one, or Inputs.xlsx in this folder.
        upload = request.files.get("file")
        if upload and upload.filename:
            temp = tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False)
            upload.save(temp.name)
            temp.close()
            input_path = Path(temp.name)
        else:
            input_path = run_7k.INPUT_FILE

        # 2. Optional settings from the dashboard
        last_material = request.form.get("last_material") or None
        start_text = request.form.get("start_date")
        try:
            start = date.fromisoformat(start_text) if start_text else date.today()
        except ValueError:
            return jsonify({"error": "start_date must look like 2026-11-26."}), 400

        # 3. Run the planner
        try:
            result = run_7k.compute_plan(input_path=input_path,
                                         last_material=last_material,
                                         start_date=start)
        except run_7k.DataProblem as problem:
            return jsonify({"error": str(problem)}), 400

        result.pop("_internal", None)               # not needed by the dashboard
        LATEST_FILE.write_text(json.dumps(result, indent=2), encoding="utf-8")
        return jsonify(result)
    finally:
        busy.release()


if __name__ == "__main__":
    print("Planner helper running. Open http://127.0.0.1:5000 in your browser.")
    print("Keep this window open while you use the dashboard. Press Ctrl+C to stop.")
    app.run(host="127.0.0.1", port=5000, threaded=True)
