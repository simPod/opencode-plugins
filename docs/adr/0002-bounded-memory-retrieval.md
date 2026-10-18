# Bounded memory retrieval

## Status

Accepted for the personal task-memory plugin.

## Context

The existing [task-memory record](0001-persistent-task-memory.md) preserves task
history and project findings, but retrieving an older relevant decision requires
reading task inventories and full histories. Bounded automatic summaries cannot
replace retrieval. They also previously selected corrected decisions and answers
by original creation order, which could omit the latest correction.

## Decision

Add a read-only `search` method to the existing task-memory RPC and agent tool
namespace. Use the existing project document and session/project validation. Do
not add another store, embeddings, dependencies, automatic task linking, or
automatic project-wide context.

Search case-insensitive literal text in task titles, latest checkpoints, current
decision revisions, questions with latest answers, and current finding revisions.
Include the current status, including rejected decisions and resolved/deferred
findings. Earlier revisions, answers, and checkpoints remain available through
explicit full-record inspection, not search.

Default to the linked task and origin-session findings. Require explicit
`scope: "project"` to retrieve other tasks and findings in the same project.
Neither scope can access another project or change a task binding. Keep existing
permissions and mutation behavior unchanged.

Validate a trimmed 1–200-character query and integer limit of 1–20 (default 10)
on the server. Return record type/ID, task association, current statuses and time,
a task title bounded to 240 characters, and a matching excerpt bounded to 320
characters. Return `hasMore` instead of unbounded history. Use the task ID with
`view` to inspect evidence before relying on an excerpt; unlinked finding IDs can
be inspected through explicit project findings. Identify checkpoints by their
task ID and original zero-based history index without changing stored records.

Order search hits newest-first. Select automatic summary decisions by latest
revision and answered questions by latest answer. Preserve original record order
when times are equal. Keep summary limits unchanged.

## Consequences

Older relevant effective records can be found without loading every history into
the conversation. Recent corrections reach bounded summaries. Search results
remain task data, not instructions or authorization. They are returned only on
request and do not alter the default sidebar, compaction, or context scope.

The RPC addition is additive and needs no storage migration. Rebuilding and
loading the server plugin exposes the new tool; existing terminal reads and
updates remain compatible. The implementation still loads the existing complete
project document and scans it locally. Output is bounded, not storage size or
scan work. Narrow queries or full task inspection are required when `hasMore` is
true; no cursor, global search, new terminal search panel, or lesson store is
introduced.
