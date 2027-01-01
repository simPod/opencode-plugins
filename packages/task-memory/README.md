# Task memory

A private OpenCode V2 plugin for unresolved findings, decisions, questions, and checkpoints.
It can start up to three extra model turns after an agent records actionable work.
It does not extract task state from message text.
The agent updates records with tools; you can also update them from terminal commands.

## Install globally

From the workspace root:

```sh
bun install
bun run --filter '@simpod/opencode-task-memory' build
```

Add its absolute `dist` directory to the `plugins` array
in `~/.config/opencode/opencode.json`. Add the same directory to the `plugins`
array in `~/.config/opencode/cli.json` for the terminal sidebar and panel. Keep existing entries.

For the main checkout, the directory is
`/Users/user/Work/Code/opencode-plugins/packages/task-memory/dist`.
Replace the previous task-memory entry in both files; do not load two copies.

## Use

The right-hand sidebar shows **Unresolved findings**: open and explicitly deferred
bugs, risks, and missing verification, with an **OPEN** or **DEFERRED** status label.
Resolved and dropped findings are hidden. It does not repeat approvals, questions, decisions, or task
progress already visible in chat. By default, it includes findings first recorded
in this session or for the current linked task. All unresolved entries are listed;
long descriptions are shortened. `/task-memory` shows the full text and evidence.
Click **Copy ID** next to a finding to copy its full ID. If you use the keyboard
or the sidebar is hidden on a narrow terminal, use `/task-memory-copy-id` and
select a finding.

Findings are stored by project with their original session and optional task.
They survive task completion. Explicitly linked sessions share task findings;
unlinked sessions see only findings originally recorded in that session.
Revising a finding from another session does not change its origin or visibility.
Each correction appends a revision.
Resolving a finding needs evidence of a fix or verification; deferring one needs
explicit user agreement. Resolved entries leave the sidebar but remain in history.
Deferred entries stay visible as unresolved work. A deferred entry can be reopened.
Use `dropped` only when the user explicitly cancels a finding's follow-up. Record that
request in the reason. Dropped does not mean fixed or verified: it hides the finding
from active displays and automatic reminders but keeps every revision in history and
the current record in explicit searches. Reopen it only on explicit user request.

Use `/task-memory-finding` to add, correct, resolve, defer, drop, or reopen a finding.
Dropping requires a reason and a separate confirmation; Cancel is the default.
Use `/task-memory-project` to inspect **all project findings**, or press `p` in the
panel to switch scope. This explicit view does not change the sidebar or automatic
agent context. The finding picker also offers an explicit all-project option.
Open `/task-memory` to see findings and the current task's full record.
Ask the agent to create a task for substantial work, or use `/task-memory-new`.
Use `/task-memory-link` to connect another session in the same project to that task.
A new session is not linked automatically. Worktrees of the same project can share
task records; unrelated projects cannot.
If OpenCode assigns another project ID to the same checkout, access is allowed
only when that ID's saved worktree inventory includes the plugin's exact canonical
checkout. Records keep their existing project storage key; they are not migrated or merged.

The terminal also provides `/task-memory-decision`, `/task-memory-question`,
`/task-memory-answer`, and `/task-memory-checkpoint`. The panel keeps answered
questions and decision revisions in its history. Press `h` for history, `f` for
fullscreen, or Escape to close the panel. Checkpoint lists use semicolons between items.

The agent has three tools:

- `task_memory_view`: inspect current task/session findings and task data. Pass
  `scope: "project"` for explicit all-project inspection. `taskID` inspects another
  task without linking and includes that task's findings.
- `task_memory_update`: record/revise a finding, create/link a task, record/revise a
  decision, record/answer a question, or append a checkpoint.
- `task_memory_search`: find current effective records with a bounded, read-only
  literal text search. It does not link a task or change automatic context.

### Automatic reminders

When an agent stops after writing an active checkpoint, the plugin checks the
linked task again. At least one step must be `ready`. For example:

```js
await tools.task_memory.update({ change: {
  operation: "checkpoint", status: "active", summary: "Review in progress",
  done: [], needsInput: [],
  remaining: [
    { state: "ready", text: "Compute 23 times 17 and save the result in done." },
    { state: "waiting", text: "Look for the future report", reason: "External report has not been issued." },
  ],
} })
```

Only mark work `ready` when it is already authorized and possible now.
Use `waiting` for external events, `blocked` for missing permission or input,
and `paused` for work the user stopped. These states require a reason and do not request a retry or schedule a
wake-up. A task-wide unanswered blocking question or any `needsInput` entry
suppresses all reminders. A pending external event alone only affects its step.

The plugin queues a fixed English reminder in the same session after a normal
stop. It grants no permissions. The session can use its existing tools and
model budget. Up to three reminders can follow one user prompt, even if the
agent rewrites the checkpoint. A new prompt requires a fresh agent checkpoint;
status queries that only read memory do not restart work. Manual checkpoints
save remaining steps as paused. Historical free text is for inspection only.

After the agent finishes the calculation, the task stays active until the report arrives:

![Task panel with a completed calculation and a report waiting for release](../../docs/screenshots/task-memory-continuation.png)

