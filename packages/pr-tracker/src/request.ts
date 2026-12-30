import type { Reference } from "./reference"
import { existsSync } from "node:fs"
import { GITHUB_NEIGHBORS, githubRelationships, isPullRequest, type PullRequest } from "./github_relationships"
import { gitlabRelationships } from "./gitlab_relationships"
import type { Relationships } from "./relationships"

type Check = { status?: string; conclusion?: string }
type DiffSize = { additions: number; deletions: number; files: number }
export type Pr = {
  provider?: "github" | "gitlab"
  number: number
  url: string
  state: string
  title: string
  isDraft: boolean
  isApproved?: boolean
  hasConflicts?: boolean
  openThreads?: number
  diffSize?: DiffSize
  relationships?: Relationships
  mergedAt?: string
  statusCheckRollup: Check[]
}

function diffSize(additions: unknown, deletions: unknown, files: unknown): DiffSize | undefined {
  const isCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0
  if (isCount(additions) && isCount(deletions) && isCount(files)) return { additions, deletions, files }
}

async function run(cwd: string, ...command: string[]): Promise<unknown> {
  try {
    const proc = Bun.spawn(command, {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, GLAB_NO_PROMPT: "1" },
    })
    const stdout = await proc.stdout.text()
    if ((await proc.exited) !== 0) return undefined
    return JSON.parse(stdout)
  } catch {
    // Missing CLIs, expired authentication, and invalid responses must not break the sidebar.
    return undefined
  }
}

export function mrReference(value: string): Reference | undefined {
  try {
    const url = new URL(value)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined
    const path = url.pathname.match(/^\/(.+)\/-\/merge_requests\/(\d+)\/?$/)
    return path ? { provider: "gitlab", value: path[2], repository: `${url.origin}/${path[1]}` } : undefined
  } catch {
    return undefined
  }
}

export function canonicalRequestUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined

    if (url.hostname === "github.com") {
      if (url.protocol !== "https:" || url.port) return undefined
      const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/)
      const number = match ? Number(match[3]) : NaN
      if (!match || !Number.isSafeInteger(number) || number < 1) return undefined
      return `https://github.com/${match[1]}/${match[2]}/pull/${number}`
    }

    const reference = mrReference(value)
    if (!reference) return undefined
    const iid = Number(reference.value)
    if (!Number.isSafeInteger(iid) || iid < 1) return undefined
    return `${reference.repository}/-/merge_requests/${iid}`
  } catch {
    return undefined
  }
}

// One query per open pull request: every tracked request is polled each minute against GitHub's hourly quota.
const GITHUB_DETAILS = `
  query($id: ID!, $owner: String!, $name: String!, $base: String!, $head: String!, $endCursor: String) {
    node(id: $id) {
      ... on PullRequest {
        reviewThreads(first: 100, after: $endCursor) {
          nodes { isResolved }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
    ${GITHUB_NEIGHBORS}
  }
`

const GITHUB_ANCESTOR = `
  query($owner: String!, $name: String!, $base: String!, $head: String!) {
    ${GITHUB_NEIGHBORS}
  }
`

type GitHubPage = { data?: { node?: { reviewThreads?: { nodes?: unknown } }; repository?: unknown } } | null

function githubOpenThreads(pages: GitHubPage[]): number | undefined {
  let open = 0
  for (const page of pages) {
    const nodes = page?.data?.node?.reviewThreads?.nodes
    if (!Array.isArray(nodes)) return undefined
    for (const thread of nodes as unknown[]) {
      if (typeof thread !== "object" || thread === null ||
        !("isResolved" in thread) || typeof thread.isResolved !== "boolean") return undefined
      if (!thread.isResolved) open++
    }
  }
  return open
}

async function githubDetails(
  cwd: string, url: string, id: unknown, pull: unknown,
): Promise<Pick<Pr, "openThreads" | "relationships">> {
  const repository = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+$/)
  if (!repository || typeof id !== "string" || !isPullRequest(pull)) return {}
  const graphql = (query: string, { baseRefName, headRefName }: PullRequest, ...options: string[]) =>
    run(cwd, "gh", "api", "graphql", "--hostname", "github.com", ...options, "-f", `query=${query}`,
      "-f", `owner=${repository[1]}`, "-f", `name=${repository[2]}`, "-f", `base=${baseRefName}`, "-f", `head=${headRefName}`)

  const pages = await graphql(GITHUB_DETAILS, pull, "--paginate", "--slurp", "-f", `id=${id}`)
  if (!Array.isArray(pages) || pages.length === 0) return {}
  return {
    openThreads: githubOpenThreads(pages),
    relationships: await githubRelationships(pull, pages[0]?.data?.repository, async ancestor =>
      (await graphql(GITHUB_ANCESTOR, ancestor) as GitHubPage | undefined)?.data?.repository),
  }
}

