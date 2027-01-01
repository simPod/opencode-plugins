import { strict as assert } from "node:assert"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { findingsContext, latestDecisions, latestFindings, Memory, taskContext, type Storage } from "./memory.js"
import { SearchResult, type Change, type State, type Task } from "./schema.js"

class DurableStorage implements Storage {
  private readonly values = new Map<string, State>()

  async get(key: string): Promise<unknown> {
    return structuredClone(this.values.get(key))
  }

  async set(key: string, value: State): Promise<void> {
    this.values.set(key, structuredClone(value))
  }

  snapshot() {
    return structuredClone(this.values)
  }
}

function fixture() {
  const storage = new DurableStorage()
  const projectID = randomUUID()
  return { memory: new Memory(storage, projectID), projectID, storage }
}

test("retains task history and resumes it from a linked session", async () => {
  const { memory, projectID, storage } = fixture()
  const created = await memory.update("first", { operation: "create", title: "Ship task memory" })
  assert(created.task)
  const taskID = created.task.id
  assert.equal(created.task.title, "Ship task memory")
  assert.deepEqual(created.task.sessions, ["first"])
  assert.equal(created.tasks[0]?.status, "active")

  const accepted = await memory.update("first", {
    operation: "decision", status: "accepted", text: "Use a shared file", reason: "Keep setup simple",
  })
  assert(accepted.task)
  const decision = accepted.task.decisions[0]
  assert(decision)
  await memory.update("first", {
    operation: "decision", decisionID: decision.id, status: "rejected",
    text: "Use a shared file", reason: "Separate projects need separate state",
  })
  await memory.update("first", {
    operation: "decision", status: "accepted", text: "Store state per project", reason: "Prevent project leaks",
  })
  const asked = await memory.update("first", {
    operation: "question", blocking: true, text: "Which storage location is approved?",
  })
  assert(asked.task)
  const blocking = asked.task.questions[0]
  assert(blocking)
  const open = await memory.update("first", {
    operation: "question", blocking: false, text: "Should the summary include a short title?",
  })
  assert.equal(open.tasks[0]?.blockingQuestions, 1)
  const optional = await memory.update("first", {
    operation: "question", blocking: false, text: "Which release notes should mention this?",
  })
  assert(optional.task)
  const releaseQuestion = optional.task.questions[2]
  assert(releaseQuestion)
  await memory.update("first", {
    operation: "answer", questionID: releaseQuestion.id, answer: "The next release",
  })
  await memory.update("first", {
    operation: "checkpoint", status: "active", summary: "Design ready; waiting for storage approval",
    done: ["Define task history"], remaining: [{ text: "Implement storage", state: "blocked", reason: "Location approval" }], needsInput: ["Storage location"],
  })

  const resumed = new Memory(storage, projectID)
  await resumed.update("second", { operation: "link", taskID })
  await resumed.update("second", {
    operation: "answer", questionID: blocking.id, answer: "Use the project directory",
  })
  await resumed.update("second", {
    operation: "answer", questionID: blocking.id, answer: "Use the project data directory instead",
  })
  await resumed.update("second", {
    operation: "checkpoint", status: "completed", summary: "Task memory shipped",
    done: ["Define task history", "Implement storage"], remaining: [], needsInput: [],
  })

  const fresh = new Memory(storage, projectID)
  const loaded = await fresh.view("second")
  assert(loaded.task)
  assert.equal(loaded.task.id, taskID)
  assert.deepEqual(loaded.task.sessions, ["first", "second"])
  assert.deepEqual((await fresh.view("first")).task, loaded.task)
  assert.equal(loaded.task.decisions[0]?.id, decision.id)
  assert.equal(loaded.task.decisions[1]?.id, decision.id)
  assert(loaded.task.decisions[2])
  assert.notEqual(loaded.task.decisions[2].id, decision.id)
  assert.deepEqual(loaded.task.decisions.map(({ text, status, reason, sessionID }) => ({
    text, status, reason, sessionID,
  })), [
    { text: "Use a shared file", status: "accepted", reason: "Keep setup simple", sessionID: "first" },
    { text: "Use a shared file", status: "rejected", reason: "Separate projects need separate state", sessionID: "first" },
    { text: "Store state per project", status: "accepted", reason: "Prevent project leaks", sessionID: "first" },
  ])
  assert.deepEqual(latestDecisions(loaded.task).map(({ text, status }) => ({ text, status })), [
    { text: "Use a shared file", status: "rejected" },
    { text: "Store state per project", status: "accepted" },
  ])
  assert.deepEqual(loaded.task.questions.map(({ text, blocking, answers }) => ({
    text, blocking, answers: answers.map(({ text, sessionID }) => ({ text, sessionID })),
  })), [
    {
      text: "Which storage location is approved?", blocking: true,
      answers: [
        { text: "Use the project directory", sessionID: "second" },
        { text: "Use the project data directory instead", sessionID: "second" },
      ],
    },
    { text: "Should the summary include a short title?", blocking: false, answers: [] },
    {
      text: "Which release notes should mention this?", blocking: false,
      answers: [{ text: "The next release", sessionID: "first" }],
    },
  ])
  assert.deepEqual(loaded.task.checkpoints.map(({ at, ...checkpoint }) => checkpoint), [
    {
      sessionID: "first", status: "active", summary: "Design ready; waiting for storage approval",
      done: ["Define task history"], remaining: [{ text: "Implement storage", state: "blocked", reason: "Location approval" }], needsInput: ["Storage location"],
    },
    {
      sessionID: "second", status: "completed", summary: "Task memory shipped",
      done: ["Define task history", "Implement storage"], remaining: [], needsInput: [],
    },
  ])
  assert.equal(loaded.tasks[0]?.status, "completed")
  assert.equal(loaded.tasks[0]?.blockingQuestions, 0)
  const context = taskContext(loaded.task)
  assert.match(context, /Status: completed/)
  assert.match(context, /rejected: Use a shared file/)
  assert.doesNotMatch(context, /accepted: Use a shared file|BLOCKING:/)
  assert.match(context, /Open: Should the summary include a short title/)
  assert.match(context, /Which storage location is approved\?: Use the project data directory instead/)

  const reopened = await fresh.update("second", {
    operation: "question", blocking: true, text: "Approve the next delivery step?",
  })
  assert(reopened.task)
  assert.equal(reopened.tasks[0]?.status, "active")
  assert.equal(reopened.task.checkpoints.at(-1)?.status, "completed")
  assert.match(taskContext(reopened.task), /Status: active/)
  const nextQuestion = reopened.task.questions.at(-1)
  assert(nextQuestion)
  const resolved = await fresh.update("second", {
    operation: "answer", questionID: nextQuestion.id, answer: "The next step is withdrawn",
  })
  assert.equal(resolved.tasks[0]?.status, "completed")

  loaded.task.title = "A caller changed its local copy"
  assert.equal((await fresh.view("second")).task?.title, "Ship task memory")
})

