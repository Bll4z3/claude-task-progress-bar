// Draws the whole bar as one SVG image. Pure: no engine imports, so a preview
// script can run it in Node too.
//
// Motion: each animation is a CSS keyframe whose delay is minus its age (ms
// since its change), so it plays from where it should be. An animation that
// is over leaves nothing in the markup, and the hooks module redraws once
// things settle, so a later remount of the image never replays anything.

export type Mode = 'idle' | 'working' | 'paused' | 'done' | 'failed' | 'summary'

export type View = {
  width: number
  compact: boolean
  mode: Mode
  hasFailure: boolean
  isStalled: boolean
  label: string
  labelDim: boolean
  prevLabel: string
  sub: string
  prevSub: string
  subAge: number
  x: number
  y: number
  prevX: number
  prevY: number
  pct: number
  prevPct: number
  /** Fill fraction on screen when the change happened (retarget point). */
  fillFrom: number
  /** ms since the change that set x/y/pct/label: one stamp, one frame. */
  age: number
  /** Live clock for the current task; null hides the right column. */
  timer: { elapsedMs: number; isRunning: boolean } | null
  estimate: string
  addedN: number
  addedAge: number
  doneAge: number
  failAge: number
  enterAge: number
}

export const HEIGHT = 36
export const FILL_MS = 200
export const SWAP_MS = 180
export const ADD_MS = 2000
export const DONE_MS = 300
export const SHIMMER_MS = 750
const ENTER_MS = 220
const SHAKE_MS = 300
const BUMP_MS = 200
/** Longest one-shot animation: past this a redraw has nothing left to play. */
export const SETTLE_MS = ADD_MS + 100

const ACCENT = '#8B85F0'
const GREEN = '#4ADE80'
const AMBER = '#F5A524'
const ORANGE = '#E8762B'
const TEXT = '#EDEDED'
const MUTED = '#8A8A8A'
const BG = '#1E1D1B'
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

const PITCH = 4
const PX = 3
const TRACK_H = 15
const TILE_COLS = 24
const PILL_W = 86
const PILL_H = 19
const DIGIT_W = 6.5

export function ease(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const bx = (s: number, a: number, b: number) =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3
  let lo = 0, hi = 1, s = t
  for (let i = 0; i < 24; i++) {
    s = (lo + hi) / 2
    if (bx(s, 0.22, 0.36) < t) lo = s
    else hi = s
  }
  return bx(s, 1, 1)
}

/** Where the fill stands `age` ms into a tween (never overshoots: ease-out). */
export function fillNow(from: number, to: number, age: number): number {
  return from + (to - from) * ease(age / FILL_MS)
}

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const r1 = (n: number) => Math.round(n * 10) / 10

function clip(s: string, max: number): string {
  if (max <= 1) return ''
  return s.length <= max ? s : s.slice(0, Math.max(1, max - 1)).trimEnd() + '…'
}

const at = (age: number) => `${-Math.round(Math.max(0, age))}ms`
const live = (age: number, ms: number) => age >= 0 && age < ms
const anim = (name: string, ms: number, age: number, timing: string = EASE) =>
  live(age, ms) ? `animation:${name} ${ms}ms ${timing} ${at(age)} both;` : ''

/**
 * One number in a fixed box: the old value rolls out and the new one rolls
 * in, clipped so they never overlap. Only drawn moving when it changed.
 */
function slot(
  id: string, x: number, baseY: number, h: number, value: string, old: string,
  age: number, anchor: 'start' | 'end', cls: string, up: boolean,
): string {
  const top = r1(baseY - h + 2)
  const boxW = 40
  const boxX = anchor === 'end' ? x - boxW : x
  const moving = live(age, SWAP_MS) && old !== value
  const out = up ? 'rollOutUp' : 'rollOutDown'
  const inn = up ? 'rollInUp' : 'rollInDown'
  return `<clipPath id="${id}"><rect x="${r1(boxX)}" y="${top}" width="${boxW}" height="${h + 1}"/></clipPath>
    <g clip-path="url(#${id})">
      ${moving ? `<text class="${cls}" x="${r1(x)}" y="${baseY}" text-anchor="${anchor}" style="${anim(out, SWAP_MS, age)}">${esc(old)}</text>` : ''}
      <text class="${cls}" x="${r1(x)}" y="${baseY}" text-anchor="${anchor}" style="${moving ? anim(inn, SWAP_MS, age) : ''}">${esc(value)}</text>
    </g>`
}

