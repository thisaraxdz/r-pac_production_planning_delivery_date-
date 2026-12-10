// The theme of the whole system: "light" (the original colours) or "dark".
// The choice is kept in the browser, so it is the same the next time the page is opened.

const STORAGE_KEY = "rpac-theme"

// The colour of the phone's address bar for each theme
const BROWSER_BAR = { light: "#fbf6e6", dark: "#17120b" }

// The theme that is on the screen now (index.html sets it before the page is drawn)
export function currentTheme() {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"
}

// Changes the theme and remembers it. The colours fade softly for a moment.
export function applyTheme(theme) {
  const root = document.documentElement
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

  if (!reduceMotion) {
    root.classList.add("theme-switching")
    window.setTimeout(() => root.classList.remove("theme-switching"), 400)
  }

  root.setAttribute("data-theme", theme)
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BROWSER_BAR[theme])

  try {
    localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    // the browser does not allow saving (for example a private window): the theme still changes
  }
}

export { STORAGE_KEY }