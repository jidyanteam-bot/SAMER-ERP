import { billLayout, billSheet, type Bill } from './bill.ts'
import { code128 } from './code128.ts'
import type { Sheet, Style, XCell } from './xlsx.ts'

/** A document ready for any kind of output: every word is already in the language it is printed in. */
export type Cell = { s: string; n?: number }
export type PTable = { title?: string; cols: { label: string; num: boolean; style: Style; grow?: boolean }[]; rows: Cell[][]; foot?: Cell[] }
export type Paper = {
  lang: 'ar' | 'en'; title: string; code?: string; number?: string; stamp?: string // stamp: COPY, DRAFT…
  company?: { name: string; lines: string[] }; logo?: boolean; image?: string
  meta: [string, string][]; parties: { title: string; lines: string[] }[]; tables: PTable[]; totals: [string, string, boolean][]
  qr?: string; barcode?: string; notes: { title: string; text: string }[]; signs: string[]; footer?: string; printed: string; page: [string, string] // page: "Page" and "of"
  landscape?: boolean; bill?: Bill // bill: laid out like a shipping bill, except on the narrow receipt roll
}
/** Which side reading starts on. A shipping bill runs from left to right in every language. */
export const fromRight = (p: Paper, paper: string) => p.lang === 'ar' && (!p.bill || paper === '80mm')
export type Label1 = { title: string; lines: string[]; code: string; qr?: boolean; big?: string }
export const SIZES: Record<string, [number, number]> = { A4: [210, 297], A5: [148, 210], Letter: [216, 279], '80mm': [80, 0] }
export const LABELS: Record<string, [number, number]> = { '50x30': [50, 30], '70x40': [70, 40], '100x50': [100, 50], '100x150': [100, 150] }

// ───────────── Page layout, in points; x counts from the side where reading starts ─────────────
export type Op =
  | { k: 'text'; page: number; x: number; y: number; w: number; s: string; size: number; bold: boolean; align: 'start' | 'end' | 'center'; color: string }
  | { k: 'rect'; page: number; x: number; y: number; w: number; h: number; color: string }
  | { k: 'bars'; page: number; x: number; y: number; w: number; h: number; bars: number[] }
  | { k: 'qr'; page: number; x: number; y: number; w: number; text: string }
  | { k: 'mark'; page: number; x: number; y: number; w: number; h: number }
export type Measure = (s: string, size: number, bold: boolean) => number
const MM = 72 / 25.4, INK = '#141b26', MUTE = '#5b6b82', NAVY = '#12284c', LINE = '#d5dce6', HEAD = '#eef2f8', AMBER = '#f5a524'

export function wrap(s: string, width: number, size: number, bold: boolean, m: Measure): string[] {
  const out: string[] = []
  for (const para of s.split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (m(next, size, bold) <= width) { line = next; continue }
      if (line) out.push(line)
      line = word
      while (m(line, size, bold) > width && line.length > 1) { // one word longer than the column
        let n = line.length - 1
        while (n > 1 && m(line.slice(0, n), size, bold) > width) n--
        out.push(line.slice(0, n)); line = line.slice(n)
      }
    }
    out.push(line)
  }
  return out
}

/** The sign of SAMER ERP, printed where a company has not chosen a picture of its own. Drawn on 140 × 140; the path inside is scaled by 1.32. */
export const MARK = { leaf: 'M52 0H122A18 18 0 0 1 140 18V88A52 52 0 0 1 88 140H18A18 18 0 0 1 0 122V52A52 52 0 0 1 52 0Z', path: 'M66 34H50A13 13 0 0 0 50 60H70A13 13 0 0 1 70 86H54', dots: [[88, 34], [32, 86]] as const }
/** Width against height of a PNG in a data address, read from its header. */
export const shape = (png: string) => { const b = atob(png.slice(png.indexOf(',') + 1, png.indexOf(',') + 45)), n = (i: number) => ((b.charCodeAt(i) << 24) | (b.charCodeAt(i + 1) << 16) | (b.charCodeAt(i + 2) << 8) | b.charCodeAt(i + 3)) >>> 0; return n(16) / (n(20) || 1) || 1 }

