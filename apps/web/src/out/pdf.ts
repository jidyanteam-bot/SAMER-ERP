import type { PDFDocument, PDFFont, PDFPage } from 'pdf-lib'
import { runs } from './bidi.ts'
import { code128 } from './code128.ts'
import { LABELS, layout, wrap, type Label1, type Paper } from './paper.ts'

/** Draws the documents as a PDF with real, selectable text. Works without a network: library and fonts come with the program. */
export type Fonts = { regular: ArrayBuffer | Uint8Array; bold: ArrayBuffer | Uint8Array }
export type QrBits = (text: string) => boolean[][]

async function open(fonts: Fonts) {
  const [{ PDFDocument, rgb }, fk] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')])
  const doc = await PDFDocument.create()
  doc.registerFontkit(fk.default ?? fk)
  const o = { subset: true, features: { liga: false, dlig: false } }
  const regular = await doc.embedFont(fonts.regular, o), bold = await doc.embedFont(fonts.bold, o), cache = new Map<string, number>()
  const known = new Set(regular.getCharacterSet()), safe = (s: string) => [...s].map((c) => (known.has(c.codePointAt(0)!) ? c : c.trim() ? '□' : ' ')).join('')
  const measure = (s: string, size: number, b: boolean) => {
    const k = `${b ? 1 : 0}${s}`
    let w = cache.get(k)
    if (w === undefined) { w = runs(safe(s), true).reduce((a, r) => a + (b ? bold : regular).widthOfTextAtSize(r.text, 1000), 0) / 1000; cache.set(k, w) }
    return w * size
  }
  const color = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255)
  /** x is the left edge of the box; `right` says on which side the text stands. */
  const line = (page: PDFPage, s: string, left: number, w: number, top: number, size: number, b: boolean, rtl: boolean, side: 'left' | 'right' | 'center', hex: string) => {
    const f: PDFFont = b ? bold : regular, parts = runs(safe(s), rtl), total = measure(s, size, b)
    let x = side === 'left' ? left : side === 'right' ? left + w - total : left + (w - total) / 2
    const y = page.getHeight() - top - size * 0.98
    for (const r of parts) { page.drawText(r.text, { x, y, size, font: f, color: color(hex) }); x += f.widthOfTextAtSize(r.text, size) }
  }
  const bars = (page: PDFPage, units: number[], x: number, top: number, w: number, h: number) => {
    const u = w / units.reduce((a, b) => a + b, 0)
    let at = x
    units.forEach((n, i) => { if (i % 2 === 0) page.drawRectangle({ x: at, y: page.getHeight() - top - h, width: n * u, height: h, color: color('#000000') }); at += n * u })
  }
  const qr = (page: PDFPage, bits: boolean[][], x: number, top: number, w: number) => {
    const u = w / bits.length
    bits.forEach((r, j) => { for (let i = 0; i < r.length; i++) { if (!r[i]) continue; let n = 1; while (r[i + n]) n++; page.drawRectangle({ x: x + i * u, y: page.getHeight() - top - (j + 1) * u, width: n * u + 0.1, height: u + 0.1, color: color('#000000') }); i += n } })
  }
  return { doc, measure, line, bars, qr, color }
}
const finish = async (doc: PDFDocument, title: string, lang: string) => { doc.setTitle(title, { showInWindowTitleBar: true }); doc.setLanguage(lang); doc.setProducer('SAM ERP'); doc.setCreator('SAM ERP'); return doc.save() }

export async function toPdf(papers: Paper[], paper: string, landscape: boolean | null, fonts: Fonts, qrBits: QrBits): Promise<Uint8Array> {
  const d = await open(fonts)
  for (const p of papers) {
    const rtl = p.lang === 'ar', { ops, pages, size: [W, H] } = layout(p, paper, landscape ?? !!p.landscape, d.measure), sheets = Array.from({ length: pages }, () => d.doc.addPage([W, H]))
    for (const o of ops) {
      const page = sheets[o.page]!, left = rtl ? W - o.x - o.w : o.x
      if (o.k === 'rect') page.drawRectangle({ x: left, y: H - o.y - o.h, width: o.w, height: o.h, color: d.color(o.color) })
      else if (o.k === 'bars') d.bars(page, o.bars, left, o.y, o.w, o.h)
      else if (o.k === 'qr') d.qr(page, qrBits(o.text), left, o.y, o.w)
      else if (o.k === 'mark') { // the leaf with the path, as in the logo
        const s = o.w / 32
        page.drawSvgPath('M10 0H32V22A10 10 0 0 1 22 32H0V10A10 10 0 0 1 10 0Z', { x: left, y: H - o.y, scale: s, color: d.color('#12284c') })
        page.drawSvgPath('M7 24C12 24 12 16 16 16S20 8 25 8', { x: left, y: H - o.y, scale: s, borderColor: d.color('#ffffff'), borderWidth: 2.4 })
        page.drawCircle({ x: left + 25 * s, y: H - o.y - 8 * s, size: 3 * s, color: d.color('#f5a524') })
      } else d.line(page, o.s, left, o.w, o.y, o.size, o.bold, rtl, o.align === 'center' ? 'center' : (o.align === 'start') === rtl ? 'right' : 'left', o.color)
    }
  }
  return finish(d.doc, papers[0]?.number ?? papers[0]?.title ?? 'SAM ERP', papers[0]?.lang ?? 'ar')
}

export async function labelsToPdf(labels: Label1[], size: string, lang: 'ar' | 'en', fonts: Fonts, qrBits: QrBits): Promise<Uint8Array> {
  const d = await open(fonts), mm = LABELS[size] ?? LABELS['50x30']!, W = mm[0] * 72 / 25.4, H = mm[1] * 72 / 25.4, rtl = lang === 'ar', M = W * 0.05, scale = Math.min(W / 142, H / 85)
  for (const l of labels) {
    const page = d.doc.addPage([W, H]), side = rtl ? 'right' as const : 'left' as const, h = H * 0.2, floor = H - M - h - 11 * scale
    let y = M
    const qrSize = l.qr ? Math.min(floor - M, W * 0.36) : 0, w = W - 2 * M - (qrSize ? qrSize + 4 : 0), left = rtl && qrSize ? M + qrSize + 4 : M, end = floor - (l.big ? 16 * scale : 0)
    for (const s of wrap(l.title, w, 9 * scale, true, d.measure).slice(0, 2)) { d.line(page, s, left, w, y, 9 * scale, true, rtl, side, '#000000'); y += 12 * scale }
    for (const s of l.lines) { if (y + 9 * scale > end) break; d.line(page, s, left, w, y, 7 * scale, false, rtl, side, '#000000'); y += 9.5 * scale }
    if (l.big) d.line(page, l.big, left, w, floor - 15 * scale, 12 * scale, true, rtl, side, '#000000')
    if (qrSize) d.qr(page, qrBits(l.code), rtl ? M : W - M - qrSize, M, qrSize)
    const units = code128(l.code)
    if (units) { const bw = Math.min(W - 2 * M, units.reduce((a, b) => a + b, 0) * 1.3 * scale); d.bars(page, units, (W - bw) / 2, H - M - h - 8 * scale, bw, h) }
    d.line(page, l.code, M, W - 2 * M, H - M - 7 * scale, 7 * scale, false, false, 'center', '#000000')
  }
  return finish(d.doc, 'Labels', lang)
}