test("bounds automatic context while preserving blocker counts and complete inspection history", async () => {
  const { memory } = fixture()
  const longText = "x".repeat(4000)
  await memory.update("session", { operation: "create", title: longText })
  for (let index = 0; index < 8; index++) {
    await memory.update("session", {
      operation: "decision", status: "accepted", text: longText, reason: longText,
    })
  }
  for (let index = 0; index < 12; index++) {
    await memory.update("session", { operation: "question", blocking: true, text: longText })
  }
  await memory.update("session", {
    operation: "checkpoint", status: "active", summary: longText,
    done: Array.from({ length: 30 }, () => longText),
    remaining: Array.from({ length: 30 }, () => ({ text: longText, state: "ready" })),
    needsInput: Array.from({ length: 30 }, () => longText),
  })
  const view = await memory.view("session")
  assert(view.task)
  const context = taskContext(view.task)
  assert(context.length <= 12_000)
  assert.match(context, /Unanswered blocking questions: 12/)
  assert.match(context, /4 more omitted; use task_memory_view/)
  assert.match(context, /Stop work that depends on these answers/)
  assert.equal(view.task.title, longText)
  assert.equal(view.task.decisions.length, 8)
  assert.equal(view.task.decisions[0]?.reason, longText)
  assert.equal(view.task.questions.length, 12)
  assert.equal(view.task.questions[11]?.text, longText)
  assert.equal(view.task.checkpoints[0]?.remaining.length, 30)
  assert.deepEqual(view.task.checkpoints[0]?.remaining[29], { text: longText, state: "ready" })
})