function githubApproved(decision: unknown, latestReviews: unknown): boolean | undefined {
  if (typeof decision !== "string" || !Array.isArray(latestReviews)) return undefined
  if (decision !== "") return decision === "APPROVED"
  // A repository with no review requirement reports no decision, so the reviewers' latest reviews decide.
  const states = latestReviews.map((review: unknown) =>
    typeof review === "object" && review !== null && "state" in review ? review.state : undefined)
  return states.includes("APPROVED") && !states.includes("CHANGES_REQUESTED")
}

async function github(directory: string, reference?: Reference): Promise<Pr | undefined> {
  const cwd = reference?.value?.startsWith("https://") && !existsSync(directory) ? process.cwd() : directory
  const parsed = await run(
    cwd,
    "gh",
    "pr",
    "view",
    ...(reference?.value ? [reference.value] : []),
    "--json",
    "number,url,state,title,isDraft,mergedAt,statusCheckRollup,mergeable,id,baseRefName,headRefName,isCrossRepository," +
      "reviewDecision,latestReviews,additions,deletions,changedFiles",
  )
  if (typeof parsed !== "object" || parsed === null) return undefined
  if (!("number" in parsed) || typeof parsed.number !== "number" || !("url" in parsed) || typeof parsed.url !== "string")
    return undefined
  const { id, baseRefName, headRefName, isCrossRepository, reviewDecision, latestReviews,
    additions, deletions, changedFiles, ...request } =
    parsed as Pr & Record<string, unknown>
  return {
    ...request,
    provider: "github",
    hasConflicts: "mergeable" in parsed && parsed.mergeable === "CONFLICTING",
    ...(request.state === "OPEN" ? {
      diffSize: diffSize(additions, deletions, changedFiles),
      isApproved: githubApproved(reviewDecision, latestReviews),
      ...await githubDetails(cwd, request.url, id, parsed),
    } : {}),
  }
}

const GITLAB_DIFF_SIZE = `
  query($project: ID!, $iid: String!) {
    project(fullPath: $project) {
      mergeRequest(iid: $iid) {
        diffStatsSummary { additions deletions fileCount }
      }
    }
  }
`

type GitLabDiffResponse = {
  data?: {
    project?: {
      mergeRequest?: { diffStatsSummary?: { additions?: unknown; deletions?: unknown; fileCount?: unknown } }
    }
  }
}

async function gitlabDiffSize(directory: string, repository: string, iid: number): Promise<DiffSize | undefined> {
  const { host, pathname } = new URL(repository)
  const response = await run(directory, "glab", "api", "--hostname", host, "graphql",
    "-f", `query=${GITLAB_DIFF_SIZE}`, "-f", `project=${pathname.slice(1)}`, "-f", `iid=${iid}`) as GitLabDiffResponse | undefined
  const summary = response?.data?.project?.mergeRequest?.diffStatsSummary
  return diffSize(summary?.additions, summary?.deletions, summary?.fileCount)
}

async function gitlabApproved(directory: string, repository: string, iid: number): Promise<boolean | undefined> {
  const { host, pathname } = new URL(repository)
  const project = pathname.slice(1).replaceAll("/", "%2F")
  const approvals = await run(directory, "glab", "api", "--hostname", host,
    `projects/${project}/merge_requests/${iid}/approvals`)
  if (typeof approvals !== "object" || approvals === null ||
    !("approved" in approvals) || typeof approvals.approved !== "boolean") return undefined
  // GitLab EE can report approved with no votes when no approval rules apply.
  return approvals.approved &&
    "approved_by" in approvals && Array.isArray(approvals.approved_by) && approvals.approved_by.length > 0
}

const DISCUSSIONS_PER_PAGE = 100
const DISCUSSION_MAX_PAGES = 10

