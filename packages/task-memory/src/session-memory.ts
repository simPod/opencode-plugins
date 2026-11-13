import type { z } from "zod"
import { Memory, MemoryError, type Storage } from "./memory.js"
import type { Change, FindingScope, Search } from "./schema.js"

interface Context {
  project: { id: string; canonical: string }
  storage: Storage
  getSession(sessionID: string): Promise<{ projectID: string }>
  listWorktrees(projectID: string): Promise<readonly { directory: string }[]>
}

export class SessionMemory {
  private readonly memory: Memory

  constructor(private readonly context: Context) {
    this.memory = new Memory(context.storage, context.project.id)
  }

  private async checkSession(sessionID: string) {
    const session = await this.context.getSession(sessionID)
    if (session.projectID === this.context.project.id) return
    const worktrees = await this.context.listWorktrees(session.projectID)
    if (!worktrees.some(({ directory }) => directory === this.context.project.canonical)) {
      throw new MemoryError("Session belongs to another project.")
    }
  }

  async view(sessionID: string, taskID?: string, scope?: FindingScope) {
    await this.checkSession(sessionID)
    return this.memory.view(sessionID, taskID, scope)
  }

  async search(sessionID: string, input: z.infer<typeof Search>) {
    await this.checkSession(sessionID)
    return this.memory.search(sessionID, input)
  }

  async update(sessionID: string, change: Change) {
    await this.checkSession(sessionID)
    return this.memory.update(sessionID, change)
  }
}
