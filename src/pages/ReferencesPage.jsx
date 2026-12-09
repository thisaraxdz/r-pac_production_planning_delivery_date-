import { useEffect, useMemo, useRef, useState } from "react"
import PageControls from "../components/PageControls"
import SmImportPanel from "../components/SmImportPanel"
import { deleteReference, listReferences, saveReference } from "../api/referencesApi"
import { getSmDetails, saveSmDetails, SM_MACHINE } from "../api/plannerApi"
import "./References.css"

const PAGE_SIZES = [25, 50, 100]
const CHANGE_HINT = "Run the planner again to use the change."

// The machines that can be chosen. To add another machine, write its name here.
const MACHINES = ["7-K", SM_MACHINE]
const MATERIAL_MACHINE = "7-K" // the machine for which the material is required
const NO_COLUMNS_MESSAGE = "Upload an Excel sheet to create the table."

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

// ---- SM values ----

// A stored value as text for a box ("" when there is none)
function valueText(value) {
  return value === null || value === undefined ? "" : String(value)
}

// What is shown in a table cell
function showValue(value) {
  return value === null || value === undefined || value === "" ? "—" : String(value)
}

// The table already has its own Reference column, so a sheet column that is
// also called "reference" is not shown a second time.
const REFERENCE_NAMES = ["reference", "referenceno", "refno", "referance", "refferance"]
function isReferenceField(field) {
  const name = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")
  return REFERENCE_NAMES.includes(name(field.key)) || REFERENCE_NAMES.includes(name(field.label))
}

// Checks the text of one box against its column. Empty = no value (null).
// Returns { value } or { error }.
function parseValue(field, text) {
  const raw = String(text ?? "").trim()
  if (raw === "") return { value: null }
  if (field.data_type === "text") return { value: raw }
  const number = Number(raw)
  if (!Number.isFinite(number)) return { error: `${field.label} must be a number.` }
  return { value: number }
}

