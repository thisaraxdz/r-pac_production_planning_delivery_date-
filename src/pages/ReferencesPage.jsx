import { useEffect, useMemo, useRef, useState } from "react"
import PageControls from "../components/PageControls"
import { deleteReference, listReferences, saveReference } from "../api/referencesApi"
import "./References.css"

const PAGE_SIZES = [25, 50, 100]
const CHANGE_HINT = "Run the planner again to use the change."

// The machines that can be chosen. To add another machine, write its name here.
const MACHINES = ["7-K", "SM-A", "SM-B", "SM-C"]
const MATERIAL_MACHINE = "7-K" // the machine for which the material is required

// The helper says coated / uncoated (the old words coded / uncoded mean the same)
function normalMaterial(value) {
  const text = String(value ?? "").trim().toLowerCase()
  if (text === "coated" || text === "coded") return "coated"
  if (text === "uncoated" || text === "uncoded") return "uncoated"
  return ""
}

function materialLabel(value) {
  if (value === "coated") return "Coated"
  if (value === "uncoated") return "Uncoated"
  return "No material"
}

// "2026-12-03T10:15:00" becomes "3 Dec 2026"
function formatUpdated(text) {
  if (!text) return ""
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
}

// A row is one reference on one machine
function rowKey(item) {
  return `${item.machine}|${item.reference}`
}

function PencilIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 20h4L19 9l-4-4L4 16v4z" />
      <path d="M13 7l4 4" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M6 6l1 14h10l1-14" />
      <path d="M10 10v6" />
      <path d="M14 10v6" />
    </svg>
  )
}

// The material drop-down. For the 7-K a material must be chosen; for other machines it can stay empty.
function MaterialSelect({ machine, value, onChange, onKeyDown, label }) {
  return (
    <select
      className="ref-input"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      aria-label={label}
    >
      <option value="">{machine === MATERIAL_MACHINE ? "Choose the material" : "No material"}</option>
      <option value="coated">Coated</option>
      <option value="uncoated">Uncoated</option>
    </select>
  )
}

// The machine drop-down. A machine that is already in a row but not in the list is kept.
function MachineSelect({ value, onChange, onKeyDown, label }) {
  const choices = MACHINES.includes(value) ? MACHINES : [...MACHINES, value]
  return (
    <select
      className="ref-input"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      aria-label={label}
    >
      {choices.map((machine) => (
        <option key={machine} value={machine}>
          {machine}
        </option>
      ))}
    </select>
  )
}

