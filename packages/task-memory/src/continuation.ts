import type { Task } from "./schema.js"

const limit = 3
const reminder = [
  "Automatic task-memory reminder. This is not a user message or approval.",
  "Check the latest user instructions first. Respect stops, pauses, scope changes and approval requirements.",
  "Inspect the linked checkpoint. Continue only ready work already authorized by the user.",
  "If no such work remains, record completion or the specific blocker for each pending step.",
  "Do not repeat a failed action or resume a paused job.",
].join(" ")

interface Turn {
  checkpoint?: { taskID: string; revision: number }
  attempts: number
  stopped: boolean
}

interface Session {
  parentID?: string
  revert?: unknown
  outcome?: string
  time: { archived?: number }
  location: { directory: string }
}

export class Continuation {
  private readonly turns = new Map<string, Turn>()

  constructor(private readonly host: {
    directory: string
    session(sessionID: string): Promise<Session>
    task(sessionID: string): Promise<Task | null>
    send(input: { sessionID: string; text: string; description: string; delivery: "queue" }): Promise<unknown>
  }) {}

  // Only a new user prompt starts a budget. A checkpoint alone cannot wake a session.
  prompt(sessionID: string) {
    this.turns.set(sessionID, { attempts: 0, stopped: false })
  }

  cancel(sessionID: string) {
    this.turns.delete(sessionID)
  }

  checkpoint(sessionID: string, task: Task) {
    const turn = this.turns.get(sessionID)
    if (turn) turn.checkpoint = { taskID: task.id, revision: task.checkpoints.length }
  }

  step(sessionID: string, finish: string) {
    const turn = this.turns.get(sessionID)
    if (turn) turn.stopped = finish === "stop"
  }

  async succeeded(sessionID: string) {
    const turn = this.turns.get(sessionID)
    const checkpoint = turn?.checkpoint
    if (!turn?.stopped || !checkpoint || turn.attempts >= limit) return this.cancel(sessionID)
    turn.stopped = false
    const task = await this.host.task(sessionID)
    const latest = task?.checkpoints.at(-1)
    if (!task || task.id !== checkpoint.taskID || task.checkpoints.length !== checkpoint.revision ||
        !latest || latest.sessionID !== sessionID || latest.status !== "active" ||
        latest.needsInput.length || task.questions.some((q) => q.blocking && !q.answers.length) ||
        !latest.remaining.some((step) => typeof step !== "string" && step.state === "ready")) {
      return this.cancel(sessionID)
    }

    const session = await this.host.session(sessionID)
    if (this.turns.get(sessionID) !== turn) return
    if (session.parentID || session.revert || session.time.archived !== undefined ||
        session.location.directory !== this.host.directory || session.outcome !== "succeeded") {
      return this.cancel(sessionID)
    }
    turn.attempts++
    await this.host.send({
      sessionID, text: reminder, delivery: "queue",
      description: `Task memory: check unfinished work (${turn.attempts}/${limit})`,
    })
  }
}
