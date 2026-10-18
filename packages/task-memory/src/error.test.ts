import { strict as assert } from "node:assert"
import { test } from "node:test"
import { errorMessage } from "./error.js"

test("formats task-memory failures for display", () => {
  const cases: Array<{ error: unknown; message: string }> = [
    { error: new Error("Session information is still loading."), message: "Session information is still loading." },
    { error: { type: "invalid_state", message: "Session belongs to another project.", data: {} },
      message: "Session belongs to another project." },
    { error: "Connection closed", message: "Connection closed" },
    { error: { data: { secret: "Do not show arbitrary payloads" } }, message: "Unknown task-memory error." },
  ]
  for (const { error, message } of cases) assert.equal(errorMessage(error), message)
})
