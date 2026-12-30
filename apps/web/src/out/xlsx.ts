/** Writes a real Excel workbook: typed numbers, frozen header, filter, totals and right-to-left sheets. No library, nothing leaves the device. */
export type XCell = string | number | null | { v: string | number | null; s: Style | Look; f?: string } // f: a formula, v its value now
/** A style of its own, for forms that must look like their printed page. `edge`: which sides have a line. */
export type Look = { size?: number; bold?: boolean; color?: string; fill?: string; align?: 'left' | 'center' | 'right' | 'centerContinuous'; edge?: string; format?: string; wrap?: boolean; shrink?: boolean; ltr?: boolean; indent?: number }
export type Picture = { png: Uint8Array; x: number; y: number; w: number; h: number } // in points from the corner of the sheet
/** What a cell accepts: one of a list on another sheet, a date, or a number that is not negative. */
export type Rule = { at: string; list?: string; type?: 'date' | 'decimal' | 'whole'; hint?: [title: string, text: string] }
export type Style = 'title' | 'label' | 'head' | 'money' | 'qty' | 'int' | 'pct' | 'text' | 'sum' | 'sumtext' | 'note' // note: long text on several lines
export type Sheet = { name: string; rtl: boolean; widths: number[]; rows: XCell[][]; header?: number; filter?: [from: number, to: number, cols: number]; merge?: [row: number, cols: number, from?: number][]; portrait?: boolean; form?: { heights: number[]; pictures?: Picture[]; repeat?: [from: number, to: number]; area?: number; foot?: string; margin: number }; rules?: Rule[] } // form: a sheet that is a printed form, sizes in points; area: how many columns are printed; header: index of the row that stays on screen

const STYLES: Style[] = ['text', 'title', 'label', 'head', 'money', 'qty', 'int', 'pct', 'sum', 'sumtext', 'note']
const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
export const colName = (i: number): string => (i < 26 ? '' : colName(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26))

const face = (o: { size?: number; bold?: boolean; color?: string }) => `<font>${o.bold ? '<b/>' : ''}<sz val="${o.size ?? 11}"/>${o.color ? `<color rgb="FF${o.color.slice(1).toUpperCase()}"/>` : ''}<name val="Arial"/></font>`
const solid = (c: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c.slice(1).toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`
/** The styles of one workbook: the fixed ones, and every look its forms ask for. */
function styleBook() {
  const fonts = [face({}), face({ bold: true, size: 15, color: '#12284c' }), face({ color: '#5b6b82' }), face({ bold: true, color: '#ffffff' }), face({ bold: true })]
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', solid('#12284c'), solid('#eef2f8')]
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>', '<border><left/><right/><top/><bottom style="thin"><color rgb="FFD5DCE6"/></bottom><diagonal/></border>'], formats = ['#,##0.####']
  const xfs = ['<xf fontId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>', '<xf fontId="1"/>', '<xf fontId="2"/>', '<xf fontId="3" fillId="2" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>',
    '<xf numFmtId="4" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>', '<xf numFmtId="164" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>', '<xf numFmtId="3" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>', '<xf numFmtId="164" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>',
    '<xf numFmtId="4" fontId="4" fillId="3" applyNumberFormat="1" applyFill="1"/>', '<xf fontId="4" fillId="3" applyFill="1"/>', '<xf fontId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'], known = new Map<string, number>()
  const add = (list: string[], x: string) => { const i = list.indexOf(x); return i < 0 ? list.push(x) - 1 : i }
  return {
    of(s: Style | Look): number {
      if (typeof s === 'string') return STYLES.indexOf(s)
      const key = JSON.stringify(s), old = known.get(key)
      if (old !== undefined) return old
      const edge = s.edge ?? '', side = (n: string, k: string) => (edge.includes(k) ? `<${n} style="thin"><color rgb="FF000000"/></${n}>` : `<${n}/>`)
      const align = `${s.align ? ` horizontal="${s.align}"` : ''} vertical="center"${s.wrap ? ' wrapText="1"' : ''}${s.shrink ? ' shrinkToFit="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}${s.ltr ? ' readingOrder="1"' : ''}`
      const n = xfs.push(`<xf numFmtId="${s.format === '@' ? 49 : s.format ? 164 + add(formats, s.format) : 0}" fontId="${add(fonts, face(s))}" fillId="${s.fill ? add(fills, solid(s.fill)) : 0}" borderId="${edge ? add(borders, `<border>${side('left', 'l')}${side('right', 'r')}${side('top', 't')}${side('bottom', 'b')}<diagonal/></border>`) : 0}" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment${align}/></xf>`) - 1
      known.set(key, n)
      return n
    },
    xml: () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${formats.length}">${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`).join('')}</numFmts><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  }
}

