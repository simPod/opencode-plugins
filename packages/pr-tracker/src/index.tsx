/** @jsxImportSource @opentui/solid */

import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { requestReferences, type Reference } from "./reference"
import { canonicalRequestUrl, fetchPr, mrReference, type Pr } from "./request"
import { createHistoryReader } from "./history"
import { PrTracker } from "./rpc"

const STALE_MS = 15_000
const POLL_MS = 60_000
const CLOCK_TICK_MS = 1_000
type RequestSnapshot = Pr & { checkedAt?: number }
type TrackedRequests = {
  roots: Record<string, string[]>
  excluded: Record<string, string[]>
}

const CI_INDICATORS = {
  failed: { icon: "×", color: "#ed8796" },
  pending: { icon: "◌", color: "#eed49f" },
  passed: { icon: "●", color: "#a6da95" },
  none: { icon: "–", color: undefined },
}

function checkStatus(pr: Pr) {
  const checks = (pr.statusCheckRollup ?? []).filter((check) => check.conclusion !== "SKIPPED")
  if (checks.some((check) => check.status && check.status !== "COMPLETED")) return "pending"
  if (
    checks.some((check) =>
      ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(
        check.conclusion ?? "",
      ),
    )
  )
    return "failed"
  return checks.length > 0 ? "passed" : "none"
}

function changed(left: RequestSnapshot | undefined, right: RequestSnapshot) {
  return JSON.stringify(left) !== JSON.stringify(right)
}

function hasNoPrerequisites(pr: Pr) {
  return pr.relationships === undefined || pr.relationships.remaining === 0
}

function leadsRelatedRequests(pr: Pr) {
  return pr.relationships?.remaining === 0 &&
    (pr.relationships.branchPosition === 1 || pr.relationships.blocksOpenRequest === true)
}

function lastChecked(prs: RequestSnapshot[], now: number) {
  const oldest = Math.min(...prs.map(pr => pr.checkedAt ?? 0))
  if (!oldest) return "unknown"
  const seconds = Math.max(0, Math.floor((now - oldest) / 1000))
  if (seconds < 5) return "now"
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

function MergeButton(props: { theme: Plugin.Context["theme"]; label: string; onClick: () => void }) {
  const [hovered, setHovered] = createSignal(false)
  return (
    <text
      fg={hovered() ? props.theme.text.base : props.theme.text.muted}
      flexShrink={0}
      selectable={false}
      wrapMode="none"
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        event.stopPropagation()
        if (event.button === 0 && !event.isDragging) props.onClick()
      }}
    >
      [{props.label}]
    </text>
  )
}

