import type { Measure, Op, Paper } from './paper.ts'
import { colName, columnWidth, type Look, type Picture, type Rule, type Sheet, type XCell } from './xlsx.ts'

/** The shipping bill as drivers know it: one frame above, a row for every item with empty boxes for what comes back, and the signatures. It runs from left to right in every language. */
export type Bill = {
  title: [string, string] // in Arabic on the left, in English on the right
  left: [string, string][]; mid: string; right: [string, string, boolean?][] // true: in red
  heads: string[]; under: [string, string]; rows: { cells: string[]; n: (number | null)[] }[]; note: string; total: [string, string]; ended?: [string, string, string] // ended: damaged, perished and returned in all, on the final bill
  out: string; back: string; signs: [string, string][] // who signs, going out and coming in alike, and the name if it is known
}
const INK = '#000000', RED = '#9c0006', BAND = '#ababab', STRIP = '#d0cece', MUTE = '#5b6b82'
const COLS = [31, 84, 19, 17, 21.5, 21.5, 22] // relative widths: code, description, load, unit, damage, perished, return
const ALL = COLS.reduce((a, c) => a + c, 0), Z = 9.5, PAD = 3 // Z: letters on A4, in points
/** How high an item is: a full page of items shrinks a little before it spills onto a second one. */
const itemHeight = (left: number, items: number, k: number) => Math.min(20 * k, Math.max(13 * k, left / Math.max(1, items)))
/** What stands under the items: note, totals and the signatures. */
const under = (b: Bill, z: number, k: number) => 12 + (b.note ? z * 1.5 : 0) + z * 1.5 + 8 + 10 + 12 * k + b.signs.length * 16 * k + 10
type Text = { bold?: boolean; align?: 'start' | 'end' | 'center'; color?: string }

