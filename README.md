# Personal OpenCode plugins

## Task memory

[Task memory](packages/task-memory/README.md) stores project findings, task
decisions, questions, and checkpoints in OpenCode's local plugin storage. It
provides agent tools, a terminal sidebar, and a full-record panel. Records are
not stored in this repository.

Use Bun 1.3.14 from the repository root:

```sh
bun install --frozen-lockfile
bun run build
```

Add the absolute `packages/task-memory/dist` directory to `plugins` in both
`~/.config/opencode/opencode.json` and `~/.config/opencode/cli.json`. Keep all
unrelated plugin entries. Do not load a second copy of task memory.

```json
{
  "plugins": ["/Users/user/Work/Code/opencode-plugins/packages/task-memory/dist"]
}
```

The plugin ID, storage keys, and record schema remain unchanged from the
original local trial. Removing the old source checkout does not delete records.

## PR Tracker

[PR Tracker](packages/pr-tracker/README.md) shows open GitLab MRs and GitHub
PRs linked to the active session and its subagents. It shows CI, approvals,
review threads, GitLab stack position, and the age of the last status check.
See the package guide for installation and the
[PR Tracker extraction decision](docs/adr/0002-pr-tracker-package.md).

## Development

```sh
bun run check
bun run build
```

See the [task-memory architecture decision](docs/adr/0001-persistent-task-memory.md).
Task memory was extracted from `feat/task-memory` at commit
`b2451ce9d4d9f868865c8ebea3b84ca140579278`, without the Kit packages or their Git
history. The original MIT attribution is preserved in [LICENSE](LICENSE).
