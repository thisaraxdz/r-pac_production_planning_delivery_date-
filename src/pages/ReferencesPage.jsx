import { useEffect, useMemo, useRef, useState } from "react"
import PageControls from "../components/PageControls"
import { deleteReference, listReferences, saveReference } from "../api/referencesApi"
import "./References.css"

const PAGE_SIZES = [25, 50, 100]
const CHANGE_HINT = "Run the planner again to use the change."

// Inside the helper the words are coded / uncoded. On screen we write Coated / Uncoated (same meaning).
function normalMaterial(value) {
  const text = String(value ?? "").trim().toLowerCase()
  if (text === "coded" || text === "coated") return "coded"
  if (text === "uncoded" || text === "uncoated") return "uncoded"
  return text
}

function materialLabel(value) {
  const material = normalMaterial(value)
  if (material === "coded") return "Coated"
  if (material === "uncoded") return "Uncoated"
  return value ?? ""
}

// "2026-12-03T10:15:00" becomes "3 Dec 2026"
function formatUpdated(text) {
  if (!text) return ""
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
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

function MaterialOptions() {
  return (
    <>
      <option value="coded">Coated</option>
      <option value="uncoded">Uncoated</option>
    </>
  )
}

function ReferencesPage() {
  // The whole table from the database
  const [all, setAll] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const [reloadCount, setReloadCount] = useState(0)

  // Search, filter and pages
  const [query, setQuery] = useState("")
  const [material, setMaterial] = useState("")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)

  // Adding
  const [newReference, setNewReference] = useState("")
  const [newMaterial, setNewMaterial] = useState("uncoded")
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState("")

  // Editing: "editing" is the row being changed (null = none)
  const [editing, setEditing] = useState(null)
  const [editReference, setEditReference] = useState("")
  const [editMaterial, setEditMaterial] = useState("uncoded")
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

  // The material is always "coded" or "uncoded" from here on
  const items = useMemo(
    () => all.map((item) => ({ ...item, material: normalMaterial(item.material) })),
    [all]
  )

  const counts = useMemo(
    () => ({
      total: items.length,
      coded: items.filter((item) => item.material === "coded").length,
      uncoded: items.filter((item) => item.material === "uncoded").length,
    }),
    [items]
  )

  // The rows that match the search and the material filter
  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase()
    return items
      .filter(
        (item) =>
          (!material || item.material === material) &&
          (!text || item.reference.toLowerCase().includes(text))
      )
      .sort((a, b) => a.reference.toLowerCase().localeCompare(b.reference.toLowerCase()))
  }, [items, query, material])

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const firstIndex = (currentPage - 1) * pageSize
  const pageRows = filtered.slice(firstIndex, firstIndex + pageSize)

  function exists(reference) {
    const wanted = reference.trim().toLowerCase()
    return items.some((item) => item.reference.trim().toLowerCase() === wanted)
  }

  function changeQuery(value) {
    setQuery(value)
    setPage(1)
  }

  function changeMaterial(value) {
    setMaterial(value)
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
    if (exists(reference)) {
      setAddError(`The reference '${reference}' is already in the table. Use Edit to change its material.`)
      return
    }

    setAdding(true)
    setAddError("")
    try {
      await saveReference(reference, newMaterial)
      setNewReference("")
      setNotice({ text: `Added ${reference} (${materialLabel(newMaterial)}). ${CHANGE_HINT}` })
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
    setEditMaterial(item.material === "coded" ? "coded" : "uncoded")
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

    const renamed = reference !== editing.reference
    if (renamed && exists(reference)) {
      setEditError(`The reference '${reference}' is already in the table.`)
      return
    }
    if (!renamed && editMaterial === editing.material) {
      cancelEdit() // nothing was changed
      return
    }

    setSaving(true)
    setEditError("")
    try {
      await saveReference(reference, editMaterial)
      // A new name is saved as a new row, so the old row is removed
      if (renamed) await deleteReference(editing.reference)

      setEditing(null)
      setNotice({ text: `Saved ${reference} (${materialLabel(editMaterial)}). ${CHANGE_HINT}` })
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
      await deleteReference(item.reference)
      setNotice({
        text: `Deleted ${item.reference}. ${CHANGE_HINT}`,
        // Undo puts the same reference back with its material
        undo: async () => {
          try {
            await saveReference(item.reference, item.material)
            setNotice({ text: `${item.reference} is back.` })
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
      <p className="subtitle">The references and their material, kept in the planner database</p>

      <div className="summary-cards">
        <div className="card summary-card">
          <span className="summary-label">References</span>
          <span className="summary-value">{counts.total.toLocaleString()}</span>
        </div>
        <div className="card summary-card">
          <span className="summary-label">Coated</span>
          <span className="summary-value">{counts.coded.toLocaleString()}</span>
        </div>
        <div className="card summary-card">
          <span className="summary-label">Uncoated</span>
          <span className="summary-value">{counts.uncoded.toLocaleString()}</span>
        </div>
      </div>

      <form className="card ref-add" onSubmit={handleAdd}>
        <h2>Add a reference</h2>
        <div className="ref-add-row">
          <input
            type="text"
            className="ref-input ref-add-input"
            value={newReference}
            onChange={(event) => setNewReference(event.target.value)}
            placeholder="Write the reference, for example FG_LV_H1 22-T2-MINI MB_S112443_MB"
            aria-label="New reference"
          />
          <select
            className="ref-input"
            value={newMaterial}
            onChange={(event) => setNewMaterial(event.target.value)}
            aria-label="Material of the new reference"
          >
            <MaterialOptions />
          </select>
          <button type="submit" className="btn-primary" disabled={adding}>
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
          value={material}
          onChange={(event) => changeMaterial(event.target.value)}
          aria-label="Show only one material"
        >
          <option value="">All materials</option>
          <MaterialOptions />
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
            <col className="ref-col-material" />
            <col className="ref-col-material" />
            <col className="ref-col-actions" />
          </colgroup>
          <thead>
            <tr>
              <th>Reference</th>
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
                <td colSpan={4} className="empty-cell">
                  {loading
                    ? "Loading..."
                    : counts.total === 0
                      ? "The table has no references yet."
                      : "No references match your search."}
                </td>
              </tr>
            )}

            {pageRows.map((item) =>
              editing && editing.reference === item.reference ? (
                <tr key={item.reference} className="ref-editing">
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
                    <select
                      className="ref-input"
                      value={editMaterial}
                      onChange={(event) => setEditMaterial(event.target.value)}
                      onKeyDown={handleEditKey}
                      aria-label="Material"
                    >
                      <MaterialOptions />
                    </select>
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
                <tr key={item.reference}>
                  <td className="reference-cell">{item.reference}</td>
                  <td>
                    <span className={`tag mat-tag mat-tag-${item.material}`}>
                      {materialLabel(item.material)}
                    </span>
                  </td>
                  <td className="date-cell">{formatUpdated(item.updated_at)}</td>
                  <td className="ref-actions">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Edit ${item.reference}`}
                      title="Edit"
                      onClick={() => startEdit(item)}
                    >
                      <PencilIcon />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Delete ${item.reference}`}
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
              {confirm.reference} ({materialLabel(confirm.material)}) will be removed from the table. You can
              undo it right after.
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