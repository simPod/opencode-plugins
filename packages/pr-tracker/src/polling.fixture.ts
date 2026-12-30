import { mock, spyOn } from "bun:test"
import { strict as assert } from "node:assert"
import type { Plugin } from "@opencode/plugin/tui"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { Pr } from "./request"

const a: Pr = {
  provider: "gitlab", number: 1, url: "https://code.example.com/acme/widget/-/merge_requests/1",
  title: "Session A", state: "OPEN", isDraft: true, statusCheckRollup: [{ status: "IN_PROGRESS" }],
}
const b: Pr = { ...a, provider: "github", number: 2, url: "https://github.com/acme/widget/pull/2", title: "Session B" }
const standalone: Pr = {
  ...a, number: 3, url: a.url.replace(/1$/, "3"), title: "Standalone MR", isDraft: false, statusCheckRollup: [],
}
const saved: Pr = { ...a, number: 4, url: a.url.replace(/1$/, "4"), title: "Saved MR" }
const [store, setStore] = createStore({
  roots: { A: [a.url, standalone.url], B: [b.url] },
  prs: { [a.url]: a, [b.url]: b, [standalone.url]: standalone },
})
const lookups: (string | undefined)[] = []
let conclusion: "FAILURE" | "SUCCESS" | undefined
let hasConflicts = false
let isDraft = true
let isApproved = false
let relationships: Pr["relationships"]
let otherRelationships: Pr["relationships"]
let openThreads: Pr["openThreads"]
let diffSize: Pr["diffSize"]
let refreshFails = true
let pendingRefresh: Promise<void> | undefined
const { mrReference } = await import("./request")
mock.module("./request", () => ({
  mrReference,
  fetchPr: async (_directory: string, url?: string) => {
    lookups.push(url)
    if (!url) return undefined
    if (url === standalone.url) return { ...standalone, relationships: otherRelationships }
    if (pendingRefresh) await pendingRefresh
    if (refreshFails) return undefined
    const pr = url === a.url ? a : url === b.url ? b : saved
    return {
      ...pr, hasConflicts, isDraft, isApproved, relationships, openThreads, diffSize,
      statusCheckRollup: conclusion ? [{ status: "COMPLETED", conclusion }] : pr.statusCheckRollup,
    }
  },
}))
const { default: plugin } = await import("./index")
const [route, setRoute] = createSignal<ReturnType<Plugin.Context["ui"]["router"]["current"]>>({ type: "session", sessionID: "C" })
type Sidebar = (props: { sessionID: string }) => ReturnType<Parameters<Plugin.Context["ui"]["slot"]>[0]["render"]>
let sidebar: Sidebar | undefined
const prompts: Parameters<Plugin.Context["client"]["session"]["prompt"]>[0][] = []

// Supply the host APIs used by this plugin; rendering and reactive ownership stay real.
const context = {
  options: {},
  location: { directory: "/example/widget" },
  storage: {
    memory: () => [store, (mutate: (draft: typeof store) => void) => setStore(produce(mutate))],
    store: () => [{ roots: { C: [saved.url] } }, async () => {}],
  },
  keymap: { layer: () => {} },
  client: {
    rpc: () => ({ events: { on: () => () => {} }, completeUntrack: async () => ({ accepted: true }) }),
    session: { prompt: async (input: (typeof prompts)[number]) => { prompts.push(input) } },
  },
  data: {
    on: () => () => {},
    session: {
      root: (id: string) => id,
      get: (id: string) => ({ id, location: { directory: "/example/widget" } }),
      family: () => [], message: { list: () => [] },
    },
  },
  ui: {
    router: { current: route },
    toast: { show: () => {} },
    slot: (claim: Parameters<Plugin.Context["ui"]["slot"]>[0]) => {
      assert(claim.append === "sidebar.content")
      sidebar = claim.render
    },
  },
  theme: {
    text: {
      base: "#ffffff", muted: "#aaaaaa", accent: "#8aadf4",
      feedback: { success: { muted: "#86a789" }, error: { base: "#ed8796", muted: "#b98686" } },
    },
    background: { action: { primary: { hovered: "#333333" } } },
  },
} as unknown as Plugin.Context