test("summarizes latest decision and answer corrections before older records, preserving original order for ties", () => {
  const origin = { at: "2026-10-01T00:00:00.000Z", sessionID: "session" }
  const task: Task = {
    id: "task", title: "Correct the deployment decision", sessions: ["session"],
    createdAt: origin.at, updatedAt: "2026-10-02T00:00:00.000Z", checkpoints: [],
    decisions: Array.from({ length: 7 }, (_, index) => ({
      ...origin, id: `decision-${index}`, status: "accepted", text: `Decision ${index}`, reason: "Initial choice",
    })),
    questions: Array.from({ length: 5 }, (_, index) => ({
      ...origin, id: `question-${index}`, blocking: false, text: `Question ${index}`,
      answers: [{ ...origin, text: `Answer ${index}` }],
    })),
  }
  task.decisions.push({ ...origin, at: task.updatedAt, id: "decision-0", status: "rejected",
    text: "Cancel the deployment", reason: "The user withdrew approval" })
  const question = task.questions[0]
  assert(question)
  question.answers.push({ ...origin, at: task.updatedAt, text: "Do not deploy" })

  const context = taskContext(task)
  assert.match(context, /Recent decisions:\n- rejected: Cancel the deployment/)
  assert.doesNotMatch(context, /accepted: Decision 0|Decision 6/)
  assert.match(context, /accepted: Decision 1[\s\S]*accepted: Decision 2/)
  assert.match(context, /Recent answers:\n- Question 0: Do not deploy/)
  assert.doesNotMatch(context, /Question 0: Answer 0|Question 4:/)
  assert.match(context, /Question 1: Answer 1[\s\S]*Question 2: Answer 2/)
})

test("searches older effective records without reviving superseded text or changing task bindings", async () => {
  const { memory, storage, projectID } = fixture()
  await memory.update("original", { operation: "create", title: "Cache [v1] rollout" })
  const decided = await memory.update("original", {
    operation: "decision", status: "accepted", text: "Superseded transport", reason: "Initial proposal",
  })
  assert(decided.task)
  const taskID = decided.task.id
  const decision = decided.task.decisions[0]
  assert(decision)
  await memory.update("original", {
    operation: "decision", decisionID: decision.id, status: "rejected", text: "Cache [v1] retry",
    reason: "Retain the approved protocol",
  })
  const asked = await memory.update("original", { operation: "question", blocking: true, text: "Which cache?" })
  const question = asked.task?.questions[0]
  assert(question)
  await memory.update("original", { operation: "answer", questionID: question.id, answer: "Superseded transport" })
  await memory.update("original", { operation: "answer", questionID: question.id, answer: "Cache [v1] endpoint" })
  await memory.update("original", {
    operation: "checkpoint", status: "active", summary: "Superseded transport", done: [], remaining: [{ text: "Ship", state: "ready" }], needsInput: [],
  })
  await memory.update("original", {
    operation: "checkpoint", status: "completed", summary: "Cache [v1] shipped", done: ["Persist endpoint"], remaining: [], needsInput: [],
  })
  const found = await memory.update("original", {
    operation: "finding", kind: "verification", status: "open", text: "Superseded transport", reason: "Initial gap",
  })
  const finding = found.findings[0]
  assert(finding)
  await memory.update("original", {
    operation: "finding", findingID: finding.id, status: "resolved", kind: "verification",
    text: "Cache [v1] verified", reason: "Observed a complete response",
  })
  await memory.update("original", { operation: "create", title: "Unrelated newer task" })
  const reader = new Memory({
    get: (key) => storage.get(key),
    set: async () => { assert.fail("Search must not write to storage") },
  }, projectID)

  assert.deepEqual((await reader.search("fresh", { query: "[V1]" })).results, [])
  const result = await reader.search("fresh", { query: "[V1]", scope: "project" })
  assert.equal(result.hasMore, false)
  assert.equal(result.results.length, 5)
  assert.deepEqual(Object.fromEntries(result.results.map((hit) => [hit.type, hit.status])), {
    task: "completed", checkpoint: "completed", decision: "rejected", question: "answered", finding: "resolved",
  })
  for (const hit of result.results) {
    assert.equal(hit.taskID, taskID)
    assert.equal(hit.taskTitle, "Cache [v1] rollout")
    assert.equal(hit.taskStatus, "completed")
  }
  assert.equal(result.results.find((hit) => hit.type === "decision")?.id, decision.id)
  assert.equal(result.results.find((hit) => hit.type === "question")?.id, question.id)
  assert.equal(result.results.find((hit) => hit.type === "checkpoint")?.id, `${taskID}/checkpoints/1`)
  assert.deepEqual((await reader.search("original", { query: "[v1]" })).results.map((hit) => hit.id), [finding.id])
  assert.deepEqual((await reader.search("fresh", { query: "Superseded transport", scope: "project" })).results, [])
  for (const [query, id] of [["Which cache?", question.id], ["approved protocol", decision.id],
    ["Persist endpoint", `${taskID}/checkpoints/1`], ["complete response", finding.id]]) {
    assert.deepEqual((await reader.search("fresh", { query, scope: "project" })).results.map((hit) => hit.id), [id])
  }
  assert.equal((await memory.view("fresh")).task, null)
})

