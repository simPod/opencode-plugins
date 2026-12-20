type GitLabApi = (endpoint: string) => Promise<unknown>

type MergeRequest = {
  project_id: number
  iid: number
  state: string
  source_project_id?: number | null
  source_branch?: string
  target_branch?: string
  detailed_merge_status?: string
}

export type GitLabRelationships = {
  branchPosition?: number
  remaining?: number
  blocksOpenRequest?: true
}

function isMergeRequest(value: unknown): value is MergeRequest {
  return typeof value === "object" && value !== null &&
    "project_id" in value && typeof value.project_id === "number" &&
    Number.isSafeInteger(value.project_id) && value.project_id > 0 &&
    "iid" in value && typeof value.iid === "number" && Number.isSafeInteger(value.iid) && value.iid > 0 &&
    "state" in value && typeof value.state === "string" &&
    (!("source_project_id" in value) || value.source_project_id === null || typeof value.source_project_id === "number") &&
    (!("source_branch" in value) || typeof value.source_branch === "string") &&
    (!("target_branch" in value) || typeof value.target_branch === "string") &&
    (!("detailed_merge_status" in value) || typeof value.detailed_merge_status === "string")
}

function requestKey(mr: MergeRequest) {
  return `${mr.project_id}/merge_requests/${mr.iid}`
}

const MAX_PREREQUISITE_REQUESTS = 32

export async function gitlabRelationships(api: GitLabApi, input: unknown): Promise<GitLabRelationships | undefined> {
  if (!isMergeRequest(input)) return

  const defaultBranches = new Map<number, Promise<unknown>>()
  function projectInfo(project: number) {
    const cached = defaultBranches.get(project)
    if (cached) return cached
    const result = api(`projects/${project}`)
    defaultBranches.set(project, result)
    return result
  }

  async function branchMatches(project: number, field: "source_branch" | "target_branch", branch: string) {
    const endpoint = `projects/${project}/merge_requests?state=opened&per_page=100&${field}=${encodeURIComponent(branch)}`
    const result = await api(endpoint)
    if (!Array.isArray(result) || !result.every(isMergeRequest)) return
    const matches = result.filter(mr =>
      mr[field] === branch && (field === "target_branch" || mr.source_project_id === project),
    )
    if (matches.length === 0 && result.length < 100) return []

    // The default branch is a shared base, even when it is also the source of an MR.
    const info = await projectInfo(project)
    if (typeof info !== "object" || info === null || !("default_branch" in info) ||
      typeof info.default_branch !== "string") return
    if (info.default_branch === branch) return []
    if (result.length < 100) return matches
  }

  const ancestors = new Set<string>()
  const branchPositions = new Map<string, number | undefined>()
  const path = new Set<string>()
  let incomplete = false
  let hasPrerequisites = false

  async function visit(mr: MergeRequest): Promise<void> {
    const key = requestKey(mr)
    if (branchPositions.has(key)) return
    if (path.has(key) || branchPositions.size + path.size >= MAX_PREREQUISITE_REQUESTS) {
      incomplete = true
      return
    }

    path.add(key)
    const [blocks, parents] = await Promise.all([
      api(`projects/${key}/blocks`),
      mr.target_branch ? branchMatches(mr.project_id, "source_branch", mr.target_branch) : [],
    ])
    if (!Array.isArray(blocks) || !parents) incomplete = true
    if (mr.detailed_merge_status === "merge_request_blocked") {
      hasPrerequisites = true
      if (!Array.isArray(blocks) || blocks.length === 0) incomplete = true
    }

    const prerequisites = new Map<string, MergeRequest>()
    const branchParent = parents?.length === 1 ? parents[0] : undefined
    if (parents?.length) {
      hasPrerequisites = true
      if (branchParent) prerequisites.set(requestKey(branchParent), branchParent)
      else incomplete = true
    }
    if (Array.isArray(blocks)) {
      for (const block of blocks as unknown[]) {
        if (typeof block !== "object" || block === null || !("blocking_merge_request" in block) ||
          !isMergeRequest(block.blocking_merge_request)) {
          hasPrerequisites = true
          incomplete = true
          continue
        }
        const prerequisite = block.blocking_merge_request
        if (prerequisite.state === "merged") continue
        hasPrerequisites = true
        const key = requestKey(prerequisite)
        if (!prerequisites.has(key)) prerequisites.set(key, prerequisite)
      }
    }

    for (const [prerequisiteKey, prerequisite] of prerequisites) {
      ancestors.add(prerequisiteKey)
      await visit(prerequisite)
    }
    const parentPosition = branchParent && branchPositions.get(requestKey(branchParent))
    const position = parents?.length === 0 ? 1 : parentPosition === undefined ? undefined : parentPosition + 1
    branchPositions.set(key, position)
    path.delete(key)
  }

  await visit(input)
  const key = requestKey(input)
  const position = branchPositions.get(key)
  const [blockees, branchChildren] = await Promise.all([
    hasPrerequisites ? [] : api(`projects/${key}/blockees`),
    position === 1 && input.source_project_id === input.project_id && input.source_branch
      ? branchMatches(input.project_id, "target_branch", input.source_branch) : [],
  ])
  const blocksOpenRequest = Array.isArray(blockees) && blockees.some((entry: unknown) =>
    typeof entry === "object" && entry !== null && "blocked_merge_request" in entry &&
    isMergeRequest(entry.blocked_merge_request) && entry.blocked_merge_request.state === "opened",
  )
  const branchPosition = position !== 1 || branchChildren?.length ? position : undefined
  if (!hasPrerequisites && !blocksOpenRequest && branchPosition === undefined) return

  const relationships: GitLabRelationships = {}
  if (branchPosition !== undefined) relationships.branchPosition = branchPosition
  if (!incomplete) relationships.remaining = ancestors.size
  if (blocksOpenRequest) relationships.blocksOpenRequest = true
  return relationships
}