let now = 1_000_000
const intervals = new Map<ReturnType<typeof setInterval>, { run: () => void; next: number; period: number }>()
const nativeInterval = globalThis.setInterval
const nativeClear = globalThis.clearInterval
const date = spyOn(Date, "now").mockImplementation(() => now)
Object.defineProperty(globalThis, "setInterval", { value: (callback: (...args: unknown[]) => void, period?: number, ...args: unknown[]) => {
  if (period !== 60_000 && period !== 1_000) return nativeInterval(callback, period, ...args)
  // Keep a real handle for type safety; the virtual clock owns polling callbacks.
  const handle = nativeInterval(() => {}, 2_147_483_647)
  handle.unref()
  intervals.set(handle, { run: () => callback(...args), next: now + period, period })
  return handle
} })
Object.defineProperty(globalThis, "clearInterval", { value: (handle?: ReturnType<typeof nativeInterval>) => {
  if (handle !== undefined) intervals.delete(handle)
  nativeClear(handle)
} })

const unload = await plugin.setup(context)
assert(sidebar !== undefined)
const renderSidebar = sidebar
const view = await testRender(() => ["A", "B", "C"].map((sessionID) => renderSidebar({ sessionID })), {
  width: 38, height: 14, useMouse: true,
})
async function advance(milliseconds: number) {
  const target = now + milliseconds
  while (true) {
    const next = [...intervals.values()].filter((timer) => timer.next <= target).sort((left, right) => left.next - right.next)[0]
    if (!next) break
    now = next.next
    next.next += next.period
    next.run()
    await Bun.sleep(0)
  }
  now = target
  await Bun.sleep(0)
  await view.renderOnce()
}

async function clickMergeButtons(rowLabel: string, sessionID: string, url: string) {
  const rows = view.captureCharFrame().split("\n")
  const titleRow = rows.findIndex((line) => line.trimEnd() === rowLabel)
  assert(titleRow >= 0, "the title is on its own line")
  const row = titleRow + 1
  const merge = rows[row]?.indexOf("[]") ?? -1
  const mergeWhenApproved = rows[row]?.indexOf("[✓]") ?? -1
  assert(merge >= 0 && mergeWhenApproved > merge, "both merge buttons are below the title")
  const start = prompts.length
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => assert.fail("Merge should not open the browser"))
  try {
    await view.mockMouse.click(merge + 1, row)
    await view.mockMouse.click(mergeWhenApproved + 1, row)
    assert.deepEqual(prompts.slice(start), [
      { sessionID, text: `merge ${url}`, delivery: "steer" },
      { sessionID, text: `merge when approved ${url}`, delivery: "steer" },
    ])
  } finally {
    spawn.mockRestore()
  }
}

