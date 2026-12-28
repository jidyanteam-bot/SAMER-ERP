import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inflateRawSync } from 'node:zlib'
import { runs } from '../src/out/bidi.ts'
import { code128 } from '../src/out/code128.ts'
import { layout, toSheet, type Paper } from '../src/out/paper.ts'
import { labelsToPdf, toPdf } from '../src/out/pdf.ts'
import { inWords } from '../src/out/words.ts'
import { sheetNames, writeXlsx } from '../src/out/xlsx.ts'

const font = (n: string) => readFileSync(new URL(`../public/fonts/${n}.ttf`, import.meta.url)), fonts = { regular: font('plex-arabic'), bold: font('plex-arabic-bold') }
const bits = () => [[true, false], [false, true]]
export const paper = (n: number, more: Partial<Paper> = {}): Paper => ({
  lang: 'ar', title: 'سند حجز', number: 'RES-2026-00001', meta: [['التاريخ', '2026-03-10']], parties: [{ title: 'الجهة', lines: ['مؤسسة', 'الرياض'] }], company: { name: 'شركة', lines: ['300000000000003'] }, logo: true, barcode: 'RES-2026-00001', qr: 'x',
  tables: [{ cols: [{ label: 'الصنف', num: false, style: 'text', grow: true }, { label: 'الكمية', num: true, style: 'qty' }], rows: Array.from({ length: n }, (_, i) => [{ s: `صنف رقم ${i} & <b>` }, { s: '1,234.5', n: 1234.5 }]), foot: [{ s: 'المجموع' }, { s: '2,469', n: 2469 }] }],
  totals: [['الإجمالي', '2,469.00 SAR', true]], notes: [{ title: 'ملاحظات', text: 'نص' }], signs: ['المستلم'], printed: 'اليوم', page: ['صفحة', 'من'], ...more,
})

test('mixed Arabic and Latin text is put in reading order', () => {
  const read = (s: string, base = true) => runs(s, base).map((r) => r.text)
  assert.deepEqual(read('فاتورة INV-2026-00012 بمبلغ 1,250.50 ريال'), [' ريال', '1,250.50', ' بمبلغ ', 'INV-2026-00012', 'فاتورة '])
  assert.deepEqual(read('(تالف)'), [')تالف('])
  assert.deepEqual(read('الرصيد -5'), ['-5', 'الرصيد '])
  assert.deepEqual(read('Order من A', false), ['Order ', 'من', ' A'])
})
test('workbook: numbers stay numbers, text is escaped, Arabic sheets run right to left', async () => {
  const book = Buffer.from(await (await writeXlsx([toSheet(paper(3)), toSheet(paper(1))])).arrayBuffer()), files = new Map<string, string>()
  for (let at = 0; book.readUInt32LE(at) === 0x04034b50;) { const size = book.readUInt32LE(at + 18), n = book.readUInt16LE(at + 26); files.set(book.toString('utf8', at + 30, at + 30 + n), inflateRawSync(book.subarray(at + 30 + n, at + 30 + n + size)).toString()); at += 30 + n + size }
  const one = files.get('xl/worksheets/sheet1.xml')!
  assert.ok(one.includes('صنف رقم 2 &amp; &lt;b&gt;') && one.includes('<v>1234.5</v>') && one.includes('rightToLeft="1"') && one.includes('<autoFilter'))
  assert.equal(files.size, 7)
  assert.deepEqual(sheetNames(['A/B', 'a b', '']), ['A B', 'a b 2', 'Sheet3'])
})
test('PDF: pages, long tables, narrow slips and labels', async () => {
  const m = (s: string, z: number) => s.length * z * 0.5
  const one = layout(paper(3), 'A4', false, m), long = layout(paper(200), 'A4', false, m), slip = layout(paper(3), '80mm', false, m)
  assert.equal(one.pages, 1); assert.ok(long.pages > 3); assert.equal(slip.pages, 1); assert.ok(slip.size[1] < 1000)
  for (const l of [one, long]) for (const o of l.ops) assert.ok(o.x >= 0 && o.x + o.w <= l.size[0] + 0.5 && o.y <= l.size[1], JSON.stringify(o))
  const pdf = await toPdf([paper(120), paper(2, { lang: 'en', title: 'Reservation' })], 'A4', null, fonts, bits)
  assert.equal(Buffer.from(pdf.slice(0, 5)).toString(), '%PDF-'); assert.ok(pdf.length < 200_000, String(pdf.length))
  assert.ok((await labelsToPdf([{ title: 'صنف', lines: ['تشغيلة A'], code: 'SKU-1', qr: true }], '50x30', 'ar', fonts, bits)).length > 1000)
})
test('Code 128', () => { const b = code128('SAM-1')!; assert.equal(b.reduce((a, x) => a + x, 0), (5 + 2) * 11 + 13); assert.equal(code128('صنف'), null) })
test('amounts in words', () => {
  const ar = (n: number) => inWords(n, 'SAR', 'ar').replace('فقط ', '').replace(' لا غير', '')
  assert.equal(ar(1150.5), 'ألف ومئة وخمسون ريال سعودي و50/100'); assert.equal(ar(2000), 'ألفا ريال سعودي'); assert.equal(ar(11000), 'أحد عشر ألف ريال سعودي'); assert.equal(ar(1), 'ريال سعودي واحد')
  assert.equal(ar(1234567), 'مليون ومئتان وأربعة وثلاثون ألفاً وخمسمئة وسبعة وستون ريال سعودي'); assert.equal(ar(200000), 'مئتا ألف ريال سعودي'); assert.equal(ar(3000), 'ثلاثة آلاف ريال سعودي')
  assert.equal(inWords(21350.07, 'USD', 'en'), 'Twenty-one thousand three hundred and fifty US dollars and 07/100 only')
})
test('a line reads in its own direction, whatever the paper', async () => {
  const { reads, runs } = await import('../src/out/bidi.ts'), seen = (s: string, rtl: boolean) => runs(s, reads(s, rtl)).map((r) => r.text).join('|')
  assert.equal(reads('ملمّع خشب 500 مل', false), true); assert.equal(reads('Desk مكتب', false), false); assert.equal(reads('Euro Office GmbH (1)', true), false); assert.equal(reads('1,289.00', true), true); assert.equal(reads('FG-1 · مكتب', true), true)
  assert.equal(seen('شركة (تجربة)', false), 'شركة )تجربة(') // one run, its brackets mirrored
})
test('a company logo is printed in place of the sign, at its own shape', async () => {
  const { MARK, layout, shape } = await import('../src/out/paper.ts'), png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 1, 0x2c, 0, 0, 0, 0x64, 8, 6, 0, 0]).toString('base64')
  assert.equal(shape(png), 3); assert.equal(MARK.dots.length, 2)
  const p: any = { lang: 'ar', title: 'x', code: 'X', logo: true, image: png, company: { name: 'x', lines: [] }, meta: [], parties: [], tables: [], totals: [], notes: [], signs: [], printed: '', page: ['', ''] }, mark: any = layout(p, 'A4', false, (s, z) => s.length * z * 0.5).ops.find((o) => o.k === 'mark'); assert.equal(Math.round(mark.w), 108)
})
test('dates and numbers after Arabic text do not turn round on the screen', async () => {
  const { upright } = await import('../src/out/bidi.ts')
  assert.equal(upright('التاريخ: 2026-03-10'), 'التاريخ: \u20662026-03-10\u2069'); assert.equal(upright('Date: 2026-03-10'), 'Date: 2026-03-10')
})