test("bounds literal search output and rejects invalid queries and result limits at the operation boundary", async () => {
  const { memory } = fixture()
  const query = "needle[.]"
  await memory.update("session", { operation: "create", title: `${"İ".repeat(3500)}${query}` })
  for (let index = 0; index < 21; index++) {
    await memory.update("session", { operation: "decision", status: "accepted",
      text: `${"İ".repeat(1000)}${query}`, reason: `Choice ${index}` })
  }
  const defaultLimit = await memory.search("session", { query })
  assert.equal(defaultLimit.results.length, 10)
  assert.equal(defaultLimit.hasMore, true)
  const maximum = await memory.search("session", { query: ` ${query.toUpperCase()} `, limit: 20 })
  assert.equal(maximum.results.length, 20)
  assert.equal(maximum.hasMore, true)
  for (const hit of maximum.results) {
    assert(hit.excerpt.length <= 320)
    assert(hit.taskTitle && hit.taskTitle.length <= 240)
    assert(hit.excerpt.includes(query))
  }
  assert.equal((await memory.search("session", { query, limit: 1 })).results.length, 1)
  assert.deepEqual((await memory.search("session", { query: "needleX" })).results, [])
  for (const input of [{ query: " " }, { query: "q".repeat(201) }, { query, limit: 0 },
    { query, limit: 21 }, { query, limit: 1.5 }, { query, scope: "global" }]) {
    await assert.rejects(memory.search("session", input))
  }
})

test("keeps projects separate and leaves new sessions unlinked", async () => {
  const { memory, storage } = fixture()
  const created = await memory.update("shared-session", { operation: "create", title: "First project" })
  assert(created.task)
  const unlinked = await memory.view("new-session")
  assert.equal(unlinked.task, null)
  assert.deepEqual(unlinked.tasks.map(({ id }) => id), [created.task.id])
  assert.equal((await memory.view("new-session", created.task.id)).task?.id, created.task.id)
  assert.equal((await memory.view("new-session")).task, null)

  const other = new Memory(storage, randomUUID())
  assert.deepEqual(await other.view("shared-session"), { scope: "current", findings: [], task: null, tasks: [] })
  await assert.rejects(other.view("shared-session", created.task.id), /Task not found in this project/)
  await assert.rejects(other.update("shared-session", {
    operation: "link", taskID: created.task.id,
  }), /Task not found in this project/)
  const second = await other.update("shared-session", { operation: "create", title: "Second project" })
  assert(second.task)
  assert.notEqual(second.task.id, created.task.id)
  assert.deepEqual((await memory.view("shared-session")).tasks.map(({ title }) => title), ["First project"])
  assert.deepEqual((await other.view("shared-session")).tasks.map(({ title }) => title), ["Second project"])
  assert.deepEqual((await memory.search("shared-session", { query: "project", scope: "project" })).results.map((hit) => hit.id), [created.task.id])
  assert.deepEqual((await other.search("shared-session", { query: "project", scope: "project" })).results.map((hit) => hit.id), [second.task.id])
})

