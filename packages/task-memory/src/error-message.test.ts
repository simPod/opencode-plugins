import { strict as assert } from "node:assert"
import { test } from "node:test"
import { errorMessage } from "./error-message.js"

test("shows the message of a structured RPC error rather than object coercion", () => {
  assert.equal(errorMessage({
    _tag: "RpcError", type: "invalid_state", message: "Session belongs to another project.", data: {},
  }), "Session belongs to another project.")
  assert.equal(errorMessage({}), "Unexpected task-memory error.")
})
