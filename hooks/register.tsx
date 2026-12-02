import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Bar, Prefs, Task, TaskStatus } from '../types'
import { ADD_MS, barSvg, fillNow, HEIGHT, SETTLE_MS, SWAP_MS } from './bar-svg'
import type { Mode } from './bar-svg'

type Dollar = EngineInterface

const DONE_HOLD_MS = 3000
const ACTION_THROTTLE_MS = 800
const TICK_MS = 15_000
/** Desktop cell advance in CSS px: measured right against the band. */
const CELL_PX = 7.8

const EMPTY: Bar = {
  listId: 0,
  tasks: [],
  life: 'idle',
  shownAt: 0,
  changedAt: 0,
  prev: { x: 0, y: 0, pct: 0, label: '' },
  fillFrom: 0,
  addedN: 0,
  addedAt: 0,
  celebrated: -1,
  doneAt: 0,
  failAt: 0,
  listStartedAt: 0,
  isRunning: false,
  action: '',
  prevAction: '',
  actionAt: 0,
  isStalled: false,
  isExpanded: false,
  settle: 0,
}

const bar = atom({ plugin: 'task-progress-bar', key: 'bar' } as const, EMPTY, { shape: 'bar-2' })
const prefs = atom({ plugin: 'task-progress-bar', key: 'prefs' } as const, {
  isOff: false,
  halfCredit: null,
  compact: null,
  doneAlert: null,
} as Prefs)

// Module variables: a reload starts these over, which is harmless.
let isNewPrompt = false
let promptTitle = ''
let opts = { half: false, stallMs: 180_000, alert: true, compact: false }
let lastActivity = 0
let lastActionCommit = 0
let pendingAction: string | null = null
let actionTimer: { cancel?: () => void } | null = null
let demoTimers: { cancel?: () => void }[] = []
let lastDrawKey = ''
let lastSource = ''
let tick = 0
let trace: string[] | null = null

// ───────────────────────── derived values ─────────────────────────

type Stats = { x: number; y: number; pct: number; done: number; failed: number; isAllDone: boolean; current: number }

function stats(tasks: readonly Task[], half: boolean): Stats {
  const y = tasks.length
  const done = tasks.filter(t => t.status === 'completed').length
  const running = tasks.filter(t => t.status === 'in_progress').length
  const failed = tasks.filter(t => t.status === 'failed').length
  const current = tasks.findIndex(t => t.status === 'in_progress')
  const isAllDone = y > 0 && done === y
  const x = isAllDone ? y : current >= 0 ? current + 1 : done
  const pct = y === 0 ? 0 : Math.round(((done + (half ? running * 0.5 : 0)) / y) * 100)
  return { x, y, pct, done, failed, isAllDone, current }
}

function fmtDur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

function labelOf(b: Pick<Bar, 'tasks' | 'life' | 'listStartedAt' | 'doneAt'>): { text: string; isDim: boolean } {
  if (b.life === 'idle' || b.tasks.length === 0) return { text: 'No active tasks', isDim: true }
  if (b.life === 'summary') {
    return { text: `${b.tasks.length} tasks · ${fmtDur(b.doneAt - b.listStartedAt)}`, isDim: false }
  }
  const cur = b.tasks.find(t => t.status === 'in_progress')
  if (cur) return { text: cur.activeForm || cur.subject, isDim: false }
  if (b.tasks.every(t => t.status === 'completed')) return { text: 'All tasks complete', isDim: false }
  const next = b.tasks.find(t => t.status === 'pending')
  if (next) return { text: next.subject, isDim: true }
  return { text: 'Stopped', isDim: true }
}

function modeOf(b: Bar, s: Stats): Mode {
  if (b.life === 'idle' || b.tasks.length === 0) return 'idle'
  if (b.life === 'summary') return 'summary'
  if (s.isAllDone) return 'done'
  if (s.current >= 0 || (b.isRunning && b.tasks.some(t => t.status === 'pending'))) return 'working'
  if (s.failed > 0) return 'failed'
  return 'paused'
}