/** Column widths: numbers get what they need, text shares the rest. */
export function widths(t: PTable, avail: number, size: number, m: Measure): number[] {
  const pad = 8.5, sample = t.rows.length > 400 ? t.rows.filter((_, i) => i % Math.ceil(t.rows.length / 400) === 0) : t.rows
  const longest = (s: string, bold: boolean) => Math.max(...s.split(/\s+/).map((w) => m(w, size, bold)), 0)
  const want = t.cols.map((c, i) => Math.max(m(c.label, size, true), ...sample.map((r) => m(r[i]?.s ?? '', size, false)), m(t.foot?.[i]?.s ?? '', size, true)) + pad)
  const least = t.cols.map((c, i) => (c.num ? Math.max(longest(c.label, true), m(t.foot?.[i]?.s ?? '', size, true), ...sample.map((r) => m(r[i]?.s ?? '', size, false))) : Math.min(140, Math.max(longest(c.label, true), ...sample.map((r) => longest(r[i]?.s ?? '', false))))) + pad)
  const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0), sum = total(want)
  if (sum <= avail) { const grow = t.cols.map((c, i) => (c.num ? 0 : want[i]!)), g = total(grow); return want.map((w, i) => w + (g ? (grow[i]! / g) * (avail - sum) : (avail - sum) / want.length)) }
  const floor = total(least)
  if (floor >= avail) return least.map((w) => (w * avail) / floor)
  const over = want.map((w, i) => w - least[i]!), o = total(over)
  return least.map((w, i) => w + (over[i]! / o) * (avail - floor))
}

