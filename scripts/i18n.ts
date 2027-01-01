/** Reads the source of the screens and of the server, and lists text that exists in one language only. `node scripts/i18n.ts` prints it. */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { parseSync } from 'rolldown/utils'

const ROOT = new URL('../apps/', import.meta.url).pathname, AR = /[\u0600-\u06ff]/, HOLE = '\u0001'
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(`${d}/${f}`).isDirectory() ? walk(`${d}/${f}`) : /\.tsx?$/.test(f) ? [`${d}/${f}`] : []))
const text = (n: any): string | null => (n?.type === 'Literal' && typeof n.value === 'string' ? n.value : n?.type === 'TemplateLiteral' ? n.quasis.map((q: any) => q.value.cooked).join(HOLE) : null)
/** Words that stay Latin inside Arabic text: codes, formats and names of standards. */
const LATIN = /^(PDF|Excel|CSV|JSON|XML|EDI|XLSX|QR|SKU|UPC|EAN|GTIN|GS|SSCC|FEFO|FIFO|GRN|STO|RTV|RMA|PR|PO|KD|ABC|XYZ|AQL|ISO|OFX|CAMT|IBAN|SWIFT|VAT|ZATCA|WPS|SIF|SMTP|TOTP|API|URL|HTTPS|MIGO|Ctrl|Shift|Alt|Enter|Tab|Esc|SAMER|ERP|BOM|MRP|CRM|SAR|SDG|USD|EUR|GBP|AED|QAR|KWD|BHD|OMR|JOD|EGP|TRY|JPY|CNY|CHF|CAD|IP|ID|Code|DESADV|ORDERS|INVOIC|X12|EDIFACT|ASN|TLV|Depot|SO|A4|A5|Letter|POS|Windows|Android|Google|Microsoft|Authenticator|MB|KB|TBD|GB|IFRS|SQL|LIFO|kg|mm|cm|Net|DN|INV|MO|JE|CN|RES|example|com|www|http|https|smtp|localhost|YYYY|DD|NEW|ALL|INCOTERMS|sara|company)$/i
export type Finding = { at: string; text: string }
export function audit() {
  const out = { mixed: [] as Finding[], untranslated: [] as Finding[], alone: [] as Finding[], bare: [] as Finding[] }, pairsFound = { n: 0 }
  for (const side of ['web/src', 'api/src']) for (const f of walk(ROOT + side)) {
    if (/\/(demo|seed)\.ts$/.test(f)) continue
    const source = readFileSync(f, 'utf8'), { program, errors } = parseSync(f, source) as any, at = (n: any) => `${f.replace(ROOT, '')}:${source.slice(0, n.start).split('\n').length}`, done = new Set<any>()
    if (errors?.length) throw new Error(`${f}: ${errors[0].message}`)
    const pair = (a: any, b: any) => {
      done.add(a); done.add(b); pairsFound.n++; const x = text(a)!, y = text(b)!
      if (AR.test(y.replaceAll(HOLE, '')) || (!y.trim() && x.trim())) out.untranslated.push({ at: at(a), text: `${x} | ${y}` })
      const latin = (x.replaceAll(HOLE, ' ').match(/[A-Za-z][A-Za-z]{2,}/g) ?? []).filter((w) => !LATIN.test(w)); if (latin.length) out.mixed.push({ at: at(a), text: x })
    }
    const list = (l: any[]) => { for (let i = 0; i + 1 < l.length; i++) { const a = text(l[i]), b = text(l[i + 1]); if (a !== null && b !== null && AR.test(a) && !done.has(l[i])) pair(l[i], l[i + 1]) } }
    const each = (n: any, fn: (n: any) => void): void => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach((x) => each(x, fn)); if (typeof n.type === 'string') fn(n); for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') each(n[k], fn) }
    each(program, (n) => {
      if (n.type === 'ArrayExpression') list(n.elements); if (n.type === 'CallExpression' || n.type === 'NewExpression') list(n.arguments)
      if (n.type === 'ConditionalExpression' && text(n.consequent) !== null && text(n.alternate) !== null && AR.test(text(n.consequent)!) && !AR.test(text(n.alternate)!)) pair(n.consequent, n.alternate)
      if (n.type === 'ObjectExpression') { const g = (k: string) => n.properties.find((p: any) => (p.key?.name ?? p.key?.value) === k)?.value, a = g('ar'), b = g('en'); if (a && b) { done.add(a); done.add(b) } }
    })
    each(program, (n) => {
      const s = text(n); if (s !== null && AR.test(s) && !done.has(n)) out.alone.push({ at: at(n), text: s.replaceAll(HOLE, '…').replace(/\s+/g, ' ').slice(0, 160) })
      if (n.type === 'JSXText' && /[A-Za-z\u0600-\u06ff]{2}/.test(n.value)) out.bare.push({ at: at(n), text: n.value.trim() })
      if (n.type === 'JSXAttribute' && ['title', 'placeholder', 'aria-label', 'alt', 'label'].includes(n.name.name) && text(n.value) && /[A-Za-z\u0600-\u06ff]{2}/.test(text(n.value)!)) out.bare.push({ at: at(n), text: text(n.value)! })
    })
  }
  return { ...out, pairs: pairsFound.n }
}
if (import.meta.main) { const { pairs, ...r } = audit(); console.log(`${pairs} translated texts`); for (const [k, v] of Object.entries(r)) { console.log(`\n== ${k} ${v.length}`); v.forEach((x) => console.log(x.at, x.text)) } }