/** Carry each task's times across a change and stamp the ones that moved. */
function stamp(before: readonly Task[], after: readonly Task[], now: number): Task[] {
  const old = new Map(before.map(t => [t.id, t]))
  return after.map(t => {
    const was = old.get(t.id)
    let startedAt = t.startedAt || was?.startedAt || 0
    let endedAt = t.endedAt || was?.endedAt || 0
    if (t.status === 'in_progress' && !startedAt) startedAt = now
    if ((t.status === 'completed' || t.status === 'failed') && !endedAt) endedAt = now
    if (t.status === 'pending' || t.status === 'in_progress') endedAt = 0
    return { ...t, startedAt, endedAt }
  })
}

function estimateOf(tasks: readonly Task[], now: number): string {
  const spans = tasks
    .filter(t => t.status === 'completed' && t.startedAt && t.endedAt - t.startedAt > 1000)
    .map(t => t.endedAt - t.startedAt)
  if (spans.length === 0) return ''
  const avg = spans.reduce((a, b) => a + b, 0) / spans.length
  const cur = tasks.find(t => t.status === 'in_progress')
  const pending = tasks.filter(t => t.status === 'pending').length
  const left = pending * avg + (cur ? Math.max(0, avg - (now - cur.startedAt)) : 0)
  if (left <= 0) return ''
  return left < 60_000 ? '<1 min left' : `~${Math.round(left / 60_000)} min left`
}

const titleOf = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Tasks'
const asRecord = (e: unknown) => e as Record<string, unknown>
const base = (p: unknown) => (typeof p === 'string' ? p.split(/[\\/]/).pop() || p : 'a file')

