# Dropped findings

## Status

Accepted.

## Context

Users can cancel a finding's follow-up without fixing the issue. Deferred findings
remain visible as unresolved work; changing their descriptions does not remove them.
Calling a cancelled investigation resolved would falsely claim a fix or verification.

## Decision

Add `dropped` to the existing finding status and search-result schemas. Dropping
appends a revision to an existing finding, with the explicit user cancellation in
its reason. New findings must still start open. Preserve original ownership and all
history; explicit reads and searches include dropped records with their actual status.

Only open and deferred findings appear in the sidebar, active panel sections, and
automatic finding context. The terminal status picker requires a cancellation reason
and a separate confirmation with Cancel first. A dropped finding can be explicitly
reopened on user request, but must not be revived just because it was never fixed.

Keep storage version 1 and the existing storage key: this is an added enum value,
not a data rewrite. Deploy matching server, RPC, and terminal builds before storing
the new status. Do not roll back to an older strict reader afterward.

## Consequences

Cancelled follow-up leaves active displays without being called fixed. Deferred
follow-up remains visible. History and explicit search preserve the cancellation
reason and allow later inspection and reopening. No records are deleted or migrated.
Older builds cannot read records containing `dropped`; deployment must be coordinated.
