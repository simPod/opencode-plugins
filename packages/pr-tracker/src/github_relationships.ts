import type { Relationships } from "./relationships"

export type PullRequest = {
  number: number
  baseRefName: string
  headRefName: string
  isCrossRepository: boolean
}

const PULL_REQUESTS = "totalCount nodes { number baseRefName headRefName isCrossRepository }"

/** Selects the open pull requests next to the pull request whose branches are `$base` and `$head`. */
export const GITHUB_NEIGHBORS = `
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    parents: pullRequests(states: OPEN, headRefName: $base, first: 100) { ${PULL_REQUESTS} }
    children: pullRequests(states: OPEN, baseRefName: $head, first: 100) { ${PULL_REQUESTS} }
  }
`

export function isPullRequest(value: unknown): value is PullRequest {
  return typeof value === "object" && value !== null &&
    "number" in value && typeof value.number === "number" &&
    "baseRefName" in value && typeof value.baseRefName === "string" &&
    "headRefName" in value && typeof value.headRefName === "string" &&
    "isCrossRepository" in value && typeof value.isCrossRepository === "boolean"
}

function defaultBranch(neighbors: unknown): string | undefined {
  if (typeof neighbors !== "object" || neighbors === null || !("defaultBranchRef" in neighbors)) return
  const branch = neighbors.defaultBranchRef
  if (typeof branch === "object" && branch !== null && "name" in branch && typeof branch.name === "string")
    return branch.name
}

/** The complete list on one side, or undefined when GitHub did not return all of it. */
function pullRequests(neighbors: unknown, side: "parents" | "children"): PullRequest[] | undefined {
  if (typeof neighbors !== "object" || neighbors === null || !(side in neighbors)) return
  const connection = (neighbors as Record<string, unknown>)[side]
  if (typeof connection !== "object" || connection === null ||
    !("nodes" in connection) || !Array.isArray(connection.nodes) || !connection.nodes.every(isPullRequest) ||
    !("totalCount" in connection) || connection.totalCount !== connection.nodes.length) return
  return connection.nodes
}

const MAX_PREREQUISITE_REQUESTS = 32

/**
 * @param neighbors the `GITHUB_NEIGHBORS` repository of `input`
 * @param neighborsOf reads the same selection for an open pull request below `input`
 */
export async function githubRelationships(
  input: PullRequest,
  neighbors: unknown,
  neighborsOf: (ancestor: PullRequest) => Promise<unknown>,
): Promise<Relationships | undefined> {
  // The default branch is a shared base, even when it is also the head of a pull request.
  const sharedBase = defaultBranch(neighbors)
  if (sharedBase === undefined) return
  const parentsOf = async (pull: PullRequest, read: () => unknown) => pull.baseRefName === sharedBase ? []
    // A fork can use the same branch name, but the base branch belongs to the base repository.
    : pullRequests(await read(), "parents")?.filter(parent => !parent.isCrossRepository)

  let parents = await parentsOf(input, () => neighbors)
  if (!parents) return
  const ancestors = new Set<number>()
  while (parents?.length !== 0) {
    const parent: PullRequest | undefined = parents?.length === 1 ? parents[0] : undefined
    // An unknown, ambiguous or cyclic chain has prerequisites, but no position or count.
    if (!parent || parent.number === input.number || ancestors.has(parent.number) ||
      ancestors.size >= MAX_PREREQUISITE_REQUESTS) return {}
    ancestors.add(parent.number)
    parents = await parentsOf(parent, () => neighborsOf(parent))
  }
  if (ancestors.size > 0) return { branchPosition: ancestors.size + 1, remaining: ancestors.size }

  const leadsStack = !input.isCrossRepository && input.headRefName !== sharedBase &&
    pullRequests(neighbors, "children")?.length
  if (leadsStack) return { branchPosition: 1, remaining: 0 }
}
