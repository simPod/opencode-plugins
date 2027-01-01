import { strict as assert } from "node:assert"
import { test } from "node:test"
import { Continuation } from "./continuation.js"
import { Memory, taskContext } from "./memory.js"
import type { Change, State } from "./schema.js"

const ready = { text: "Check local documents", state: "ready" } as const
const waiting = { text: "Check the statement", state: "waiting", reason: "Bank has not issued it" } as const
const checkpoint = {
  operation: "checkpoint", status: "active", summary: "Partial progress",
  done: [], remaining: [waiting, ready], needsInput: [],
} satisfies Change

async function fixture() {
  let state: State | undefined
  const memory = new Memory({
    get: async () => structuredClone(state),
    set: async (_, value) => { state = structuredClone(value) },
  }, "project")
  const sent: string[] = []
  const continuation = new Continuation({
    directory: "/project",
    task: async (id) => (await memory.view(id)).task,
    session: async () => ({ time: {}, location: { directory: "/project" }, outcome: "succeeded" }),
    send: async ({ sessionID }) => sent.push(sessionID),
  })
  await memory.update("owner", { operation: "create", title: "Check records" })
  continuation.prompt("owner")
  return {
    memory, sent, continuation,
    save: async (change: Change = checkpoint) => {
      const { task } = await memory.update("owner", change)
      assert(task)
      continuation.checkpoint("owner", task)
      return task
    },
    stop: async () => {
      continuation.step("owner", "stop")
      await continuation.succeeded("owner")
    },
  }
}

test("continues independent ready work and bounds repeated stops even after checkpoint rewrites", async () => {
  const { continuation, memory, sent, save, stop } = await fixture()
  const task = await save()
  assert.match(taskContext(task), /waiting: Check the statement \(Bank has not issued it\)/)
  assert.equal((await memory.search("owner", { query: waiting.reason })).results[0]?.type, "checkpoint")
  await stop()
  assert.deepEqual(sent, ["owner"])
  await stop()
  await save({ ...checkpoint, summary: "Rephrased" })
  await stop()
  await save()
  await stop()
  assert.deepEqual(sent, ["owner", "owner", "owner"])
  continuation.prompt("owner")
  await stop()
  assert.equal(sent.length, 3)
})

test("stops when the last ready step is replaced by waiting, blocked or paused work", async () => {
  const { sent, save, stop } = await fixture()
  await save()
  await stop()
  await save({ ...checkpoint, remaining: [
    waiting,
    { state: "blocked", text: "Publish", reason: "Needs approval" },
    { state: "paused", text: "Retry", reason: "User paused retries" },
  ] })
  await stop()
  assert.deepEqual(sent, ["owner"])
})

test("honors new blocking input and changes from another linked session", async () => {
  const { continuation, memory, sent, save, stop } = await fixture()
  const task = await save()
  await memory.update("other", { operation: "link", taskID: task.id })
  await memory.update("other", checkpoint)
  await stop()
  continuation.prompt("owner")
  await save({ ...checkpoint, needsInput: ["Confirm the scope"] })
  await stop()
  continuation.prompt("owner")
  await save()
  await memory.update("other", { operation: "question", blocking: true, text: "Approve access?" })
  await stop()
  assert.deepEqual(sent, [])
})