function sheetXml(s: Sheet, look: (s: Style | Look) => number, drawn: boolean): string {
  const cell = (c: XCell, r: number, i: number) => { // Excel shows 24 as "24." in a format that has room for decimals, so whole numbers get their own
    const o = c !== null && typeof c === 'object' ? c : { v: c, s: (typeof c === 'number' ? 'qty' : 'text') as Style }, at = `${colName(i)}${r + 1}`, st = ` s="${look((o.s === 'qty' || o.s === 'pct') && Number.isInteger(o.v) ? 'int' : o.s)}"`
    if ('f' in o && o.f) return typeof o.v === 'number' ? `<c r="${at}"${st}><f>${esc(o.f)}</f><v>${o.v}</v></c>` : `<c r="${at}"${st} t="str"><f>${esc(o.f)}</f><v>${esc(String(o.v ?? ''))}</v></c>`
    if (o.v === null || o.v === '') return o.s === 'text' ? '' : `<c r="${at}"${st}/>`
    return typeof o.v === 'number' && Number.isFinite(o.v) ? `<c r="${at}"${st}><v>${o.v}</v></c>` : `<c r="${at}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(String(o.v))}</t></is></c>`
  }
  const top = s.header === undefined ? '' : `<pane ySplit="${s.header + 1}" topLeftCell="A${s.header + 2}" activePane="bottomLeft" state="frozen"/>`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"${s.rtl ? ' rightToLeft="1"' : ''}${s.form ? ' showGridLines="0"' : ''}>${top}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>`
    + `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${s.rows.map((r, i) => (r.length || s.form ? `<row r="${i + 1}"${s.form ? ` ht="${s.form.heights[i]!.toFixed(2)}" customHeight="1"` : ''}>${r.map((c, j) => cell(c, i, j)).join('')}</row>` : '')).join('')}</sheetData>`
    + (s.filter ? `<autoFilter ref="A${s.filter[0] + 1}:${colName(s.filter[2] - 1)}${s.filter[1] + 1}"/>` : '')
    + (s.merge?.length ? `<mergeCells count="${s.merge.length}">${s.merge.map(([r, n, from = 0]) => `<mergeCell ref="${colName(from)}${r + 1}:${colName(n - 1)}${r + 1}"/>`).join('')}</mergeCells>` : '')
    + (s.rules?.length ? `<dataValidations count="${s.rules.length}">${s.rules.map((r) => `<dataValidation type="${r.list ? 'list' : r.type}"${r.list ? '' : ' operator="greaterThanOrEqual"'} allowBlank="1" showInputMessage="1"${r.list ? '' : ' showErrorMessage="1"'}${r.hint ? ` promptTitle="${esc(r.hint[0]).slice(0, 32)}" prompt="${esc(r.hint[1]).slice(0, 250)}"` : ''} sqref="${r.at}"><formula1>${esc(r.list ?? (r.type === 'date' ? '36526' : '0'))}</formula1></dataValidation>`).join('')}</dataValidations>` : '')
    + (s.form ? `<printOptions horizontalCentered="1"/><pageMargins left="${(s.form.margin / 72).toFixed(3)}" right="${(s.form.margin / 72).toFixed(3)}" top="${(s.form.margin / 72).toFixed(3)}" bottom="0.55" header="0.2" footer="0.25"/>` : '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>')
    + `<pageSetup paperSize="9" orientation="${s.portrait ? 'portrait' : 'landscape'}" fitToWidth="1" fitToHeight="0"/>${s.form?.foot ? `<headerFooter><oddFooter>${esc(s.form.foot)}</oddFooter></headerFooter>` : ''}${drawn ? '<drawing r:id="rId1"/>' : ''}</worksheet>`
}