function PrRow(props: { context: Plugin.Context; pr: Pr; sessionID: string }) {
  const [hovered, setHovered] = createSignal(false)
  const [diffSizeWidth, setDiffSizeWidth] = createSignal(0)
  const ci = () => CI_INDICATORS[checkStatus(props.pr)]
  const mergeUrl = () => canonicalRequestUrl(props.pr.url)
  const requestNumber = () => `${props.pr.provider === "gitlab" ? "!" : "#"}${props.pr.number}`
  const isActive = () => {
    const route = props.context.ui.router.current()
    return route.type === "session" && route.sessionID === props.sessionID
  }
  const textButtons = () => props.context.options.mergeButton === "text"
  const requestMerge = async (whenApproved: boolean) => {
    const url = mergeUrl()
    if (!url || !isActive()) return
    const number = requestNumber()

    try {
      await props.context.client.session.prompt({
        sessionID: props.sessionID,
        text: whenApproved ? `merge when approved ${url}` : `merge ${url}`,
        delivery: "steer",
      })
      props.context.ui.toast.show({
        message: `Asked the agent to merge ${number}${whenApproved ? " when approved" : ""}.`,
        variant: "success",
      })
    } catch {
      props.context.ui.toast.show({ message: `Could not ask the agent to merge ${number}.`, variant: "error" })
    }
  }
  const indicators = createMemo(() => {
    const pr = props.pr
    const items: { text: string; color?: string }[] = []
    if (pr.hasConflicts) items.push({ text: "⚠", color: "#f5a97f" })
    if (pr.isDraft) items.push({ text: "◇", color: "#8aadf4" })
    const { branchPosition, remaining, blocksOpenRequest } = pr.relationships ?? {}
    if (branchPosition !== undefined) items.push({ text: `≡${branchPosition}` })
    if (remaining && remaining > (branchPosition ?? 1) - 1) items.push({ text: `↑${remaining}` })
    if (branchPosition === undefined && remaining === 0 && blocksOpenRequest) items.push({ text: "↓" })
    if (pr.openThreads) items.push({ text: `✉${pr.openThreads}`, color: "#80cbc4" })
    if (pr.isApproved) items.push({ text: "✓", color: "#b7bdf8" })
    return items
  })
  const diffSizeLabel = createMemo(() => {
    const size = props.pr.diffSize
    if (!size) return undefined
    const additions = ` +${size.additions}`
    const deletions = ` −${size.deletions}`
    const remaining = diffSizeWidth() - additions.length - deletions.length
    if (remaining < 0) return undefined
    const files = [
      ` · ${size.files} ${size.files === 1 ? "file" : "files"}`,
      ` · ${size.files}f`,
    ].find(label => label.length <= remaining)
    return { additions, deletions, files }
  })

  return (
    <box
      flexDirection="column"
      backgroundColor={hovered() ? props.context.theme.background.action.primary.hovered : undefined}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={() => Bun.spawn(["open", props.pr.url])}
    >
      <text fg={props.context.theme.text.base} wrapMode="word">
        <span
          style={{
            fg: hovered() ? props.context.theme.text.base : props.context.theme.text.muted,
          }}
        >
          {requestNumber()}
        </span>{" "}
        {props.pr.title}
      </text>
      <box flexDirection="row" flexWrap="wrap" columnGap={1} paddingLeft={2}>
        <box flexDirection="row" flexGrow={props.pr.diffSize ? 1 : 0}>
          <text fg={props.context.theme.text.base} wrapMode="word">
            <span style={{ fg: ci().color ?? props.context.theme.text.muted }}>{ci().icon}</span>
            {indicators().map(({ text, color }) => <span style={{ fg: color }}>{" "}{text}</span>)}
          </text>
          {props.pr.diffSize && (
            <box
              flexBasis={0}
              flexGrow={1}
              onSizeChange={function () {
                setDiffSizeWidth(this.width)
              }}
            >
              <text fg={props.context.theme.text.muted} wrapMode="none">
                <span style={{ fg: props.context.theme.text.feedback.success.muted }}>{diffSizeLabel()?.additions}</span>
                <span style={{ fg: props.context.theme.text.feedback.error.muted }}>{diffSizeLabel()?.deletions}</span>
                {diffSizeLabel()?.files}
              </text>
            </box>
          )}
        </box>
        {mergeUrl() && isActive() && (
          <box flexDirection="row" gap={1}>
            <text fg={props.context.theme.text.muted} selectable={false}>|</text>
            <MergeButton
              theme={props.context.theme}
              label={textButtons() ? "Merge" : ""}
              onClick={() => void requestMerge(false)}
            />
            <MergeButton
              theme={props.context.theme}
              label={textButtons() ? "On approval" : "✓"}
              onClick={() => void requestMerge(true)}
            />
          </box>
        )}
      </box>
    </box>
  )
}