/** A mm:ss clock that ticks by itself: digit strips stepped by CSS, no redraws. */
function clock(x: number, baseY: number, elapsedMs: number, isRunning: boolean): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000))
  if (!isRunning) {
    const m = Math.min(99, Math.floor(total / 60))
    const s = total % 60
    return `<text class="clock" x="${x}" y="${baseY}" text-anchor="end">${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}</text>`
  }
  const lh = 12
  // right to left: s0 (10 over 10s), s1 (6 over 60s), m0 (10 over 600s), m1 (10 over 6000s)
  const digits: [number, number][] = [[10, 10_000], [6, 60_000], [10, 600_000], [10, 6_000_000]]
  let cx = x
  let out = ''
  digits.forEach(([n, period], i) => {
    if (i === 2) {
      cx -= 4
      out += `<text class="clock" x="${r1(cx + 2)}" y="${baseY}" text-anchor="middle">:</text>`
      cx -= 0
    }
    const left = cx - DIGIT_W
    let strip = ''
    for (let d = 0; d < n; d++) strip += `<text class="clock" x="${r1(cx)}" y="${baseY + d * lh}" text-anchor="end">${d}</text>`
    out += `<clipPath id="ck${i}"><rect x="${r1(left - 1)}" y="${baseY - 10}" width="${DIGIT_W + 2}" height="${lh}"/></clipPath>
      <g clip-path="url(#ck${i})"><g style="animation:tick${n} ${period}ms steps(${n}, end) ${at(elapsedMs % period)} infinite">${strip}</g></g>`
    cx = left
  })
  return out
}