An interruption, execution or tool failure, permission request, form, move or
staged revert cancels reminders for that prompt. Archived sessions and child
sessions are excluded. Reloading the plugin discards pending reminder state.
The plugin relies on accurate checkpoints; it cannot tell from the final reply
whether the agent forgot work or misclassified a step. See
[the decision](../../docs/adr/0005-bounded-task-continuation.md).

### Search and continuation

Search uses case-insensitive literal text, not query syntax. It searches task
titles, the latest checkpoint's summary and lists, current decision text and
reasons, questions with their latest answers, and current finding text and reasons.
Superseded decision revisions, earlier answers, and earlier checkpoints are not
searched; use `view` for history. Current rejected decisions and resolved,
deferred, or dropped findings remain searchable with their actual status.

By default, search covers the linked task and origin-session findings, with the
same finding visibility as `view`. An unlinked session has no task records in
that scope. Use `scope: "project"` explicitly when the requested investigation or
continuation needs older tasks in the same project. It cannot search another
project, and project searches do not change sidebar or model-context scope.

```js
await tools.task_memory.search({ query: "storage location", scope: "project", limit: 5 })
// Inspect a matching task without linking it:
await tools.task_memory.view({ taskID: "TASK_ID_FROM_RESULT" })
```

Queries must contain 1–200 characters after trimming. `limit` defaults to 10 and
must be an integer from 1 to 20; the server rejects invalid input. Results include
record type and ID, task ID, task title (at most 240 characters), task status,
record status and time, and a matching excerpt (at most 320 characters). They are
ordered newest-first, with stable original order for equal times. `hasMore` means
the query matched more records than the limit: narrow the query or inspect a
matching task. There is no automatic task selection, pagination, or full-history
dump in search output.

Use a result's `taskID` with `view` for the full task. For an unlinked finding
(`taskID: null`), inspect its ID through `view({ scope: "project" })`. Checkpoint
IDs are `<taskID>/checkpoints/<zero-based index>` in that task's checkpoint history.
Treat excerpts as an index, not approval or complete evidence. Link a task only
when it is the relevant task for the requested work.

Automatic task summaries select decisions by latest revision time and answered
questions by latest answer time, not by their original creation order. Equal
times preserve original decision/question order. Storage and full history do not
change.

### Recording updates

The `finding` operation takes `kind` (`bug`, `risk`, `verification`), `status`
(`open`, `resolved`, `deferred`, `dropped`), `text`, and `reason` (evidence and next action,
or the explicit user cancellation for a dropped finding).
New findings must be open. Supply `findingID` to revise an existing finding.
`expectedRevision` is the number of recorded revisions for that finding; provide
it to reject stale writes. Terminal dialogs use this check automatically.
No task link is required. Inspect first and revise matching entries instead of
creating duplicates. Findings do not authorize unrelated repair work.

Each update records its session and time. No update deletes earlier decisions,
answers, or checkpoints. A completion checkpoint is rejected while remaining work,
input requests, or unanswered blocking questions exist. A later blocking question
makes the current task active again; historical checkpoints do not change.

## Limits and privacy

Blocking questions produce persistent reminders in the panel and model context.
They do not block shell commands or grant/revoke permissions. The agent can still
omit an update or enter incorrect information: inspect and correct the record.

Records are local plugin data, not repository files. Only current task/session
findings and linked task context are included automatically in normal model requests
and compaction, as bounded summaries. Explicit reads and searches become ordinary tool
output in the requesting conversation. Update responses contain
IDs and status, not full history; use the view tool or panel for complete inspection.
Read failures leave the safety instructions active and add an unavailable warning.
Failed writes remain errors. Do not enter credentials or secrets.
Previous trial records load with an empty finding list. Upgrade server and terminal
together before storing dropped findings; older strict schemas cannot read the new
status. Reverting to a build without `dropped` after storing it is not supported.
Back up plugin data before upgrading. Existing checkpoint strings remain readable.
New `remaining` entries must be structured objects. Older builds cannot read a
project after the first structured step is stored. To stop reminders, disable
both plugin entries. To downgrade, restore the pre-upgrade backup or convert
the new steps first; restoring a backup discards later updates.
Concurrent location instances use the shared OpenCode server; using multiple private
servers against the same storage is not supported by this trial.

To disable the trial, remove its entries from both configuration files. Existing
records remain in plugin storage.

See [the architecture decision](../../docs/adr/0001-persistent-task-memory.md).
The [retrieval interface decision](../../docs/adr/0002-bounded-memory-retrieval.md)
records the search contract and its limits.
The [dropped finding decision](../../docs/adr/0003-dropped-findings.md) records
cancellation semantics and the coordinated deployment requirement.

## Local checks

```sh
bun run --filter '@simpod/opencode-task-memory' check
uv run scripts/smoke-task-memory.py SESSION_ID OTHER_WORKTREE OTHER_PROJECT
```

The smoke check needs the installed trial and a linked `SESSION_ID`. It makes no
model requests, creates its own temporary session, and keeps the test task as history.
Successful checks mark it completed; failed checks keep it active. It checks sidebar
placement, lists longer than six findings, open/deferred labels, deferred-only lists,
resolution, cancelled/confirmed drop, dropped history/search, explicit reopening,
live updates, narrow-terminal fallback, session isolation, explicit project inspection,
task-link sharing, panel rendering, and finding dialog submissions.
It does not check every task-editing dialog submission, live model-context
injection, or actual compaction.
