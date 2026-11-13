import { strict as assert } from "node:assert"
import { test } from "node:test"
import { Memory, MemoryError, type Storage } from "./memory.js"
import type { State } from "./schema.js"
import { SessionMemory } from "./session-memory.js"

function fixture(directories: string[]) {
  const values = new Map<string, State>()
  const storage: Storage = {
    get: async (key) => structuredClone(values.get(key)),
    set: async (key, value) => { values.set(key, structuredClone(value)) },
  }
  const project = { id: "current", canonical: "/repo" }
  const memory = new SessionMemory({
    project, storage,
    getSession: async () => ({ projectID: "previous" }),
    listWorktrees: async (projectID) => (projectID === "previous" ? directories : [project.canonical])
      .map((directory) => ({ directory })),
  })
  return { storage, project, memory, snapshot: () => structuredClone(values) }
}

test("resumes and updates existing task memory through another ID for the same checkout", async () => {
  const { storage, project, memory } = fixture(["/worktrees/feature", "/repo"])
  const saved = await new Memory(storage, project.id).update("session", { operation: "create", title: "Existing task" })
  assert(saved.task)
  assert.equal((await memory.view("session")).task?.id, saved.task.id)
  const updated = await memory.update("session", {
    operation: "checkpoint", status: "completed", summary: "Finished", done: ["Work"], remaining: [], needsInput: [],
  })
  assert.equal(updated.task?.checkpoints.at(-1)?.summary, "Finished")
  assert.equal((await memory.search("session", { query: "Finished" })).results[0]?.taskID, saved.task.id)
})

test("rejects reads, searches and writes for an unrelated project without changing storage", async () => {
  const { storage, project, memory, snapshot } = fixture(["/repo-other", "/repo/worktree"])
  await new Memory(storage, project.id).update("session", { operation: "create", title: "Private task" })
  const before = snapshot()
  for (const operation of [
    () => memory.view("session"),
    () => memory.search("session", { query: "Private" }),
    () => memory.update("session", { operation: "create", title: "Wrong project" }),
  ]) {
    await assert.rejects(operation, MemoryError)
  }
  assert.deepEqual(snapshot(), before)
})