// Reads all the boxes of the SM columns: { values: { key: value or null }, error }
function readBoxes(fields, texts) {
  const values = {}
  for (const field of fields) {
    const parsed = parseValue(field, texts[field.key])
    if (parsed.error) return { values, error: parsed.error }
    values[field.key] = parsed.value
  }
  return { values, error: "" }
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

// One box for one SM column (a number box for number columns, a text box for text columns)
function SmValueInput({ field, value, onChange, onKeyDown, label }) {
  const isNumber = field.data_type !== "text"
  return (
    <input
      className="ref-input"
      type={isNumber ? "number" : "text"}
      inputMode={isNumber ? "decimal" : undefined}
      step={isNumber ? "any" : undefined}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      aria-label={label ?? field.label}
    />
  )
}

function ReferencesPage() {
  // The whole table from the database
  const [all, setAll] = useState([])
  const [rawFields, setRawFields] = useState([]) // the columns of the SM table (from the uploaded sheet)
  const [details, setDetails] = useState([]) // the SM numbers of each SM row
  const [smProblem, setSmProblem] = useState("")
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
  const [newValues, setNewValues] = useState({}) // SM column key -> text in the box
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState("")

  // Editing: "editing" is the row being changed (null = none)
  const [editing, setEditing] = useState(null)
  const [editReference, setEditReference] = useState("")
  const [editMachine, setEditMachine] = useState(MATERIAL_MACHINE)
  const [editMaterial, setEditMaterial] = useState("")
  const [editValues, setEditValues] = useState({})
  const [saving, setSaving] = useState(false)
  const [editError, setEditError] = useState("")

  // Deleting
  const [confirm, setConfirm] = useState(null)
  const [notice, setNotice] = useState(null)
  const dialogRef = useRef(null)

  // Loads the table and the SM numbers from the helper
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
      }

      try {
        const sm = await getSmDetails()
        if (cancelled) return
        setRawFields(sm.fields ?? [])
        setDetails(sm.details ?? [])
        setSmProblem("")
      } catch (problem) {
        if (!cancelled) setSmProblem(problem.message)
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

  // The columns, in the order the helper gives them
  const fields = useMemo(
    () =>
      rawFields
        .filter((field) => !isReferenceField(field))
        .map((field, index) => ({ ...field, order: field.sort_order ?? index }))
        .sort((a, b) => a.order - b.order),
    [rawFields]
  )

  // The SM numbers of each row, found by machine + reference
  const detailsByRow = useMemo(() => {
    const result = {}
    details.forEach((item) => {
      result[`${item.machine || SM_MACHINE}|${item.reference}`] = item
    })
    return result
  }, [details])

  // Every row has a machine, a material that is "coated", "uncoated" or "" (none), and its SM numbers
  const items = useMemo(() => {
    const rows = all.map((item) => {
      const machine = item.machine || MATERIAL_MACHINE
      const sm = detailsByRow[`${machine}|${item.reference}`]
      return {
        reference: item.reference,
        machine,
        material: normalMaterial(item.material),
        values: sm?.values ?? {},
        updated_at: sm?.updated_at || item.updated_at,
      }
    })
    // An SM row that has numbers but is not in the reference list yet is still shown
    const known = new Set(rows.map(rowKey))
    details.forEach((item) => {
      const machine = item.machine || SM_MACHINE
      if (known.has(`${machine}|${item.reference}`)) return
      rows.push({
        reference: item.reference,
        machine,
        material: "",
        values: item.values ?? {},
        updated_at: item.updated_at,
      })
    })
    return rows
  }, [all, details, detailsByRow])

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

  // The SM table is shown when SM-52 is chosen in the machine filter
  const isSmView = machineFilter === SM_MACHINE
  const hasColumns = fields.length > 0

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
    setEditing(null) // a row that is being edited has the boxes of the other table
    setEditError("")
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
    const isSm = newMachine === SM_MACHINE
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

    // The SM numbers: every box can stay empty
    let smValues = {}
    if (isSm) {
      const read = readBoxes(fields, newValues)
      if (read.error) {
        setAddError(read.error)
        return
      }
      smValues = Object.fromEntries(Object.entries(read.values).filter(([, value]) => value !== null))
    }
    const hasNumbers = Object.keys(smValues).length > 0

    setAdding(true)
    setAddError("")
    try {
      if (isSm && hasNumbers) await saveSmDetails(reference, smValues)
      // The row itself is saved here when it has no numbers, or when a material was chosen
      if (!isSm || !hasNumbers || newMaterial) {
        await saveReference(reference, newMaterial || null, newMachine)
      }
      setNewReference("")
      setNewValues({})
      setNotice({
        text: isSm
          ? `Added ${reference} for ${newMachine}. ${CHANGE_HINT}`
          : `Added ${reference} for ${newMachine} (${materialLabel(newMaterial)}). ${CHANGE_HINT}`,
      })
      reload()
    } catch (problem) {
      setAddError(problem.message)
      reload()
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
    setEditValues(Object.fromEntries(fields.map((field) => [field.key, valueText(item.values[field.key])])))
    setEditError("")
  }

  function cancelEdit() {
    setEditing(null)
    setEditError("")
  }

  // Saves a row of the SM table: only the numbers that changed are sent
  async function saveSmEdit() {
    const reference = editReference.trim()
    const machine = editing.machine
    if (!reference) {
      setEditError("Please write the reference.")
      return
    }
    const moved = reference !== editing.reference
    if (moved && exists(reference, machine)) {
      setEditError(`The reference '${reference}' is already in the table for ${machine}.`)
      return
    }

    const read = readBoxes(fields, editValues)
    if (read.error) {
      setEditError(read.error)
      return
    }

    // All the numbers the row will have after saving (values of other columns are kept)
    const after = { ...editing.values }
    fields.forEach((field) => {
      const value = read.values[field.key]
      if (value === null) delete after[field.key]
      else after[field.key] = value
    })

    // What is different from the stored numbers (null clears a number)
    const changes = {}
    fields.forEach((field) => {
      const oldValue = editing.values[field.key] ?? null
      if (read.values[field.key] !== oldValue) changes[field.key] = read.values[field.key]
    })
    const materialChanged = editMaterial !== editing.material

    if (!moved && !materialChanged && Object.keys(changes).length === 0) {
      cancelEdit() // nothing was changed
      return
    }

    // A renamed row is saved as a new row with all its numbers, and the old row is removed.
    // Otherwise only the numbers that changed are sent.
    const sending = moved ? after : changes
    const sendsNumbers = Object.keys(sending).length > 0

    setSaving(true)
    setEditError("")
    try {
      if (sendsNumbers) await saveSmDetails(reference, sending)
      // The material is saved when it was changed, or when a renamed row has no numbers
      // (so the new row exists before the old one is removed).
      if (moved ? Boolean(editMaterial) || !sendsNumbers : materialChanged) {
        await saveReference(reference, editMaterial || null, machine)
      }
      if (moved) await deleteReference(editing.reference, machine)

      setEditing(null)
      setNotice({ text: `Saved ${reference} for ${machine}. ${CHANGE_HINT}` })
      reload()
    } catch (problem) {
      setEditError(problem.message)
      reload()
    } finally {
      setSaving(false)
    }
  }

  // Saves a row of the table with all machines (reference, machine and material)
  async function saveClassicEdit() {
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

    // The SM numbers go with the row. They can only go to the SM machine.
    const hasNumbers = Object.keys(editing.values).length > 0
    if (moved && hasNumbers && editMachine !== SM_MACHINE) {
      setEditError(
        `${editing.reference} has SM numbers, and ${editMachine} is not the SM machine. ` +
          `Choose ${SM_MACHINE}, or delete the row first.`
      )
      return
    }

    setSaving(true)
    setEditError("")
    try {
      if (moved && hasNumbers) await saveSmDetails(reference, editing.values)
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

  async function saveEdit() {
    if (saving || !editing) return
    if (isSmView) await saveSmEdit()
    else await saveClassicEdit()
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
        // Undo puts the same row back, with its SM numbers
        undo: async () => {
          try {
            if (Object.keys(item.values).length > 0) {
              await saveSmDetails(item.reference, item.values)
              if (item.material) await saveReference(item.reference, item.material, item.machine)
            } else {
              await saveReference(item.reference, item.material || null, item.machine)
            }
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

  const addIsSm = newMachine === SM_MACHINE
  const addButton = (
    <button type="submit" className="btn-primary ref-add-button" disabled={adding}>
      {adding ? "Adding..." : "Add"}
    </button>
  )

  // Shown instead of the SM table while the table has no columns
  const emptySmTable = isSmView && !hasColumns && !loading
  const smColumnCount = fields.length + 4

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

      <SmImportPanel
        fields={fields}
        onImported={(result) => {
          setNotice(result)
          reload()
        }}
      />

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
          {!(addIsSm && hasColumns) && addButton}
        </div>

        {addIsSm && hasColumns && (
          <div className="ref-add-row ref-add-sm">
            {fields.map((field) => (
              <label className="ref-field ref-sm-field" key={field.key}>
                <span>{field.label}</span>
                <SmValueInput
                  field={field}
                  value={newValues[field.key]}
                  onChange={(text) => setNewValues((values) => ({ ...values, [field.key]: text }))}
                />
              </label>
            ))}
            {addButton}
          </div>
        )}
        {addIsSm && !hasColumns && !loading && <p className="ref-view-hint">{NO_COLUMNS_MESSAGE}</p>}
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

      {!isSmView && (
        <p className="ref-view-hint">
          To see and type the SM numbers, choose {SM_MACHINE} in the machine list.
        </p>
      )}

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

      {smProblem && !loadError && (
        <div className="problems" role="alert">
          The SM columns could not be loaded: {smProblem}{" "}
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

      {emptySmTable ? (
        <div className="card ref-empty-table">{NO_COLUMNS_MESSAGE}</div>
      ) : (
        <div className="card table-card orders-table-card">
          {isSmView ? (
            <table
              className="orders-table ref-table ref-table-sm"
              style={{ minWidth: `${260 + 480 + fields.length * 150}px` }}
            >
              <colgroup>
                <col className="ref-col-reference" />
                {fields.map((field) => (
                  <col key={field.key} className="ref-col-value" />
                ))}
                <col className="ref-col-material" />
                <col className="ref-col-updated" />
                <col className="ref-col-actions" />
              </colgroup>
              <thead>
                <tr>
                  <th>Reference</th>
                  {fields.map((field) => (
                    <th key={field.key}>{field.label}</th>
                  ))}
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
                    <td colSpan={smColumnCount} className="empty-cell">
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
                      {fields.map((field) => (
                        <td key={field.key}>
                          <SmValueInput
                            field={field}
                            value={editValues[field.key]}
                            onChange={(text) => setEditValues((values) => ({ ...values, [field.key]: text }))}
                            onKeyDown={handleEditKey}
                            label={`${field.label} of ${item.reference}`}
                          />
                        </td>
                      ))}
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
                      {fields.map((field) => {
                        const value = item.values[field.key]
                        const empty = value === undefined || value === null || value === ""
                        return (
                          <td key={field.key} className="ref-value-cell">
                            <span className={empty ? "ref-empty-value" : undefined}>{showValue(value)}</span>
                          </td>
                        )
                      })}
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
          ) : (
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
          )}
        </div>
      )}

      {filtered.length > pageSize && !emptySmTable && (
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
              from the table
              {Object.keys(confirm.values).length > 0 ? ", together with its SM numbers" : ""}. The same
              reference on other machines stays. You can undo it right after.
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