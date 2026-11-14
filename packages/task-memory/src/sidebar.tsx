import { Show, type Accessor } from "solid-js"
import { currentStatus } from "./memory.js"
import type { Task } from "./schema.js"

export function TaskSidebarSummary(props: { task: Task | null | undefined }) {
  const checkpoint = () => props.task?.checkpoints.at(-1)
  const summary = () => {
    const text = checkpoint()?.summary ?? ""
    return text.length > 157 ? `${text.slice(0, 156).trimEnd()}…` : text
  }

  return (
    <Show when={props.task} fallback={<text>No task linked to this session.</text>}>
      {(task: Accessor<Task>) => <>
        <text><b>Current task</b></text>
        <text wrapMode="word">Task: {task().title}</text>
        <text>Status: {currentStatus(task())}</text>
        <Show when={checkpoint()}>
          <text wrapMode="word">Latest checkpoint: {summary()}</text>
        </Show>
      </>}
    </Show>
  )
}
