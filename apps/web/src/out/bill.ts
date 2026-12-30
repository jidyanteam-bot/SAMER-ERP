import type { Measure, Op, Paper } from './paper.ts'
import type { Sheet, XCell } from './xlsx.ts'

/** The shipping bill as drivers know it: one frame above, a row for every item with empty boxes for what comes back, and the signatures. It runs from left to right in every language. */
export type Bill = {
  title: [string, string] // in Arabic on the left, in English on the right
  left: [string, string][]; mid: string; right: [string, string, boolean?][] // true: in red
  heads: string[]; under: [string, string]; rows: { cells: string[]; n: (number | null)[] }[]; note: string; total: [string, string]; ended?: [string, string, string] // ended: damaged, perished and returned in all, on the final bill
  out: string; back: string; signs: [string, string][] // who signs, going out and coming in alike, and the name if it is known
}
const INK = '#000000', RED = '#9c0006', BAND = '#ababab', STRIP = '#d0cece', MUTE = '#5b6b82'
const COLS = [31, 84, 19, 17, 21.5, 21.5, 22] // relative widths: code, description, load, unit, damage, perished, return
type Text = { bold?: boolean; align?: 'start' | 'end' | 'center'; color?: string }

export function billLayout(p: Paper & { bill: Bill }, W: number, H: number, m: Measure, ratio: number): { ops: Op[]; pages: number; size: [number, number] } {
  const b = p.bill, M = W < 450 ? 22 : 30, inner = W - 2 * M, k = Math.min(1.25, inner / 535), z = 9.5 * k, ops: Op[] = [], floor = H - M - 14
  let page = 0, y = M
  const all = COLS.reduce((a, c) => a + c, 0), w = COLS.map((c) => (c / all) * inner), at = w.map((_, i) => w.slice(0, i).reduce((a, c) => a + c, 0))
  const text = (s: string, x: number, wide: number, top: number, size: number, o: Text = {}) => { let q = size; while (q > 5 && m(s, q, o.bold !== false) > wide) q -= 0.25; if (s) ops.push({ k: 'text', page, x: M + x, y: top + (size - q) * 0.7, w: wide, s, size: q, bold: o.bold !== false, align: o.align ?? 'start', color: o.color ?? INK }) }
  const rect = (x: number, top: number, wide: number, high: number, color = INK) => ops.push({ k: 'rect', page, x: M + x, y: top, w: wide, h: high, color })
  const frame = (top: number, bottom: number) => { rect(0, top, inner, 0.8); rect(0, bottom, inner, 0.8); rect(0, top, 0.8, bottom - top); rect(inner - 0.8, top, 0.8, bottom - top + 0.8) }

  // the frame above: logo, title, who, where and when
  const top = y, logo = p.logo ? 34 * k : 0
  if (p.logo) { const lw = Math.min(150 * k, logo * ratio); ops.push({ k: 'mark', page, x: M + (inner - lw) / 2, y: y + 4, w: lw, h: logo }); y += logo + 8 }
  else if (p.company?.name && !/[\u0600-\u06ff]/.test(p.company.name)) { text(p.company.name, 0, inner, y + 5, z + 2, { align: 'center' }); y += 20 * k }
  rect(0, y, inner, 0.8); y += 3
  const [ar, en] = b.title, gap = 5, la = m(ar, z + 0.5, true), dash = m('-', z, true), le = m(en, z + 0.5, true), from = (inner - la - le - dash - 2 * gap) / 2
  text(ar, from, la + 1, y, z + 0.5); text('-', from + la + gap, dash + 1, y, z + 0.5); text(en, from + la + dash + 2 * gap, le + 1, y, z + 0.5)
  y += z * 1.55; rect(0, y, inner, 0.8); y += 5
  const high = 15.5 * k, rows = Math.max(b.left.length, b.right.length), r1 = w[0]! + 16 * k, r2 = at[4]! + 26 * k, v2 = r2 + 5
  for (let i = 0; i < rows; i++) {
    const l = b.left[i], r = b.right[i], ty = y + i * high
    if (l) { text(l[0], 3, r1 - 6, ty, z - 1, { align: 'end' }); text(l[1], r1 + 2, at[2]! - r1 - 6, ty - 0.5, z) }
    if (!i && b.mid) text(b.mid, at[2]! - 20 * k, w[2]! + 40 * k, ty, z, { align: 'center' })
    if (r) { text(r[0], at[2]! + w[2]! * 0.9, r2 - at[2]! - w[2]! * 0.9, ty, z - 0.5, { align: 'end' }); text(r[1], v2, inner - v2 - 4, ty, z, { color: r[2] ? RED : INK }); if (i < 2) rect(v2 - 2, ty + high - 2.5, inner - v2 + 2, 0.7) }
  }
  y += rows * high + 3; frame(top, y); y += 6
  rect(0, y, inner, 10 * k, BAND); y += 10 * k + 12
  if (p.stamp) { text(p.stamp, 0, inner, y - 8, z - 1, { align: 'center', color: MUTE }); y += 5 }

  const head = () => {
    b.heads.forEach((h, i) => { const [a, e] = h.split('\n'); text(a!, at[i]! + (i > 1 ? 1 : 0), w[i]! - 3, y, z - 1.5, { align: i > 1 ? 'center' : 'start' }); if (e) text(e, at[i]! + (i > 1 ? 1 : 0), w[i]! - 3, y + z * 1.2, z - 2, { align: i > 1 ? 'center' : 'start' }) })
    y += z * (b.heads.some((h) => h.includes('\n')) ? 2.6 : 1.5)
    text(b.under[0], at[1]!, w[1]! - 4, y, z - 1.5); text(b.under[1], at[2]! - 14, w[2]! + 28, y, z - 1.5, { align: 'center' }); y += z * 1.5; rect(0, y, inner, 0.9)
  }
  head()
  // a full page of items shrinks a little before it spills onto a second one
  const below = 24 + z * 2.2 + 30 * k + b.signs.length * 16 * k + 14, fit = (floor - y - below) / Math.max(1, b.rows.length), rh = Math.min(20 * k, Math.max(13 * k, fit)), size = Math.min(z, rh * 0.56)
  for (const r of b.rows) {
    if (y + rh > floor) { page++; y = M; head() }
    r.cells.forEach((s, i) => text(s, at[i]! + (i > 1 ? 2 : 0), w[i]! - 4, y + (rh - size * 1.25) / 2, size, { align: i > 1 ? 'center' : 'start' }))
    for (const i of [4, 5, 6]) rect(at[i]!, y, 0.9, rh)
    rect(inner - 0.9, y, 0.9, rh); y += rh; rect(0, y, inner, 0.7)
  }
  if (y + below > floor) { page++; y = M }
  y += 12
  text(b.note, 0, at[2]! - 60 * k, y, z); text(b.total[0], at[2]! - 58 * k, 54 * k, y + 5, z - 0.5, { align: 'end' }); text(b.total[1], at[2]!, w[2]!, y + 5, z, { align: 'center' }); b.ended?.forEach((s, i) => text(s, at[4 + i]!, w[4 + i]!, y + 5, z, { align: 'center' })); y += z * 2.2 + 6
  const box = y; y += 10
  rect(0.8, y, at[6]!, 11 * k, STRIP); text(b.out, 5, inner * 0.4, y + 1, z - 0.5); text(b.back, at[2]! - 10, w[2]! + 40, y + 1, z - 0.5); y += 13 * k
  for (const [a, name] of b.signs) { text(a, 5, w[0]! + 24 * k, y + 4, z - 0.5); text(name, w[0]! + 32 * k, at[2]! - w[0]! - 48 * k, y + 4, z - 0.5, { bold: false }); text(a, at[2]! - 10, w[2]! + 30, y + 4, z - 0.5); y += 16 * k; rect(0.8, y, at[6]!, 0.6) }
  y += 10; frame(box, y)
  for (let i = 0; i <= page; i++) ops.push({ k: 'text', page: i, x: M, y: H - M - 6, w: inner, s: `${p.printed} · ${p.page[0]} ${i + 1} ${p.page[1]} ${page + 1}`, size: 6.5, bold: false, align: 'end', color: MUTE })
  return { ops, pages: page + 1, size: [W, H] }
}