test("serializes concurrent updates from separate Memory instances without losing tasks or history", async () => {
  const { memory, projectID, storage } = fixture()
  const other = new Memory(storage, projectID)
  const [first, second] = await Promise.all([
    memory.update("first", { operation: "create", title: "Shared task" }),
    other.update("second", { operation: "create", title: "Independent task" }),
  ])
  assert(first.task)
  assert(second.task)
  const taskID = first.task.id
  await other.update("second", { operation: "link", taskID })
  await Promise.all(Array.from({ length: 12 }, (_, index) => {
    const owner = index % 2 === 0 ? memory : other
    return owner.update(index % 2 === 0 ? "first" : "second", {
      operation: "question", blocking: false, text: `Question ${index}`,
    })
  }))
  await Promise.all(Array.from({ length: 4 }, (_, index) => (index % 2 === 0 ? memory : other).update("unlinked", {
    operation: "finding", kind: "risk", status: "open", text: `Risk ${index}`, reason: "Concurrent project finding",
  })))

  const fresh = new Memory(storage, projectID)
  const loaded = await fresh.view("first")
  assert(loaded.task)
  assert.deepEqual(new Set(loaded.tasks.map(({ id }) => id)), new Set([taskID, second.task.id]))
  assert.equal(loaded.task.questions.length, 12)
  assert.deepEqual(new Set(loaded.task.questions.map(({ text }) => text)),
    new Set(Array.from({ length: 12 }, (_, index) => `Question ${index}`)))
  assert.equal(loaded.task.questions.filter(({ sessionID }) => sessionID === "first").length, 6)
  assert.equal(loaded.task.questions.filter(({ sessionID }) => sessionID === "second").length, 6)
  assert.deepEqual(loaded.findings, [])
  assert.deepEqual(new Set((await fresh.view("first", undefined, "project")).findings.map(({ text }) => text)),
    new Set(["Risk 0", "Risk 1", "Risk 2", "Risk 3"]))
  assert.deepEqual((await fresh.view("second")).task, loaded.task)
  assert.equal((await fresh.view("first", second.task.id)).task?.title, "Independent task")
})

for (const obstacle of ["remaining work", "input needed", "unanswered blocking question"] as const) {
  test(`rejects completion with ${obstacle} without changing persisted state`, async () => {
    const { memory, projectID, storage } = fixture()
    await memory.update("session", { operation: "create", title: "Unfinished task" })
    if (obstacle === "unanswered blocking question") {
      await memory.update("session", { operation: "question", blocking: true, text: "Approve deployment?" })
    }
    const before = storage.snapshot()
    await assert.rejects(memory.update("session", {
      operation: "checkpoint", status: "completed", summary: "Premature completion", done: [],
      remaining: obstacle === "remaining work" ? [{ text: "Deploy", state: "ready" }] : [],
      needsInput: obstacle === "input needed" ? ["Deployment approval"] : [],
    }), /A task cannot be completed while work or blocking input remains/)
    assert.deepEqual(storage.snapshot(), before)
    assert.equal((await new Memory(storage, projectID).view("session")).tasks[0]?.status, "active")
    const recovered = await memory.update("session", {
      operation: "checkpoint", status: "active", summary: "Continue work", done: [],
      remaining: [{ text: "Deploy", state: "ready" }], needsInput: [],
    })
    assert.equal(recovered.task?.checkpoints.length, 1)
  })
}