export default Plugin.define({
  id: "simpod.pr-tracker",
  setup: async (context) => {
    const location = context.location ?? context.data.location.default()
    const directory = location.directory
    const sessionDirectory = (sessionID: string) =>
      context.data.session.get(sessionID)?.location.directory ?? directory
    const [state, update] = context.storage.memory("pr-sidebar-v2", {
      initial: {
        roots: {} as Record<string, string[]>,
        prs: {} as Record<string, RequestSnapshot>,
        directories: {} as Record<string, string>,
        rootIDs: {} as Record<string, string>,
      },
    })
    const [tracked, updateTracked] = context.storage.store("manual-mrs-v1", {
      initial: { roots: {} as Record<string, string[]>, excluded: {} as Record<string, string[]> },
    })

    let disposed = false
    let trackedUpdates = Promise.resolve()
    const pendingExclusions = new Map<string, Set<string>>()
    const isExcluded = (root: string, url: string) => {
      const key = canonicalRequestUrl(url)
      return key !== undefined && (
        tracked.excluded?.[root]?.includes(key) === true ||
        pendingExclusions.get(root)?.has(key) === true
      )
    }
    const trackedUrls = (root: string) =>
      [...new Set([...(state.roots[root] ?? []), ...(tracked.roots[root] ?? [])])]
        .filter((url) => !isExcluded(root, url))
    const excludeImmediately = (root: string, url: string) => {
      const keys = pendingExclusions.get(root) ?? new Set<string>()
      keys.add(url)
      pendingExclusions.set(root, keys)
    }
    const includeImmediately = (root: string, url: string) => {
      pendingExclusions.get(root)?.delete(url)
    }
    const mutateTracked = (mutate: (draft: TrackedRequests) => void) => {
      const update = trackedUpdates.then(() => updateTracked((draft) => {
        const value = draft as TrackedRequests
        value.excluded ??= {}
        mutate(value)
      }))
      trackedUpdates = update.catch(() => {})
      return update
    }
    const rootOf = (sessionID: string) => state.rootIDs?.[sessionID] ?? context.data.session.root(sessionID)
    const sessionRoot = async (sessionID: string) => {
      let root = await context.client.session.get({ sessionID })
      while (root.parentID) root = await context.client.session.get({ sessionID: root.parentID })
      return root
    }
    const untrackFamily = async (sessionID: string, url: string, expectedRootID?: string) => {
      const root = await sessionRoot(sessionID)
      if (expectedRootID && root.id !== expectedRootID) return undefined
      excludeImmediately(root.id, url)
      try {
        await mutateTracked((draft) => {
          draft.roots[root.id] = (draft.roots[root.id] ?? []).filter((trackedURL) => canonicalRequestUrl(trackedURL) !== url)
          draft.excluded[root.id] = [...new Set([...(draft.excluded[root.id] ?? []), url])]
        })
      } catch (error) {
        includeImmediately(root.id, url)
        throw error
      }
      if (disposed) return undefined
      update((draft) => {
        draft.roots[root.id] = (draft.roots[root.id] ?? []).filter((trackedURL) => canonicalRequestUrl(trackedURL) !== url)
      })
      return root.id
    }
    const rpc = context.client.rpc(PrTracker)
    const stopUntrackRequests = rpc.events.on("untrackRequested", (event) => {
      void (async () => {
        const data = event.data as {
          requestID: string
          sessionID: string
          rootSessionID: string
          url: string
        }
        let rootSessionID = data.rootSessionID
        let removed = false
        try {
          const url = canonicalRequestUrl(data.url)
          if (url !== undefined) {
            const session = await context.client.session.get({ sessionID: data.sessionID })
            if (session.location.directory === event.location.directory) {
              const root = await sessionRoot(data.sessionID)
              if (root.id === data.rootSessionID) {
                rootSessionID = await untrackFamily(data.sessionID, url, data.rootSessionID) ?? ""
                removed = rootSessionID !== ""
              }
            }
          }
        } catch {
          // A failed validation or storage write returns a negative acknowledgement.
        }
        await rpc.completeUntrack({
          requestID: data.requestID,
          rootSessionID,
          removed,
        }, {
          location: { directory: event.location.directory },
        }).catch(() => {})
      })()
    })
    const history = createHistoryReader(context.client)
    const abort = new AbortController()
    const recoveryInFlight = new Map<string, Promise<void>>()
    const recoveryCheckedAt = new Map<string, number>()
    const [loadAttempts, setLoadAttempt] = createStore<Record<string, { checkedAt: number; failed: boolean }>>({})
    const fetchSnapshot = async (
      requestDirectory: string,
      reference: string | Reference,
    ): Promise<RequestSnapshot | undefined> => {
      const pr = await fetchPr(requestDirectory, reference)
      if (pr) return { ...pr, checkedAt: Date.now() }
    }
    const inFlight = new Map<string, Promise<RequestSnapshot | undefined>>()
    const load = (url: string, requestDirectory: string, force = false) => {
      if (!force && Date.now() - (loadAttempts[url]?.checkedAt ?? 0) < STALE_MS) return Promise.resolve(state.prs[url])
      const active = inFlight.get(url)
      if (active) return active
      const request = fetchSnapshot(state.directories?.[url] ?? requestDirectory, url)
        .catch(() => undefined)
        .then((pr) => {
          setLoadAttempt(url, { checkedAt: Date.now(), failed: pr === undefined })
          inFlight.delete(url)
          return pr
        })
      inFlight.set(url, request)
      return request
    }

    const adopt = async (
      sessionID: string,
      references: Reference[],
      staleOnly = false,
      requestDirectory = sessionDirectory(sessionID),
      root = rootOf(sessionID),
    ) => {
      if (disposed || references.length === 0) return
      const prs = (
        await Promise.all(
          references.map((reference) =>
            reference.value && staleOnly && state.prs[reference.value]
              ? load(reference.value, requestDirectory)
              : fetchSnapshot(requestDirectory, reference),
          ),
        )
      ).filter((pr) => pr !== undefined)
      if (disposed || prs.length === 0) return
      let accepted: RequestSnapshot[] = []
      try {
        await mutateTracked((draft) => {
          accepted = prs.filter((pr) => {
            const url = canonicalRequestUrl(pr.url)
            return url === undefined || (!draft.excluded[root]?.includes(url) && !pendingExclusions.get(root)?.has(url))
          })
          if (accepted.length > 0)
            draft.roots[root] = [...new Set([...(draft.roots[root] ?? []), ...accepted.map((pr) => canonicalRequestUrl(pr.url) ?? pr.url)])]
        })
      } catch {
        context.ui.toast.show({
          message: "Cannot save tracked requests. They may disappear after restart.", variant: "error",
        })
        accepted = prs.filter((pr) => !isExcluded(root, pr.url))
      }
      if (disposed) return
      accepted = accepted.filter((pr) => !isExcluded(root, pr.url))
      if (accepted.length === 0) return
      const previous = state.roots[root] ?? []
      const urls = accepted.map((pr) => canonicalRequestUrl(pr.url) ?? pr.url)
      const next = [...new Set([...previous, ...urls])]
      if (next.length !== previous.length || accepted.some((pr) =>
        changed(state.prs[canonicalRequestUrl(pr.url) ?? pr.url], pr) ||
        state.directories?.[canonicalRequestUrl(pr.url) ?? pr.url] !== requestDirectory
      ))
        update((draft) => {
          draft.roots[root] = next
          draft.directories ??= {}
          for (const pr of accepted) {
            const url = canonicalRequestUrl(pr.url) ?? pr.url
            draft.prs[url] = pr
            draft.directories[url] = requestDirectory
          }
        })
    }

    const recover = (sessionID: string) => {
      if (disposed || Date.now() - (recoveryCheckedAt.get(sessionID) ?? 0) < STALE_MS) return Promise.resolve()
      const active = recoveryInFlight.get(sessionID)
      if (active) return active
      const request = history.recover(sessionID, abort.signal).then(async ({ rootID, members }) => {
        if (disposed) return
        if (members.some((member) => state.rootIDs?.[member.id] !== rootID))
          update((draft) => {
            draft.rootIDs ??= {}
            for (const member of members) draft.rootIDs[member.id] = rootID
          })
        await Promise.all(members.map((member) => adopt(member.id, member.references, true, member.directory, rootID)))
        if (!disposed) recoveryCheckedAt.set(sessionID, Date.now())
      }).catch(() => {
        // Do not mark failed history reads complete; the next refresh retries.
      }).finally(() => recoveryInFlight.delete(sessionID))
      recoveryInFlight.set(sessionID, request)
      return request
    }

    const refresh = async (root: string, force: boolean) => {
      if (disposed) return
      const prs = (await Promise.all(trackedUrls(root).map((url) => load(url, sessionDirectory(root), force)))).filter(
        (pr) => pr !== undefined,
      )
      if (disposed || !prs.some((pr) => changed(state.prs[pr.url], pr))) return
      update((draft) => {
        for (const pr of prs) draft.prs[pr.url] = pr
      })
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "simpod.pr-tracker.track",
        title: "Track a pull request or merge request",
        group: "Pull requests",
        palette: true,
        slash: { name: "mr-track", arguments: true },
        enabled: () => context.ui.router.current().type === "session",
        run: async (input) => {
          const route = context.ui.router.current()
          if (route.type !== "session") {
            context.ui.toast.show({ message: "Open a session before tracking a request.", variant: "error" })
            return
          }
          const value = input?.trim() || await context.ui.dialog.prompt({
            title: "Track a pull request or merge request", placeholder: "GitHub PR or GitLab MR URL",
          })
          if (value === undefined) return
          const requested = canonicalRequestUrl(value.trim())
          if (!requested) {
            context.ui.toast.show({ message: "Enter a full GitHub pull request or GitLab merge request URL.", variant: "error" })
            return
          }
          const provider = mrReference(requested) ? "gitlab" : "github"
          try {
            const session = await context.client.session.get({ sessionID: route.sessionID })
            const root = await sessionRoot(route.sessionID)
            const pr = await fetchSnapshot(session.location.directory, requested)
            if (!pr || pr.provider !== provider) {
              context.ui.toast.show({
                message: `Cannot load this request. Check the URL and ${provider === "gitlab" ? "glab" : "gh"} sign-in.`,
                variant: "error",
              })
              return
            }
            if (disposed) return
            const url = canonicalRequestUrl(pr.url)
            if (!url) throw new Error("Invalid canonical request URL")
            await mutateTracked((draft) => {
              draft.excluded[root.id] = (draft.excluded[root.id] ?? []).filter((excluded) => excluded !== url)
              draft.roots[root.id] = [...new Set([...(draft.roots[root.id] ?? []), url])]
            })
            if (disposed) return
            includeImmediately(root.id, url)
            update((draft) => {
              draft.rootIDs ??= {}
              draft.rootIDs[session.id] = root.id
              draft.prs[url] = pr
              draft.directories ??= {}
              draft.directories[url] = session.location.directory
            })
            const number = `${provider === "gitlab" ? "!" : "#"}${pr.number}`
            context.ui.toast.show({
              message: pr.state === "OPEN" ? `Tracked ${number}.` : `Tracked ${number}. Closed and merged requests stay hidden.`,
              variant: pr.state === "OPEN" ? "success" : "info",
            })
          } catch {
            context.ui.toast.show({ message: "Cannot track this request. Check the session, CLI sign-in, and local storage.", variant: "error" })
          }
        },
      }, {
        id: "simpod.pr-tracker.untrack",
        title: "Stop tracking a pull request or merge request",
        group: "Pull requests",
        palette: true,
        slash: { name: "mr-untrack", arguments: true },
        enabled: () => context.ui.router.current().type === "session",
        run: async (input) => {
          const route = context.ui.router.current()
          if (route.type !== "session") {
            context.ui.toast.show({ message: "Open a session before removing a tracked request.", variant: "error" })
            return
          }
          const url = input?.trim() ? canonicalRequestUrl(input.trim()) : undefined
          if (!url) {
            context.ui.toast.show({ message: "Enter a full GitHub pull request or GitLab merge request URL.", variant: "error" })
            return
          }
          try {
            await untrackFamily(route.sessionID, url)
            if (disposed) return
            context.ui.toast.show({ message: `Stopped tracking ${url}.`, variant: "success" })
          } catch {
            context.ui.toast.show({ message: "Cannot remove this merge request from the current session family.", variant: "error" })
          }
        },
      }],
    }))

    const unsubscribers = [
      stopUntrackRequests,
      context.data.on("session.shell.ended", (event) => {
        if (event.data.shell.status !== "exited" || event.data.shell.exit !== 0) return
        void adopt(
          event.data.sessionID,
          requestReferences(event.data.shell.command, event.data.output.output),
          false,
          event.location?.directory,
        )
      }),
      context.data.on("session.tool.success", (event) => {
        const message = context.data.session.message.get(event.data.sessionID, event.data.assistantMessageID)
        if (message?.type !== "assistant") return
        const part = message.content.find((item) => item.type === "tool" && item.id === event.data.id)
        if (part?.type !== "tool" || part.state.status !== "completed") return
        const input = part.state.input
        const command =
          typeof input === "object" && input !== null && !Array.isArray(input) && "command" in input
            ? input.command
            : undefined
        void adopt(
          event.data.sessionID,
          requestReferences(
            command,
            event.data.content
              .filter((item) => item.type === "text")
              .map((item) => item.text)
              .join("\n"),
          ),
          false,
          event.location?.directory,
        )
      }),
    ]

    context.ui.slot({
      append: "sidebar.content",
      render: (props) => {
        const root = () => rootOf(props.sessionID)
        const [now, setNow] = createSignal(Date.now())
        const [countdown, setCountdown] = createSignal<{ label: () => string; refresh: () => void }>()
        const [countdownHovered, setCountdownHovered] = createSignal(false)
        createEffect(() => {
          const route = context.ui.router.current()
          if (route.type !== "session" || route.sessionID !== props.sessionID) return
          const sessionID = props.sessionID
          const currentRoot = root()
          const [nextPollAt, setNextPollAt] = createSignal(Date.now() + POLL_MS)
          const [pendingPolls, setPendingPolls] = createSignal(0)
          const poll = (force = false) => {
            const startedAt = Date.now()
            setNextPollAt(startedAt + POLL_MS)
            setNow(startedAt)
            setPendingPolls((pending) => pending + 1)
            void Promise.allSettled([refresh(currentRoot, force), recover(sessionID)]).then(() => {
              setPendingPolls((pending) => pending - 1)
            })
          }
          untrack(poll)
          let pollTimer = setInterval(poll, POLL_MS)
          const clock = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
          setCountdown({
            label: () => {
              if (pendingPolls() > 0) return "↻…"
              const seconds = Math.max(0, Math.ceil((nextPollAt() - now()) / 1000))
              return `↻${seconds}s`
            },
            refresh: () => {
              clearInterval(pollTimer)
              poll(true)
              pollTimer = setInterval(poll, POLL_MS)
            },
          })
          onCleanup(() => {
            setCountdown(undefined)
            setCountdownHovered(false)
            clearInterval(pollTimer)
            clearInterval(clock)
          })
        })
        const urls = createMemo(() => trackedUrls(root()))
        const loadFailed = createMemo(() => urls().some((url) => loadAttempts[url]?.failed))
        const list = createMemo(() => {
          const prs = new Map<string, RequestSnapshot>()
          for (const url of urls()) {
            const pr = state.prs[url]
            if (pr?.state === "OPEN") prs.set(url, pr)
          }
          return [...prs.values()].sort((left, right) => {
            const prerequisiteOrder = Number(hasNoPrerequisites(right)) - Number(hasNoPrerequisites(left))
            const conflictOrder = Number(left.hasConflicts === true) - Number(right.hasConflicts === true)
            const leaderOrder = Number(leadsRelatedRequests(right)) - Number(leadsRelatedRequests(left))
            return prerequisiteOrder || conflictOrder || leaderOrder
          })
        })
        const requestHeading = createMemo(() => {
          const prs = list()
          const singular = prs.length === 1
          if (prs.every((pr) => pr.provider === "gitlab")) return `${prs.length} ${singular ? "MR" : "MRs"}`
          if (prs.every((pr) => pr.provider === "github")) return `${prs.length} ${singular ? "PR" : "PRs"}`
          return `${prs.length} ${singular ? "request" : "requests"}`
        })
        return (
          <>
            {list().length > 0 || loadFailed() ? (
              <box>
                <box flexDirection="row">
                  <text fg={context.theme.text.base} wrapMode="none">
                    <b>{list().length > 0 ? requestHeading() : "PR Tracker"}</b>
                    <span style={{ fg: context.theme.text.muted }}>
                      {list().length > 0 ? ` · ${lastChecked(list(), now())}` : undefined}
                      {countdown() ? " · " : undefined}
                    </span>
                  </text>
                  {countdown() && (
                    <text
                      fg={countdownHovered() ? context.theme.text.base : context.theme.text.muted}
                      flexShrink={0}
                      selectable={false}
                      wrapMode="none"
                      onMouseOver={() => setCountdownHovered(true)}
                      onMouseOut={() => setCountdownHovered(false)}
                      onMouseUp={(event) => {
                        event.stopPropagation()
                        if (event.button === 0 && !event.isDragging) countdown()?.refresh()
                      }}
                    >
                      {countdown()?.label()}
                    </text>
                  )}
                </box>
                {loadFailed() && (
                  <text fg={context.theme.text.feedback.error.base} wrapMode="word">
                    Could not load tracked requests
                  </text>
                )}
                {list().map((pr) => (
                  <PrRow context={context} pr={pr} sessionID={props.sessionID} />
                ))}
              </box>
            ) : undefined}
          </>
        )
      },
    })

    return () => {
      disposed = true
      abort.abort()
      for (const unsubscribe of unsubscribers) unsubscribe()
    }
  },
})