export function barSvg(v: View): string {
  const H = HEIGHT
  const cy = H / 2
  const pad = 12
  const rand = rng(0x5eed)
  const W = v.compact ? 168 : Math.max(220, Math.round(v.width))

  const idle = v.mode === 'idle'
  const working = v.mode === 'working'
  const summary = v.mode === 'summary'
  const done = v.mode === 'done' || summary
  const greenFill = done && !v.hasFailure

  // ── layout ──
  const dotCx = pad + 3.5
  const contentX = pad + 14
  const pctW = 30
  const pctRight = W - pad
  const showRight = !v.compact && !idle && v.timer !== null && W >= 640
  const rightW = showRight ? 64 : 0
  const showLabel = !v.compact && W >= 400
  const labelBudget = showLabel ? Math.min(Math.round((W - 330 - rightW) * 0.42), 250) : 0
  const label = showLabel ? clip(v.label, Math.floor(labelBudget / 6.1)) : ''
  const prevLabel = showLabel ? clip(v.prevLabel, Math.floor(labelBudget / 6.1)) : ''
  const sub = showLabel ? clip(v.sub, Math.floor(labelBudget / 5.4)) : ''
  const prevSub = showLabel ? clip(v.prevSub, Math.floor(labelBudget / 5.4)) : ''
  const labelW = showLabel ? Math.min(labelBudget, Math.max(label.length * 6.1, sub.length * 5.4, 40)) : 0
  const trackX = Math.round(v.compact ? contentX : showLabel ? contentX + labelW + 14 : contentX)
  const trackEnd = Math.round(v.compact ? contentX + PILL_W : pctRight - pctW - 10 - (showRight ? rightW + 10 : 0))
  const trackW = Math.max(40, trackEnd - trackX)
  const trackY = Math.round(cy - TRACK_H / 2)
  const baseY = r1(cy + 4)

  // ── one change, one frame: fill, head, pill, numbers and label share `age` ──
  const fillTo = Math.max(0, Math.min(1, v.pct / 100))
  const fillFrom = Math.max(0, Math.min(1, v.fillFrom))
  const moving = live(v.age, FILL_MS) && fillFrom !== fillTo
  const headTo = trackX + trackW * fillTo
  const headFrom = trackX + trackW * fillFrom
  // The pill rides just ahead of the leading edge, or just behind it near the
  // end, so the bright edge is never covered.
  const pillAt = (h: number) =>
    h + 8 + PILL_W <= trackEnd ? h + 8 : Math.max(trackX, h - 8 - PILL_W)
  const pillTo = v.compact ? trackX : pillAt(headTo)
  const pillFrom = v.compact ? trackX : pillAt(headFrom)
  const pillY = r1(cy - PILL_H / 2)
  const pillBase = r1(cy + 3.6)

  const statusColor = v.isStalled ? AMBER : v.hasFailure && !working ? AMBER : working ? ACCENT : done ? ACCENT : MUTED
  const pillTint = v.hasFailure ? AMBER : greenFill ? GREEN : null
  const tintAge = v.hasFailure ? v.failAge : v.doneAge

  // ── pixel tiles ──
  let lit = ''
  let dim = ''
  for (let c = 0; c < TILE_COLS; c++) {
    for (let r = 0; r < 4; r++) {
      lit += `<rect x="${c * PITCH}" y="${r * PITCH}" width="${PX}" height="${PX}" opacity="${(0.6 + rand() * 0.4).toFixed(2)}"/>`
      dim += `<rect x="${c * PITCH}" y="${r * PITCH}" width="${PX}" height="${PX}" opacity="${(0.08 + rand() * 0.05).toFixed(2)}"/>`
    }
  }
  const tileW = TILE_COLS * PITCH

  let twinkle = ''
  if (working && !v.isStalled && fillTo > 0.02 && !v.compact) {
    const lastCol = Math.floor((headTo - trackX - 1) / PITCH) - 1
    const used = new Set<string>()
    for (let i = 0; i < 7 && lastCol > 0; i++) {
      const col = lastCol - Math.floor(rand() * Math.min(9, lastCol + 1))
      const row = Math.floor(rand() * 4)
      if (col < 0 || used.has(`${col}:${row}`)) continue
      used.add(`${col}:${row}`)
      twinkle += `<rect class="tw" x="${trackX + col * PITCH}" y="${trackY + row * PITCH}" width="${PX}" height="${PX}" style="animation-duration:${(1.6 + rand()).toFixed(2)}s;animation-delay:${(rand() * 1.6).toFixed(2)}s"/>`
    }
  }

  // ── label + sub-text (left column) ──
  const subMoving = live(v.subAge, SWAP_MS) && prevSub !== sub
  // Two lines only while there is sub-text on screen (or one fading out);
  // otherwise the label sits centred on the dot, as in the finish summary.
  const twoLine = sub !== '' || (subMoving && prevSub !== '')
  const labelY = twoLine ? 15.5 : baseY
  const subY = 27.5
  const labelMoving = live(v.age, SWAP_MS) && prevLabel !== label
  const labelCls = `label${v.labelDim ? ' dim' : ''}`
  const labelSvg = !showLabel ? '' : `
    <g clip-path="url(#labelclip)">
      ${labelMoving ? `<text class="label" x="${contentX}" y="${labelY}" style="${anim('fadeout', SWAP_MS, v.age)}">${esc(prevLabel)}</text>` : ''}
      <text class="${labelCls}" x="${contentX}" y="${labelY}" style="${labelMoving ? anim('fadein', SWAP_MS, v.age) : ''}">${esc(label)}</text>
      ${subMoving && prevSub ? `<text class="sub" x="${contentX}" y="${subY}" style="${anim('fadeout', SWAP_MS, v.subAge)}">${esc(prevSub)}</text>` : ''}
      ${sub ? `<text class="sub${v.isStalled ? ' amber' : ''}" x="${contentX}" y="${subY}" style="${subMoving ? anim('fadein', SWAP_MS, v.subAge) : ''}">${esc(sub)}</text>` : ''}
    </g>`

  // ── pill contents (pill-local coordinates) ──
  // The pill keeps one fixed width; the "Tasks X/Y" group is centred in it by
  // its current digit count, so single digits sit tight and nothing resizes.
  const lx = String(v.x).length
  const ly = String(v.y).length
  const groupW = 31 + 4 + lx * DIGIT_W + 5 + ly * DIGIT_W
  const startX = r1((PILL_W - groupW) / 2)
  const xEnd = r1(startX + 35 + lx * DIGIT_W)
  const yStart = r1(xEnd + 5)
  const pillText = `
    <text class="pilltext" x="${startX}" y="${pillBase}">Tasks</text>
    ${slot('sx', xEnd, pillBase, 11, String(v.x), String(v.prevX), v.age, 'end', 'pilltext num', v.x >= v.prevX)}
    <text class="pilltext" x="${r1(xEnd + 2.5)}" y="${pillBase}" text-anchor="middle">/</text>
    ${slot('sy', yStart, pillBase, 11, String(v.y), String(v.prevY), v.age, 'start', 'pilltext num', v.y >= v.prevY)}`

  // +N badge beside the pill
  const showAdded = live(v.addedAge, ADD_MS) && v.addedN > 0 && !v.compact
  const badgeRight = pillTo + PILL_W + 6 + 18 <= trackEnd + pctW
  const badgeX = badgeRight ? PILL_W + 6 : -24
  const badge = showAdded
    ? `<text class="badge" x="${badgeX}" y="${pillBase}" style="${anim('added', ADD_MS, v.addedAge, 'linear')}">+${v.addedN}</text>`
    : ''

  // ── percentage (rolls like the pill numbers) ──
  const pctSvg = idle ? '' : slot('sp', pctRight, baseY, 12, `${Math.round(v.pct)}%`, `${Math.round(v.prevPct)}%`, v.age, 'end', 'num pct', v.pct >= v.prevPct)

  // ── timer + estimate (right column) ──
  const rightX = pctRight - pctW - 10
  const rightSvg = showRight && v.timer
    ? `${clock(rightX, v.estimate ? 15.5 : baseY, v.timer.elapsedMs, v.timer.isRunning)}
       ${v.estimate ? `<text class="sub" x="${rightX}" y="${subY}" text-anchor="end">${esc(v.estimate)}</text>` : ''}`
    : ''

  const rootStyle = v.mode === 'summary'
    ? `opacity:.62;${anim('dim', DONE_MS, v.age)}`
    : idle ? 'opacity:.5;' : anim('enter', ENTER_MS, v.enterAge)

  const css = `
  svg{font-family:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif}
  text{font-size:12px;fill:${TEXT}}
  .num,.clock{font-variant-numeric:tabular-nums;font-feature-settings:"tnum"}
  .label{font-weight:500;opacity:.94}
  .label.dim{opacity:.5}
  .sub{font-size:10px;fill:${MUTED}}
  .sub.amber{fill:${AMBER}}
  .clock{font-size:11.5px;fill:${TEXT};opacity:.85;font-weight:500}
  .pct{fill:${MUTED};font-weight:500}
  .pilltext{font-size:11px;font-weight:600;fill:#16151F}
  .badge{font-size:10.5px;font-weight:600;fill:${ACCENT};opacity:0}
  .outline{fill:none;stroke:${ORANGE};stroke-opacity:${idle ? 0.22 : working ? 0.6 : 0.4}}
  .root{${rootStyle}}
  .fillclip{transform-box:fill-box;transform-origin:0 50%;transform:scaleX(${fillTo});${moving ? anim('grow', FILL_MS, v.age) : ''}}
  .head{transform:translateX(${r1(headTo)}px);${moving ? anim('head', FILL_MS, v.age) : ''}}
  .pillpos{transform:translateX(${r1(pillTo)}px);${moving && pillFrom !== pillTo ? anim('pill', FILL_MS, v.age) : ''}}
  .tw{fill:#D6D3FF;opacity:0;animation:tw 2s ease-in-out infinite}
  .tint{${anim('fadein', DONE_MS, tintAge)}}
  .shim{${anim('shim', SHIMMER_MS, v.doneAge)}}
  .breathe{transform-box:fill-box;transform-origin:center;animation:breathe 2s ease-in-out infinite}
  .stall{transform-box:fill-box;transform-origin:center;animation:stall 3.2s ease-in-out infinite}
  .bump{transform-box:fill-box;transform-origin:center;${anim('bump', BUMP_MS, v.addedAge)}}
  .shake{${anim('shake', SHAKE_MS, v.failAge)}}
  @keyframes enter{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
  @keyframes dim{from{opacity:1}to{opacity:.62}}
  @keyframes grow{from{transform:scaleX(${fillFrom})}to{transform:scaleX(${fillTo})}}
  @keyframes head{from{transform:translateX(${r1(headFrom)}px)}to{transform:translateX(${r1(headTo)}px)}}
  @keyframes pill{from{transform:translateX(${r1(pillFrom)}px)}to{transform:translateX(${r1(pillTo)}px)}}
  @keyframes tw{0%,100%{opacity:0}50%{opacity:.55}}
  @keyframes fadein{from{opacity:0}to{opacity:1}}
  @keyframes fadeout{from{opacity:1}to{opacity:0}}
  @keyframes shim{from{transform:translateX(${trackX - 70}px)}to{transform:translateX(${trackX + trackW + 10}px)}}
  @keyframes breathe{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.3);opacity:.6}}
  @keyframes stall{0%,100%{opacity:1}50%{opacity:.35}}
  @keyframes bump{0%,100%{transform:scale(1)}45%{transform:scale(1.06)}}
  @keyframes shake{0%,100%{transform:none}20%{transform:translateX(-3px)}45%{transform:translateX(3px)}70%{transform:translateX(-2px)}}
  @keyframes rollOutUp{from{transform:none;opacity:1}to{transform:translateY(-11px);opacity:0}}
  @keyframes rollInUp{from{transform:translateY(11px);opacity:0}to{transform:none;opacity:1}}
  @keyframes rollOutDown{from{transform:none;opacity:1}to{transform:translateY(11px);opacity:0}}
  @keyframes rollInDown{from{transform:translateY(-11px);opacity:0}to{transform:none;opacity:1}}
  @keyframes added{0%{opacity:0;transform:translateY(3px)}10%{opacity:1;transform:none}75%{opacity:1}100%{opacity:0}}
  @keyframes tick10{from{transform:none}to{transform:translateY(-120px)}}
  @keyframes tick6{from{transform:none}to{transform:translateY(-72px)}}
  @media (prefers-reduced-motion: reduce){
    .tw,.shim{display:none}
    .breathe,.stall,.bump,.shake{animation:none}
    .fillclip,.head,.pillpos{animation-duration:1ms}
  }`

  const dotClass = v.isStalled ? 'stall' : working ? 'breathe' : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>${css}</style>
<defs>
  <pattern id="lit" patternUnits="userSpaceOnUse" x="${trackX}" y="${trackY}" width="${tileW}" height="${TRACK_H + 1}"><g fill="${ACCENT}">${lit}</g></pattern>
  <pattern id="litg" patternUnits="userSpaceOnUse" x="${trackX}" y="${trackY}" width="${tileW}" height="${TRACK_H + 1}"><g fill="${GREEN}">${lit}</g></pattern>
  <pattern id="dim" patternUnits="userSpaceOnUse" x="${trackX}" y="${trackY}" width="${tileW}" height="${TRACK_H + 1}"><g fill="${TEXT}">${dim}</g></pattern>
  <clipPath id="track"><rect x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}" rx="${TRACK_H / 2}"/></clipPath>
  <clipPath id="fill"><rect class="fillclip" x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}"/></clipPath>
  <clipPath id="labelclip"><rect x="${contentX}" y="0" width="${labelW + 1}" height="${H}"/></clipPath>
  <radialGradient id="glow"><stop offset="0" stop-color="#CFCBFF" stop-opacity=".6"/><stop offset="1" stop-color="#CFCBFF" stop-opacity="0"/></radialGradient>
  <linearGradient id="shine" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".5"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