export function layout(p: Paper, paper: string, landscape: boolean, m: Measure): { ops: Op[]; pages: number; size: [number, number] } {
  const slip = paper === '80mm', mm = SIZES[paper] ?? SIZES.A4!
  let W = mm[0] * MM, H = slip ? 1e6 : mm[1] * MM
  if (landscape && !slip) [W, H] = [H, W]
  if (p.bill && !slip) return billLayout({ ...p, bill: p.bill }, W, H, m, p.image ? shape(p.image) : 1)
  const M = slip ? 10 : paper === 'A5' ? 26 : 34, foot = slip ? 12 : 30, inner = W - 2 * M, base = slip || paper === 'A5' ? 8 : 9
  const ops: Op[] = []
  let page = 0, y = M
  const text = (s: string, x: number, w: number, size: number, o: { bold?: boolean; align?: 'start' | 'end' | 'center'; color?: string; at?: number } = {}) => ops.push({ k: 'text', page, x: M + x, y: o.at ?? y, w, s, size, bold: !!o.bold, align: o.align ?? 'start', color: o.color ?? INK })
  const rect = (x: number, at: number, w: number, h: number, color: string) => ops.push({ k: 'rect', page, x: M + x, y: at, w, h, color })
  const room = (h: number) => { if (y + h > H - M - foot) { page++; y = M; return true } return false }
  const block = (s: string, x: number, w: number, size: number, o: { bold?: boolean; align?: 'start' | 'end' | 'center'; color?: string } = {}) => { for (const l of wrap(s, w, size, !!o.bold, m)) { room(size * 1.45); text(l, x, w, size, o); y += size * 1.45 } }

  // heading
  if (slip) {
    if (p.company) { block(p.company.name, 0, inner, 11, { bold: true, align: 'center' }); for (const l of p.company.lines) block(l, 0, inner, 7.5, { align: 'center', color: MUTE }) }
    y += 4; block([p.title, p.number].filter(Boolean).join(' '), 0, inner, 9.5, { bold: true, align: 'center' })
    if (p.stamp) block(p.stamp, 0, inner, 8, { bold: true, align: 'center' })
    y += 3
    for (const [k, v] of p.meta) { block(`${k}: ${v}`, 0, inner, base) }
    for (const x of p.parties) block(`${x.title}: ${x.lines[0] ?? ''}`, 0, inner, base)
  } else {
    const top = y, half = inner * 0.56, mark = p.image ? Math.max(20, Math.min(110, 36 * shape(p.image))) : 32, side = p.logo ? mark + 8 : 0
    if (p.logo) ops.push({ k: 'mark', page, x: M, y: top, w: mark, h: p.image ? 36 : 32 })
    if (p.company) { block(p.company.name, side, half - side, 13, { bold: true, color: NAVY }); for (const l of p.company.lines) block(l, side, half - side, 8, { color: MUTE }) }
    const left = Math.max(y, top + (p.logo ? 38 : 0)); y = top
    const x = p.company || p.logo ? half + 10 : 0, w = inner - x, al = p.company || p.logo ? 'end' as const : 'start' as const
    block(p.title, x, w, p.company ? 15 : 14, { bold: true, align: al, color: NAVY })
    if (p.number) block(p.number, x, w, 11, { align: al, bold: true })
    if (p.stamp) block(p.stamp, x, w, 9, { align: al, bold: true, color: '#b45309' })
    const bars = p.barcode ? code128(p.barcode) : null
    if (bars) { const units = bars.reduce((a, b) => a + b, 0), bw = Math.min(w, units * 0.95); ops.push({ k: 'bars', page, x: M + inner - bw, y: y + 3, w: bw, h: 24, bars }); y += 31 }
    y = Math.max(left, y) + 7
    rect(0, y, inner, 2, NAVY); rect(0, y, inner * 0.18, 2, AMBER); y += 11
    if (p.meta.length) {
      const per = W < 480 ? 2 : W > 700 ? 4 : 3, cw = inner / per
      for (let i = 0; i < p.meta.length; i += per) {
        const row = p.meta.slice(i, i + per), ls = row.map(([, v]) => wrap(v, cw - 10, base + 0.5, true, m)), h = Math.max(...ls.map((l) => l.length)) * (base + 0.5) * 1.4 + 12
        room(h)
        row.forEach(([k], j) => { text(k, j * cw, cw - 10, 7.5, { color: MUTE }); ls[j]!.forEach((l, n) => text(l, j * cw, cw - 10, base + 0.5, { bold: true, at: y + 10 + n * (base + 0.5) * 1.4 })) })
        y += h + 2
      }
      y += 2
    }
    if (p.parties.length) {
      const cw = inner / p.parties.length, all = p.parties.map((x) => x.lines.flatMap((l, i) => wrap(l, cw - 24, i ? base : base + 1.5, !i, m).map((s) => [s, i] as const))), h = 20 + Math.max(...all.map((l) => l.reduce((s, [, i]) => s + (i ? base : base + 1.5) * 1.4, 0)))
      room(h)
      p.parties.forEach((x, j) => {
        rect(j * cw, y, cw - 8, h, HEAD); text(x.title, j * cw + 8, cw - 24, 7.5, { color: MUTE, at: y + 6 })
        let at = y + 16
        for (const [s, i] of all[j]!) { const z = i ? base : base + 1.5; text(s, j * cw + 8, cw - 24, z, { bold: !i, at }); at += z * 1.4 }
      })
      y += h + 10
    }
  }

  for (const t of p.tables) {
    if (t.title) { room(40); y += 4; text(t.title, 0, inner, base + 2, { bold: true, color: NAVY }); y += (base + 2) * 1.6 }
    if (!t.rows.length) continue
    if (slip) { // too narrow for columns: the item on one line, its figures below
      const main = t.cols.findIndex((c) => !c.num && c.grow), k = main < 0 ? Math.max(0, t.cols.findIndex((c) => !c.num)) : main
      rect(0, y, inner, 0.7, INK); y += 4
      for (const r of t.rows) { block(r[k]!.s, 0, inner, base, { bold: true }); block(t.cols.map((c, i) => (i === k || !r[i]?.s || r[i]!.s === '—' ? '' : `${c.label}: ${r[i]!.s}`)).filter(Boolean).join(' · '), 0, inner, base - 0.5, { color: MUTE }); y += 2 }
      rect(0, y, inner, 0.7, INK); y += 5
      continue
    }
    let size = base
    const need = (z: number) => t.cols.reduce((s, c, i) => s + (c.num ? Math.max(...t.rows.slice(0, 200).map((r) => m(r[i]?.s ?? '', z, false)), 0) : Math.min(60, m(c.label, z, true))) + 8, 0)
    while (size > 5.5 && need(size) > inner) size -= 0.5
    const w = widths(t, inner, size, m), x = w.map((_, i) => w.slice(0, i).reduce((a, b) => a + b, 0)), lh = size * 1.42
    const heads = t.cols.map((c, i) => wrap(c.label, w[i]! - 8, size, true, m)), hh = Math.max(...heads.map((h) => h.length)) * lh + 8
    const header = () => { rect(0, y, inner, hh, NAVY); heads.forEach((h, i) => h.forEach((l, n) => text(l, x[i]! + 4, w[i]! - 8, size, { bold: true, color: '#ffffff', align: t.cols[i]!.num ? 'end' : 'start', at: y + 4 + n * lh }))); y += hh }
    const row = (r: Cell[], bold: boolean) => {
      const ls = t.cols.map((c, i) => wrap(r[i]?.s ?? '', w[i]! - 8, size, bold, m)), n = Math.max(...ls.map((l) => l.length)), h = n * lh + 7
      if (room(h)) header()
      if (bold) rect(0, y, inner, h, HEAD)
      ls.forEach((l, i) => l.forEach((s, j) => text(s, x[i]! + 4, w[i]! - 8, size, { bold, align: t.cols[i]!.num ? 'end' : 'start', at: y + 3.5 + j * lh })))
      y += h; rect(0, y, inner, 0.6, LINE)
    }
    if (y + hh + lh * 2 > H - M - foot) { page++; y = M }
    header()
    for (const r of t.rows) row(r, false)
    if (t.foot) row(t.foot, true)
    y += 12
  }

  if (p.totals.length || p.qr) {
    const lh = (base + 1) * 1.75, w = slip ? inner : Math.min(inner, 250), x = inner - w, h = Math.max(p.totals.length * lh, p.qr && !slip ? 84 : 0)
    room(h)
    const top = y
    if (p.qr && !slip) ops.push({ k: 'qr', page, x: M, y: top, w: 80, text: p.qr })
    for (const [k, v, strong] of p.totals) { if (strong) rect(x, y, w, lh, HEAD); text(k, x + 6, w * 0.55, base + 1, { bold: strong, at: y + 3 }); text(v, x + w * 0.4, w * 0.6 - 6, base + 1, { bold: strong, align: 'end', at: y + 3 }); y += lh }
    y = Math.max(y, top + (p.qr && !slip ? 84 : 0)) + 10
    if (p.qr && slip) { ops.push({ k: 'qr', page, x: M + inner / 2 - 40, y, w: 80, text: p.qr }); y += 88 }
  }
  for (const n of p.notes) { if (!n.text) continue; room(30); if (n.title) block(n.title, 0, inner, base, { bold: true, color: MUTE }); block(n.text, 0, inner, base); y += 7 }
  if (p.signs.length && !slip) {
    room(62); y += 16
    const cw = inner / p.signs.length
    p.signs.forEach((s, i) => { text(s, i * cw, cw - 14, base, { color: MUTE }); rect(i * cw, y + 38, cw - 18, 0.7, MUTE) })
    y += 44
  }
  if (slip) { y += 4; block(p.footer || '', 0, inner, 7.5, { align: 'center', color: MUTE }); block(p.printed, 0, inner, 6.5, { align: 'center', color: MUTE }); return { ops, pages: 1, size: [W, y + M] } }
  for (let i = 0; i <= page; i++) {
    const at = H - M - 10
    ops.push({ k: 'rect', page: i, x: M, y: at - 7, w: inner, h: 0.6, color: LINE })
    ops.push({ k: 'text', page: i, x: M, y: at, w: inner * 0.74, s: [p.footer?.split('\n')[0], p.printed].filter(Boolean).join(' · ').slice(0, 150), size: 7, bold: false, align: 'start', color: MUTE })
    ops.push({ k: 'text', page: i, x: M + inner * 0.75, y: at, w: inner * 0.25, s: `${p.page[0]} ${i + 1} ${p.page[1]} ${page + 1}`, size: 7, bold: false, align: 'end', color: MUTE })
  }
  return { ops, pages: page + 1, size: [W, H] }
}

