import { expect, mock, test } from 'claude-code/testing'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (c: any) => c

const BAND = {
  plugin: 'task-progress-bar',
  component: 'AbovePrompt',
  props: { hasSurvey: false, bodyColumns: 120, view: {} },
}

/** The bar's SVG source as the desktop draws it right now. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function svgOf($: any): Promise<string> {
  const ui = await $.ui.mount(call({ ...BAND, surface: 'desktop' }))
  const tree = await ui.drawn()
  await ui.unmount()
  let found = ''
  const walk = (n: unknown) => {
    if (found || !n || typeof n !== 'object') return
    for (const v of Object.values(n as Record<string, unknown>)) {
      if (typeof v === 'string' && v.startsWith('<svg')) found = v
      else walk(v)
    }
  }
  walk(tree)
  return found
}

/** The final value in a rolling number box (the one left standing). */
function slot(svg: string, id: string): string {
  const m = new RegExp(`<g clip-path="url\\(#${id}\\)">([\\s\\S]*?)</g>`).exec(svg)
  const texts = [...(m?.[1] ?? '').matchAll(/>([^<]*)<\/text>/g)].map(x => x[1])
  return texts[texts.length - 1] ?? ''
}
const fill = (svg: string) => Number(/\.fillclip\{[^}]*transform:scaleX\(([\d.]+)\)/.exec(svg)?.[1])
const read = (svg: string) => ({ x: slot(svg, 'sx'), y: slot(svg, 'sy'), pct: slot(svg, 'sp'), fill: fill(svg) })
/** The delay every one-shot animation of the last change is drawn at. */
const delays = (svg: string) =>
  [...svg.matchAll(/(rollIn(?:Up|Down)|grow|head|pill) (?:180|200)ms [^;]*? (-?\d+)ms both/g)].map(m => `${m[1]}@${m[2]}`)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function engine(on: any, withAudio = true) {
  on('command.register', () => ({ value: { command: 'taskbar' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: unknown, e: unknown) => e)
  on('fs.exists', () => ({ value: false }))
  if (withAudio) on('audio.play', () => ({ value: undefined }))
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
}

const plan = (items: [string, string][], extra: Record<string, unknown> = {}) =>
  call({ tool: 'mcp__ccd_turn__update_plan', items: items.map(([content, status]) => ({ content, status })), ...extra })

test('pill, % and fill come from one state and move in the same frame', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  expect(await svgOf($)).toContain('No active tasks') // reserved row before any list

  await $.prompt.submit(call({ text: 'Build it in four steps' }))
  await $.tool.call(plan([['One', 'in_progress'], ['Two', 'pending'], ['Three', 'pending'], ['Four', 'pending']], { scope: 'first_task' }))
  let svg = await svgOf($)
  expect(read(svg)).toEqual({ x: '1', y: '4', pct: '0%', fill: 0 })
  expect(svg).toContain('>One<')

  await clock.advance(5000)
  await $.tool.call(call({ tool: 'mcp__ccd_turn__update_plan', advance: true }))
  svg = await svgOf($)
  expect(read(svg)).toEqual({ x: '2', y: '4', pct: '25%', fill: 0.25 })

  // A task is added partway: Y and the % change in the same image, with the
  // same animation clock, and only the number that changed rolls.
  await clock.advance(5000)
  await $.tool.call(plan([['One', 'completed'], ['Two', 'in_progress'], ['Three', 'pending'], ['New step', 'pending'], ['Four', 'pending']]))
  await clock.advance(50)
  svg = await svgOf($)
  expect(read(svg)).toEqual({ x: '2', y: '5', pct: '20%', fill: 0.2 })
  const d = delays(svg)
  expect(d.length).toBeGreaterThanOrEqual(4) // y roll, % roll, fill, head (+ pill)
  expect(new Set(d.map(x => x.split('@')[1]))).toEqual(new Set(['-50']))
  expect(d.some(x => x.startsWith('rollIn'))).toBe(true)
  expect(svg).not.toMatch(/url\(#sx\)">\s*<text[^>]*rollOut/) // X did not change, so it does not roll
  expect(svg).toContain('>+1<')

  // Retarget: a second change 100 ms into the tween starts from where the fill is on screen.
  await clock.advance(50)
  await $.tool.call(call({ tool: 'mcp__ccd_turn__update_plan', advance: true }))
  svg = await svgOf($)
  const from = Number(/@keyframes grow\{from\{transform:scaleX\(([\d.]+)\)/.exec(svg)?.[1])
  expect(from).toBeGreaterThan(0.25 - 0.06) // between the old 25% target and the 20% it was heading to
  expect(from).toBeLessThanOrEqual(0.25)
  expect(read(svg)).toEqual({ x: '3', y: '5', pct: '40%', fill: 0.4 })

  // Settled: once every animation is over the source holds none of them.
  await clock.advance(3000)
  svg = await svgOf($)
  expect(delays(svg)).toEqual([])
  expect(svg).not.toContain('>+1<')
})

test('completion fires once per list and the fill never goes backwards', async ($, on) => {
  engine(on, false)
  const clock = mock.clock(on, { now: 2_000_000 })
  on('tool.call', () => ({ result: {} }))
  let played = 0
  on('audio.play', () => { played += 1; return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit(call({ text: 'Three things' }))
  await $.tool.call(plan([['A', 'in_progress'], ['B', 'pending'], ['C', 'pending']], { scope: 'first_task' }))
  await clock.advance(2000)
  await $.tool.call(call({ tool: 'mcp__ccd_turn__update_plan', advance: true }))
  await clock.advance(2000)
  await $.tool.call(call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'done' }))

  let svg = await svgOf($)
  expect(read(svg)).toEqual({ x: '3', y: '3', pct: '100%', fill: 1 })
  expect(svg).toContain('class="shim"')
  expect(svg).toContain('All tasks complete')
  expect(played).toBe(1)

  // More calls that all say "done" must not celebrate again or move the fill.
  await clock.advance(1000)
  await $.tool.call(plan([['A', 'completed'], ['B', 'completed'], ['C', 'completed']]))
  await $.tool.call(call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'again' }))
  svg = await svgOf($)
  expect(svg).not.toContain('class="shim"')
  expect(svg).not.toMatch(/animation:grow/)
  expect(fill(svg)).toBe(1)
  expect(played).toBe(1)

  // After the hold: the dimmed finish summary, until the next prompt.
  await clock.advance(3000)
  svg = await svgOf($)
  expect(svg).toMatch(/3 tasks · \d+s/)
  expect(svg).toContain('opacity:.62')
  expect(fill(svg)).toBe(1)

  await $.prompt.submit(call({ text: 'Something else' }))
  expect(await svgOf($)).toContain('No active tasks')
})

test('TaskCreate/TaskUpdate: present-tense label, add, fail, delete', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 3_000_000 })
  let n = 0
  on('tool.call', (_: unknown, e: { tool: string; subject?: string }) => {
    if (e.tool === 'TaskCreate') { n += 1; return { result: { task: { id: String(n), subject: e.subject } } } }
    return { result: { success: true, taskId: 'x', updatedFields: [] } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit(call({ text: 'Do three things' }))
  await $.tool.call({ tool: 'TaskCreate', subject: 'Run tests', description: 'x', activeForm: 'Running tests' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Fix bug', description: 'x', activeForm: 'Fixing the bug' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Ship', description: 'x' })
  let svg = await svgOf($)
  expect(svg).toContain('class="label dim"') // nothing in progress yet: next pending task, dimmed
  expect(svg).toContain('>Run tests<')

  await clock.advance(1000)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  svg = await svgOf($)
  expect(svg).toContain('>Running tests<')
  expect(read(svg)).toMatchObject({ x: '1', y: '3', pct: '0%' })

  await clock.advance(1000)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'in_progress' })
  await $.tool.call(call({ tool: 'TaskUpdate', taskId: '2', metadata: { failed: true } }))
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'deleted' })
  svg = await svgOf($)
  expect(read(svg)).toMatchObject({ x: '1', y: '2', pct: '50%' })
  expect(svg).toContain('#F5A524') // amber pill
})

test('stall warning and current-action sub-text', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 4_000_000 })
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit(call({ text: 'Long job' }))
  await $.tool.call(plan([['Build', 'in_progress'], ['Test', 'pending']], { scope: 'first_task' }))

  await $.tool.call({ tool: 'Bash', command: 'npm run build', description: 'Build the app' })
  let svg = await svgOf($)
  expect(svg).toContain('>Build the app<')

  await clock.advance(3 * 60_000 + 20_000)
  svg = await svgOf($)
  expect(svg).toContain('Stalled?')
  expect(svg).toContain('class="stall"')

  await $.tool.call({ tool: 'Read', file_path: 'C:\\src\\App.xaml' })
  await clock.advance(900)
  svg = await svgOf($)
  expect(svg).not.toContain('Stalled?')
  expect(svg).toContain('>Reading App.xaml<')
})
