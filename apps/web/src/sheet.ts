/** Reads the first sheet of an Excel workbook, or a CSV file, into rows of text. Nothing is sent anywhere: the file is opened in the browser. */
export async function readSheet(name: string, data: ArrayBuffer): Promise<string[][]> {
  const b = new Uint8Array(data)
  if (b[0] === 0x50 && b[1] === 0x4b) return (await readXlsx(b, true))[0]!.rows.map((x) => x.cells)
  if (b[0] === 0xd0 && b[1] === 0xcf && !/\.xls$/i.test(name)) throw new Error('locked') // an encrypted workbook is no zip
  if (/\.xls$/i.test(name)) throw new Error('old-xls')
  let text: string
  try { text = new TextDecoder(b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : 'utf-8', { fatal: true }).decode(b) } catch { text = new TextDecoder('windows-1256').decode(b) } // what older Arabic Excel saves
  return parseCsv(text)
}

/** One sheet of a workbook; `n` is the number of a row as Excel shows it. */
export type Page = { name: string; rows: { n: number; cells: string[] }[] }
/** Every sheet of a workbook. */
export async function readBook(name: string, data: ArrayBuffer): Promise<Page[]> {
  const b = new Uint8Array(data)
  if (b[0] === 0x50 && b[1] === 0x4b) return readXlsx(b, false)
  return [{ name, rows: (await readSheet(name, data)).map((cells, i) => ({ n: i + 1, cells })) }]
}

export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\ufeff/, ''), first = s.slice(0, s.search(/\r?\n|$/)), sep = [',', ';', '\t', '،'].map((c) => [first.split(c).length, c] as const).sort((a, b) => b[0] - a[0])[0]![1]
  const rows: string[][] = [], push = () => { row.push(cell); cell = '' }, line = () => { push(); if (row.some((c) => c.trim())) rows.push(row); row = [] }
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++ } else quoted = false }
    else if (c === '"' && !cell) quoted = true
    else if (c === sep) push()
    else if (c === '\n') line()
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) line()
  return rows
}

