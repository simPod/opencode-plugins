import { afterAll, beforeAll, describe, test } from "bun:test"
import { strict as assert } from "node:assert"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { requestReferences, type Reference } from "./reference"
import type { Pr } from "./request"

let directory: string
const url = "https://code.example.com/group/team/widget/-/merge_requests/42"
const mr = { iid: 42, web_url: url, title: "Update widget", state: "opened", draft: false, head_pipeline: { status: "success" } }
const pull = { number: 7, url: "https://github.com/acme/widget/pull/7", title: "Update widget", state: "OPEN", isDraft: false, statusCheckRollup: [] }
const openPull = { ...pull, id: "PR_widget_7", baseRefName: "master", headRefName: "feature/widget", isCrossRepository: false }

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "pr-tracker-"))
  for (const cli of ["gh", "glab"]) {
    const file = path.join(directory, cli)
    await writeFile(file, `#!/bin/sh
${cli === "gh" ? `if [ "$1 $2" = "api graphql" ]; then
  for argument in "$@"; do
    if [ "$argument" = "id=PR_widget_7" ]; then
      printf '%s' "$GITHUB_DETAILS"
      exit "$GITHUB_DETAILS_EXIT"
    fi
  done
  for argument in "$@"; do
    case "$argument" in base=*)
      exec "$TEST_BUN" --eval '
        const repository = JSON.parse(process.env.GITHUB_ANCESTORS)[process.argv[1]];
        if (repository === undefined) process.exit(1);
        console.log(JSON.stringify({ data: { repository } }));
      ' "\${argument#base=}" ;;
    esac
  done
  exit 1
fi` : `if [ "$1" = "api" ]; then
  if [ "$2 $3" != "--hostname code.example.com" ]; then exit 1; fi
  case "$4" in
    graphql)
      if [ "$8 \${10}" != "project=group/team/widget iid=42" ]; then exit 1; fi
      case "$6" in
        *'diffStatsSummary { additions deletions fileCount }'*) ;;
        *) exit 1 ;;
      esac
      ;;
    projects/group%2Fteam%2Fwidget/merge_requests/42/approvals)
      printf '%s' "$GITLAB_APPROVALS"
      exit "$GITLAB_APPROVALS_EXIT"
      ;;
    projects/group%2Fteam%2Fwidget/merge_requests/42/discussions*)
      case "$4" in
        *page=2*) printf '%s' "$GITLAB_DISCUSSIONS_PAGE2" ;;
        *) printf '%s' "$GITLAB_DISCUSSIONS" ;;
      esac
      exit "$GITLAB_DISCUSSIONS_EXIT"
      ;;
  esac
  if [ -n "$GITLAB_API_RESPONSES" ]; then
    exec "$TEST_BUN" --eval '
      const body = JSON.parse(process.env.GITLAB_API_RESPONSES)[process.argv[1]];
      if (body === undefined) process.exit(1);
      console.log(JSON.stringify(body));
    ' "$4"
  fi
  exit 1
fi`}
if [ "$1 $2" != "${cli === "gh" ? "pr" : "mr"} view" ]; then exit 1; fi
${cli === "glab" ? `if [ -n "$EXPECTED_REPO" ]; then
  if [ "$3 $4 $5" != "42 --repo $EXPECTED_REPO" ]; then exit 1; fi
fi
if [ -n "$EXPECTED_SELECTOR" ] && [ "$3" != "$EXPECTED_SELECTOR" ]; then exit 1; fi
if [ "$GLAB_NO_PROMPT" != "1" ]; then exit 1; fi` : `for fields in "$@"; do :; done
for field in mergeable additions deletions changedFiles; do
  case ",$fields," in *",$field,"*) ;; *) exit 1 ;; esac
done`}
printf '%s' "$${cli === "gh" ? "GITHUB_RESPONSE" : "GITLAB_RESPONSE"}"
exit "$${cli === "gh" ? "GITHUB_EXIT" : "GITLAB_EXIT"}"
`)
    await chmod(file, 0o755)
  }
})