/** The same document as a workbook: heading, one table under another, figures as numbers. */
export function toSheet(p: Paper): Sheet {
  if (p.bill) return billSheet({ ...p, bill: p.bill }, p.image ? shape(p.image) : 1)
  const cols = Math.max(2, ...p.tables.map((t) => t.cols.length)), rows: XCell[][] = [], width = Array(cols).fill(12) as number[], merge: [number, number][] = []
  const wide = (i: number, s: string) => { width[i] = Math.min(48, Math.max(width[i]!, s.length * 1.15 + 3)) }
  merge.push([rows.length, cols]); rows.push([{ v: [p.title, p.number].filter(Boolean).join(' '), s: 'title' }])
  if (p.company) rows.push([{ v: p.company.name, s: 'label' }])
  if (p.stamp) rows.push([{ v: p.stamp, s: 'label' }])
  for (const [k, v] of p.meta) rows.push([{ v: k, s: 'label' }, { v, s: 'text' }])
  for (const x of p.parties) rows.push([{ v: x.title, s: 'label' }, { v: x.lines.filter(Boolean).join(' — '), s: 'text' }])
  let header: number | undefined, filter: Sheet['filter']
  const one = p.tables.length === 1
  for (const t of p.tables) {
    rows.push([])
    if (t.title) rows.push([{ v: t.title, s: 'title' }])
    const at = rows.length
    rows.push(t.cols.map((c, i) => { wide(i, c.label); return { v: c.label, s: 'head' as Style } }))
    for (const r of t.rows) rows.push(t.cols.map((c, i) => { const x = r[i]!; wide(i, x.s); return x.n === undefined ? { v: x.s === '—' ? null : x.s, s: 'text' as Style } : { v: x.n, s: c.style } }))
    if (one) { header = at; if (t.rows.length) filter = [at, at + t.rows.length, t.cols.length] }
    if (t.foot) rows.push(t.cols.map((_, i) => { const x = t.foot![i]; return x?.n === undefined ? { v: x?.s || null, s: 'sumtext' as Style } : { v: x.n, s: 'sum' as Style } }))
  }
  if (p.totals.length) rows.push([])
  for (const [k, v, strong] of p.totals) { const n = Number(v.replace(/,/g, '').split(' ')[0]); rows.push([{ v: k, s: strong ? 'sumtext' : 'label' }, Number.isFinite(n) && v ? { v: n, s: strong ? 'sum' : 'money' } : { v, s: 'text' }]) }
  for (const n of p.notes) if (n.text) rows.push([], [{ v: n.title, s: 'label' }, { v: n.text, s: 'text' }])
  return { name: p.number ?? p.title, rtl: p.lang === 'ar', widths: width, rows, header: header !== undefined && header < 14 ? header : undefined, filter, merge }
}
