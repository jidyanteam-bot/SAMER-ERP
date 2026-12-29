import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { audit } from '../../../scripts/i18n.ts'

Object.assign(globalThis, { localStorage: { getItem: () => null }, window: globalThis, document: {} })
const { english, localize } = await import('../src/system.ts'), found = audit(), show = (l: { at: string; text: string }[]) => l.map((x) => `${x.at} ${x.text}`).join('\n')

test('no text on a screen is written in one language only', () => {
  assert.ok(found.pairs > 3000)
  assert.equal(show(found.bare.filter((x) => !/^(Excel|CSV|PDF|EDI|XML|QR|EDI DESADV|UNB\+.*|SAMER ·|Ctrl \/)$/.test(x.text))), '')
  // Word lists of the number writer and of the import wizard, and suggestions a person can overwrite, are Arabic on purpose
  assert.equal(show(found.untranslated.filter((x) => !/words\.ts|import\.tsx|resources\.tsx:\d+ .*راتب|العربية/.test(`${x.at} ${x.text}`) && !/راتب|سكن|فواتير|تعليم|ترفيه/.test(x.text))), '')
  const ours = found.alone.filter((x) => x.at.startsWith('web/') && !/words\.ts|import\.tsx|sheet\.ts|system\.ts|work\.tsx/.test(x.at) && !/^(العربية|قطعة|كرتون|الموقع|صفحة|، )$/.test(x.text)); assert.equal(show(ours), '')
})
test('Arabic texts carry no stray English words', () => assert.equal(show(found.mixed.filter((x) => !/GLN|VATEX|APK|xls|tracking|track\?id/.test(x.text))), ''))
test('what the server writes into entries has an English form', () => {
  const memos = new Set<string>(), dir = new URL('../../api/src/', import.meta.url)
  for (const f of readdirSync(new URL('modules/', dir))) for (const m of readFileSync(new URL(`modules/${f}`, dir), 'utf8').matchAll(/memo: `([^`]*[\u0600-\u06ff][^`]*)`/g)) {
    const both = /^\$\{[^}]*\? '([^']+)' : '([^']+)'\}(.*)$/.exec(m[1]!); for (const s of both ? [both[1]! + both[3], both[2]! + both[3]] : [m[1]!]) memos.add(s.replace(/\$\{(month|year|run\.month)[^}]*\}/g, '7').replace(/\$\{[^}]*(name|description|reason|purpose|equipment|target|party)[^}]*\}/g, 'X').replace(/\$\{[^}]*\}/g, 'AB-1'))
  }
  assert.ok(memos.size > 20); for (const m of memos) assert.doesNotMatch(english(m), /[\u0600-\u06ff]/, m)
})
test('server words: sites, units, roles; typed names stay', () => {
  assert.equal(english('المستودع الرئيسي – محجوز (تالف/منتهي)'), 'Main warehouse – blocked (damaged/expired)'); assert.equal(english('استلام GRN-2026-00001 — PO-2026-00002'), 'Goods receipt GRN-2026-00001 — PO-2026-00002')
  assert.equal(english('عكس JE-2026-00001: فاتورة INV-2026-00003'), 'Reversal of JE-2026-00001: Invoice INV-2026-00003'); assert.equal(english('فاتورة الكهرباء'), 'فاتورة الكهرباء')
  assert.deepEqual(localize({ rows: [{ uom: 'كرتون', name: 'شركة النور' }] }), { rows: [{ uom: 'كرتون', uom_en: 'carton', name: 'شركة النور' }] })
})
test('every state and type of the database has a name in both languages', () => {
  const words = readFileSync(new URL('../src/lib.tsx', import.meta.url), 'utf8'), known = new Set([...words.slice(words.indexOf('export const STATUS')).matchAll(/(\w+): \['/g)].map((m) => m[1]!)), sql = readdirSync(new URL('../../api/migrations/', import.meta.url)).map((f) => readFileSync(new URL(`../../api/migrations/${f}`, import.meta.url), 'utf8')).join('\n'), missing = new Set<string>()
  for (const m of sql.matchAll(/\b(status|kind|type|origin|purpose|reason|priority|stage|method|every|sampling|direction)\b[^,;\n]*?check \(\w+ in \(([^)]*)\)/g)) for (const v of m[2]!.matchAll(/'(\w+)'/g)) if (!known.has(v[1]!)) missing.add(`${m[1]}: ${v[1]}`)
  assert.deepEqual([...missing], [])
})