const EMU = 12700, px = (width: number) => Math.trunc((256 * width + 16) / 256 * 8) // the default letter, Arial 11, is 8 pixels wide
/** The width of a column, as Excel counts it, for a size in points. */
export const columnWidth = (points: number) => Math.round((points * 4) / 3) / 8
function drawingXml(s: Sheet): string {
  const place = (x: number, sizes: (i: number) => number) => { let i = 0; while (x >= sizes(i) && i < 200) x -= sizes(i++); return [i, Math.round(x * EMU)] }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${s.form!.pictures!.map((p, n) => {
    const [col, dx] = place(p.x, (i) => (px(s.widths[i] ?? 9) * 3) / 4), [row, dy] = place(p.y, (i) => s.form!.heights[i] ?? 15), size = `cx="${Math.round(p.w * EMU)}" cy="${Math.round(p.h * EMU)}"`
    return `<xdr:oneCellAnchor><xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>${dx}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${dy}</xdr:rowOff></xdr:from><xdr:ext ${size}/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${n + 2}" name="Logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${n + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`
  }).join('')}</xdr:wsDr>`
}

const TABLE = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n })
const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = TABLE[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
async function zip(files: [string, string | Uint8Array][]): Promise<Blob> {
  const parts: Uint8Array[] = [], dir: Uint8Array[] = [], enc = new TextEncoder()
  let at = 0
  for (const [name, text] of files) {
    const raw = typeof text === 'string' ? enc.encode(text) : text, n = enc.encode(name)
    const data = new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
    const h = new DataView(new ArrayBuffer(46))
    h.setUint32(0, 0x02014b50, true); h.setUint16(4, 20, true); h.setUint16(6, 20, true); h.setUint16(8, 0x800, true); h.setUint16(10, 8, true); h.setUint16(12, 0, true); h.setUint16(14, 0x21, true)
    h.setUint32(16, crc(raw), true); h.setUint32(20, data.length, true); h.setUint32(24, raw.length, true); h.setUint16(28, n.length, true); h.setUint32(42, at, true)
    const local = new Uint8Array(30); local.set([0x50, 0x4b, 3, 4]); local.set(new Uint8Array(h.buffer, 6, 26), 4) // same fields, shorter header
    parts.push(local, n, data); dir.push(new Uint8Array(h.buffer), n)
    at += 30 + n.length + data.length
  }
  const size = dir.reduce((s, x) => s + x.length, 0), e = new DataView(new ArrayBuffer(22))
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true)
  return new Blob([...parts, ...dir, new Uint8Array(e.buffer)] as BlobPart[], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

/** Sheet names: at most 31 characters, none of []:*?/\ and all different. */
export function sheetNames(names: string[]): string[] {
  const seen = new Set<string>()
  return names.map((raw, i) => {
    const base = raw.replace(/[[\]:*?/\\']/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`
    let n = base
    for (let k = 2; seen.has(n.toLowerCase()); k++) n = `${base.slice(0, 27)} ${k}`
    seen.add(n.toLowerCase())
    return n
  })
}
export function writeXlsx(sheets: Sheet[]): Promise<Blob> {
  const names = sheetNames(sheets.map((s) => s.name)), n = sheets.map((_, i) => i + 1), look = styleBook(), media: Uint8Array[] = [], drawn = sheets.map((s) => !!s.form?.pictures?.length)
  const image = (b: Uint8Array) => { const i = media.findIndex((x) => x === b || (x.length === b.length && x.every((v, k) => v === b[k]))); return i < 0 ? media.push(b) : i + 1 }, XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const rels = (list: [type: string, target: string][]) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([t, x], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${t}" Target="${x}"/>`).join('')}</Relationships>`
  const parts: [string, string | Uint8Array][] = sheets.flatMap((s, i): [string, string | Uint8Array][] => [[`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, look.of, drawn[i]!)], ...(drawn[i] ? [[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, rels([['drawing', `../drawings/drawing${i + 1}.xml`]])], [`xl/drawings/drawing${i + 1}.xml`, drawingXml(s)], [`xl/drawings/_rels/drawing${i + 1}.xml.rels`, rels(s.form!.pictures!.map((p) => ['image', `../media/image${image(p.png)}.png`]))]] as [string, string][] : [])])
  const defined = sheets.flatMap((s, i) => { const at = `'${esc(names[i]!)}'!`, name = (k: string, v: string, more = '') => `<definedName name="_xlnm.${k}" localSheetId="${i}"${more}>${v}</definedName>`; return [
    ...(s.filter ? [name('_FilterDatabase', `${at}$A$${s.filter[0] + 1}:$${colName(s.filter[2] - 1)}$${s.filter[1] + 1}`, ' hidden="1"')] : []), ...(s.form?.area ? [name('Print_Area', `${at}$A$1:$${colName(s.form.area - 1)}$${s.rows.length}`)] : []), ...(s.form?.repeat ? [name('Print_Titles', `${at}$${s.form.repeat[0] + 1}:$${s.form.repeat[1] + 1}`)] : [])] })
  const type = (part: string, kind: string) => `<Override PartName="/xl/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`
  return zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${media.length ? '<Default Extension="png" ContentType="image/png"/>' : ''}${type('workbook', 'spreadsheetml.sheet.main')}${type('styles', 'spreadsheetml.styles')}${n.map((i) => type(`worksheets/sheet${i}`, 'spreadsheetml.worksheet') + (drawn[i - 1] ? type(`drawings/drawing${i}`, 'drawing') : '')).join('')}</Types>`],
    ['_rels/.rels', rels([['officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${n.map((i) => `<sheet name="${esc(names[i - 1]!)}" sheetId="${i}" r:id="rId${i}"/>`).join('')}</sheets>${defined.length ? `<definedNames>${defined.join('')}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels([...n.map((i): [string, string] => ['worksheet', `worksheets/sheet${i}.xml`]), ['styles', 'styles.xml']])],
    ['xl/styles.xml', look.xml()], ...parts, ...media.map((b, i): [string, Uint8Array] => [`xl/media/image${i + 1}.png`, b]),
  ])
}
