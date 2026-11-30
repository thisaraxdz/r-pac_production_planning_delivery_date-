import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router"
import { useSchedule } from "../context/ScheduleContext"
import { getLatestPlan, groupByMachine, isHelperRunning, runPlanner } from "../api/plannerApi"
import { downloadPlanningWorkbook } from "../utils/excelExport"
import {
  SAMPLE_TODAY,
  SAMPLE_YEAR,
  formatDate,
  shortDateToIso,
  todayIso,
} from "../utils/scheduleHelpers"
import { outsourcePrinters, printMachines } from "../data/machines"
import OrdersBlock from "../components/OrdersBlock"
import PlannerBlock from "../components/PlannerBlock"
import "./OrdersPage.css"
import "./OrdersTools.css"
import "./PlannerBlocks.css"

const PAGE_SIZES = [25, 50, 100]
const SAMPLE_COUNT = 5000

// The order of the machine blocks: our printing machines first, then the outside printers
function machineRank(machine) {
  const inside = printMachines.indexOf(machine)
  if (inside >= 0) return inside
  const outside = outsourcePrinters.indexOf(machine)
  if (outside >= 0) return 100 + outside
  return 1000
}

// The text the search looks in, for one job of the planner
function plannerTextOf(job) {
  return [
    job.so,
    `so ${job.so}`,
    job.reference,
    job.customer,
    job.order_type,
    job.material,
    job.plan_date ? formatDate(job.plan_date) : "",
    job.status,
    job.shift,
    job.machine,
  ]
    .join(" ")
    .toLowerCase()
}

// "CUSTOMER URGENT" or "uncoded" written nicely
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