function ReferencesPage() {
  // The whole table from the database
  const [all, setAll] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const [reloadCount, setReloadCount] = useState(0)

  // Search, filters and pages
  const [query, setQuery] = useState("")
  const [machineFilter, setMachineFilter] = useState("")
  const [materialFilter, setMaterialFilter] = useState("")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)

  // Adding
  const [newReference, setNewReference] = useState("")
  const [newMachine, setNewMachine] = useState(MATERIAL_MACHINE)
  const [newMaterial, setNewMaterial] = useState("")
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState("")

  // Editing: "editing" is the row being changed (null = none)
  const [editing, setEditing] = useState(null)
  const [editReference, setEditReference] = useState("")
  const [editMachine, setEditMachine] = useState(MATERIAL_MACHINE)
  const [editMaterial, setEditMaterial] = useState("")
  const [saving, setSaving] = useState(false)
  const [editError, setEditError] = useState("")

  // Deleting
  const [confirm, setConfirm] = useState(null)
  const [notice, setNotice] = useState(null)
  const dialogRef = useRef(null)

  // Loads the table from the helper
  useEffect(() => {
    let cancelled = false

    async function load() {
      setLoading(true)
      try {
        const list = await listReferences()
        if (cancelled) return
        setAll(list)
        setLoadError("")
      } catch (problem) {
        if (!cancelled) setLoadError(problem.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    load()
    return () => {
      cancelled = true
    }
  }, [reloadCount])

  // Opens or closes the "Are you sure?" window
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (confirm && !dialog.open) dialog.showModal()
    if (!confirm && dialog.open) dialog.close()
  }, [confirm])

  // The message disappears after 15 seconds
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 15000)
    return () => clearTimeout(timer)
  }, [notice])

  function reload() {
    setReloadCount((count) => count + 1)
  }

  // Every row has a machine and a material that is "coated", "uncoated" or "" (none)
  const items = useMemo(
    () =>
      all.map((item) => ({
        reference: item.reference,
        machine: item.machine || MATERIAL_MACHINE,
        material: normalMaterial(item.material),
        updated_at: item.updated_at,
      })),
    [all]
  )

  const counts = useMemo(
    () => ({
      total: items.length,
      coated: items.filter((item) => item.material === "coated").length,
      uncoated: items.filter((item) => item.material === "uncoated").length,
    }),
    [items]
  )

  // How many references each machine has
  const machineCounts = useMemo(() => {
    const result = {}
    items.forEach((item) => {
      result[item.machine] = (result[item.machine] ?? 0) + 1
    })
    return result
  }, [items])

  const machineChoices = useMemo(
    () => [...new Set([...MACHINES, ...items.map((item) => item.machine)])],
    [items]
  )

  // The rows that match the search and the filters
  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase()
    return items
      .filter(
        (item) =>
          (!machineFilter || item.machine === machineFilter) &&
          (!materialFilter ||
            (materialFilter === "none" ? item.material === "" : item.material === materialFilter)) &&
          (!text || item.reference.toLowerCase().includes(text))
      )
      .sort(
        (a, b) =>
          a.reference.toLowerCase().localeCompare(b.reference.toLowerCase()) ||
          a.machine.localeCompare(b.machine)
      )
  }, [items, query, machineFilter, materialFilter])

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const firstIndex = (currentPage - 1) * pageSize
  const pageRows = filtered.slice(firstIndex, firstIndex + pageSize)

  // Is this reference already in the table for this machine?
  function exists(reference, machine) {
    const wanted = reference.trim().toLowerCase()
    return items.some(
      (item) => item.machine === machine && item.reference.trim().toLowerCase() === wanted
    )
  }

  function changeQuery(value) {
    setQuery(value)
    setPage(1)
  }

  function changeMachineFilter(value) {
    setMachineFilter(value)
    setPage(1)
  }

  function changeMaterialFilter(value) {
    setMaterialFilter(value)
    setPage(1)
  }

  function changePageSize(value) {
    setPageSize(Number(value))
    setPage(1)
  }

  // ---- Adding ----

  async function handleAdd(event) {
    event.preventDefault()
    if (adding) return

    const reference = newReference.trim()
    if (!reference) {
      setAddError("Please write the reference.")
      return
    }
    if (newMachine === MATERIAL_MACHINE && !newMaterial) {
      setAddError(`Please choose the material. It is required for the ${MATERIAL_MACHINE}.`)
      return
    }
    if (exists(reference, newMachine)) {
      setAddError(
        `The reference '${reference}' is already in the table for ${newMachine}. Use Edit to change it.`
      )
      return
    }

    setAdding(true)
    setAddError("")
    try {
      await saveReference(reference, newMaterial || null, newMachine)
      setNewReference("")
      setNotice({
        text: `Added ${reference} for ${newMachine} (${materialLabel(newMaterial)}). ${CHANGE_HINT}`,
      })
      reload()
    } catch (problem) {
      setAddError(problem.message)
    } finally {
      setAdding(false)
    }
  }

  // ---- Editing ----

  function startEdit(item) {
    setEditing(item)
    setEditReference(item.reference)
    setEditMachine(item.machine)
    setEditMaterial(item.material)
    setEditError("")
  }

  function cancelEdit() {
    setEditing(null)
    setEditError("")
  }

  async function saveEdit() {
    if (saving) return

    const reference = editReference.trim()
    if (!reference) {
      setEditError("Please write the reference.")
      return
    }
    if (editMachine === MATERIAL_MACHINE && !editMaterial) {
      setEditError(`Please choose the material. It is required for the ${MATERIAL_MACHINE}.`)
      return
    }

    // A new name or a new machine is a different row: it is saved as new, and the old row is removed
    const moved = reference !== editing.reference || editMachine !== editing.machine
    if (moved && exists(reference, editMachine)) {
      setEditError(`The reference '${reference}' is already in the table for ${editMachine}.`)
      return
    }
    if (!moved && editMaterial === editing.material) {
      cancelEdit() // nothing was changed
      return
    }

    setSaving(true)
    setEditError("")
    try {
      await saveReference(reference, editMaterial || null, editMachine)
      if (moved) await deleteReference(editing.reference, editing.machine)

      setEditing(null)
      setNotice({
        text: `Saved ${reference} for ${editMachine} (${materialLabel(editMaterial)}). ${CHANGE_HINT}`,
      })
      reload()
    } catch (problem) {
      setEditError(problem.message)
      reload()
    } finally {
      setSaving(false)
    }
  }

  // Enter saves, Escape cancels
  function handleEditKey(event) {
    if (event.key === "Enter") saveEdit()
    if (event.key === "Escape") cancelEdit()
  }

  // ---- Deleting ----

  async function runDelete() {
    const item = confirm
    setConfirm(null)

    try {
      await deleteReference(item.reference, item.machine)
      setNotice({
        text: `Deleted ${item.reference} for ${item.machine}. ${CHANGE_HINT}`,
        // Undo puts the same row back
        undo: async () => {
          try {
            await saveReference(item.reference, item.material || null, item.machine)
            setNotice({ text: `${item.reference} is back for ${item.machine}.` })
            reload()
          } catch (problem) {
            setNotice({ text: `Could not undo: ${problem.message}` })
          }
        },
      })
      reload()
    } catch (problem) {
      setNotice({ text: `Could not delete: ${problem.message}` })
    }
  }

  return (
    <div className="page">
      <h1>References</h1>
      <p className="subtitle">The references with their machine and material, kept in the planner database</p>

      <div className="summary-cards">
        <div className="card summary-card">
          <span className="summary-label">References</span>
          <span className="summary-value">{counts.total.toLocaleString()}</span>
        </div>
        <div className="card summary-card">
          <span className="summary-label">Coated</span>
          <span className="summary-value">{counts.coated.toLocaleString()}</span>
        </div>
        <div className="card summary-card">
          <span className="summary-label">Uncoated</span>
          <span className="summary-value">{counts.uncoated.toLocaleString()}</span>
        </div>
      </div>

      {Object.keys(machineCounts).length > 0 && (
        <div className="ref-machines">
          {Object.entries(machineCounts).map(([machine, count]) => (
            <span className="ref-machine-chip" key={machine}>
              {machine}: <b>{count.toLocaleString()}</b>
            </span>
          ))}
        </div>
      )}

      <form className="card ref-add" onSubmit={handleAdd}>
        <h2>Add a reference</h2>
        <div className="ref-add-row">
          <label className="ref-field ref-add-input">
            <span>Reference</span>
            <input
              type="text"
              className="ref-input"
              value={newReference}
              onChange={(event) => setNewReference(event.target.value)}
              placeholder="For example FG_LV_H1 22-T2-MINI MB_S112443_MB"
            />
          </label>
          <label className="ref-field">
            <span>Machine</span>
            <MachineSelect value={newMachine} onChange={setNewMachine} label="Machine of the new reference" />
          </label>
          <label className="ref-field">
            <span>{newMachine === MATERIAL_MACHINE ? "Material (required)" : "Material (optional)"}</span>
            <MaterialSelect
              machine={newMachine}
              value={newMaterial}
              onChange={setNewMaterial}
              label="Material of the new reference"
            />
          </label>
          <button type="submit" className="btn-primary ref-add-button" disabled={adding}>
            {adding ? "Adding..." : "Add"}
          </button>
        </div>
        {addError && (
          <div className="problems" role="alert">
            {addError}
          </div>
        )}
      </form>

      <div className="orders-toolbar">
        <div className="orders-search">
          <input
            type="text"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            placeholder="Search references"
            aria-label="Search references"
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
        <select
          className="ref-input"
          value={machineFilter}
          onChange={(event) => changeMachineFilter(event.target.value)}
          aria-label="Show only one machine"
        >
          <option value="">All machines</option>
          {machineChoices.map((machine) => (
            <option key={machine} value={machine}>
              {machine}
            </option>
          ))}
        </select>
        <select
          className="ref-input"
          value={materialFilter}
          onChange={(event) => changeMaterialFilter(event.target.value)}
          aria-label="Show only one material"
        >
          <option value="">All materials</option>
          <option value="coated">Coated</option>
          <option value="uncoated">Uncoated</option>
          <option value="none">No material</option>
        </select>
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
      </div>

      {notice && (
        <div className="orders-notice" role="status">
          <span>{notice.text}</span>
          <span className="orders-notice-actions">
            {notice.undo && (
              <button type="button" className="orders-notice-button" onClick={notice.undo}>
                Undo
              </button>
            )}
            <button type="button" className="orders-notice-button" onClick={() => setNotice(null)}>
              Close
            </button>
          </span>
        </div>
      )}

      {loadError && (
        <div className="problems" role="alert">
          {loadError}{" "}
          <button type="button" className="link-button" onClick={reload}>
            Try again
          </button>
        </div>
      )}

      {editError && (
        <div className="problems" role="alert">
          {editError}
        </div>
      )}

      <div className="card table-card orders-table-card">
        <table className="orders-table ref-table">
          <colgroup>
            <col />
            <col className="ref-col-machine" />
            <col className="ref-col-material" />
            <col className="ref-col-updated" />
            <col className="ref-col-actions" />
          </colgroup>
          <thead>
            <tr>
              <th>Reference</th>
              <th>Machine</th>
              <th>Material</th>
              <th>Updated</th>
              <th>
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 && (
              <tr>
                <td colSpan={5} className="empty-cell">
                  {loading
                    ? "Loading..."
                    : counts.total === 0
                      ? "The table has no references yet."
                      : "No references match your search."}
                </td>
              </tr>
            )}

            {pageRows.map((item) =>
              editing && rowKey(editing) === rowKey(item) ? (
                <tr key={rowKey(item)} className="ref-editing">
                  <td>
                    <input
                      type="text"
                      className="ref-input"
                      value={editReference}
                      onChange={(event) => setEditReference(event.target.value)}
                      onKeyDown={handleEditKey}
                      aria-label="Reference"
                      autoFocus
                    />
                  </td>
                  <td>
                    <MachineSelect
                      value={editMachine}
                      onChange={setEditMachine}
                      onKeyDown={handleEditKey}
                      label="Machine"
                    />
                  </td>
                  <td>
                    <MaterialSelect
                      machine={editMachine}
                      value={editMaterial}
                      onChange={setEditMaterial}
                      onKeyDown={handleEditKey}
                      label="Material"
                    />
                  </td>
                  <td />
                  <td className="ref-actions">
                    <button type="button" className="btn-primary ref-small" onClick={saveEdit} disabled={saving}>
                      {saving ? "Saving..." : "Save"}
                    </button>
                    <button type="button" className="btn-secondary ref-small" onClick={cancelEdit}>
                      Cancel
                    </button>
                  </td>
                </tr>
              ) : (
                <tr key={rowKey(item)}>
                  <td className="reference-cell" title={item.reference}>{item.reference}</td>
                  <td>{item.machine}</td>
                  <td>
                    <span className={`tag mat-tag mat-tag-${item.material || "none"}`}>
                      {materialLabel(item.material)}
                    </span>
                  </td>
                  <td className="date-cell">{formatUpdated(item.updated_at)}</td>
                  <td className="ref-actions">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Edit ${item.reference} for ${item.machine}`}
                      title="Edit"
                      onClick={() => startEdit(item)}
                    >
                      <PencilIcon />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Delete ${item.reference} for ${item.machine}`}
                      title="Delete"
                      onClick={() => setConfirm(item)}
                    >
                      <TrashIcon />
                    </button>
                  </td>
                </tr>
              )
            )}
          </tbody>
        </table>
      </div>

      {filtered.length > pageSize && (
        <PageControls
          page={currentPage}
          totalPages={totalPages}
          firstShown={firstIndex + 1}
          lastShown={firstIndex + pageRows.length}
          total={filtered.length}
          onPageChange={setPage}
        />
      )}

      <dialog ref={dialogRef} className="confirm-dialog" onClose={() => setConfirm(null)}>
        {confirm && (
          <>
            <h2>Delete this reference?</h2>
            <p>
              {confirm.reference} for {confirm.machine} ({materialLabel(confirm.material)}) will be removed
              from the table. The same reference on other machines stays. You can undo it right after.
            </p>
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

export default ReferencesPage