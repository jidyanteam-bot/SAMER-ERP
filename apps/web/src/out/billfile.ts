import { plain, tidy, type Page } from '../sheet.ts'

/** Shipping bills read back from a workbook: the template, a bill this system put out, or any sheet with the same words on it, whichever side it starts from. */
export type FileLine = { row: number; code: string; load: string; damage: string; perished: string; return: string; free: string; batch: string }
export type FileBill = { sheet: string; lines: FileLine[] } & Partial<Record<(typeof FIELDS)[number][0] | 'truck' | 'checker' | 'crates_out' | 'crates_back' | 'crates_damaged', string>>

const FIELDS = [
  ['number', 'serial no'], ['track_no', 'track no'], ['date', 'delivery date', 'date'], ['sales_code', 'sales code'], ['salesperson', 'sales man', 'text'], ['route', 'route'],
  ['trip', 'trip'], ['driver', 'driver'], ['seal_no', 'seal no'], ['expected_date', 'arrival date', 'date'], ['back_date', 'return date', 'date'], ['note', 'note'],
] as const
const HEADS = { code: 'code', load: 'load', damage: 'damage', perished: 'perished', return: 'return', free: 'free', batch: 'batch' } as const
const LABELS = new Set<string>([...FIELDS.map((f) => f[1]), 'division', 'document status', 'details that are not printed on the bill'])

/** The bills of a workbook; sheets that hold something else are left out. */
export function readBills(pages: Page[]): FileBill[] {
  const out: FileBill[] = []
  for (const { name, rows } of pages) {
    const top = rows.findIndex((r) => { const w = r.cells.map(plain); return (['code', 'load', 'return', 'damage'] as const).every((h) => w.includes(h)) })
    if (top < 0) continue
    const words = rows[top]!.cells.map(plain), col = Object.fromEntries(Object.entries(HEADS).map(([k, h]) => [k, words.indexOf(h)])) as Record<keyof typeof HEADS, number>
    const step = col.code < col.return ? 1 : -1, b: FileBill = { sheet: name, lines: [] }, wide = Math.max(...rows.slice(0, top).map((r) => r.cells.length), 0)
    let truck = ''
    for (const r of rows.slice(0, top)) {
      const taken = new Set<number>()
      for (let i = 0; i < r.cells.length; i++) {
        const f = FIELDS.find((x) => x[1] === plain(r.cells[i]!))
        if (LABELS.has(plain(r.cells[i]!))) taken.add(i)
        if (!f) { if (plain(r.cells[i]!) === 'division') taken.add(i + step); continue }
        for (let j = i + step; j >= 0 && j < wide; j += step) { // the value stands next to its label, before the next one
          const v = (r.cells[j] ?? '').trim()
          if (LABELS.has(plain(v))) break
          if (v) { b[f[0]] ??= tidy(v, f[2] === 'date' ? 'date' : undefined); taken.add(j); break }
          if (Math.abs(j - i) > 1) break
        }
      }
      // the size of the truck has no label: it stands alone in the row of the serial number
      if (!truck && r.cells.some((c) => plain(c) === 'serial no')) truck = r.cells.find((c, i) => c.trim() && !taken.has(i))?.trim() ?? ''
    }
    if (truck) b.truck = truck
    let at = top + 1
    for (; at < rows.length; at++) {
      const { n, cells } = rows[at]!, get = (k: keyof typeof HEADS, number = true) => (col[k] < 0 ? '' : tidy(cells[col[k]] ?? '', number ? 'number' : undefined)), said = cells.map(plain)
      if (said.includes('total') || said.includes('load out')) break
      const code = get('code', false)
      if (!['load', 'damage', 'perished', 'return'].some((k) => get(k as 'load'))) continue // an empty line, a note
      if (!code && said.includes('route')) continue // the second line of the headings
      if (said.some((w) => w === 'crates')) { b.crates_out = get('load'); b.crates_back = get('return'); b.crates_damaged = get('damage'); if (Number(get('perished'))) b.crates_damaged = String(Number(b.crates_damaged || 0) + Number(get('perished'))); continue }
      b.lines.push({ row: n, code, load: get('load'), damage: get('damage'), perished: get('perished'), return: get('return'), free: get('free'), batch: get('batch', false) })
    }
    const sign = rows.slice(at).find((r) => r.cells.some((c) => plain(c) === 'checker'))
    if (sign && step === 1) { const i = sign.cells.findIndex((c) => plain(c) === 'checker'), v = (sign.cells[i + 1] ?? '').trim(); if (v && plain(v) !== 'checker') b.checker = v }
    out.push(b)
  }
  return out
}