test("rejects missing and foreign references without changing persisted state", async () => {
  const { memory, storage } = fixture()
  const target = await memory.update("target", { operation: "create", title: "Target task" })
  assert(target.task)
  await memory.update("foreign", { operation: "create", title: "Other task" })
  const foreign = await memory.update("foreign", {
    operation: "decision", status: "accepted", text: "Foreign choice", reason: "Applies to the other task",
  })
  assert(foreign.task)
  const decision = foreign.task.decisions[0]
  assert(decision)
  const asked = await memory.update("foreign", { operation: "question", blocking: true, text: "Foreign question?" })
  assert(asked.task)
  const question = asked.task.questions[0]
  assert(question)
  const cases: { sessionID: string; change: Change; error: RegExp }[] = [
    { sessionID: "target", change: { operation: "link", taskID: "missing-task" }, error: /Task not found in this project/ },
    { sessionID: "target", change: { operation: "answer", questionID: "missing-question", answer: "Yes" }, error: /Question not found in the linked task/ },
    { sessionID: "target", change: { operation: "answer", questionID: question.id, answer: "Yes" }, error: /Question not found in the linked task/ },
    {
      sessionID: "target", change: {
        operation: "decision", decisionID: "missing-decision", status: "rejected", text: "Unknown choice", reason: "Not approved",
      }, error: /Decision not found in the linked task/,
    },
    {
      sessionID: "target", change: {
        operation: "decision", decisionID: decision.id, status: "rejected", text: "Foreign choice", reason: "Not approved",
      }, error: /Decision not found in the linked task/,
    },
    {
      sessionID: "unlinked", change: { operation: "question", blocking: false, text: "Where does this belong?" },
      error: /Create or link a task before updating it/,
    },
  ]
  const before = storage.snapshot()
  await assert.rejects(memory.view("target", "missing-task"), /Task not found in this project/)
  for (const { sessionID, change, error } of cases) {
    await assert.rejects(memory.update(sessionID, change), error)
    assert.deepEqual(storage.snapshot(), before)
  }
  assert.deepEqual((await memory.view("target")).task, target.task)
  assert.equal((await memory.view("unlinked")).task, null)
})