afterAll(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function fetch(reference?: string | Reference, options: {
  github?: unknown
  githubDetails?: unknown
  githubDetailsExit?: number
  githubAncestors?: Record<string, unknown>
  gitlab?: unknown
  gitlabApiResponses?: Record<string, unknown>
  gitlabApprovals?: { approved: boolean; approved_by: readonly { user: { id: number } }[] }
  gitlabDiscussions?: unknown
  gitlabDiscussionsPage2?: unknown
  githubExit?: number
  gitlabExit?: number
  gitlabApprovalsExit?: number
  gitlabDiscussionsExit?: number
  expectedRepo?: string
  expectedSelector?: string
  missingCli?: boolean
  directory?: string
} = {}): Promise<Pr | null> {
  // Isolate PATH and authentication fixtures from both the user's CLIs and other tests.
  const proc = Bun.spawn([process.execPath, "--eval", `
    import { fetchPr } from ${JSON.stringify(path.join(import.meta.dir, "request.ts"))};
    const reference = JSON.parse(process.env.REFERENCE);
    console.log(JSON.stringify(await fetchPr(process.env.DIRECTORY, reference ?? undefined) ?? null));
  `], {
    env: {
      PATH: options.missingCli ? path.join(directory, "missing") : directory,
      DIRECTORY: options.directory ?? directory,
      REFERENCE: JSON.stringify(reference ?? null),
      GITHUB_RESPONSE: typeof options.github === "string" ? options.github : JSON.stringify(options.github ?? pull),
      GITHUB_DETAILS: JSON.stringify(options.githubDetails ?? []),
      GITHUB_DETAILS_EXIT: String(options.githubDetailsExit ?? 0),
      GITHUB_ANCESTORS: JSON.stringify(options.githubAncestors ?? {}),
      GITLAB_RESPONSE: typeof options.gitlab === "string" ? options.gitlab : JSON.stringify(options.gitlab ?? mr),
      GITLAB_API_RESPONSES: options.gitlabApiResponses ? JSON.stringify(options.gitlabApiResponses) : "",
      TEST_BUN: process.execPath,
      GITHUB_EXIT: String(options.githubExit ?? 1),
      GITLAB_EXIT: String(options.gitlabExit ?? 0),
      GITLAB_APPROVALS: JSON.stringify(options.gitlabApprovals ?? {}),
      GITLAB_APPROVALS_EXIT: String(options.gitlabApprovalsExit ?? 0),
      GITLAB_DISCUSSIONS: typeof options.gitlabDiscussions === "string"
        ? options.gitlabDiscussions : JSON.stringify(options.gitlabDiscussions ?? []),
      GITLAB_DISCUSSIONS_PAGE2: typeof options.gitlabDiscussionsPage2 === "string"
        ? options.gitlabDiscussionsPage2 : JSON.stringify(options.gitlabDiscussionsPage2 ?? []),
      GITLAB_DISCUSSIONS_EXIT: String(options.gitlabDiscussionsExit ?? 0),
      EXPECTED_REPO: options.expectedRepo ?? "",
      EXPECTED_SELECTOR: options.expectedSelector ?? "",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const stdout = await proc.stdout.text()
  const stderr = await proc.stderr.text()
  assert.equal(await proc.exited, 0, stderr)
  return JSON.parse(stdout)
}

const neighbor = (number: number, headRefName: string, baseRefName: string) =>
  ({ number, headRefName, baseRefName, isCrossRepository: false })
const bottom = neighbor(3, "feature/base", "master")
const middle = neighbor(5, "feature/middle", "feature/base")
const top = { ...openPull, headRefName: "feature/top", baseRefName: "feature/middle" }

function neighbors(parents: unknown[], children: unknown[] = []) {
  return {
    defaultBranchRef: { name: "master" },
    parents: { totalCount: parents.length, nodes: parents },
    children: { totalCount: children.length, nodes: children },
  }
}

async function githubRelationships(github: typeof openPull, repository: unknown, githubAncestors = {}) {
  const request = await fetch(pull.url, {
    githubExit: 0, github, githubAncestors,
    githubDetails: [{ data: { node: { reviewThreads: { nodes: [] } }, repository } }],
  })
  return request?.relationships
}

describe("fetchPr", () => {
  test("finds the current branch's merge request when GitHub is unavailable", async () => {
    assert.deepEqual(await fetch(), {
      provider: "gitlab", number: 42, url, title: "Update widget", state: "OPEN", isDraft: false,
      hasConflicts: false, openThreads: 0,
      statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    })
    assert.deepEqual(await fetch(undefined, { githubExit: 0 }), { ...pull, provider: "github", hasConflicts: false })
  })

  test("uses an adopted merge request's host and nested project rather than the current repository", async () => {
    const gitlabApiResponses = {
      graphql: { data: { project: { mergeRequest: { diffStatsSummary: { additions: 128, deletions: 42, fileCount: 7 } } } } },
    }
    const request = await fetch(url, {
      githubExit: 0, expectedRepo: "https://code.example.com/group/team/widget", gitlabApiResponses,
    })
    assert(request !== null)
    assert.equal(request.provider, "gitlab")
    assert.equal(request.url, url)
    assert.equal(request.number, 42)
    assert.deepEqual(request.diffSize, { additions: 128, deletions: 42, files: 7 })
    const overridden = await fetch({ provider: "gitlab", value: "42", repository: "https://code.example.com/group/team/widget" }, {
      githubExit: 0, expectedRepo: "https://code.example.com/group/team/widget", gitlabApiResponses,
    })
    assert.deepEqual(overridden, request)
    const reference = requestReferences("glab mr update --draft 42-fix", "")[0]
    assert(reference !== undefined)
    const branch = await fetch(reference, { expectedSelector: "42-fix", gitlabApiResponses })
    assert.deepEqual(branch, request)
  })

  test("keeps the GitLab request and its CI status when diff statistics are unavailable", async () => {
    const unavailable = await fetch(url, {
      gitlabApiResponses: { graphql: { errors: [{ message: "Field 'diffStatsSummary' doesn't exist" }] } },
    })
    assert(unavailable !== null)
    assert.equal(unavailable.diffSize, undefined)
    assert.deepEqual(unavailable.statusCheckRollup, [{ status: "COMPLETED", conclusion: "SUCCESS" }])
  })

  test("includes changed files and preserves zero line counts on a GitHub pull request", async () => {
    const request = await fetch(pull.url, {
      githubExit: 0, github: { ...pull, additions: 25, deletions: 0, changedFiles: 3 },
    })
    assert(request !== null)
    assert.deepEqual(request.diffSize, { additions: 25, deletions: 0, files: 3 })
  })

  test("retains merge, draft, and pipeline states needed by the sidebar", async () => {
    for (const [status, check] of [
      ["failed", { status: "COMPLETED", conclusion: "FAILURE" }],
      ["canceled", { status: "COMPLETED", conclusion: "CANCELLED" }],
      ["skipped", { status: "COMPLETED", conclusion: "SKIPPED" }],
      ["running", { status: "IN_PROGRESS" }],
      ["manual", { status: "IN_PROGRESS" }],
    ] as const) {
      const request = await fetch(url, { gitlab: { ...mr, head_pipeline: { status } } })
      assert(request !== null)
      assert.deepEqual(request.statusCheckRollup, [check])
    }
    for (const [state, expected] of [["merged", "MERGED"], ["closed", "CLOSED"]]) {
      const request = await fetch(url, { gitlab: { ...mr, state, head_pipeline: null } })
      assert(request !== null)
      assert.equal(request.state, expected)
      assert.deepEqual(request.statusCheckRollup, [])
    }
    const draft = await fetch(url, { gitlab: { ...mr, draft: true } })
    assert(draft !== null)
    assert.equal(draft.isDraft, true)
    const legacyDraft = await fetch(url, { gitlab: { ...mr, work_in_progress: true } })
    assert(legacyDraft !== null)
    assert.equal(legacyDraft.isDraft, true)
    const legacyPipeline = await fetch(url, { gitlab: { ...mr, head_pipeline: null, pipeline: { status: "failed" } } })
    assert(legacyPipeline !== null)
    assert.deepEqual(legacyPipeline.statusCheckRollup, [{ status: "COMPLETED", conclusion: "FAILURE" }])
  })

  test("recognizes confirmed conflicts without confusing CI or approval blockers with conflicts", async () => {
    for (const [fields, expected] of [
      [{ has_conflicts: true }, true],
      [{ has_conflicts: false, detailed_merge_status: "conflict" }, true],
      [{ has_conflicts: false, detailed_merge_status: "not_approved" }, false],
      [{ merge_status: "cannot_be_merged", detailed_merge_status: "ci_still_running" }, false],
      [{ detailed_merge_status: "checking" }, false],
    ] as const) {
      const request = await fetch(url, { gitlab: { ...mr, ...fields } })
      assert(request !== null)
      assert.equal(request.hasConflicts, expected, JSON.stringify(fields))
    }
    for (const mergeable of ["CONFLICTING", "MERGEABLE", "UNKNOWN"]) {
      const request = await fetch(pull.url, { githubExit: 0, github: { ...pull, mergeable } })
      assert(request !== null)
      assert.equal(request.hasConflicts, mergeable === "CONFLICTING", mergeable)
    }
  })

  test("reports GitLab approval only when the requirements are met and a reviewer approved", async () => {
    const vote = { user: { id: 123 } }
    for (const [approved, approvedBy, expected] of [
      [true, [vote], true],
      [false, [vote], false],
      [true, [], false],
    ] as const) {
      const request = await fetch(url, { gitlabApprovals: { approved, approved_by: approvedBy } })
      assert(request !== null)
      assert.equal(request.isApproved, expected)
    }
  })

  test("reports GitHub approval from the review decision, or from the latest reviews when no review is required", async () => {
    for (const [reviewDecision, states, expected] of [
      ["APPROVED", ["APPROVED", "CHANGES_REQUESTED"], true],
      ["REVIEW_REQUIRED", ["APPROVED"], false],
      ["", ["APPROVED", "COMMENTED"], true],
      ["", ["APPROVED", "CHANGES_REQUESTED"], false],
      ["", ["COMMENTED"], false],
    ] as const) {
      const request = await fetch(pull.url, {
        githubExit: 0,
        github: { ...pull, reviewDecision, latestReviews: states.map(state => ({ state, author: { login: "reviewer" } })) },
      })
      assert(request !== null)
      assert.equal(request.isApproved, expected, `${reviewDecision} ${states}`)
      assert(!("latestReviews" in request), "reviewer data stays out of the saved request")
    }
  })

  test("keeps branch position separate from explicit, indirect and closed prerequisites", async () => {
    const root = { ...mr, project_id: 7, target_branch: "feature/base" }
    const base = {
      ...mr, iid: 10, project_id: 7, source_project_id: 7,
      source_branch: "feature/base", target_branch: "master",
    }
    const closed = { iid: 11, project_id: 8, state: "closed" }
    const merged = { iid: 12, project_id: 8, state: "merged" }
    const responses = {
      "projects/7": { default_branch: "master" },
      "projects/7/merge_requests?state=opened&per_page=100&source_branch=feature%2Fbase": [base],
      "projects/7/merge_requests?state=opened&per_page=100&source_branch=master": [],
      "projects/7/merge_requests?state=opened&per_page=100&target_branch=feature%2Fbase": [root],
      "projects/7/merge_requests/42/blocks": [{ blocking_merge_request: closed }],
      "projects/7/merge_requests/10/blocks": [{ blocking_merge_request: closed }],
      "projects/8/merge_requests/11/blocks": [{ blocking_merge_request: merged }],
      "projects/8/merge_requests/12/blocks": [],
    }
    const request = await fetch(url, { gitlab: root, gitlabApiResponses: responses })
    assert.deepEqual(request?.relationships, { branchPosition: 2, remaining: 2 })

    const leader = await fetch(url, {
      gitlab: base,
      gitlabApiResponses: { ...responses, "projects/7/merge_requests/10/blocks": [] },
    })
    assert.deepEqual(leader?.relationships, { branchPosition: 1, remaining: 0 })

    const inaccessible = await fetch(url, {
      gitlab: root,
      gitlabApiResponses: { ...responses, "projects/8/merge_requests/11/blocks": [{ id: 1 }] },
    })
    assert.deepEqual(inaccessible?.relationships, { branchPosition: 2 })
  })

  test("an open GitLab dependency between MRs targeting master does not create a branch stack", async () => {
    const root = { ...mr, project_id: 7, source_project_id: 7, source_branch: "feature/base", target_branch: "master" }
    const dependent = { ...root, iid: 10, source_branch: "feature/followup" }
    const responses = {
      "projects/7/merge_requests?state=opened&per_page=100&source_branch=master": [],
      "projects/7/merge_requests?state=opened&per_page=100&target_branch=feature%2Fbase": [],
      "projects/7/merge_requests?state=opened&per_page=100&target_branch=feature%2Ffollowup": [],
      "projects/7/merge_requests/42/blocks": [],
      "projects/7/merge_requests/42/blockees": [{ blocked_merge_request: dependent }],
      "projects/7/merge_requests/10/blocks": [{ blocking_merge_request: root }],
    }
    const prerequisite = await fetch(url, { gitlab: root, gitlabApiResponses: responses })
    assert.deepEqual(prerequisite?.relationships, { remaining: 0, blocksOpenRequest: true })

    const blocked = await fetch(url, { gitlab: dependent, gitlabApiResponses: responses })
    assert.deepEqual(blocked?.relationships, { remaining: 1 })
  })

  test("drops the relationship badges when the prerequisite has merged and the dependent MR is closed", async () => {
    const request = await fetch(url, {
      gitlab: { ...mr, project_id: 7, target_branch: "master" },
      gitlabApiResponses: {
        "projects/7/merge_requests?state=opened&per_page=100&source_branch=master": [],
        "projects/7/merge_requests/42/blocks": [{ blocking_merge_request: { iid: 10, project_id: 7, state: "merged" } }],
        "projects/7/merge_requests/42/blockees": [
          { blocked_merge_request: { iid: 11, project_id: 7, state: "closed" } },
        ],
      },
    })
    assert(request)
    assert.equal(request.relationships, undefined)
  })

  test("keeps the MR and its CI status visible when GitLab approval data is unavailable", async () => {
    const request = await fetch(url, {
      gitlabApprovals: { approved: true, approved_by: [{ user: { id: 123 } }] },
      gitlabApprovalsExit: 1,
    })
    assert(request !== null)
    assert.equal(request.isApproved, undefined)
    assert.deepEqual(request.statusCheckRollup, [{ status: "COMPLETED", conclusion: "SUCCESS" }])
  })

  test("counts each unresolved GitLab thread once and excludes resolved threads and ordinary comments", async () => {
    const openNote = { system: false, resolvable: true, resolved: false }
    const resolvedNote = { ...openNote, resolved: true }
    const request = await fetch(url, {
      gitlabDiscussions: [
        { resolvable: true, resolved: false, notes: [{ ...openNote, id: 1 }, { ...openNote, id: 2 }] },
        { notes: [resolvedNote, openNote] },
        { notes: [resolvedNote, { system: false, resolvable: false }] },
        { resolvable: true, resolved: true, notes: [openNote] },
        { individual_note: true, notes: [openNote] },
        { individual_note: false, notes: [{ ...openNote, resolvable: false }] },
        { notes: [{ ...openNote, system: true }] },
      ],
    })
    assert(request !== null)
    assert.equal(request.openThreads, 2)
  })

  test("counts GitLab open threads across paginated discussions", async () => {
    const openNote = { system: false, resolvable: true, resolved: false }
    const fullPage = [
      { id: "page-one-thread", notes: [openNote] },
      ...Array.from({ length: 99 }, () => ({ notes: [{ system: true, resolvable: false }] })),
    ]
    const request = await fetch(url, {
      gitlabDiscussions: fullPage,
      gitlabDiscussionsPage2: [{ id: "page-two-thread", notes: [openNote] }],
    })
    assert(request !== null)
    assert.equal(request.openThreads, 2)
  })

  test("keeps the MR visible when GitLab discussion data is unavailable", async () => {
    const request = await fetch(url, { gitlabDiscussionsExit: 1 })
    assert(request !== null)
    assert.equal(request.openThreads, undefined)
    assert.deepEqual(request.statusCheckRollup, [{ status: "COMPLETED", conclusion: "SUCCESS" }])
  })

  test("counts unresolved GitHub review threads across pages instead of conversation comments", async () => {
    const page = (nodes: { isResolved: boolean }[]) => ({ data: { node: { reviewThreads: { nodes } } } })
    const open = await fetch(pull.url, {
      githubExit: 0,
      github: { ...openPull, comments: [{ id: "1" }, { id: "2" }, { id: "3" }] },
      githubDetails: [
        page([{ isResolved: false }, { isResolved: true }]),
        page([{ isResolved: false }]),
      ],
    })
    assert(open !== null)
    assert.equal(open.openThreads, 2)
  })

  test("places GitHub pull requests in a branch stack through the open requests that own their base branches", async () => {
    assert.deepEqual(await githubRelationships(top, neighbors([middle]), { "feature/base": neighbors([bottom]) }),
      { branchPosition: 3, remaining: 2 })
    assert.deepEqual(await githubRelationships({ ...openPull, ...bottom, number: 7 }, neighbors([], [middle])),
      { branchPosition: 1, remaining: 0 })
    assert.equal(await githubRelationships(openPull, neighbors([])), undefined)
  })

  test("stacks a GitHub pull request only on one known open request from its own base branch", async () => {
    const release = neighbor(9, "master", "release/1")
    assert.equal(await githubRelationships(openPull, neighbors([release])), undefined,
      "the default branch is a shared base")
    const fork = { ...neighbor(11, "feature/middle", "master"), isCrossRepository: true }
    assert.equal(await githubRelationships(top, neighbors([fork])), undefined,
      "a fork branch with the same name is not the base branch")
    const backport = neighbor(13, "feature/middle", "release/1")
    const ancestors = { "feature/base": neighbors([bottom]) }
    assert.deepEqual(await githubRelationships(top, neighbors([middle, backport]), ancestors), {},
      "two open requests from the base branch give no position")
    assert.deepEqual(await githubRelationships(top, neighbors([middle])), {},
      "an unreadable prerequisite gives no count")
  })

  test("keeps the GitHub request visible when review thread data is unavailable", async () => {
    const request = await fetch(pull.url, {
      githubExit: 0,
      github: openPull,
      githubDetailsExit: 1,
    })
    assert(request !== null)
    assert.equal(request.openThreads, undefined)
  })

  test("does not show unresolved GitHub review threads after the pull request merges", async () => {
    const request = await fetch(pull.url, {
      githubExit: 0,
      github: { ...openPull, state: "MERGED" },
      githubDetails: [{ data: { node: { reviewThreads: { nodes: [{ isResolved: false }] } } } }],
    })
    assert(request !== null)
    assert.equal(request.openThreads, undefined)
  })

  test("can refresh an explicit MR URL after its original worktree is removed", async () => {
    const missing = path.join(directory, "removed-worktree")
    const request = await fetch(url, { directory: missing, expectedRepo: "https://code.example.com/group/team/widget" })
    assert(request !== null)
    assert.equal(request.url, url)
    assert.equal(await fetch({ provider: "gitlab", value: "42" }, { directory: missing }), null,
      "a numeric MR must not fall back to a different repository")
    assert.equal(await fetch({ provider: "gitlab", repository: "https://code.example.com/group/team/widget" },
      { directory: missing }), null,
      "a repository without a selector must not use another checkout's branch")
  })

  test("does not break the sidebar when a CLI is missing, access is denied, or JSON is invalid", async () => {
    assert.equal(await fetch(url, { missingCli: true }), null)
    assert.equal(await fetch(url, { gitlabExit: 1 }), null)
    assert.equal(await fetch(url, { gitlab: "invalid JSON" }), null)
    assert.equal(await fetch(url, { gitlab: { ...mr, iid: "42" } }), null)
    assert.equal(await fetch(url, { gitlab: { ...mr, web_url: "file:///etc/passwd" } }), null)
    assert.equal(await fetch(undefined, { github: "invalid JSON", gitlabExit: 1 }), null)
  })
})