/** The same bill as a workbook, box for box, with real numbers. */
export function billSheet(p: Paper & { bill: Bill }): Sheet {
  const b = p.bill, rows: XCell[][] = [], merge: Sheet['merge'] = [], e = null
  const wide = (s: string, style: 'middle' | 'band') => { merge.push([rows.length, 7]); rows.push([{ v: s, s: style }, ...Array.from({ length: 6 }, () => ({ v: null, s: style }))]) }
  if (p.company?.name && !/[\u0600-\u06ff]/.test(p.company.name)) wide(p.company.name, 'middle')
  wide(b.title.join(' - '), 'middle')
  for (let i = 0; i < Math.max(b.left.length, b.right.length); i++) { const l = b.left[i], r = b.right[i]; merge.push([rows.length, 7, 5]); rows.push([{ v: l?.[0] ?? null, s: 'far' }, { v: l?.[1] ?? null, s: 'strong' }, { v: i ? null : b.mid, s: 'middle' }, e, { v: r?.[0] ?? null, s: 'far' }, { v: r?.[1] ?? null, s: r?.[2] ? 'red' : 'strong' }, e]) }
  wide('', 'band'); rows.push([])
  rows.push(b.heads.map((h, i) => ({ v: h.replace('\n', ' '), s: i > 1 ? 'middle' : 'strong' })))
  rows.push([e, { v: b.under[0], s: 'strong' }, { v: b.under[1], s: 'middle' }])
  for (const r of b.rows) rows.push(r.cells.map((s, i) => ({ v: r.n[i] ?? (s || null), s: i > 1 ? 'box' : 'boxtext' })))
  rows.push([], [{ v: b.note, s: 'strong' }, { v: b.total[0], s: 'far' }, { v: Number(b.total[1]), s: 'middle' }, e, ...(b.ended ?? []).map((s) => ({ v: Number(s), s: 'middle' as const }))], [])
  rows.push([{ v: b.out, s: 'band' }, { v: null, s: 'band' }, { v: b.back, s: 'band' }, ...Array.from({ length: 4 }, () => ({ v: null, s: 'band' as const }))])
  for (const [a, name] of b.signs) rows.push([{ v: a, s: 'boxtext' }, { v: name, s: 'boxtext' }, { v: a, s: 'boxtext' }, ...Array.from({ length: 4 }, () => ({ v: null, s: 'boxtext' as const }))])
  return { name: p.number ?? p.title, rtl: false, portrait: true, widths: [24, 42, 13, 13, 22, 15, 15], rows, merge }
}