test("preserves findings across completion and revisions without leaking them to unrelated sessions", async () => {
  const { memory, projectID, storage } = fixture()
  const first = await memory.update("unlinked", {
    operation: "finding", kind: "verification", status: "open", text: "Compaction not tested",
    reason: "No live compaction check was run; verify preservation of open findings",
  })
  assert.equal(first.task, null)
  const verification = first.findings[0]
  assert(verification)
  assert.equal(verification.taskID, null)
  const created = await memory.update("first", { operation: "create", title: "Ship the findings list" })
  assert(created.task)
  const bugView = await memory.update("first", {
    operation: "finding", kind: "bug", status: "open", text: "Plugin fails to load",
    reason: "Plugin API reports an incompatible export; update the plugin definition",
  })
  const bug = bugView.findings.at(-1)
  assert(bug)
  assert.equal(bug.taskID, created.task.id)
  await memory.update("first", {
    operation: "checkpoint", status: "completed", summary: "Findings list shipped",
    done: ["Implemented the findings list"], remaining: [], needsInput: [],
  })
  await memory.update("first", { operation: "create", title: "Different work" })

  const resumed = new Memory(storage, projectID)
  const unlinked = await resumed.view("another-session")
  assert.equal(unlinked.task, null)
  assert.equal(unlinked.scope, "current")
  assert.deepEqual(unlinked.findings, [])
  const project = await resumed.view("another-session", undefined, "project")
  assert.equal(project.scope, "project")
  assert.deepEqual(latestFindings(project.findings).map(({ text, kind, status }) => ({ text, kind, status })), [
    { text: "Compaction not tested", kind: "verification", status: "open" },
    { text: "Plugin fails to load", kind: "bug", status: "open" },
  ])
  await resumed.update("another-session", {
    operation: "finding", findingID: verification.id, expectedRevision: 1, kind: "verification", status: "resolved",
    text: verification.text, reason: "Live compaction check preserved both findings",
  })
  const afterResolution = storage.snapshot()
  await assert.rejects(memory.update("first", {
    operation: "finding", findingID: verification.id, expectedRevision: 1, kind: "verification", status: "open",
    text: verification.text, reason: "A stale dialog tries to edit the old open finding",
  }), /Finding changed since it was inspected/)
  assert.deepEqual(storage.snapshot(), afterResolution)
  await resumed.update("another-session", {
    operation: "finding", findingID: bug.id, kind: "bug", status: "deferred",
    text: bug.text, reason: "The user explicitly chose to defer the plugin repair",
  })
  const deferred = await resumed.view("another-session", undefined, "project")
  assert.equal(latestFindings(deferred.findings).filter(({ status }) => status === "open").length, 0)
  assert.match(findingsContext(deferred.findings), /Explicitly deferred findings: 1/)
  assert.doesNotMatch(findingsContext(deferred.findings), /Compaction not tested/)
  await resumed.update("another-session", {
    operation: "finding", findingID: bug.id, expectedRevision: 2, kind: "bug", status: "open",
    text: bug.text, reason: "The repair is now in scope; the plugin still reports the same error",
  })
  const freshMemory = new Memory(storage, projectID)
  const fresh = await freshMemory.view("third-session", undefined, "project")
  assert.equal(fresh.task, null)
  assert.equal(fresh.findings.length, 5)
  assert.deepEqual(fresh.findings.filter(({ id }) => id === bug.id).map(({ status, taskID, sessionID }) => ({
    status, taskID, sessionID,
  })), [
    { status: "open", taskID: created.task.id, sessionID: "first" },
    { status: "deferred", taskID: created.task.id, sessionID: "another-session" },
    { status: "open", taskID: created.task.id, sessionID: "another-session" },
  ])
  assert.equal(fresh.findings[0]?.reason, verification.reason)
  assert.match(findingsContext(fresh.findings), /Open findings: 1/)
  assert.match(findingsContext(fresh.findings), /bug: Plugin fails to load/)
  assert.deepEqual((await freshMemory.view("third-session")).findings, [])
  assert.deepEqual((await freshMemory.view("another-session")).findings, [])
  // Revision authorship does not change ownership or move a finding into another task.
  const originalSession = await freshMemory.view("unlinked")
  assert.deepEqual(originalSession.findings.map(({ id }) => id), [verification.id, verification.id])
  assert.equal(latestFindings(originalSession.findings)[0]?.status, "resolved")
  assert.deepEqual((await freshMemory.view("first")).findings.map(({ id }) => id), [bug.id, bug.id, bug.id])
  assert.deepEqual((await freshMemory.view("third-session", created.task.id)).findings.map(({ id }) => id),
    [bug.id, bug.id, bug.id])
  assert.equal((await freshMemory.view("third-session")).task, null)
  await freshMemory.update("linked-session", { operation: "link", taskID: created.task.id })
  const linked = await freshMemory.view("linked-session")
  assert.deepEqual(linked.findings.map(({ id }) => id), [bug.id, bug.id, bug.id])
  assert.equal(linked.task?.checkpoints.at(-1)?.status, "completed")
  assert.match(findingsContext(linked.findings), /Plugin fails to load/)
  assert.doesNotMatch(findingsContext(linked.findings), /Compaction not tested/)
  const otherProject = new Memory(storage, randomUUID())
  assert.deepEqual((await otherProject.view("third-session")).findings, [])
  const before = storage.snapshot()
  await assert.rejects(otherProject.update("third-session", {
    operation: "finding", findingID: bug.id, kind: "bug", status: "resolved", text: bug.text, reason: "Wrong project",
  }), /Finding not found in this project/)
  await assert.rejects(resumed.update("third-session", {
    operation: "finding", kind: "risk", status: "deferred", text: "Not recorded", reason: "No open finding exists",
  }), /New findings must be open/)
  await assert.rejects(async () => resumed.update("third-session", {
    operation: "finding", findingID: bug.id, kind: "bug", status: "resolved", text: bug.text, reason: " ",
  }))
  assert.deepEqual(storage.snapshot(), before)
})