/** What Claude is doing, in a few words, from a tool call. '' to ignore. */
function describe(tool: string, input: Record<string, unknown>): string {
  const desc = typeof input.description === 'string' ? input.description : ''
  switch (tool) {
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Editing ${base(input.file_path ?? input.notebook_path)}`
    case 'Write': return `Writing ${base(input.file_path)}`
    case 'Read': return `Reading ${base(input.file_path)}`
    case 'Grep': case 'Glob': return 'Searching files'
    case 'Bash': case 'PowerShell': {
      const cmd = String(input.command ?? '')
      if (/\b(test|jest|vitest|pytest|mocha)\b/i.test(cmd)) return 'Running tests'
      return desc ? desc : 'Running a command'
    }
    case 'WebSearch': return 'Searching the web'
    case 'WebFetch': return 'Reading a web page'
    case 'Agent': case 'Task': return 'Working with an agent'
    case 'Skill': return 'Loading a skill'
  }
  if (/^(TaskCreate|TaskUpdate|TaskList|TaskGet|TodoWrite|ToolSearch)$/.test(tool)) return ''
  if (/__(update_plan|wrap_up|mark_chapter)$/.test(tool)) return ''
  if (tool.includes('Claude_Browser')) return 'Using the browser'
  if (tool.includes('computer-use')) return 'Using the computer'
  if (tool.startsWith('mcp__')) return `Using ${tool.split('__')[1]?.replace(/^plugin_|_/g, ' ').trim() || 'a tool'}`
  return `Using ${tool}`
}

// ───────────────────────── state changes ─────────────────────────

async function prefsOf($: Dollar) {
  const p = await read($, prefs)
  return {
    isOff: p.isOff,
    half: p.halfCredit ?? opts.half,
    compact: p.compact ?? opts.compact,
    alert: p.doneAlert ?? opts.alert,
  }
}

type Change = {
  tasks?: Task[]
  reset?: boolean
  life?: Bar['life']
  isRunning?: boolean
  action?: string
  isStalled?: boolean
}

/**
 * The one way the bar changes. x/y, the percentage, the fill and the label all
 * come from the same new `tasks` and share one `changedAt`, so they move in
 * the same frame. The fill retargets from where it is on screen now.
 */
async function commit($: Dollar, change: (b: Bar) => Change) {
  const now = await $.clock.now()
  const { half, alert } = await prefsOf($)
  let becameDone = false
  let listId = 0
  let summaryText = ''

  await update($, bar, (prev): Bar => {
    const asked = change(prev)
    const from: Bar = asked.reset
      ? { ...EMPTY, listId: prev.listId + 1, isRunning: prev.isRunning, isExpanded: prev.isExpanded,
          life: prev.life === 'idle' ? 'idle' : prev.life, listStartedAt: now, celebrated: prev.celebrated,
          prev: prev.prev, changedAt: prev.changedAt, fillFrom: 0, action: prev.action }
      : prev
    const tasks = asked.tasks ? stamp(asked.reset ? [] : prev.tasks, asked.tasks, now) : from.tasks
    const before = stats(asked.reset ? prev.tasks : from.tasks, half)
    const after = stats(tasks, half)

    let life: Bar['life'] = asked.life ?? from.life
    if (!asked.life) {
      if (tasks.length === 0) life = 'idle'
      else if (!after.isAllDone || asked.reset || from.life === 'idle') life = 'shown'
    }
    const wasShown = prev.life !== 'idle'
    const beforeLabel = labelOf(prev).text
    const draft = { tasks, life, listStartedAt: from.listStartedAt || now, doneAt: from.doneAt }
    const isAllDoneFirst = after.isAllDone && from.celebrated !== from.listId
    if (isAllDoneFirst) draft.doneAt = now
    const afterLabel = labelOf(draft).text

    const isVisual =
      after.x !== before.x || after.y !== before.y || after.pct !== before.pct ||
      afterLabel !== beforeLabel || life !== prev.life
    const onScreenFill = wasShown ? fillNow(prev.fillFrom, before.pct / 100, now - prev.changedAt) : 0

    const isAdded = wasShown && !asked.reset && after.y > before.y
    const addedN = isAdded ? (now - prev.addedAt < ADD_MS ? prev.addedN : 0) + (after.y - before.y) : from.addedN

    const action = asked.action ?? from.action
    const isStalled = asked.isStalled ?? from.isStalled
    const shownSub = (st: boolean, a: string) => (st ? 'Stalled?' : a)
    const subChanged = shownSub(isStalled, action) !== shownSub(from.isStalled, from.action)

    becameDone = isAllDoneFirst
    listId = from.listId
    summaryText = afterLabel

    return {
      ...from,
      tasks,
      life,
      shownAt: life !== 'idle' && prev.life === 'idle' ? now : from.shownAt,
      changedAt: isVisual ? now : from.changedAt,
      prev: isVisual ? { x: before.x, y: before.y, pct: before.pct, label: beforeLabel } : from.prev,
      fillFrom: isVisual ? onScreenFill : from.fillFrom,
      addedN,
      addedAt: isAdded ? now : from.addedAt,
      celebrated: isAllDoneFirst ? from.listId : from.celebrated,
      doneAt: draft.doneAt,
      failAt: after.failed > before.failed ? now : from.failAt,
      listStartedAt: draft.listStartedAt,
      isRunning: asked.isRunning ?? from.isRunning,
      action,
      prevAction: subChanged ? shownSub(from.isStalled, from.action) : from.prevAction,
      actionAt: subChanged ? now : from.actionAt,
      isStalled,
    }
  })

  await writeTrace($)
  // Redraw once the swaps and once every one-shot animation is over, so the
  // image left on screen holds no animation that a remount could replay.
  $.clock.after(SWAP_MS + 80, () => void settle($))
  $.clock.after(SETTLE_MS, () => void settle($))

  if (becameDone) {
    if (alert) void doneAlert($, summaryText)
    $.clock.after(DONE_HOLD_MS, () => {
      void commit($, b =>
        b.listId === listId && b.life === 'shown' && stats(b.tasks, false).isAllDone ? { life: 'summary' } : {},
      )
    })
  }
}

async function settle($: Dollar) {
  await update($, bar, b => ({ ...b, settle: b.settle + 1 }))
}

async function doneAlert($: Dollar, text: string) {
  try {
    const sent = await $.ui.notify(text === 'All tasks complete' ? 'All tasks finished' : text, { title: 'Tasks complete' })
    if (sent.isSent) return
  } catch { /* fall through to the sound */ }
  try {
    await $.audio.play({ asset: 'sounds/done.wav' })
  } catch { /* no audio on this surface */ }
}

async function writeTrace($: Dollar) {
  if (!trace) return
  const b = await read($, bar)
  const s = stats(b.tasks, false)
  trace.push(JSON.stringify({ t: b.changedAt, list: b.listId, life: b.life, pill: `${s.x}/${s.y}`, pct: s.pct, label: labelOf(b).text, sub: b.isStalled ? 'Stalled?' : b.action, tasks: b.tasks.map(t => `${t.status[0]}:${t.subject}`) }))
  trace = trace.slice(-300)
  try { await $.fs.write(`${$.plugin.root}/.debug/trace.jsonl`, trace.join('\n') + '\n') } catch { trace = null }
}

/** Whether this task call starts a fresh list (a new prompt over a finished one). */
function takesReset(b: Bar): boolean {
  if (!isNewPrompt) return false
  return b.tasks.length === 0 || b.life !== 'shown' || b.tasks.every(t => t.status === 'completed' || t.status === 'failed')
}

async function noteActivity($: Dollar, text: string) {
  lastActivity = await $.clock.now()
  const b = await read($, bar)
  if (b.isStalled) await commit($, () => ({ isStalled: false }))
  if (!text || b.life !== 'shown') return
  pendingAction = text
  const wait = ACTION_THROTTLE_MS - (lastActivity - lastActionCommit)
  if (wait <= 0) {
    await flushAction($)
  } else if (!actionTimer) {
    actionTimer = $.clock.after(wait, () => {
      actionTimer = null
      void flushAction($)
    })
  }
}

async function flushAction($: Dollar) {
  const text = pendingAction
  pendingAction = null
  if (text === null) return
  lastActionCommit = await $.clock.now()
  const b = await read($, bar)
  if (b.action !== text) await commit($, () => ({ action: text }))
}

async function onTick($: Dollar) {
  tick += 1
  const now = await $.clock.now()
  const b = await read($, bar)
  const isWorking = b.life === 'shown' && b.isRunning && b.tasks.some(t => t.status === 'in_progress')
  if (isWorking && !b.isStalled && now - lastActivity > opts.stallMs) {
    await commit($, () => ({ isStalled: true }))
  } else if (isWorking && tick % 2 === 0) {
    await settle($) // refresh the estimate every 30s
  }
}

const mk = (id: string, subject: string, status: TaskStatus, activeForm = ''): Task => ({
  id, subject, activeForm, status, startedAt: 0, endedAt: 0,
})

// ───────────────────────── hooks ─────────────────────────

export const register: Register = (on, options) => {
  const o = (options ?? {}) as Record<string, unknown>
  opts = {
    half: Boolean(o.halfCredit),
    stallMs: Math.max(0.5, Number(o.stallMinutes ?? 3) || 3) * 60_000,
    alert: o.doneAlert === undefined ? true : Boolean(o.doneAlert),
    compact: Boolean(o.compact),
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'taskbar',
      description: 'Task progress bar: on, off, compact, half, alert, demo',
      argumentHint: '[on|off|compact on|off|half on|off|alert on|off|demo|demo fail|demo stall]',
    })
    lastActivity = await $.clock.now()
    try {
      trace = (await $.fs.exists(`${$.plugin.root}/.debug/enabled`)) ? [] : null
    } catch { trace = null }
    $.clock.every(TICK_MS, () => void onTick($))
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const text = asRecord(e).text
    if (typeof text === 'string' && !text.trimStart().startsWith('/')) {
      isNewPrompt = true
      promptTitle = titleOf(text)
      lastActivity = await $.clock.now()
      const b = await read($, bar)
      // The finish summary stays until the next prompt, then the bar resets.
      await commit($, () => (b.life === 'summary' ? { reset: true, tasks: [], life: 'idle', isRunning: true, action: '' } : { isRunning: true }))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      isNewPrompt = false
      await commit($, b => ({
        isRunning: false,
        action: '',
        isStalled: false,
        // An interrupted turn cancels the task it was on: it counts as failed.
        tasks: e.isAborted ? b.tasks.map(t => (t.status === 'in_progress' ? { ...t, status: 'failed' as const } : t)) : b.tasks,
      }))
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const tool = e.tool as string
    const input = asRecord(e)

    if (tool === 'TaskCreate') {
      const ran = await next(e)
      const made = asRecord(ran).result as { task?: { id: string; subject: string } } | undefined
      if (ran.deny === undefined && !ran.isError && made?.task) {
        const task = mk(made.task.id, made.task.subject, 'pending', typeof input.activeForm === 'string' ? input.activeForm : '')
        const reset = takesReset(await read($, bar))
        isNewPrompt = false
        lastActivity = await $.clock.now()
        await commit($, b => (reset ? { tasks: [task], reset: true } : { tasks: [...b.tasks, task] }))
      }
      return ran
    }

    if (tool === 'TaskUpdate') {
      const ran = await next(e)
      if (ran.deny === undefined && !ran.isError) {
        const id = String(input.taskId ?? '')
        const status = input.status as TaskStatus | 'deleted' | undefined
        const meta = (input.metadata ?? {}) as Record<string, unknown>
        const isFailed = meta.failed === true || meta.cancelled === true || meta.status === 'failed' || meta.status === 'cancelled'
        lastActivity = await $.clock.now()
        await commit($, b => ({
          tasks: status === 'deleted'
            ? b.tasks.filter(t => t.id !== id)
            : b.tasks.map(t => t.id !== id ? t : {
                ...t,
                subject: typeof input.subject === 'string' ? input.subject : t.subject,
                activeForm: typeof input.activeForm === 'string' ? input.activeForm : t.activeForm,
                status: isFailed ? 'failed' : status ?? t.status,
              }),
        }))
      }
      return ran
    }

    if (tool === 'TodoWrite') {
      const todos = input.todos as { content: string; status: TaskStatus; activeForm?: string }[] | undefined
      if (Array.isArray(todos)) {
        const reset = takesReset(await read($, bar)) && todos.length > 0
        isNewPrompt = false
        lastActivity = await $.clock.now()
        await commit($, () => ({ tasks: todos.map((t, i) => mk(`${i}:${t.content}`, t.content, t.status, t.activeForm ?? '')), reset }))
      }
      return next(e)
    }

    // The desktop app's own task list (Claude uses this in place of TaskCreate there).
    if (tool.endsWith('__update_plan')) {
      const items = input.items as { content: string; status: TaskStatus }[] | undefined
      const done = (input.done as number[] | undefined) ?? []
      const start = input.start as number | undefined
      const isAdvance = input.advance === true
      const scope = input.scope as string | undefined
      const reset = Array.isArray(items) && items.length > 0 &&
        (takesReset(await read($, bar)) || scope === 'first_task' || scope === 'new_task')
      if (Array.isArray(items)) isNewPrompt = false
      lastActivity = await $.clock.now()
      await commit($, b => {
        let tasks = b.tasks
        if (Array.isArray(items)) {
          const seen = new Map<string, number>()
          tasks = items.map(t => {
            const n = (seen.get(t.content) ?? 0) + 1
            seen.set(t.content, n)
            return mk(n > 1 ? `${t.content}#${n}` : t.content, t.content, t.status)
          })
        }
        tasks = tasks.map((t, i) => (done.includes(i + 1) ? { ...t, status: 'completed' as const } : t))
        if (isAdvance) {
          const cur = tasks.findIndex(t => t.status === 'in_progress')
          const nxt = tasks.findIndex((t, i) => i > cur && t.status === 'pending')
          tasks = tasks.map((t, i) =>
            i === cur ? { ...t, status: 'completed' as const } : i === nxt ? { ...t, status: 'in_progress' as const } : t,
          )
        }
        if (typeof start === 'number') {
          tasks = tasks.map((t, i) => (i === start - 1 ? { ...t, status: 'in_progress' as const } : t))
        }
        return { tasks, reset }
      })
      return next(e)
    }

    if (tool.endsWith('__wrap_up')) {
      await commit($, b => ({
        tasks: b.tasks.map(t => (t.status === 'pending' || t.status === 'in_progress' ? { ...t, status: 'completed' as const } : t)),
      }))
      return next(e)
    }

    if (!e.agentId) await noteActivity($, describe(tool, input))
    return next(e)
  })

  // ── /taskbar ──
  on('command.run', { command: 'taskbar' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase().replace(/\s+/g, ' ')
    const p = await read($, prefs)
    const setPref = (patch: Partial<Prefs>) => update($, prefs, cur => ({ ...cur, ...patch }))

    if (arg === 'off' || (arg === '' && !p.isOff)) {
      await setPref({ isOff: true })
      return { text: 'Task progress bar hidden. Type /taskbar to show it again.' }
    }
    if (arg === 'on' || arg === '') {
      await setPref({ isOff: false })
      return { text: 'Task progress bar shown.' }
    }
    const m = /^(half|compact|alert) (on|off)$/.exec(arg)
    if (m) {
      const isOn = m[2] === 'on'
      if (m[1] === 'half') await setPref({ halfCredit: isOn })
      if (m[1] === 'compact') await setPref({ compact: isOn })
      if (m[1] === 'alert') await setPref({ doneAlert: isOn })
      await commit($, b => ({ tasks: b.tasks }))
      const what = { half: 'Half credit for the in-progress task', compact: 'Compact mode', alert: 'Done alert' }[m[1] as 'half' | 'compact' | 'alert']
      return { text: `${what}: ${isOn ? 'on' : 'off'}.` }
    }
    if (arg === 'demo' || arg === 'demo fail' || arg === 'demo stall') {
      for (const t of demoTimers) t.cancel?.()
      demoTimers = []
      const names: [string, string][] = [
        ['Read the codebase', 'Reading the codebase'],
        ['Sketch the layout', 'Sketching the layout'],
        ['Draw the pixel track', 'Drawing the pixel track'],
        ['Wire up the hooks', 'Wiring up the hooks'],
        ['Polish the motion', 'Polishing the motion'],
      ]
      const set = (i: number, status: TaskStatus) => (tasks: Task[]) => tasks.map((t, j) => (j === i ? { ...t, status } : t))
      const third = arg === 'demo fail' ? 'failed' : 'completed'
      const steps: ((b: Bar) => Change)[] = [
        () => ({ reset: true, isRunning: true, action: '', tasks: names.slice(0, 4).map(([s, a], i) => mk(`d${i}`, s, 'pending', a)) }),
        b => ({ tasks: set(0, 'in_progress')(b.tasks), action: 'Searching files' }),
        b => ({ tasks: set(1, 'in_progress')(set(0, 'completed')(b.tasks)), action: 'Reading register.tsx' }),
        b => ({ tasks: [...b.tasks, mk('d4', names[4]![0], 'pending', names[4]![1])], action: 'Editing bar-svg.ts' }),
        b => ({ tasks: set(2, 'in_progress')(set(1, 'completed')(b.tasks)), action: 'Editing bar-svg.ts', isStalled: arg === 'demo stall' }),
        b => ({ tasks: set(3, 'in_progress')(set(2, third)(b.tasks)), action: 'Running tests', isStalled: false }),
        b => ({ tasks: set(4, 'in_progress')(set(3, 'completed')(b.tasks)), action: 'Editing App.xaml' }),
        b => ({ tasks: set(4, 'completed')(b.tasks), isRunning: false, action: '' }),
      ]
      const gap = arg === 'demo stall' ? 2200 : 1400
      steps.forEach((step, i) => demoTimers.push($.clock.after(400 + i * gap, () => void commit($, step))))
      return { text: `Playing the task progress bar demo (about ${Math.round((400 + steps.length * gap) / 1000) + 3} seconds).` }
    }
    return { text: 'Usage: /taskbar [on|off|compact on|off|half on|off|alert on|off|demo|demo fail|demo stall]' }
  })

  // ── Drawing: the band directly above the prompt ──
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const p = await prefsOf($)
    if (p.isOff) return next(e)
    const b = await read($, bar)

    const now = await $.clock.now()
    const s = stats(b.tasks, p.half)
    const mode = modeOf(b, s)
    const lab = labelOf(b)
    const cols = e.props.bodyColumns ?? e.viewport?.columns ?? 100
    const cur = s.current >= 0 ? b.tasks[s.current] : undefined
    const hasFailure = s.failed > 0
    const sub = mode === 'working' || mode === 'paused' ? (b.isStalled ? 'Stalled?' : b.action) : ''

    if (e.surface === 'desktop') {
      const { Box, Text, Svg, Button } = $.ui.resolve(e)
      // Same state, width and settings as the last draw: the very same SVG, so
      // the image is not swapped at all.
      const drawKey = `${cols}|${p.half}|${p.compact}|${JSON.stringify({ ...b, isExpanded: 0 })}`
      const source = drawKey === lastDrawKey ? lastSource : barSvg({
        width: Math.round((cols - 3) * CELL_PX),
        compact: p.compact,
        mode,
        hasFailure,
        isStalled: b.isStalled && mode === 'working',
        label: lab.text,
        labelDim: lab.isDim,
        prevLabel: b.prev.label,
        sub,
        prevSub: b.prevAction,
        subAge: now - b.actionAt,
        x: s.x,
        y: s.y,
        prevX: b.prev.x,
        prevY: b.prev.y,
        pct: s.pct,
        prevPct: b.prev.pct,
        fillFrom: b.fillFrom,
        age: now - b.changedAt,
        timer: cur?.startedAt ? { elapsedMs: now - cur.startedAt, isRunning: true } : null,
        estimate: mode === 'working' ? estimateOf(b.tasks, now) : '',
        addedN: b.addedN,
        addedAge: now - b.addedAt,
        doneAge: now - b.doneAt,
        failAge: now - b.failAt,
        enterAge: now - b.shownAt,
      })
      lastDrawKey = drawKey
      lastSource = source

      const toggle = () => update($, bar, x => ({ ...x, isExpanded: !x.isExpanded }))
      const icon = (t: Task) => (t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '◐' : t.status === 'failed' ? '✕' : '◌')
      const timeOf = (t: Task) =>
        t.status === 'in_progress' ? 'running' : t.endedAt && t.startedAt ? fmtDur(t.endedAt - t.startedAt) : ''
      const colorOf = (t: Task, i: number) =>
        t.status === 'failed' ? '#F5A524' : i === s.current ? '#8B85F0' : t.status === 'completed' ? '#8A8A8A' : '#EDEDED'
      const rowsOf = (size: 'footnote' | 'caption') =>
        b.tasks.map((t, i) => (
          <Box flexDirection="row" justifyContent="space-between" gap={2}>
            <Text size={size} color={colorOf(t, i)} weight={i === s.current ? 'semibold' : 'regular'}>
              {icon(t)}{'  '}{t.subject}
            </Text>
            <Text size="caption" color="#8A8A8A" tabular>{timeOf(t)}</Text>
          </Box>
        ))
      const header = `${s.done} of ${s.y} done${hasFailure ? ` · ${s.failed} failed` : ''}${b.listStartedAt ? ` · ${fmtDur((b.life === 'summary' || s.isAllDone ? b.doneAt : now) - b.listStartedAt)}` : ''}`
      const hasList = b.tasks.length > 0

      return (
        <Box key="tpb" flexDirection="column" width="100%">
          {b.isExpanded && hasList && (
            <Box flexDirection="column" borderStyle="round" borderColor="#3A3936" backgroundColor="#1E1D1B" paddingX={1} marginBottom={1}>
              <Text size="caption" color="#8A8A8A">{header}</Text>
              {rowsOf('footnote')}
              <Box flexDirection="row" gap={2} marginTop={1}>
                <Button key="close" plain hotkey="e" label="Close" onPress={toggle} />
                <Button key="hide" plain hotkey="h" label="Hide bar" onPress={() => update($, prefs, x => ({ ...x, isOff: true }))} />
              </Box>
            </Box>
          )}
          <Box flexDirection="row" alignItems="center">
            <Svg source={source} alt={`${lab.text}: tasks ${s.x} of ${s.y}, ${s.pct}% done`} height={HEIGHT} />
            {hasList && <Button key="expand" plain hotkey="e" label={b.isExpanded ? '▴' : '▾'} onPress={toggle} />}
          </Box>
          {!b.isExpanded && hasList && (
            <Box
              position="absolute"
              top={-(b.tasks.length + 3)}
              left={0}
              display="none"
              hover={{ display: 'flex' }}
              flexDirection="column"
              borderStyle="round"
              borderColor="#3A3936"
              backgroundColor="#1E1D1B"
              paddingX={1}
            >
              <Text color="#8A8A8A" size="caption">{header}</Text>
              {rowsOf('footnote')}
            </Box>
          )}
        </Box>
      )
    }

    // Terminal, VS Code and mobile: one text row.
    const { Box, Text } = $.ui.resolve(e)
    if (mode === 'idle') return <Box><Text dimColor>○ No active tasks</Text></Box>
    const pill = ` Tasks ${s.x}/${s.y} `
    const pctText = `${String(s.pct).padStart(3)}%`
    const showLabel = !p.compact && cols >= 60
    const label = showLabel ? (lab.text.length > 26 ? lab.text.slice(0, 25) + '…' : lab.text) : ''
    const trackLen = p.compact ? 0 : Math.max(8, cols - label.length - pill.length - pctText.length - 8)
    const filled = Math.round((s.pct / 100) * trackLen)
    const isGreen = (mode === 'done' || mode === 'summary') && !hasFailure
    const accent = hasFailure ? '#F5A524' : isGreen ? '#4ADE80' : '#8B85F0'
    return (
      <Box flexDirection="row">
        <Text color={b.isStalled ? '#F5A524' : mode === 'working' ? '#8B85F0' : accent}>● </Text>
        {showLabel && <Text color="#EDEDED" dimColor={lab.isDim}>{label} </Text>}
        {trackLen > 0 && <Text color={isGreen ? '#4ADE80' : '#8B85F0'}>{'▰'.repeat(filled)}</Text>}
        {trackLen > 0 && <Text color="#3A3936">{'▱'.repeat(trackLen - filled)}</Text>}
        <Text backgroundColor={accent} color="#16151F" bold>{pill}</Text>
        <Text color="#8A8A8A"> {pctText}</Text>
      </Box>
    )
  })
}