</defs>
<g class="root">
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="11" fill="${BG}"/>
  <rect class="outline" x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="11"/>

  <circle class="${dotClass}" cx="${dotCx}" cy="${cy}" r="3.5" fill="${statusColor}"/>
  ${greenFill ? `<circle class="tint" cx="${dotCx}" cy="${cy}" r="3.5" fill="${GREEN}"/>` : ''}
  ${working && !v.isStalled ? `<circle cx="${dotCx}" cy="${cy}" r="6" fill="${ACCENT}" opacity=".14"/>` : ''}

  ${labelSvg}

  ${v.compact ? '' : `<g clip-path="url(#track)">
    <rect x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}" fill="#2A2927" opacity=".55"/>
    <rect x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}" fill="url(#dim)"/>
    ${idle ? '' : `<g clip-path="url(#fill)">
      <rect x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}" fill="${BG}"/>
      <rect x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}" fill="url(#lit)"/>
      ${greenFill ? `<g class="tint"><rect x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}" fill="${BG}"/><rect x="${trackX}" y="${trackY}" width="${trackW}" height="${TRACK_H}" fill="url(#litg)"/></g>` : ''}
      ${twinkle}
      ${live(v.doneAge, SHIMMER_MS) && greenFill ? `<rect class="shim" x="0" y="${trackY}" width="60" height="${TRACK_H}" fill="url(#shine)"/>` : ''}
    </g>`}
  </g>
  ${!idle && fillTo > 0 && fillTo < 1 ? `<g class="head"><ellipse cx="-1" cy="${cy}" rx="9" ry="9" fill="url(#glow)"/><rect x="-2" y="${trackY}" width="2" height="${TRACK_H}" fill="#E4E2FF" opacity=".8"/></g>` : ''}`}

  ${idle ? '' : `<g class="pillpos"><g class="${live(v.failAge, SHAKE_MS) && v.hasFailure ? 'shake' : ''}"><g class="${showAdded ? 'bump' : ''}">
    <rect x="0" y="${pillY}" width="${PILL_W}" height="${PILL_H}" rx="${PILL_H / 2}" fill="${ACCENT}"/>
    ${pillTint ? `<rect class="tint" x="0" y="${pillY}" width="${PILL_W}" height="${PILL_H}" rx="${PILL_H / 2}" fill="${pillTint}"/>` : ''}
    ${pillText}
  </g></g>${badge}</g>`}

  ${rightSvg}
  ${pctSvg}
</g>
</svg>`
}
