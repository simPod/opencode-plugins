# @simpod/opencode-pr-tracker

## Unreleased

- Move the tracker into the `simPod/opencode-plugins` workspace.

- Show the branch stack position and the open prerequisites of GitHub pull
  requests, and sort them as GitLab merge requests are sorted. The data comes
  from the query that already counts review threads; only a stacked pull
  request needs one more query for each request below it.
- Show the approval mark for GitHub pull requests.
- Add GitHub pull request URLs to `/mr-untrack`, alongside GitLab merge request
  URLs. Persist exclusions to prevent automatic or historical recovery from
  restoring the link; explicitly tracking the request again clears its exclusion.
- Expose the same operation through the `simpod.pr-tracker.untrack` server RPC,
  which validates the session location and waits for the owning TUI plugin to
  persist the removal.
- Accept GitHub pull request URLs in `/mr-track`.
- **Breaking:** Use the `simpod.pr-tracker` prefix for the plugin IDs, command
  IDs, and RPC namespace. To keep saved links and exclusions, stop OpenCode and
  rename `plugin.kit.pr-tracker.*.json` to `plugin.simpod.pr-tracker.*.json` in
  the [TUI state directory](README.md#upgrade-from-kitpr-tracker).

## 0.1.1

### Patch Changes

- 43da614: Keep pull requests scoped to the root session that created them and remove the current-branch prompt footer indicator.

## 0.1.0

### Minor Changes

- 66ec23a: Add the session-aware pull request tracker and update session recap to load its TUI implementation through the current hierarchical slot API.
