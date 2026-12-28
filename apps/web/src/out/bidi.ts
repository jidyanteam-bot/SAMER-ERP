/** Splits a line of mixed Arabic and Latin text into runs, in the order they appear on paper from left to right. */
export type Run = { text: string; rtl: boolean }
const AR = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/, LTR = /[A-Za-z\u00c0-\u024f\u0370-\u052f]/, DIGIT = /[0-9]/, EDGE = /[.,:/+\-%#$€£]/
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' }
export const isArabic = (s: string) => AR.test(s)

/** Which way a text reads: a line keeps the direction of its paper unless it is wholly in the other language or starts with it. */
export const reads = (s: string, rtl: boolean) => (rtl ? AR.test(s) || !LTR.test(s) : AR.test(s) && ![...s].slice(0, [...s].findIndex((c) => AR.test(c))).some((c) => LTR.test(c)))

export function runs(line: string, base: boolean): Run[] {
  const c = [...line.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')]
  // R: Arabic, L: Latin, N: number, '': decided by the neighbours
  const kind = c.map((x) => (AR.test(x) && !/[\u0660-\u0669\u06f0-\u06f9]/.test(x) ? 'R' : LTR.test(x) ? 'L' : DIGIT.test(x) || /[\u0660-\u0669]/.test(x) ? 'N' : ''))
  // a separator inside a number, code or date belongs to it: 1,234.50 · SO-2026-00001 · 2026-03-10
  for (let i = 1; i < c.length - 1; i++) if (!kind[i] && EDGE.test(c[i]!) && 'LN'.includes(kind[i - 1] || 'x') && 'LN'.includes(kind[i + 1] || 'x')) kind[i] = 'N'
  for (let i = 0; i < c.length; i++) if (!kind[i] && /[-+]/.test(c[i]!) && kind[i + 1] === 'N' && (i === 0 || /[\s(]/.test(c[i - 1]!))) kind[i] = 'N'
  for (let i = c.length - 1; i > 0; i--) if (!kind[i] && /[%°]/.test(c[i]!) && kind[i - 1] === 'N') kind[i] = 'N'
  const dir = kind.map((k) => (k === 'R' ? true : k ? false : null)) as (boolean | null)[]
  for (let i = 0; i < c.length;) {
    if (dir[i] !== null) { i++; continue }
    let j = i
    while (j < c.length && dir[j] === null) j++
    const before = i ? dir[i - 1]! : base, after = j < c.length ? dir[j]! : base
    for (; i < j; i++) dir[i] = before === after ? before : base
  }
  const out: Run[] = []
  for (let i = 0; i < c.length; i++) {
    const last = out.at(-1), ch = dir[i] ? MIRROR[c[i]!] ?? c[i]! : c[i]!
    if (last && last.rtl === dir[i]) last.text += ch; else out.push({ text: ch, rtl: dir[i]! })
  }
  return base ? out.reverse() : out
}
/** Keeps dates, times and document numbers whole when a browser sets them after Arabic text: 2026-03-10 would otherwise turn round. */
export const upright = (s: string) => (AR.test(s) ? s.replace(/[A-Za-z0-9]+(?:[-/:.,][A-Za-z0-9]+)+/g, '\u2066$&\u2069') : s)
