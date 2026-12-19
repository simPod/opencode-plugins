# Keep PR Tracker in the personal plugin workspace

## Status

Accepted.

## Context

The installed PR Tracker contains local improvements on the public Kit fork.
Maintaining them there ties the build to a branch of the fork, even though
PR Tracker is maintained alongside other personal OpenCode plugins.

## Decision

Extract the tracked package from
[`5e24b3f`](https://github.com/simPod/opencode-kit-plugins/tree/5e24b3f8672e043f9e0d4736264ebef8d43bdfeb/packages/pr-tracker)
into this workspace as `@simpod/opencode-pr-tracker`. Build and test it here,
without importing the other Kit packages or their Git history. Preserve the
original MIT attribution, OpenCode plugin IDs, RPC ID, and local storage keys.

## Consequences

The package can be built from this repository and loaded from a local path.
Existing tracking links and exclusions still belong to the same OpenCode
plugin. The workspace does not publish an npm package.
