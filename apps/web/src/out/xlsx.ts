/** Writes a real Excel workbook: typed numbers, frozen header, filter, totals and right-to-left sheets. No library, nothing leaves the device. */
export type XCell = string | number | null | { v: string | number | null; s: Style }
export type Style = 'title' | 'label' | 'head' | 'money' | 'qty' | 'int' | 'pct' | 'text' | 'sum' | 'sumtext' | 'strong' | 'middle' | 'far' | 'red' | 'band' | 'box' | 'boxtext' // from strong on: the shipping bill
export type Sheet = { name: string; rtl: boolean; widths: number[]; rows: XCell[][]; header?: number; filter?: [from: number, to: number, cols: number]; merge?: [row: number, cols: number, from?: number][]; portrait?: boolean } // header: index of the row that stays on screen

const STYLES: Style[] = ['text', 'title', 'label', 'head', 'money', 'qty', 'int', 'pct', 'sum', 'sumtext', 'strong', 'middle', 'far', 'red', 'band', 'box', 'boxtext']
const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
export const colName = (i: number): string => (i < 26 ? '' : colName(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26))

const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.####"/></numFmts>
<fonts count="7"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="15"/><color rgb="FF12284C"/><name val="Arial"/></font><font><sz val="11"/><color rgb="FF5B6B82"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FF9C0006"/><name val="Arial"/></font><font><b/><sz val="12"/><name val="Arial"/></font></fonts>
<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF12284C"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF2F8"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFBFBFBF"/></patternFill></fill></fills>
<borders count="3"><border/><border><left/><right/><top/><bottom style="thin"><color rgb="FFD5DCE6"/></bottom></border><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="17"><xf fontId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf fontId="1"/><xf fontId="2"/><xf fontId="3" fillId="2" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="4" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="164" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="3" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="164" fontId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="4" fontId="4" fillId="3" applyNumberFormat="1" applyFill="1"/><xf fontId="4" fillId="3" applyFill="1"/>
<xf fontId="4" applyFont="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf fontId="4" applyFont="1" applyAlignment="1"><alignment horizontal="center"/></xf><xf fontId="4" applyFont="1" applyAlignment="1"><alignment horizontal="right"/></xf><xf fontId="5" applyFont="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf fontId="4" fillId="4" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="6" borderId="2" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf fontId="6" borderId="2" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

function sheetXml(s: Sheet): string {
  const cell = (c: XCell, r: number, i: number) => {
    const o = c !== null && typeof c === 'object' ? c : { v: c, s: (typeof c === 'number' ? 'qty' : 'text') as Style }, at = `${colName(i)}${r + 1}`, st = ` s="${STYLES.indexOf(o.s)}"`
    if (o.v === null || o.v === '') return o.s === 'text' ? '' : `<c r="${at}"${st}/>`
    return typeof o.v === 'number' && Number.isFinite(o.v) ? `<c r="${at}"${st}><v>${o.v}</v></c>` : `<c r="${at}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(String(o.v))}</t></is></c>`
  }
  const top = s.header === undefined ? '' : `<pane ySplit="${s.header + 1}" topLeftCell="A${s.header + 2}" activePane="bottomLeft" state="frozen"/>`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"${s.rtl ? ' rightToLeft="1"' : ''}>${top}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>`
    + `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${s.rows.map((r, i) => (r.length ? `<row r="${i + 1}">${r.map((c, j) => cell(c, i, j)).join('')}</row>` : '')).join('')}</sheetData>`
    + (s.filter ? `<autoFilter ref="A${s.filter[0] + 1}:${colName(s.filter[2] - 1)}${s.filter[1] + 1}"/>` : '')
    + (s.merge?.length ? `<mergeCells count="${s.merge.length}">${s.merge.map(([r, n, from = 0]) => `<mergeCell ref="${colName(from)}${r + 1}:${colName(n - 1)}${r + 1}"/>`).join('')}</mergeCells>` : '')
    + `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup orientation="${s.portrait ? 'portrait' : 'landscape'}" fitToWidth="1" fitToHeight="0"/></worksheet>`
}

const TABLE = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n })
const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = TABLE[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
async function zip(files: [string, string][]): Promise<Blob> {
  const parts: Uint8Array[] = [], dir: Uint8Array[] = [], enc = new TextEncoder()
  let at = 0
  for (const [name, text] of files) {
    const raw = enc.encode(text), n = enc.encode(name)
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
  const names = sheetNames(sheets.map((s) => s.name)), n = sheets.map((_, i) => i + 1)
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${n.map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${n.map((i) => `<sheet name="${esc(names[i - 1]!)}" sheetId="${i}" r:id="rId${i}"/>`).join('')}</sheets>${sheets.some((s) => s.filter) ? `<definedNames>${sheets.map((s, i) => (s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(names[i]!)}'!$A$${s.filter[0] + 1}:$${colName(s.filter[2] - 1)}$${s.filter[1] + 1}</definedName>` : '')).join('')}</definedNames>` : ''}</workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${n.map((i) => `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')}<Relationship Id="rId${n.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', styles], ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ])
}
