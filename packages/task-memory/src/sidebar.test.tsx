import { strict as assert } from "node:assert"
import { test } from "node:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { Task } from "./schema.js"
import { TaskSidebarSummary } from "./sidebar.js"

const task: Task = {
  checkpoints: [{
    at: "2026-11-14T08:01:27.015Z",
    done: ["Saved the postponed follow-up"],
    needsInput: [],
    remaining: ["Wait for supported CNPG access"],
    sessionID: "session",
    status: "active",
    summary: "Managed database follow-up, not started.",
  }],
  createdAt: "2026-11-14T07:50:48.342Z",
  decisions: [],
  id: "task-id",
  questions: [],
  sessions: ["session"],
  title: "Postponed: replace temporary database with managed PostgreSQL",
  updatedAt: "2026-11-14T08:01:27.015Z",
}

test("renders the linked task title, status, and latest checkpoint in the sidebar", async () => {
  const [currentTask, setTask] = createSignal(task)
  const setup = await testRender(() => <TaskSidebarSummary task={currentTask()} />, { width: 100, height: 8 })
  try {
    const frame = await setup.waitForFrame((value) => value.includes(task.title))
    assert.match(frame, /Current task/)
    assert.match(frame, /Task: Postponed: replace temporary database with managed PostgreSQL/)
    assert.match(frame, /Status: active/)
    assert.match(frame, /Latest checkpoint: Managed database follow-up, not started\./)

    setTask({
      ...task,
      checkpoints: [{
        ...task.checkpoints[0]!,
        summary: "Updated database follow-up checkpoint.",
      }],
    })
    await setup.flush()
    const updatedFrame = await setup.waitForFrame((value) => value.includes("Updated database follow-up checkpoint."))
    assert.match(updatedFrame, /Latest checkpoint: Updated database follow-up checkpoint\./)
  } finally {
    setup.renderer.destroy()
  }
})

test("renders an explicit message when no task is linked", async () => {
  const setup = await testRender(() => <TaskSidebarSummary task={null} />, { width: 80, height: 4 })
  try {
    const frame = await setup.waitForFrame((value) => value.includes("No task linked"))
    assert.match(frame, /No task linked to this session\./)
  } finally {
    setup.renderer.destroy()
  }
})