function OrdersPage() {
  const navigate = useNavigate()
  const { orders, details, deleteOrders, restoreOrders, loadSample, resetSample } = useSchedule()

  // The Excel download: "exporting" is true while the file is being made
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState("")

  // The planner helper
  const [plan, setPlan] = useState(null) // the last answer of the helper
  const [planRunning, setPlanRunning] = useState(false)
  const [planSeconds, setPlanSeconds] = useState(0)
  const [planError, setPlanError] = useState("")
  const [helperUp, setHelperUp] = useState(null) // null = checking, true = running, false = not running
  const [lastMaterial, setLastMaterial] = useState("uncoded")
  const [startDate, setStartDate] = useState(todayIso())

  // Search, pages and selection
  const [query, setQuery] = useState("")
  const [pageSize, setPageSize] = useState(50)
  const [pages, setPages] = useState({}) // the page number of each machine block
  const [selectMode, setSelectMode] = useState(false) // true after the planner presses "Select"
  const [selected, setSelected] = useState(() => new Set())

  // Deleting: "confirm" is the question being asked, "notice" is the message with Undo
  const [confirm, setConfirm] = useState(null)
  const [notice, setNotice] = useState(null)

  const dialogRef = useRef(null)

  // ---- The planner helper ----

  // When the page opens: is the helper running? If yes, load the last plan.
  useEffect(() => {
    let cancelled = false

    async function load() {
      const running = await isHelperRunning()
      if (cancelled) return
      setHelperUp(running)
      if (!running) return

      const latest = await getLatestPlan()
      if (cancelled || !latest) return
      setPlan(latest)
      if (latest.meta?.last_material) setLastMaterial(latest.meta.last_material)
    }

    load()
    return () => {
      cancelled = true
    }
  }, [])

  // While the planner runs, count the seconds
  useEffect(() => {
    if (!planRunning) return
    const timer = setInterval(() => setPlanSeconds((seconds) => seconds + 1), 1000)
    return () => clearInterval(timer)
  }, [planRunning])

  async function runPlan() {
    if (planRunning) return
    setPlanError("")
    setPlanSeconds(0)
    setPlanRunning(true)

    try {
      const data = await runPlanner({ lastMaterial, startDate })
      setPlan(data)
      setHelperUp(true)
      setPages({})
    } catch (error) {
      setPlanError(error.message)
      setHelperUp(await isHelperRunning())
    } finally {
      setPlanRunning(false)
    }
  }

  // The machines that have a real plan. Their sample orders are hidden while the plan exists.
  const plannedMachines = useMemo(
    () => new Set((plan?.jobs ?? []).map((job) => job.machine)),
    [plan]
  )

  // ---- The sample orders, grouped by machine ----

  // One entry for each order that is shown (the machine is the machine of its printing step)
  const entries = useMemo(() => {
    const list = []

    orders.forEach((order) => {
      const printing = details[order.soNumber]?.steps.find((step) => step.type === "printing")
      const machine = printing ? printing.machine : "No machine"
      if (plannedMachines.has(machine)) return

      list.push({
        order,
        machine,
        sortKey: shortDateToIso(order.recommended, SAMPLE_YEAR),
        text: [
          order.soNumber,
          `so ${order.soNumber}`,
          order.reference,
          order.customer,
          order.type,
          order.requested,
          order.recommended,
          order.status,
          machine,
        ]
          .join(" ")
          .toLowerCase(),
      })
    })

    return list
  }, [orders, details, plannedMachines])

  // Every word typed in the search must be found
  const terms = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query])

  const matches = useMemo(
    () => entries.filter((entry) => terms.every((term) => entry.text.includes(term))),
    [entries, terms]
  )

  // One block for each machine. Inside a block: by delivery date, then by SO number.
  const blocks = useMemo(() => {
    const byMachine = new Map()
    matches.forEach((entry) => {
      if (!byMachine.has(entry.machine)) byMachine.set(entry.machine, [])
      byMachine.get(entry.machine).push(entry)
    })

    return [...byMachine.entries()]
      .sort((a, b) => machineRank(a[0]) - machineRank(b[0]) || a[0].localeCompare(b[0]))
      .map(([machine, list]) => ({
        machine,
        orders: list
          .sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.order.soNumber - b.order.soNumber)
          .map((entry) => entry.order),
      }))
  }, [matches])

  // ---- The jobs of the planner, grouped by machine ----

  const plannerJobs = useMemo(() => {
    const jobs = plan?.jobs ?? []
    if (terms.length === 0) return jobs
    return jobs.filter((job) => {
      const text = plannerTextOf(job)
      return terms.every((term) => text.includes(term))
    })
  }, [plan, terms])

  const plannerGroups = useMemo(() => groupByMachine(plannerJobs), [plannerJobs])

  // ---- Numbers ----

  const allJobsCount = entries.length + (plan?.jobs?.length ?? 0)
  const shownJobsCount = matches.length + plannerJobs.length

  // The three cards count the sample orders (not the jobs of the planner)
  const totalOrders = entries.length
  const confirmedOrders = entries.filter((entry) => entry.order.status === "Met").length
  const notConfirmedOrders = totalOrders - confirmedOrders

  const allMatchingSelected =
    matches.length > 0 && matches.every((entry) => selected.has(entry.order.soNumber))

  // Opens or closes the "Are you sure?" window
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (confirm && !dialog.open) dialog.showModal()
    if (!confirm && dialog.open) dialog.close()
  }, [confirm])

  // The message with Undo disappears after 15 seconds
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 15000)
    return () => clearTimeout(timer)
  }, [notice])

  // ---- Search and pages ----

  function changeQuery(value) {
    setQuery(value)
    setPages({})
  }

  function changePageSize(value) {
    setPageSize(Number(value))
    setPages({})
  }

  function pageOf(key) {
    return pages[key] ?? 1
  }

  function setPageOf(key, value) {
    setPages((current) => ({ ...current, [key]: value }))
  }

  // ---- Selecting ----

  function startSelecting() {
    setSelectMode(true)
  }

  function stopSelecting() {
    setSelectMode(false)
    setSelected(new Set())
  }

  function toggleOne(soNumber) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(soNumber)) next.delete(soNumber)
      else next.add(soNumber)
      return next
    })
  }

  // Ticks (or unticks) all the rows of one page of one block
  function togglePage(rows, allSelected) {
    setSelected((current) => {
      const next = new Set(current)
      rows.forEach((order) => {
        if (allSelected) next.delete(order.soNumber)
        else next.add(order.soNumber)
      })
      return next
    })
  }

  function selectAllMatching() {
    setSelected(new Set(matches.map((entry) => entry.order.soNumber)))
  }

  function clearSelection() {
    setSelected(new Set())
  }

  // A click on a row: in select mode it ticks the row, otherwise it opens the order
  function clickRow(soNumber) {
    if (selectMode) toggleOne(soNumber)
    else navigate(`/orders/${soNumber}`)
  }

  // ---- Deleting ----

  function askDelete(ids) {
    if (ids.length === 0) return

    const single = ids.length === 1 ? orders.find((order) => order.soNumber === ids[0]) : null

    setConfirm({
      ids,
      title: single ? `Delete SO ${single.soNumber}?` : `Delete ${ids.length.toLocaleString()} orders?`,
      message: single
        ? `${single.customer}. Its delivery date and its steps on the schedule board will be removed. You can undo it right after.`
        : "Their delivery dates and their steps on the schedule board will be removed. You can undo it right after.",
    })
  }

  function runDelete() {
    const ids = confirm.ids
    const snapshot = deleteOrders(ids)

    setSelected((current) => {
      const next = new Set(current)
      ids.forEach((id) => next.delete(id))
      return next
    })
    setConfirm(null)
    setNotice({
      text: `Deleted ${ids.length.toLocaleString()} order${ids.length === 1 ? "" : "s"}.`,
      undo: () => restoreOrders(snapshot),
    })
  }

  function undoDelete() {
    notice.undo()
    setNotice({ text: "Undone. The orders are back." })
  }

  // ---- Test data ----

  function loadTestOrders() {
    loadSample(SAMPLE_COUNT)
    setQuery("")
    setPages({})
    setSelected(new Set())
    setNotice({ text: `Loaded ${SAMPLE_COUNT.toLocaleString()} sample orders for testing.` })
  }

  function backToSmallSample() {
    resetSample()
    setQuery("")
    setPages({})
    setSelected(new Set())
    setNotice({ text: "Back to the 6 sample orders." })
  }

  // ---- Excel ----

  // Saves the planning schedule as an Excel file
  async function downloadSchedule() {
    if (exporting) return
    setExporting(true)
    setExportError("")

    try {
      await downloadPlanningWorkbook({ orders, details, planDate: SAMPLE_TODAY })
    } catch (error) {
      console.error(error)
      setExportError(
        "Sorry, the Excel file could not be created. Please check that the library is installed (npm install exceljs)."
      )
    } finally {
      setExporting(false)
    }
  }

  // ---- What the planner card shows ----

  const meta = plan?.meta ?? {}
  const warnings = plan?.warnings ?? []
  const planDays = plan?.days ?? []
  const proven = Boolean(meta.search_finished)

  return (
    <div className="page">
      <div className="orders-header">
        <div>
          <h1>Delivery dates</h1>
          <p className="subtitle">Offset non-RFID orders · Sample data</p>
        </div>
        <button
          className="btn-primary"
          type="button"
          onClick={downloadSchedule}
          title="Download the planning schedule as an Excel file"
        >
          {exporting ? "Preparing the file..." : "Download Excel"}
        </button>
      </div>

      {exportError && (
        <div className="problems" role="alert">
          {exportError}
        </div>
      )}

      {notice && (
        <div className="orders-notice" role="status">
          <span>{notice.text}</span>
          <span className="orders-notice-actions">
            {notice.undo && (
              <button type="button" className="orders-notice-button" onClick={undoDelete}>
                Undo
              </button>
            )}
            <button type="button" className="orders-notice-button" onClick={() => setNotice(null)}>
              Close
            </button>
          </span>
        </div>
      )}

      <section className="card planner-card">
        <div className="planner-head">
          <div>
            <h2>Planner</h2>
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
            <button className="btn-primary" type="button" onClick={runPlan} disabled={planRunning}>
              {planRunning ? "Planning..." : "Run planner"}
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

        {planRunning && (
          <div className="planner-running" role="status">
            Planning... please wait ({planSeconds} s). This can take up to a minute.
          </div>
        )}

        {planError && (
          <div className="problems" role="alert">
            {planError}
          </div>
        )}

        {!plan && !planRunning && !planError && (
          <p className="planner-empty">There is no plan yet. Press Run planner.</p>
        )}

        {plan && (
          <div className="planner-result">
            <div className="planner-status">
              <span className={proven ? "planner-badge planner-badge-proven" : "planner-badge planner-badge-partial"}>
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

      <div className="summary-cards">
        <div className="card summary-card">
          <span className="summary-label">No of Orders</span>
          <span className="summary-value">{totalOrders.toLocaleString()}</span>
        </div>
        <div className="card summary-card">
          <span className="summary-label">Confirmed</span>
          <span className="summary-value">{confirmedOrders.toLocaleString()}</span>
        </div>
        <div className="card summary-card">
          <span className="summary-label">Not confirmed</span>
          <span className="summary-value">{notConfirmedOrders.toLocaleString()}</span>
        </div>
      </div>

      <div className="orders-toolbar">
        <div className="orders-search">
          <input
            type="text"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            placeholder="Search SO number, reference, customer, date or status"
            aria-label="Search orders"
          />
          {query !== "" && (
            <button
              type="button"
              className="icon-button orders-search-clear"
              aria-label="Clear the search"
              onClick={() => changeQuery("")}
            >
              ×
            </button>
          )}
        </div>
        <span className="orders-count">
          {shownJobsCount === allJobsCount
            ? `${allJobsCount.toLocaleString()} orders`
            : `${shownJobsCount.toLocaleString()} of ${allJobsCount.toLocaleString()} orders match`}
        </span>
        <label className="pagination-size">
          <span>Rows per page</span>
          <select value={pageSize} onChange={(event) => changePageSize(event.target.value)}>
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={selectMode ? "btn-secondary select-toggle select-toggle-on" : "btn-secondary select-toggle"}
          aria-pressed={selectMode}
          onClick={selectMode ? stopSelecting : startSelecting}
        >
          {selectMode ? "Done" : "Select"}
        </button>
      </div>

      {selectMode && (
        <div className="bulk-bar">
          <span>
            {selected.size === 0 ? (
              "Tick the orders you want to delete."
            ) : (
              <>
                <b>{selected.size.toLocaleString()}</b> selected
              </>
            )}
          </span>
          {selected.size > 0 && !allMatchingSelected && (
            <button type="button" className="link-button" onClick={selectAllMatching}>
              Select all {matches.length.toLocaleString()} orders that match
            </button>
          )}
          {allMatchingSelected && matches.length > 1 && (
            <span>All {matches.length.toLocaleString()} matching orders are selected.</span>
          )}
          <span className="bulk-actions">
            <button
              type="button"
              className="btn-danger"
              disabled={selected.size === 0}
              onClick={() => askDelete([...selected])}
            >
              Delete selected
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={selected.size === 0}
              onClick={clearSelection}
            >
              Clear selection
            </button>
          </span>
        </div>
      )}

      {plannerGroups.map((group) => (
        <PlannerBlock
          key={group.machine}
          machine={group.machine}
          jobs={group.jobs}
          days={planDays}
          page={pageOf(`planner:${group.machine}`)}
          pageSize={pageSize}
          onPageChange={(value) => setPageOf(`planner:${group.machine}`, value)}
        />
      ))}

      {blocks.map((block) => (
        <OrdersBlock
          key={block.machine}
          machine={block.machine}
          orders={block.orders}
          page={pageOf(block.machine)}
          pageSize={pageSize}
          onPageChange={(value) => setPageOf(block.machine, value)}
          selectMode={selectMode}
          selected={selected}
          onToggleOne={toggleOne}
          onTogglePage={togglePage}
          onRowClick={clickRow}
          onAskDelete={askDelete}
        />
      ))}

      {plannerGroups.length === 0 && blocks.length === 0 && (
        <p className="empty-message">
          {allJobsCount === 0
            ? "There are no orders. You can load test orders below."
            : "No orders match your search."}
        </p>
      )}

      <div className="test-data">
        <span>Test data:</span>
        <button type="button" className="btn-secondary" onClick={loadTestOrders}>
          Load {SAMPLE_COUNT.toLocaleString()} sample orders
        </button>
        <button type="button" className="btn-secondary" onClick={backToSmallSample}>
          Back to the 6 sample orders
        </button>
      </div>

      <dialog ref={dialogRef} className="confirm-dialog" onClose={() => setConfirm(null)}>
        {confirm && (
          <>
            <h2>{confirm.title}</h2>
            <p>{confirm.message}</p>
            <div className="confirm-actions">
              <button type="button" className="btn-secondary" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button type="button" className="btn-danger" onClick={runDelete}>
                Delete
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  )
}

export default OrdersPage