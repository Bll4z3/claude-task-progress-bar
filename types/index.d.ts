export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export type Task = {
  id: string
  subject: string
  /** Present-tense form ("Running tests"), when the tool gave one. */
  activeForm: string
  status: TaskStatus
  /** ms when it went in progress / finished; 0 when not yet. */
  startedAt: number
  endedAt: number
}

/**
 * The whole bar. Pill, percentage, fill and label are all derived from
 * `tasks` and animate from `prev` using the one stamp `changedAt`, so they
 * always move in the same frame.
 */
export type Bar = {
  listId: number
  tasks: Task[]
  /** idle: the faint reserved row; shown: a live list; summary: the dimmed finish line. */
  life: 'idle' | 'shown' | 'summary'
  shownAt: number
  changedAt: number
  prev: { x: number; y: number; pct: number; label: string }
  /** Fill fraction on screen at `changedAt`, so a burst retargets instead of restarting. */
  fillFrom: number
  addedN: number
  addedAt: number
  /** Completion fires once per list: `celebrated` holds the listId it fired for. */
  celebrated: number
  doneAt: number
  failAt: number
  listStartedAt: number
  isRunning: boolean
  action: string
  prevAction: string
  actionAt: number
  isStalled: boolean
  isExpanded: boolean
  /** Bumped by timers after a change so the redraw drops finished animations. */
  settle: number
}

export type Prefs = {
  isOff: boolean
  halfCredit: boolean | null
  compact: boolean | null
  doneAlert: boolean | null
}

declare module 'claude-code' {
  interface PluginState {
    'task-progress-bar': {
      bar: Shaped<Bar>
      prefs: Prefs
    }
  }
}