test("drops cancelled follow-up without calling it fixed, losing history, or reviving reminders", async () => {
  const { memory, storage, projectID } = fixture()
  const created = await memory.update("owner", { operation: "create", title: "Continue the active work" })
  assert(created.task)
  const taskID = created.task.id
  const cancelled = { operation: "finding", kind: "risk", text: "Cancelled backup investigation" } as const
  const recorded = await memory.update("owner", { ...cancelled, status: "open", reason: "Inspect the missing backup" })
  const finding = recorded.findings[0]
  assert(finding)
  await memory.update("owner", { ...cancelled, findingID: finding.id, status: "deferred", reason: "User deferred investigation" })
  await memory.update("owner", {
    operation: "finding", kind: "verification", status: "open", text: "Verify the current release", reason: "Release verification remains requested",
  })
  await memory.update("owner", {
    operation: "finding", kind: "risk", status: "open", text: "Separate follow-up", reason: "Not cancelled",
  })
  const separate = (await memory.view("owner")).findings.at(-1)
  assert(separate)
  await memory.update("owner", {
    operation: "finding", findingID: separate.id, kind: separate.kind, text: separate.text,
    status: "deferred", reason: "User deferred this separate follow-up",
  })
  await memory.update("editor", { ...cancelled, findingID: finding.id, expectedRevision: 2,
    status: "dropped", reason: "User explicitly cancelled backup follow-up; not verified or fixed" })

  const fresh = new Memory(storage, projectID)
  const view = await fresh.view("owner")
  const revisions = view.findings.filter(({ id }) => id === finding.id)
  assert.deepEqual(revisions.map(({ status }) => status), ["open", "deferred", "dropped"])
  assert(revisions.every((revision) => revision.taskID === taskID))
  assert.equal(revisions[0]?.reason, "Inspect the missing backup")
  assert.equal(revisions.at(-1)?.sessionID, "editor")
  const context = findingsContext(view.findings)
  assert.match(context, /Open findings: 1/)
  assert.match(context, /Explicitly deferred findings: 1/)
  assert.match(context, /Verify the current release/)
  assert.match(context, /Separate follow-up/)
  assert.doesNotMatch(context, /Cancelled backup investigation|Inspect the missing backup/)
  const search = SearchResult.parse(await fresh.search("owner", { query: cancelled.text }))
  assert.deepEqual(search.results.map(({ id, status }) => ({ id, status })), [{ id: finding.id, status: "dropped" }])
  assert.deepEqual((await fresh.view("editor")).findings, [], "Revision authorship must not change origin scope")

  const before = storage.snapshot()
  await assert.rejects(fresh.update("owner", { ...cancelled, status: "dropped", reason: "No existing finding" }), /New findings must be open/)
  await assert.rejects(async () => fresh.update("owner", { ...cancelled, findingID: finding.id, status: "dropped", reason: " " }))
  assert.deepEqual(storage.snapshot(), before)
  await fresh.update("owner", { ...cancelled, findingID: finding.id, expectedRevision: 3,
    status: "open", reason: "User explicitly requested the backup investigation again" })
  const reopened = await new Memory(storage, projectID).view("owner")
  assert.deepEqual(reopened.findings.filter(({ id }) => id === finding.id).map(({ status }) => status),
    ["open", "deferred", "dropped", "open"])
  assert.match(findingsContext(reopened.findings), /risk: Cancelled backup investigation/)
})

test("loads previous trial records and preserves them when findings are first added", async () => {
  const { memory, projectID, storage } = fixture()
  const created = await memory.update("session", { operation: "create", title: "Existing trial task" })
  const state = [...storage.snapshot().values()][0]
  assert(state)
  const { findings, ...legacy } = state
  let saved: unknown = legacy
  const upgraded = new Memory({
    get: async () => structuredClone(saved),
    set: async (_, value) => { saved = structuredClone(value) },
  }, projectID)
  assert.deepEqual((await upgraded.view("session")).findings, [])
  await upgraded.update("new-session", {
    operation: "finding", kind: "risk", status: "open", text: "Old plugin cannot read the added field",
    reason: "Upgrade server and terminal together; older strict schemas cannot read finding records",
  })
  const loaded = await upgraded.view("session")
  assert.deepEqual(loaded.task, created.task)
  assert.deepEqual(loaded.findings, [])
  assert.equal((await upgraded.view("new-session")).findings.length, 1)
  assert.equal((await upgraded.view("session", undefined, "project")).findings.length, 1)
})

test("bounds project context without hiding finding counts or dropping inspection history", async () => {
  const { memory } = fixture()
  const long = "f".repeat(4000)
  for (let index = 0; index < 14; index++) {
    await memory.update("session", { operation: "finding", kind: "verification", status: "open", text: long, reason: long })
  }
  const view = await memory.view("session")
  const context = findingsContext(view.findings)
  assert(context.length < 12_000)
  assert.match(context, /Open findings: 14/)
  assert.match(context, /4 more omitted; use task_memory_view/)
  assert.equal(view.task, null)
  assert.equal(view.findings.length, 14)
  assert.equal(view.findings[13]?.text, long)
})