async function gitlabOpenThreads(directory: string, repository: string, iid: number): Promise<number | undefined> {
  const { host, pathname } = new URL(repository)
  const project = pathname.slice(1).replaceAll("/", "%2F")
  let open = 0
  for (let page = 1; page <= DISCUSSION_MAX_PAGES; page++) {
    const discussions = await run(directory, "glab", "api", "--hostname", host,
      `projects/${project}/merge_requests/${iid}/discussions?per_page=${DISCUSSIONS_PER_PAGE}&page=${page}`)
    if (!Array.isArray(discussions)) return undefined
    for (const discussion of discussions as unknown[]) {
      if (
        typeof discussion !== "object" || discussion === null ||
        ("individual_note" in discussion && discussion.individual_note === true) ||
        ("resolvable" in discussion && discussion.resolvable === false) ||
        ("resolved" in discussion && discussion.resolved === true) ||
        !("notes" in discussion) || !Array.isArray(discussion.notes)
      ) continue
      // The Discussions API can report resolution only on the notes.
      const hasUnresolvedNote = discussion.notes.some(
        (note: unknown) =>
          typeof note === "object" && note !== null &&
          "system" in note && note.system === false &&
          "resolvable" in note && note.resolvable === true &&
          "resolved" in note && note.resolved === false,
      )
      if (hasUnresolvedNote) open++
    }
    if (discussions.length < DISCUSSIONS_PER_PAGE) return open
  }
  return undefined
}

async function gitlab(directory: string, reference?: Reference): Promise<Pr | undefined> {
  const cwd =
    reference?.value && reference.repository && /^https?:\/\//.test(reference.repository) && !existsSync(directory)
      ? process.cwd() : directory
  const parsed = await run(
    cwd,
    "glab",
    "mr",
    "view",
    ...(reference?.value ? [reference.value] : []),
    ...(reference?.repository ? ["--repo", reference.repository] : []),
    "--output",
    "json",
  )
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
  if (
    !("iid" in parsed) || typeof parsed.iid !== "number" ||
    !("web_url" in parsed) || typeof parsed.web_url !== "string" ||
    !("title" in parsed) || typeof parsed.title !== "string" ||
    !("state" in parsed) || typeof parsed.state !== "string"
  )
    return undefined
  const repository = mrReference(parsed.web_url)?.repository
  if (!repository) return undefined
  const pipeline = ("head_pipeline" in parsed ? parsed.head_pipeline : undefined)
    ?? ("pipeline" in parsed ? parsed.pipeline : undefined)
  const status = typeof pipeline === "object" && pipeline !== null && "status" in pipeline ? pipeline.status : undefined
  const check: Check | undefined = typeof status !== "string" ? undefined
    : status === "success" ? { status: "COMPLETED", conclusion: "SUCCESS" }
    : status === "failed" ? { status: "COMPLETED", conclusion: "FAILURE" }
    : status === "canceled" ? { status: "COMPLETED", conclusion: "CANCELLED" }
    : status === "skipped" ? { status: "COMPLETED", conclusion: "SKIPPED" }
    : { status: "IN_PROGRESS" }
  const { host } = new URL(repository)
  const [isApproved, openThreads, relationships, size] = parsed.state === "opened" ? await Promise.all([
    gitlabApproved(cwd, repository, parsed.iid),
    gitlabOpenThreads(cwd, repository, parsed.iid),
    gitlabRelationships(endpoint => run(cwd, "glab", "api", "--hostname", host, endpoint), parsed),
    gitlabDiffSize(cwd, repository, parsed.iid),
  ]) : []
  return {
    provider: "gitlab",
    number: parsed.iid,
    url: parsed.web_url,
    title: parsed.title,
    state: parsed.state === "opened" ? "OPEN" : parsed.state.toUpperCase(),
    isDraft: ("draft" in parsed && parsed.draft === true) || ("work_in_progress" in parsed && parsed.work_in_progress === true),
    isApproved,
    openThreads,
    diffSize: size,
    relationships,
    hasConflicts: ("has_conflicts" in parsed && parsed.has_conflicts === true) ||
      ("detailed_merge_status" in parsed && parsed.detailed_merge_status === "conflict"),
    statusCheckRollup: check ? [check] : [],
  }
}

export async function fetchPr(directory: string, reference?: string | Reference): Promise<Pr | undefined> {
  if (typeof reference === "string") {
    const mr = mrReference(reference)
    if (mr) return gitlab(directory, mr)
    return github(directory, { provider: "github", value: reference })
  }
  if (reference?.provider === "gitlab") {
    const mr = reference.value ? mrReference(reference.value) : undefined
    return gitlab(directory, mr ?? reference)
  }
  if (reference) return github(directory, reference)
  return (await github(directory)) ?? (await gitlab(directory))
}
