# Bounded task continuation

## Status

Proposed for an isolated trial. Amends the background model call restriction
in [persistent task memory](0001-persistent-task-memory.md).

## Context

A successful execution can leave work unfinished. Free-text checkpoints mix
steps the agent can take now with steps that require time, access or approval.
Replaying all active tasks could resume paused work and incur model charges.

## Decision

Require `ready`, `waiting`, `blocked` or `paused` on new remaining steps.
Every state except `ready` needs a reason. Keep old strings readable in the
project document, with no automatic action. Manual checkpoints save paused steps.
Use the same labels for search, terminal history and model context.

Start a volatile reminder budget on a user prompt. Only an agent checkpoint
in that prompt can activate it. Require a normal model stop followed by
successful execution, the same linked task and checkpoint revision, the same
root session and directory, and a ready step. Global input requests and
unanswered blocking questions take precedence. Discard the budget on
interruption, failure, permission or form requests, moves and staged reverts.

Queue a fixed synthetic message without embedding task text or claiming user
approval. Limit it to three per user prompt, including when checkpoint wording
changes. No additional model evaluates progress. No background scan,
scheduled retry or persisted reminder state is needed.

## Consequences

This can incur extra model and tool costs. If the agent omits a checkpoint,
marks everything blocked or reaches the cap, it can still stop early.
The agent must honor the latest instructions and independent permission gates.
Plugin reloads discard the budget. Old records need no rewrite, but a project
with structured steps requires matching server and terminal readers. Back up
records before rollout and migrate all writers together.
