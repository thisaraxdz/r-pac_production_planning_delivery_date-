import { useEffect, useState } from "react"
import { PlannerContext } from "./PlannerContext"
import { getLatestPlan, isHelperRunning, runPlanner } from "../api/plannerApi"
import { todayIso } from "../utils/scheduleHelpers"

const STORAGE_KEY = "planner-removed-jobs"

// The deleted jobs are remembered in the browser, so they stay deleted after a refresh
function loadRemoved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY))
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

// Keeps the planner's answer for the whole app, so it stays when you change tabs
function PlannerProvider({ children }) {
  const [plan, setPlan] = useState(null) // the last answer of the helper
  const [running, setRunning] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState("")
  const [helperUp, setHelperUp] = useState(null) // null = checking, true = running, false = not running
  const [lastMaterial, setLastMaterial] = useState("uncoded")
  const [startDate, setStartDate] = useState(todayIso())
  const [removed, setRemoved] = useState(loadRemoved) // SO numbers the planner deleted

  // Remember the deleted jobs
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(removed))
    } catch {
      // The browser does not allow saving. The list is kept only while the page is open.
    }
  }, [removed])

  // When the app opens: is the helper running? If yes, load the last plan.
  useEffect(() => {
    let cancelled = false

    async function load() {
      const up = await isHelperRunning()
      if (cancelled) return
      setHelperUp(up)
      if (!up) return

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
    if (!running) return
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [running])

  // Deleting a job: it is hidden now, and left out of the next plan
  function removeJobs(sos) {
    setRemoved((current) => [...new Set([...current, ...sos])])
  }

  function restoreJobs(sos) {
    const back = new Set(sos)
    setRemoved((current) => current.filter((so) => !back.has(so)))
  }

  async function run() {
    if (running) return
    setError("")
    setSeconds(0)
    setRunning(true)

    try {
      const data = await runPlanner({ lastMaterial, startDate, excludeSo: removed })
      setPlan(data)
      setHelperUp(true)
    } catch (problem) {
      setError(problem.message)
      setHelperUp(await isHelperRunning())
    } finally {
      setRunning(false)
    }
  }

  return (
    <PlannerContext.Provider
      value={{
        plan,
        running,
        seconds,
        error,
        helperUp,
        lastMaterial,
        setLastMaterial,
        startDate,
        setStartDate,
        removed,
        removeJobs,
        restoreJobs,
        run,
      }}
    >
      {children}
    </PlannerContext.Provider>
  )
}

export default PlannerProvider