async function unzip(b: Uint8Array): Promise<(name: string) => Promise<string | undefined>> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), files = new Map<string, [at: number, size: number, method: number]>()
  let end = b.length - 22
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw new Error('not-zip')
  for (let n = v.getUint16(end + 10, true), p = v.getUint32(end + 16, true); n > 0; n--) {
    const len = v.getUint16(p + 28, true)
    files.set(new TextDecoder().decode(b.subarray(p + 46, p + 46 + len)), [v.getUint32(p + 42, true), v.getUint32(p + 20, true), v.getUint16(p + 10, true)])
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true)
  }
  return async (name) => {
    const f = files.get(name)
    if (!f) return undefined
    const start = f[0] + 30 + v.getUint16(f[0] + 26, true) + v.getUint16(f[0] + 28, true), raw = b.slice(start, start + f[1])
    if (f[2] === 0) return new TextDecoder().decode(raw)
    const out = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), parts: Uint8Array[] = []
    for (let total = 0; ;) { const { done, value } = await out.read(); if (done) break; if ((total += value.length) > 100e6) throw new Error('too-big'); parts.push(value) } // a tiny file can unpack to gigabytes
    return new Blob(parts as BlobPart[]).text()
  }
}
async function readXlsx(b: Uint8Array, firstOnly: boolean): Promise<Page[]> {
  const file = await unzip(b), xml = async (name: string) => { const s = await file(name); return s === undefined ? null : new DOMParser().parseFromString(s, 'application/xml') }
  const all = (n: Document | Element, tag: string) => [...n.getElementsByTagNameNS('*', tag)]
  const book = await xml('xl/workbook.xml'), rels = await xml('xl/_rels/workbook.xml.rels')
  if (!book) throw new Error('not-xlsx')
  const said = (n: Element) => all(n, 't').filter((x) => x.parentElement?.localName !== 'rPh').map((x) => x.textContent).join('')
  const strings = await xml('xl/sharedStrings.xml').then((d) => (d ? all(d, 'si').map(said) : []))
  const shift = ['1', 'true'].includes(all(book, 'workbookPr')[0]?.getAttribute('date1904') ?? '') ? 1462 : 0
  // a cell is a date when its style says so
  const styles = await xml('xl/styles.xml'), codes = new Map(styles ? all(styles, 'numFmt').map((n) => [n.getAttribute('numFmtId'), n.getAttribute('formatCode') ?? '']) : [])
  const xfs = styles ? all(styles, 'cellXfs').flatMap((x) => all(x, 'xf')) : [], dated = xfs.map((x) => { const f = x.getAttribute('numFmtId') ?? '0', n = Number(f), c = (codes.get(f) ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''); return (n >= 14 && n <= 22) || (n >= 27 && n <= 36) || (n >= 50 && n <= 58) || /[yd]/i.test(c) })
  const pages: Page[] = []
  for (const x of all(book, 'sheet').slice(0, firstOnly ? 1 : 200)) {
    const id = [...x.attributes].find((a) => a.localName === 'id' && a.name !== 'sheetId')?.value, target = rels && all(rels, 'Relationship').find((r) => r.getAttribute('Id') === id)?.getAttribute('Target')
    const sheet = await xml(target ? (target.startsWith('/') ? target.slice(1) : `xl/${target}`) : 'xl/worksheets/sheet1.xml')
    if (!sheet) { if (firstOnly) throw new Error('not-xlsx'); continue } // a chart has a tab of its own but no cells
    const rows: Page['rows'] = []
    for (const [i, r] of all(sheet, 'row').entries()) {
      const row: string[] = []
      for (const c of all(r, 'c')) {
        const col = [...(c.getAttribute('r') ?? '').replace(/\d/g, '')].reduce((n, x) => n * 26 + x.charCodeAt(0) - 64, 0) - 1, type = c.getAttribute('t'), v = all(c, 'v')[0]?.textContent ?? ''
        row[col < 0 ? row.length : col] = type === 's' ? strings[Number(v)] ?? '' : type === 'inlineStr' ? said(c) : type === 'e' ? '' : type === 'b' ? (v === '1' ? 'true' : 'false') : !type || type === 'n' ? (v && dated[Number(c.getAttribute('s') ?? -1)] ? fromSerial(Number(v) + shift) : plainNumber(v)) : v
      }
      const full = Array.from(row, (x) => x ?? '')
      if (full.some((x) => x.trim())) rows.push({ n: Number(r.getAttribute('r')) || i + 1, cells: full })
    }
    pages.push({ name: x.getAttribute('name') ?? '', rows })
  }
  if (!pages.length) throw new Error('not-xlsx')
  return pages
}
export const fromSerial = (n: number) => new Date(Math.round((Math.floor(n) - 25569) * 864e5)).toISOString().slice(0, 10)
/** Excel stores 0.1+0.2 with all its digits and long codes as 9.66E+11. */
const plainNumber = (v: string) => (v === '' || !Number.isFinite(Number(v)) ? v : Number.isInteger(Number(v)) ? BigInt(Number(v)).toString() : String(Number(Number(v).toPrecision(15))))

export type Column = { key: string; label: [string, string]; also?: string[]; type?: 'date' | 'number'; required?: boolean; sample?: string }
const digits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
/** A cell as the server wants it: 1,234.50 and ١٢٣ become numbers, 31/12/2026 a date. */
export function tidy(raw: string, type?: 'date' | 'number'): string {
  const s = raw.trim()
  if (!type || !s) return s
  const d = digits(s)
  if (type === 'number') return d.replace(/[,٬\s\u00a0]|ر\.?س\.?|ج\.?س\.?|SAR|SDG|USD|\$/gi, '').replace('٫', '.')
  if (/^\d{5}(\.\d+)?$/.test(d)) return fromSerial(Number(d))
  const named = /^(\d{1,2})[/ .-]([a-z]{3})[a-z]*[/ .-](\d{4})$/i.exec(d), month = named ? ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(named[2]!.toLowerCase()) + 1 : 0 // 30/Dec/2026, as on the shipping bill
  if (month) return `${named![3]}-${String(month).padStart(2, '0')}-${named![1]!.padStart(2, '0')}`
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(d), y = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:[T ].*)?$/.exec(d)
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`
  return y ? `${y[1]}-${y[2]!.padStart(2, '0')}-${y[3]!.padStart(2, '0')}` : d
}
export const plain = (s: string) => s.toLowerCase().replace(/[\u064b-\u0652ـ*:]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[\s_.()/-]+/g, ' ').trim()
/** Which column of the file is which field, by its heading in either language; each is used once. */
export function match(head: string[], cols: Column[]): (string | '')[] {
  const free = new Set(cols.map((c) => c.key)), names = cols.map((c) => [c.key, [c.key, ...c.label, ...(c.also ?? [])].map(plain)] as const)
  return head.map((h) => { const k = names.find(([key, n]) => free.has(key) && n.includes(plain(h)))?.[0] ?? ''; free.delete(k); return k })
}
