import { Link, useParams } from "react-router"
import { usePlanner } from "../context/PlannerContext"
import { formatDate } from "../utils/scheduleHelpers"
import "./PlannerJob.css"

const STATUS_INFO = {
  planned: { label: "Planned", className: "tag-met" },
  waiting: { label: "Waiting", className: "tag-risk" },
  needs_decision: { label: "Needs decision", className: "tag-not-met" },
}

// "CUSTOMER URGENT" becomes "Customer Urgent"
function titleCase(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function Field({ label, value }) {
  return (
    <div className="job-field">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  )
}

// The profile of one job of the planner
function PlannerJobPage() {
  const { so } = useParams()
  const { plan } = usePlanner()

  const job = (plan?.jobs ?? []).find((item) => item.so === so)

  if (!job) {
    return (
      <div className="page">
        <h1>Job not found</h1>
        <p className="subtitle">
          There is no job SO {so} in the plan. It may have been removed, or the plan was not loaded.
        </p>
        <p>
          <Link to="/planner" className="back-link">Go to the Planner</Link>
        </p>
      </div>
    )
  }

  const info = STATUS_INFO[job.status] ?? { label: job.status, className: "tag-risk" }

  return (
    <div className="page">
      <h1 className="job-title">
        <span>SO {job.so}</span>
        <span className={`tag ${info.className}`}>{info.label}</span>
      </h1>
      <p className="subtitle">
        {job.customer} · {job.machine}
      </p>

      <div className="card detail-card job-card">
        <h2>What the planner knows</h2>
        <div className="job-grid">
          <Field label="Reference" value={job.reference} />
          <Field label="Customer" value={job.customer} />
          <Field label="Order type" value={titleCase(job.order_type)} />
          <Field label="Material" value={titleCase(job.material)} />
          <Field label="Clicks" value={(job.clicks ?? 0).toLocaleString()} />
          <Field label="Machine" value={job.machine} />
          <Field label="Print date" value={job.plan_date ? formatDate(job.plan_date) : "No date yet"} />
          <Field label="Shift" value={job.shift ?? "Not set"} />
          <Field label="Plan day" value={job.plan_day ?? "Not set"} />
          <Field label="Order in the day" value={job.order_in_day ?? "Not set"} />
        </div>
      </div>

      <div className="card detail-card job-card">
        <h2>Not available yet</h2>
        <ul className="job-missing">
          <li>Requested date</li>
          <li>Recommended delivery date and the chance of meeting it</li>
          <li>Steps after printing (varnish, pasting, die cutting)</li>
        </ul>
      </div>
    </div>
  )
}

export default PlannerJobPage