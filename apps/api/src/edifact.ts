import { D, fail, type Num } from './core.ts'
import type { Row } from './db.ts'

// UN/EDIFACT D.96A with the EANCOM subset retailers use. UNOC is Latin only; UNOW carries UTF-8, which Arabic names need.
const escape = (v: unknown) => String(v ?? '').replace(/[?'+:]/g, '?$&').replace(/[\r\n]+/g, ' ')
type El = string | number | (string | number | null | undefined)[] | null | undefined
const seg = (tag: string, ...els: El[]) => {
  const parts = els.map((e) => (Array.isArray(e) ? e.map(escape).join(':').replace(/:+$/, '') : escape(e)))
  while (parts.length && parts.at(-1) === '') parts.pop()
  return [tag, ...parts].join('+')
}
const ymd = (d: string) => d.replace(/-/g, '')
const n = (v: Num) => D(v).toString()

function message(type: string, ref: number, from: Row, to: Row, body: string[]) {
  const now = new Date().toISOString(), segs = [seg('UNH', ref, [type, 'D', '96A', 'UN', type === 'INVOIC' ? 'EAN008' : type === 'DESADV' ? 'EAN007' : 'EAN008']), ...body]
  return [`UNA:+.? `, seg('UNB', ['UNOW', 4], [from.gln || from.tax_number || from.name, from.gln ? 14 : null], [to.gln || to.tax_number || to.name, to.gln ? 14 : null], [now.slice(2, 10).replace(/-/g, ''), now.slice(11, 16).replace(':', '')], ref),
    ...segs, seg('UNT', segs.length + 1, ref), seg('UNZ', 1, ref)].join("'\n") + "'\n"
}
const nad = (q: string, p: Row) => seg('NAD', q, p.gln ? [p.gln, null, 9] : null, null, String(p.name).slice(0, 35))
const lin = (i: number, l: Row) => [seg('LIN', i + 1, null, l.barcode ? [l.barcode, 'EN'] : null), seg('PIA', 1, [l.sku, 'SA']), seg('IMD', 'F', null, [null, null, null, String(l.name).slice(0, 35)])]

/** ORDERS: our purchase order, for the supplier's system. */
export const orders = (o: Row, lines: readonly Row[], us: Row, them: Row) => message('ORDERS', o.id, us, them, [
  seg('BGM', 220, o.number, 9), seg('DTM', [137, ymd(o.date), 102]), ...(o.expected_date ? [seg('DTM', [2, ymd(o.expected_date), 102])] : []), nad('BY', us), nad('SU', them), seg('CUX', [2, o.currency, 9]),
  ...lines.flatMap((l, i) => [...lin(i, l), seg('QTY', [21, n(l.qty)]), seg('PRI', ['AAA', n(l.price)])]), seg('UNS', 'S'), seg('CNT', [2, lines.length]),
])
/** DESADV: what is on its way to the customer, with batches and expiry dates. */
export const desadv = (s: Row, lines: readonly Row[], us: Row, them: Row) => message('DESADV', s.id, us, them, [
  seg('BGM', 351, s.number, 9), seg('DTM', [137, ymd(s.date), 102]), seg('RFF', ['ON', s.customer_ref || s.order_number]), nad('SU', us), nad('BY', them), seg('CPS', 1),
  ...lines.flatMap((l, i) => [...lin(i, l), seg('QTY', [12, n(l.qty)]), ...(l.lots ?? []).flatMap((x: Row) => [seg('PCI', 17), ...(x.expiry ? [seg('DTM', [36, ymd(x.expiry), 102])] : []), seg('GIN', 'BX', x.code)])]), seg('CNT', [2, lines.length]),
])
/** INVOIC: invoice (380) or credit note (381). */
export const invoic = (i: Row, lines: readonly Row[], us: Row, them: Row) => message('INVOIC', i.id, us, them, [
  seg('BGM', i.kind === 'credit' ? 381 : 380, i.number, 9), seg('DTM', [137, ymd(i.date), 102]), ...(i.order_ref ? [seg('RFF', ['ON', i.order_ref])] : []), nad('SU', us), seg('RFF', ['VA', us.tax_number]), nad('BY', them), ...(them.tax_number ? [seg('RFF', ['VA', them.tax_number])] : []), seg('CUX', [2, i.currency, 4]), seg('PAT', 1), seg('DTM', [13, ymd(i.due_date), 102]),
  ...lines.flatMap((l, k) => [...lin(k, l), seg('QTY', [47, n(l.qty)]), seg('MOA', [203, l.net]), seg('PRI', ['AAA', n(l.price)]), seg('TAX', 7, 'VAT', null, null, [null, null, null, n(l.tax_rate)], D(l.tax_rate).gt(0) ? 'S' : 'Z')]),
  seg('UNS', 'S'), seg('CNT', [2, lines.length]), seg('MOA', [79, i.subtotal]), seg('MOA', [124, i.tax_total]), seg('MOA', [77, i.total]),
])

/** Splits an interchange into segments of elements of components, honouring the release character and a UNA header. */
export function parse(text: string): string[][][] {
  let t = text.replace(/^\uFEFF/, '').trim(), [comp, el, rel, end] = [':', '+', '?', "'"]
  if (t.startsWith('UNA')) { comp = t[3]!; el = t[4]!; rel = t[6]!; end = t[8]!; t = t.slice(9) }
  const out: string[][][] = []
  let s: string[][] = [['']]
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!
    if (c === rel && rel !== ' ') { s.at(-1)![s.at(-1)!.length - 1] += t[++i] ?? ''; continue }
    if (c === end) { out.push(s); s = [['']]; continue }
    if (c === el) s.push([''])
    else if (c === comp) s.at(-1)!.push('')
    else if ((c !== '\n' && c !== '\r') || s.length > 1) s.at(-1)![s.at(-1)!.length - 1] += c
  }
  return out
}
type EdiOrder = { number: string; date: string; expected: string | null; buyer: { gln: string; name: string }; currency: string | null; lines: { ean: string; sku: string; name: string; qty: string; price: string | null }[] }
/** Reads ORDERS messages sent by customers. */
export function parseOrders(text: string): EdiOrder[] {
  const out: EdiOrder[] = []
  let o: EdiOrder | null = null
  const date = (v = '') => (/^\d{8}/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null)
  for (const s of parse(text)) {
    const [tag] = s[0]!, line = o?.lines.at(-1)
    if (tag === 'UNH') { if (s[2]?.[0] !== 'ORDERS') fail(`نوع الرسالة ${s[2]?.[0]} غير مدعوم؛ المطلوب ORDERS`, `Message type ${s[2]?.[0]} is not supported; ORDERS expected`); o = { number: '', date: '', expected: null, buyer: { gln: '', name: '' }, currency: null, lines: [] }; out.push(o) }
    if (!o) continue
    if (tag === 'BGM') o.number = s[2]?.[0] ?? ''
    if (tag === 'DTM' && !line) { if (s[1]?.[0] === '137') o.date = date(s[1][1]) ?? ''; if (['2', '63', '64'].includes(s[1]?.[0] ?? '')) o.expected = date(s[1]![1]) }
    if (tag === 'NAD' && s[1]?.[0] === 'BY') o.buyer = { gln: s[2]?.[0] ?? '', name: (s[4]?.[0] || s[3]?.[0]) ?? '' }
    if (tag === 'CUX') o.currency = s[1]?.[1] ?? null
    if (tag === 'LIN') o.lines.push({ ean: s[3]?.[0] ?? '', sku: '', name: '', qty: '', price: null })
    if (tag === 'PIA' && line) for (const e of s.slice(2)) if (e[1] === 'SA') line.sku = e[0]!
    if (tag === 'IMD' && line) line.name = s[3]?.[3] ?? ''
    if (tag === 'QTY' && line && s[1]?.[0] === '21') line.qty = s[1][1] ?? ''
    if (tag === 'PRI' && line && ['AAA', 'AAB'].includes(s[1]?.[0] ?? '')) line.price = s[1]![1] ?? null
  }
  return out.length ? out : fail('لا توجد رسالة ORDERS في الملف', 'The file has no ORDERS message')
}