try {
  await advance(0)
  assert.match(view.captureCharFrame(), /PR Tracker.*\nCould not load tracked requests/)
  assert.doesNotMatch(view.captureCharFrame(), /!4 Saved MR/)

  refreshFails = false
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!4 Saved MR/)
  assert.doesNotMatch(view.captureCharFrame(), /Could not load tracked requests/)

  setRoute({ type: "session", sessionID: "A" })
  await advance(0)
  assert.match(view.captureCharFrame(), /2 MRs · now · ↻60s/)
  assert.match(view.captureCharFrame(), /!1 Session A *\n +◌ ◇ \| \[\] \[✓\]/)
  assert.match(view.captureCharFrame(), /#2 Session B *\n +◌ ◇ *\n/)
  await clickMergeButtons("!1 Session A", "A", a.url)

  await advance(5_000)
  conclusion = "SUCCESS"
  diffSize = { additions: 128, deletions: 42, files: 7 }
  const rows = view.captureCharFrame().split("\n")
  const countdownRow = rows.findIndex((line) => line.includes("2 MRs · 5s ago · ↻55s"))
  const countdownLine = rows[countdownRow]
  assert(countdownLine !== undefined)
  await view.mockMouse.click(countdownLine.indexOf("↻55s") + 1, countdownRow)
  await advance(0)
  assert.match(view.captureCharFrame(), /2 MRs · now · ↻60s/)
  await view.flush()
  assert.match(view.captureCharFrame(), /!1 Session A *\n +● ◇ \+128 −42 · 7 files +\| \[\] \[✓\]/)
  const statusSpans = view.captureSpans().lines[2]?.spans
  assert.deepEqual(statusSpans?.find(span => span.text.includes("+128"))?.fg.toInts(), [134, 167, 137, 255])
  assert.deepEqual(statusSpans?.find(span => span.text.includes("−42"))?.fg.toInts(), [185, 134, 134, 255])

  view.resize(34, 14)
  await view.flush()
  assert.match(view.captureCharFrame(), /!1 Session A *\n +● ◇ \+128 −42 · 7f +\| \[\] \[✓\] *\n!3 Standalone MR/)

  view.resize(27, 14)
  await view.flush()
  assert.match(view.captureCharFrame(), /!1 Session A *\n +● ◇ \+128 −42 +\| \[\] \[✓\] *\n!3 Standalone MR/)

  view.resize(20, 14)
  await view.flush()
  assert.match(view.captureCharFrame(), /!1 Session A *\n +● ◇ +\| \[\] \[✓\] *\n!3 Standalone MR/)
  view.resize(38, 14)

  lookups.length = 0
  diffSize = undefined
  conclusion = "FAILURE"
  hasConflicts = true
  isApproved = true
  relationships = { branchPosition: 4, remaining: 3 }
  openThreads = 12
  await advance(48_000)
  assert.match(view.captureCharFrame(), /2 MRs · 48s ago · ↻12s/)
  setStore("prs", a.url, "title", "Session A updated")
  await advance(11_999)
  assert.equal(lookups.length, 0)
  const pending = Promise.withResolvers<void>()
  pendingRefresh = pending.promise
  await advance(1)
  assert.match(view.captureCharFrame(), /2 MRs · 1m ago · ↻…/)
  assert(!lookups.includes(undefined), "poll only requests linked to the active session family")
  assert(lookups.includes(a.url), "refresh the active session's saved MR")
  assert(!lookups.includes(b.url), "do not poll a mounted background session")
  pending.resolve()
  pendingRefresh = undefined
  await advance(0)
  assert.match(view.captureCharFrame(), /2 MRs · now · ↻60s/)
  assert.match(view.captureCharFrame(), /!3 Standalone MR.*\n +–.*\n!1 Session A.*\n +× ⚠ ◇ ≡4 ✉12 ✓/)
  assert.doesNotMatch(view.captureCharFrame(), /\+128 −42 · 7 files/)

  conclusion = "SUCCESS"
  relationships = { branchPosition: 2, remaining: 3 }
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!1 Session A.*\n +● ⚠ ◇ ≡2 ↑3 ✉12 ✓/)

  relationships = { branchPosition: 1, remaining: 0 }
  otherRelationships = { branchPosition: 2, remaining: 1 }
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!1 Session A.*\n +● ⚠ ◇ ≡1 ✉12 ✓.*\n!3 Standalone MR.*\n +– ≡2/)

  otherRelationships = undefined
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!3 Standalone MR.*\n +–.*\n!1 Session A.*\n +● ⚠ ◇ ≡1 ✉12 ✓/)

  isDraft = false
  hasConflicts = false
  isApproved = false
  openThreads = undefined
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!1 Session A.*\n +● ≡1.*\n!3 Standalone MR/)

  relationships = undefined
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!1 Session A.*\n +●.*\n!3 Standalone MR/)

  refreshFails = true
  await advance(90_000)
  assert.match(view.captureCharFrame(), /2 MRs · 1m ago · ↻30s/)
  assert.match(view.captureCharFrame(), /!1 Session A.*\n +●/)
  assert.match(view.captureCharFrame(), /Could not load tracked requests/)
  refreshFails = false
  await advance(30_000)
  assert.match(view.captureCharFrame(), /2 MRs · now/)
  assert.doesNotMatch(view.captureCharFrame(), /Could not load tracked requests/)

  setStore("roots", "A", [standalone.url, a.url])
  relationships = { remaining: 0, blocksOpenRequest: true }
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!1 Session A.*\n +● ↓.*\n!3 Standalone MR/)
  relationships = undefined
  await advance(60_000)
  assert.match(view.captureCharFrame(), /!3 Standalone MR.*\n +–.*\n!1 Session A.*\n +●/)

  lookups.length = 0
  setRoute({ type: "session", sessionID: "B" })
  await advance(60_000)
  assert(lookups.includes(b.url))
  assert(!lookups.includes(a.url))
  assert.match(view.captureCharFrame(), /1 PR · now · ↻60s/)
  assert.doesNotMatch(view.captureCharFrame(), /2 MRs[^\n]*↻/)
  await clickMergeButtons("#2 Session B", "B", b.url)
  lookups.length = 0
  setRoute({ type: "home" })
  await advance(90_000)
  assert.equal(lookups.length, 0)

  setRoute({ type: "session", sessionID: "A" })
  await advance(0)
  lookups.length = 0
  view.renderer.destroy()
  await advance(60_000)
  assert.equal(lookups.length, 0, "disposing an active slot stops its polling")
  if (typeof unload === "function") unload()
  await advance(60_000)
  assert.equal(lookups.length, 0, "unloading does not restart polling")
} finally {
  view.renderer.destroy()
  if (typeof unload === "function") unload()
  for (const handle of intervals.keys()) nativeClear(handle)
  Object.defineProperty(globalThis, "clearInterval", { value: nativeClear })
  Object.defineProperty(globalThis, "setInterval", { value: nativeInterval })
  date.mockRestore()
}
