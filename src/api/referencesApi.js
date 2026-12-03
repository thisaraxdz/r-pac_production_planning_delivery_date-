// src/api/referencesApi.js
// Talks to the reference table in the planner helper (planner_api.py -> planner.db).

const BASE_URL = "http://127.0.0.1:5000";

async function request(path, options) {
  let response;
  try {
    response = await fetch(`${BASE_URL}${path}`, options);
  } catch {
    throw new Error("The planner helper is not running. Start it with: py planner_api.py");
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // the answer has no text
  }
  if (!response.ok) throw new Error(data?.error || "Something went wrong.");
  return data;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

// All references: [ { reference, material: "coded" | "uncoded", updated_at } ]
export async function listReferences() {
  const data = await request("/api/references");
  return data?.references ?? [];
}

// Adds a new reference, or changes the material of an existing one.
// material can be "coated", "uncoated", "coded" or "uncoded".
export function saveReference(reference, material) {
  return request("/api/references", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ reference, material }),
  });
}

export function deleteReference(reference) {
  return request("/api/references", {
    method: "DELETE",
    headers: JSON_HEADERS,
    body: JSON.stringify({ reference }),
  });
}