export function billLayout(p: Paper & { bill: Bill }, W: number, H: number, m: Measure, ratio: number): { ops: Op[]; pages: number; size: [number, number] } {
  const b = p.bill, M = W < 450 ? 22 : 30, inner = W - 2 * M, k = Math.min(1.25, inner / 535), z = Z * k, ops: Op[] = [], floor = H - M - 14
  let page = 0, y = M
  const w = COLS.map((c) => (c / ALL) * inner), at = w.map((_, i) => w.slice(0, i).reduce((a, c) => a + c, 0))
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
  const high = 15.5 * k, rows = Math.max(b.left.length, b.right.length), r1 = at[1]!, r2 = at[5]!
  for (let i = 0; i < rows; i++) {
    const l = b.left[i], r = b.right[i], ty = y + i * high
    if (l) { text(l[0], PAD, r1 - 2 * PAD, ty, z - 1, { align: 'end' }); text(l[1], r1 + PAD, w[1]! - 2 * PAD, ty - 0.5, z) }
    if (!i && b.mid) text(b.mid, at[2]!, w[2]! + w[3]!, ty, z, { align: 'center' })
    if (r) { text(r[0], at[3]! - 6, r2 - at[3]! + 6 - PAD, ty, z - 1, { align: 'end' }); text(r[1], r2 + PAD, inner - r2 - 2 * PAD, ty, z, { color: r[2] ? RED : INK }); if (i < 2) rect(r2, ty + high - 2.5, inner - r2, 0.7) }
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
  const below = under(b, z, k) + 14, rh = itemHeight(floor - y - below, b.rows.length, k), size = Math.min(z, rh * 0.56)
  for (const r of b.rows) {
    if (y + rh > floor) { page++; y = M; head() }
    r.cells.forEach((s, i) => text(s, at[i]! + (i > 1 ? 2 : 0), w[i]! - 4, y + (rh - size * 1.25) / 2, size, { align: i > 1 ? 'center' : 'start' }))
    for (const i of [4, 5, 6]) rect(at[i]!, y, 0.9, rh)
    rect(inner - 0.9, y, 0.9, rh); y += rh; rect(0, y, inner, 0.7)
  }
  if (y + below > floor) { page++; y = M }
  y += 12
  if (b.note) { text(b.note, 2, inner - 4, y, z); y += z * 1.5 }
  text(b.total[0], at[1]!, w[1]! - PAD, y, z - 0.5, { align: 'end' }); text(b.total[1], at[2]!, w[2]!, y, z, { align: 'center' }); b.ended?.forEach((s, i) => text(s, at[4 + i]!, w[4 + i]!, y, z, { align: 'center' })); y += z * 1.5 + 8
  const box = y; y += 10
  rect(0.8, y, at[6]!, 12 * k, STRIP); text(b.out, PAD, inner * 0.4, y + 0.5, z - 0.5); text(b.back, at[2]! + PAD, w[2]! + 40, y + 0.5, z - 0.5); y += 12 * k
  for (const [a, name] of b.signs) { text(a, PAD, w[0]! - PAD, y + 3, z - 0.5); text(name, at[1]! + PAD, w[1]! - 2 * PAD, y + 3, z - 0.5, { bold: false }); text(a, at[2]! + PAD, w[2]! + 30, y + 3, z - 0.5); y += 16 * k; rect(0.8, y, at[6]!, 0.6) }
  y += 10; frame(box, y)
  for (let i = 0; i <= page; i++) ops.push({ k: 'text', page: i, x: M, y: H - M - 6, w: inner, s: `${p.printed} · ${p.page[0]} ${i + 1} ${p.page[1]} ${page + 1}`, size: 6.5, bold: false, align: 'end', color: MUTE })
  return { ops, pages: page + 1, size: [W, H] }
}

/** What turns the bill into a form to fill in: boxes to type in are tinted, and details that are not printed stand beside it. */
export type Fill = { more: [label: string, value: string, kind?: 'date' | 'whole'][]; free: (number | null)[]; batch: string[]; loaded?: boolean; lists: { sheet: string; items: number; routes: number } }
const TINT = '#fff8dc', SIDE = ['Free', 'Batch']

/** The same bill as a workbook: the sizes, lines, colours and logo of the printed page, with real numbers and a total that adds itself up. */
export function billSheet(p: Paper & { bill: Bill }, ratio = 1, fill?: Fill): Sheet {
  const b = p.bill, M = 30, inner = 595 - 2 * M, rows: XCell[][] = [], heights: number[] = [], merge: NonNullable<Sheet['merge']> = [], rules: Rule[] = [], pictures: Picture[] = [], w = COLS.map((c) => (c / ALL) * inner)
  const say = (v: string | number | null, o: Look = {}, f?: string): XCell => ({ v, s: { size: Z, bold: true, ...o }, ...(f && { f }) }), plain = { bold: false } as const
  const add = (h: number, cells: XCell[] = []) => { heights.push(h); return rows.push(cells) } // the number of the row, as Excel counts
  /** A row of the framed boxes: lines at both sides, and above or below when asked. */
  const framed = (h: number, edge = '', at: Record<number, XCell | undefined> = {}) => add(h, COLS.map((_, i): XCell => { const c = at[i] as { v: any; s: Look } | undefined, e = `${i === 0 ? 'l' : ''}${i === 6 ? 'r' : ''}${edge}${c?.s.edge ?? ''}`; return e || c ? { ...(c ?? { v: null }), s: { ...(c?.s ?? { size: Z }), ...(e && { edge: e }) } } : null }))
  const input = (o: Look): Look => (fill ? { ...o, fill: TINT } : o), date: Look = { format: 'yyyy-mm-dd' }

  const png = p.logo && p.image ? Uint8Array.from(atob(p.image.slice(p.image.indexOf(',') + 1)), (c) => c.charCodeAt(0)) : null
  if (png) { const lw = Math.min(150, 34 * ratio), lh = lw / ratio; pictures.push({ png, x: (inner - lw) / 2, y: 4 + (34 - lh) / 2, w: lw, h: lh }); framed(42, 't') }
  else if (p.company?.name && !/[\u0600-\u06ff]/.test(p.company.name)) { merge.push([rows.length, 7]); framed(20, 't', { 0: say(p.company.name, { size: Z + 2, align: 'center' }) }) }
  const beside = rows.length // what stands beside the frame starts here
  merge.push([rows.length, 7]); framed(3 + Z * 1.55, 'tb', { 0: say(b.title.join(' - '), { size: Z + 0.5, align: 'center', ltr: true }) }); framed(5)
  const first = rows.length
  for (let i = 0; i < Math.max(b.left.length, b.right.length); i++) {
    const l = b.left[i], r = b.right[i], no = rows.length, given = r?.[0] === 'Track NO' || r?.[0] === 'Delivery Date', day = !!fill && r?.[0] === 'Delivery Date'
    if (!i) merge.push([no, 4, 2])
    merge.push([no, 7, 5])
    const typed = (x: string | undefined) => !!x && ['Sales Code', 'Sales Man', 'Route'].includes(x), line = i < 2 ? 'b' : ''
    framed(15.5, '', { 0: say(l?.[0] ?? null, { size: Z - 1, align: 'right', indent: 1 }), 1: say(l?.[1] || null, typed(l?.[0]) ? input({ align: 'left', shrink: true, format: '@' }) : { align: 'left', shrink: true, format: '@' }), ...(!i && { 2: say(b.mid || null, input({ align: 'center', shrink: true })), 3: say(null, input({})) }),
      4: say(r?.[0] ?? null, { size: Z - 1, align: 'right', indent: 1 }), 5: say(day ? serial(r![1]) : r?.[1] || null, { ...(given ? input({}) : {}), align: 'left', shrink: true, edge: line, ...(r?.[2] && { color: RED }), ...(day ? date : { format: '@' }) }), 6: say(null, { ...(given ? input({}) : {}), edge: line }) })
    if (fill && l?.[0] === 'Route') rules.push({ at: `B${no + 1}`, list: `${fill.lists.sheet}!$E$2:$E$${fill.lists.routes + 1}` })
    if (day) rules.push({ at: `F${no + 1}`, type: 'date' })
  }
  framed(3, 'b'); add(6)
  add(10, COLS.map(() => say(null, { fill: BAND }))); add(12)
  const head = rows.length, two = b.heads.some((h) => h.includes('\n'))
  add(Z * (two ? 2.6 : 1.5), b.heads.map((h, i) => say(h, { size: Z - 1.5, align: i > 1 ? 'center' : 'left', ...(two && { wrap: true }) })))
  add(Z * 1.5, COLS.map((_, i) => say(i === 1 ? b.under[0] : i === 2 ? b.under[1] : null, { size: Z - 1.5, edge: 'b', ...(i > 1 && { align: 'center', shrink: true }) })))

  const noted = fill ? { ...b, note: ' ' } : b, h = itemHeight(842 - M - 14 - M - heights.reduce((a, x) => a + x, 0) - under(noted, Z, 1) - 14, b.rows.length, 1), size = Math.min(Z, Math.floor(h * 0.56 * 2) / 2), from = rows.length + 1, number = '#,##0.####', quiet = '#,##0.####;-#,##0.####;'
  for (const [y, r] of b.rows.entries()) {
    const no = rows.length + 1, crates = r.cells[0] === 'CRATES', open = !!fill && !crates, look = (n: string) => `IFERROR(VLOOKUP($A${no},${fill!.lists.sheet}!$A$2:$C$${fill!.lists.items + 1},${n},FALSE),"")`
    add(h, r.cells.map((s, i): XCell => {
      const o: Look = { size, edge: `b${i >= 4 ? 'l' : ''}${i === 6 ? 'r' : ''}`, align: i > 1 ? 'center' : 'left', shrink: true, ...(i === 0 ? { format: '@' } : i !== 1 && i !== 3 && { format: number }) }
      const box = i === 0 ? open && !fill!.loaded : i === 2 ? !!fill && !fill.loaded : i === 5 ? open : i > 3
      return say(r.n[i] ?? (s || null), box ? input(o) : o, open && (i === 1 || i === 3) ? look(i === 1 ? '2' : '3') : undefined)
    }))
    if (open) { rows[no - 1]!.push(null, say(fill!.free[y] || null, { size, fill: TINT, align: 'center', format: number }), say(fill!.batch[y] || null, { size, fill: TINT, shrink: true, format: '@' })) }
  }
  const to = rows.length, sum = (c: string) => `SUM(${c}${from}:${c}${to})`
  if (fill && to >= from) rules.push({ at: `C${from}:C${to} E${from}:G${to} I${from}:I${to}`, type: 'decimal' }, { at: `A${from + (b.rows[0]?.cells[0] === 'CRATES' ? 1 : 0)}:A${to}`, list: `${fill.lists.sheet}!$A$2:$A$${fill.lists.items + 1}` })
  add(12)
  if (noted.note) { merge.push([rows.length, 7]); add(Z * 1.5, [say(b.note || null, { align: 'left', shrink: true })]) }
  const note = rows.length
  add(Z * 1.5, [null, say(b.total[0], { size: Z - 0.5, align: 'right' }), say(Number(b.total[1]), { align: 'center', format: fill ? quiet : number }, sum('C')), null, ...['E', 'F', 'G'].map((c, i) => say(Number(b.ended?.[i] ?? 0), { align: 'center', format: b.ended ? number : quiet }, sum(c)))])
  add(8); framed(10, 't')
  const strip = (i: number, v: string | null = null) => say(v, { size: Z - 0.5, ...(i < 6 && { fill: STRIP }) })
  framed(12, '', Object.fromEntries(COLS.map((_, i) => [i, strip(i, i === 0 ? b.out : i === 2 ? b.back : null)])))
  for (const [a, name] of b.signs) framed(16, '', Object.fromEntries(COLS.map((_, i) => [i, say(i === 0 || i === 2 ? a : i === 1 ? name || null : null, { size: Z - 0.5, ...(i < 6 && { edge: 'b' }), ...(i === 1 && { ...plain, shrink: true, ...(a === 'Checker' ? input({}) : {}) }) })])))
  framed(10, 'b')

  if (fill) {
    const grey: Look = { size: Z - 1, bold: false, color: MUTE, align: 'right' }, put = (row: number, col: number, c: XCell) => { const r = rows[row]!; while (r.length < col) r.push(null); r[col] = c }
    put(beside, 8, say('Details that are not printed on the bill', { size: Z - 1, color: MUTE }))
    fill.more.forEach(([label, value, kind], i) => {
      const row = first + (i % 4), col = i < 4 ? 8 : 10; put(row, col, say(label, grey)); put(row, col + 1, say(kind === 'date' ? serial(value) : kind === 'whole' && value ? Number(value) : value || null, { fill: TINT, align: 'left', ...(kind === 'date' ? date : kind ? { format: '0' } : { format: '@', shrink: true }) }))
      if (kind) rules.push({ at: `${colName(col + 1)}${row + 1}`, type: kind })
      if (label === 'Note') rows[note - 1]![0] = say(value || '', { align: 'left', shrink: true }, `IF(${colName(col + 1)}${row + 1}="","",${colName(col + 1)}${row + 1})`)
    })
    SIDE.forEach((s, i) => put(head, 8 + i, say(s, { size: Z - 1.5, align: i ? 'left' : 'center' })))
  }
  const foot = `&R&"Arial,Regular"&6&K5B6B82${p.printed.replaceAll('&', '&&')} · ${p.page[0]} &P ${p.page[1]} &N`
  return { name: p.number ?? p.title, rtl: false, portrait: true, widths: [...w.map(columnWidth), ...(fill ? [2, 11, 22, 11, 26] : [])], rows, merge, rules, form: { heights, pictures, repeat: [head, head + 1], area: 7, foot, margin: M } }
}
/** A day as Excel keeps it. */
export const serial = (day: string) => (/^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(day) / 864e5 + 25569 : null)
