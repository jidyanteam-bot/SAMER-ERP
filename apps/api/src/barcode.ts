/** UPC-A, EAN-8/13 and GTIN-14 carry a check digit; other codes (letters, other lengths) are internal and accepted as they are. */
export function validGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return true
  const d = [...code].map(Number), check = d.pop()!
  return (10 - (d.reverse().reduce((s, x, i) => s + x * (i % 2 ? 1 : 3), 0) % 10)) % 10 === check
}

export type Scan = { code: string; lot?: string; expiry?: string; count?: number }
const FIXED: Record<string, number> = { '00': 18, '01': 14, '02': 14, '11': 6, '13': 6, '15': 6, '17': 6, '20': 2 }
/** Plain barcodes pass through; GS1-128 / GS1 DataMatrix also yields batch, expiry and count. */
export function parseScan(raw: string): Scan {
  const s = raw.trim().replace(/^\](C1|d2|e0|Q3)/, '') // scanner symbology prefix
  const ai = new Map<string, string>()
  if (s.startsWith('(')) for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) ai.set(m[1]!, m[2]!.trim())
  else if (/^(01|02)\d{14}./.test(s) || s.includes('\x1d')) {
    for (let i = 0; i < s.length;) {
      if (s[i] === '\x1d') { i++; continue }
      const id = s.slice(i, i + 2), len = FIXED[id]
      if (!len && !['10', '21', '30', '37'].includes(id)) return { code: s } // not a GS1 string we understand
      const end = len ? i + 2 + len : s.indexOf('\x1d', i) < 0 ? s.length : s.indexOf('\x1d', i)
      ai.set(id, s.slice(i + 2, end))
      i = end
    }
  }
  const code = ai.get('01') ?? ai.get('02')
  if (!code) return { code: s }
  const x = ai.get('17') ?? ai.get('15'), count = Number(ai.get('37') ?? ai.get('30'))
  return { code, ...(ai.get('10') && { lot: ai.get('10') }), ...(x && /^\d{6}$/.test(x) && gsDate(x)), ...(count > 0 && { count }) }
}
function gsDate(x: string): { expiry?: string } { // YYMMDD; day 00 means the last day of the month
  const y = 2000 + Number(x.slice(0, 2)), m = Number(x.slice(2, 4)), d = Number(x.slice(4))
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return m < 1 || m > 12 || d > last ? {} : { expiry: `${y}-${x.slice(2, 4)}-${String(d || last).padStart(2, '0')}` }
}
