import { useState } from "react"
import { groupByMachine } from "../api/plannerApi"
import { usePlanner } from "../context/PlannerContext"
import PlannerBlock from "../components/PlannerBlock"
import { formatDate } from "../utils/scheduleHelpers"
import "./PlannerBlocks.css"
import "./Tidy.css"

const PAGE_SIZE = 50

// "uncoded" becomes "Uncoded"
function titleCase(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

// "2026-11-26T12:42:11" becomes "26 Nov 2026, 12:42"
function formatMade(text) {
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text ?? ""
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function PlannerPage() {
  const {
    plan,
    running,
    seconds,
    error,
    helperUp,
    lastMaterial,
    setLastMaterial,
    startDate,
    setStartDate,
    run,
  } = usePlanner()

  const [pages, setPages] = useState({}) // the page number of each machine block

  const meta = plan?.meta ?? {}
  const warnings = plan?.warnings ?? []
  const planDays = plan?.days ?? []
  const proven = Boolean(meta.search_finished)
  const groups = plan ? groupByMachine(plan.jobs ?? []) : []

  return (
    <div className="page">
      <h1>Planner</h1>
      <p className="subtitle">The real 7-K plan, made by the planner helper</p>

      <section className="card planner-card">
        <div className="planner-head">
          <div>
            <h2>Run the planner</h2>
            <p className="planner-help">Makes the print plan with the planner helper on this laptop.</p>
          </div>
          <div className="planner-controls">
            <label className="planner-field">
              <span>Last material on the 7-K</span>
              <select value={lastMaterial} onChange={(event) => setLastMaterial(event.target.value)}>
                <option value="uncoded">Uncoded</option>
                <option value="coded">Coded</option>
              </select>
            </label>
            <label className="planner-field">
              <span>Start date</span>
              <input
                type="date"
                value={startDate}
                onChange={(event) => setStartDate(event.target.value)}
              />
            </label>
            <button className="btn-primary" type="button" onClick={run} disabled={running}>
              {running ? "Planning..." : "Run planner"}
            </button>
          </div>
        </div>

        <p className="helper-line">
          <span
            className={
              helperUp === true
                ? "helper-dot helper-dot-up"
                : helperUp === false
                  ? "helper-dot helper-dot-down"
                  : "helper-dot"
            }
          />
          {helperUp === null && "Checking the planner helper..."}
          {helperUp === true && "The planner helper is running."}
          {helperUp === false && "The planner helper is not running. Start it with: py planner_api.py"}
        </p>

        {running && (
          <div className="planner-running" role="status">
            Planning... please wait ({seconds} s). This can take up to a minute.
          </div>
        )}

        {error && (
          <div className="problems" role="alert">
            {error}
          </div>
        )}

        {!plan && !running && !error && (
          <p className="planner-empty">There is no plan yet. Press Run planner.</p>
        )}

        {plan && (
          <div className="planner-result">
            <div className="planner-status">
              <span
                className={
                  proven ? "planner-badge planner-badge-proven" : "planner-badge planner-badge-partial"
                }
              >
                {proven ? "Proven best" : "Best found so far"}
              </span>
              <span>{meta.label}</span>
            </div>

            <p className="planner-made">
              Made {formatMade(meta.generated_at)}. Start date{" "}
              {meta.start_date ? formatDate(meta.start_date) : ""}. Last material on the 7-K:{" "}
              {titleCase(meta.last_material)}.
            </p>

            <div className="planner-facts">
              <div className="planner-fact">
                <span>Jobs planned</span>
                <b>{Number(meta.jobs_planned ?? 0).toLocaleString()}</b>
              </div>
              <div className="planner-fact">
                <span>Waiting</span>
                <b>{Number(meta.jobs_waiting ?? 0).toLocaleString()}</b>
              </div>
              <div className="planner-fact">
                <span>Need a decision</span>
                <b>{Number(meta.jobs_need_decision ?? 0).toLocaleString()}</b>
              </div>
              <div className="planner-fact">
                <span>Clicks planned (per day: {Number(meta.capacity_per_day ?? 0).toLocaleString()})</span>
                <b>{Number(meta.total_clicks_planned ?? 0).toLocaleString()}</b>
              </div>
              <div className="planner-fact">
                <span>Blanket changes</span>
                <b>{Number(meta.blanket_changes ?? 0).toLocaleString()}</b>
              </div>
            </div>

            {warnings.map((warning) => (
              <p className="planner-warning" key={warning} role="alert">
                {warning}
              </p>
            ))}

            {planDays.length > 0 && (
              <div className="planner-days">
                {planDays.slice(0, 14).map((day) => (
                  <div className="planner-day" key={day.date}>
                    <b>{formatDate(day.date)}</b>
                    <span>{Number(day.jobs).toLocaleString()} jobs</span>
                    <span>{Number(day.clicks_planned).toLocaleString()} clicks</span>
                    <span className="planner-day-unused">
                      {Number(day.clicks_unused).toLocaleString()} unused
                    </span>
                  </div>
                ))}
                {planDays.length > 14 && (
                  <div className="planner-day">
                    <span>and {planDays.length - 14} more days</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {groups.map((group) => (
        <PlannerBlock
          key={group.machine}
          machine={group.machine}
          jobs={group.jobs}
          days={planDays}
          page={pages[group.machine] ?? 1}
          pageSize={PAGE_SIZE}
          onPageChange={(value) => setPages((current) => ({ ...current, [group.machine]: value }))}
        />
      ))}
    </div>
  )
}

export default PlannerPage