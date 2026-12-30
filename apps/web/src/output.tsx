import { FileSpreadsheet, FileText, Printer, Share2, TableProperties, ZoomIn, ZoomOut } from 'lucide-react'
import qrcode from 'qrcode-generator'
import { isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ENUM, STATUS, android, api, inLang, lang, money, nameOf, printPage, qty, saveFile, say, t, today, useApi, useLookups, whole, type Label, type Lang, type Row } from './lib.tsx'
import { code128 } from './out/code128.ts'
import { reads, upright } from './out/bidi.ts'
import type { Bill } from './out/bill.ts'
import { LABELS, MARK, SIZES, fromRight, layout, toSheet, type Cell, type Label1, type Op, type PTable, type Paper } from './out/paper.ts'
import type { Style } from './out/xlsx.ts'
import { Alert, Modal, On, numeric, type Col } from './ui.tsx'

/** What a document says, before the choice of language, paper and format. Built while the output language is active. */
export type Spec = {
  title: Label; number?: string; doc?: [type: string, id: number]; status?: string; meta?: [Label, any][]; parties?: [Label, (string | null | undefined | false)[]][]
  tables: { title?: Label; cols: Col[]; rows: readonly Row[]; foot?: Row }[]; totals?: [Label, string, boolean?][]; notes?: [Label, any][]; signs?: Label[]; qr?: string; barcode?: boolean; plain?: boolean; bill?: Bill // plain: a list or report, without the letterhead; bill: laid out as a shipping bill
  form?: number; forms?: [Label, Bill][] // other states of the same bill to choose from; `form` is chosen to begin with, else it is `bill`
}
type Options = { lang: Lang; paper: string; turn: '' | 'portrait' | 'landscape'; copies: number; prices: boolean; signs: boolean; logo: boolean; terms: boolean; mark: boolean }

// ───────────── Values as text ─────────────
/** The words on a cell that a screen draws itself. */
function words(n: ReactNode, sep = ' '): string {
  if (n === null || n === undefined || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map((x) => words(x)).filter(Boolean).join(sep)
  if (!isValidElement(n)) return ''
  const e = n as { type: any; props: any }
  if (typeof e.type === 'function') { try { return words(e.type(e.props)) } catch { return words(e.props.children) } }
  return words(e.props?.children, ['ul', 'ol', 'div'].includes(e.type) ? '\n' : ['li', 'span'].includes(e.type) ? '' : ' ')
}
export function cellOf(c: Col, r: Row): Cell {
  const v = r[c.key]
  if (c.text) { const x = c.text(r); return typeof x === 'number' ? { s: qty(x), n: x } : { s: x ?? '' } }
  if (!c.render || (c.type && numeric.has(c.type) && v !== undefined)) switch (c.type) {
    case 'money': return v === null || v === undefined || v === '' ? { s: '—' } : { s: money(v), n: Number(v) }
    case 'qty': return v === null || v === undefined || v === '' ? { s: '—' } : { s: qty(v), n: Number(v) }
    case 'pct': return v === null || v === undefined ? { s: '—' } : { s: `${qty(v)}%`, n: Number(v) }
    case 'int': return v === null || v === undefined ? { s: '—' } : { s: whole(v), n: Number(v) }
    case 'status': return { s: STATUS[v] ? t([STATUS[v]![0], STATUS[v]![1]]) : v ?? '' }
    case 'enum': return { s: ENUM[v] ? t(ENUM[v]!) : v ?? '' }
    case 'bool': return { s: v ? t(['نعم', 'Yes']) : t(['لا', 'No']) }
    default: if (!c.render) return { s: String(nameOf(r, c.key) ?? '—') }
  }
  const s = words(c.render!(r)).replace(/[ \t]+/g, ' ').trim()
  return /^-?[\d,]+(\.\d+)?$/.test(s) && !/^0\d/.test(s) && s.length < 16 ? { s, n: Number(s.replaceAll(',', '')) } : { s }
}
const table = (x: Spec['tables'][number], prices: boolean): PTable => {
  const cols = x.cols.filter((c) => prices || !(c.type === 'money' || c.priced)), rows = x.rows.map((r) => cols.map((c) => cellOf(c, r)))
  const num = cols.map((c, i) => numeric.has(c.type ?? '') || (!!c.render && rows.length > 0 && rows.every((r) => r[i]!.n !== undefined || !r[i]!.s || r[i]!.s === '—') && rows.some((r) => r[i]!.n !== undefined)))
  return { title: x.title && t(x.title), cols: cols.map((c, i) => ({ label: t(c.label), num: num[i]!, style: (num[i] ? (c.type && numeric.has(c.type) ? c.type : 'qty') : 'text') as Style, grow: !num[i] && ['product', 'description', 'name', 'account', 'employee', 'memo'].includes(c.key) })), rows,
    foot: x.foot && cols.map((c) => (x.foot![c.key] === undefined ? { s: '' } : cellOf({ ...c, render: undefined }, x.foot!))) }
}
const stampTime = () => new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeStyle: 'short', hour12: false }).format(new Date()).replace(',', '')

function toPaper(s: Spec, o: Options, code: string, company: Row, print: Row, stamp: string | undefined): Paper {
  const tables = s.tables.map((x) => table(x, o.prices))
  return {
    lang: o.lang, title: t(s.title), code, number: s.number, stamp, logo: o.logo && !s.plain, image: (o.logo && !s.plain && print.image) || undefined,
    company: { name: company.name ?? '', lines: s.plain ? [] : [[company.tax_number && `${t(['الرقم الضريبي', 'Tax no.'])}: ${company.tax_number}`, company.cr_number && `${t(['السجل التجاري', 'C.R.'])}: ${company.cr_number}`].filter(Boolean).join(' · '), company.address, company.phone].filter(Boolean) },
    meta: (s.meta ?? []).filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false).map(([k, v]) => [t(k), String(v)]),
    parties: (s.parties ?? []).map(([k, l]) => ({ title: t(k), lines: l.filter(Boolean) as string[] })).filter((x) => x.lines.length), tables,
    totals: o.prices ? (s.totals ?? []).map(([k, v, b]) => [t(k), v, !!b]) : [], qr: s.qr, barcode: s.barcode ? s.number : undefined,
    notes: [...(s.notes ?? []).filter(([, v]) => v).map(([k, v]) => ({ title: t(k), text: String(v) })), ...(o.terms && !s.plain && print.terms ? [{ title: t(['الشروط والأحكام', 'Terms and conditions']), text: print.terms as string }] : [])],
    signs: o.signs ? (s.signs ?? []).map(t) : [], footer: s.plain ? undefined : print.footer || undefined, printed: `${t(['طُبع في', 'Printed'])} ${stampTime()} · ${code}`, page: [t(['صفحة', 'Page']), t(['من', 'of'])], landscape: !s.bill && tables.some((x) => x.cols.length > 8), bill: s.bill,
  }
}

// ───────────── Paper on screen and on the printer: the very layout of the PDF ─────────────
let pen: CanvasRenderingContext2D | null = null
const FONT = "'Plex Print', 'IBM Plex Sans Arabic', sans-serif", seen = new Map<string, number>()
const measure = (s: string, size: number, bold: boolean) => {
  pen ??= document.createElement('canvas').getContext('2d')!
  const k = `${bold}${s}`
  let w = seen.get(k)
  if (w === undefined) { pen.font = `${bold ? 700 : 400} 100px ${FONT}`; w = pen.measureText(s).width / 100; if (seen.size > 50_000) seen.clear(); seen.set(k, w) }
  return w * size
}
let ready: Promise<{ regular: ArrayBuffer; bold: ArrayBuffer }> | null = null
const fonts = () => (ready ??= Promise.all(['plex-arabic', 'plex-arabic-bold'].map(async (n) => (await fetch(`/fonts/${n}.ttf`)).arrayBuffer())).then(async ([regular, bold]) => {
  for (const [data, weight] of [[regular, '400'], [bold, '700']] as const) document.fonts.add(await new FontFace('Plex Print', data!.slice(0), { weight }).load())
  seen.clear()
  return { regular: regular!, bold: bold! }
}).catch((e) => { ready = null; throw e }))
const qrBits = (text: string) => { const q = qrcode(0, 'M'); q.addData(text); q.make(); return Array.from({ length: q.getModuleCount() }, (_, y) => Array.from({ length: q.getModuleCount() }, (_, x) => q.isDark(y, x))) }
const barsPath = (units: number[]) => { let x = 0, d = ''; units.forEach((n, i) => { if (i % 2 === 0) d += `M${x} 0h${n}v1h-${n}z`; x += n }); return { d, n: x } }
const qrPath = (bits: boolean[][]) => bits.map((r, y) => r.map((b, x) => (b ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('')

/** Our own sign as a picture, for a workbook without a company logo. */
export const sign = () => {
  const c = Object.assign(document.createElement('canvas'), { width: 420, height: 420 }), g = c.getContext('2d')!
  g.scale(3, 3); g.fillStyle = '#12284c'; g.fill(new Path2D(MARK.leaf)); g.translate(-9.2, -9.2); g.scale(1.32, 1.32)
  g.strokeStyle = '#fff'; g.lineWidth = 14; g.lineCap = g.lineJoin = 'round'; g.stroke(new Path2D(MARK.path)); g.fillStyle = '#f5a524'
  for (const [x, y] of MARK.dots) { g.beginPath(); g.arc(x, y, 7.5, 0, 7); g.fill() }
  return c.toDataURL('image/png')
}
function PageSvg({ ops, size: [W, H], rtl, image }: { ops: Op[]; size: [number, number]; rtl: boolean; image?: string }) {
  const left = (o: { x: number; w: number }) => (rtl ? W - o.x - o.w : o.x)
  return (
    <svg className="paper" viewBox={`0 0 ${W} ${H}`} style={{ width: `${W / 72}in`, height: `${H / 72}in` }} direction={rtl ? 'rtl' : 'ltr'} fontFamily={FONT}>
      <rect width={W} height={H} fill="#fff" />
      {ops.map((o, i) => {
        if (o.k === 'rect') return <rect key={i} x={left(o)} y={o.y} width={o.w} height={o.h} fill={o.color} />
        if (o.k === 'bars') { const b = barsPath(o.bars); return <path key={i} d={b.d} transform={`translate(${left(o)} ${o.y}) scale(${o.w / b.n} ${o.h})`} fill="#000" shapeRendering="crispEdges" /> }
        if (o.k === 'qr') { const b = qrBits(o.text); return <path key={i} d={qrPath(b)} transform={`translate(${left(o)} ${o.y}) scale(${o.w / b.length})`} fill="#000" shapeRendering="crispEdges" /> }
        if (o.k === 'mark') return image ? <image key={i} href={image} x={left(o)} y={o.y} width={o.w} height={o.h} preserveAspectRatio={rtl ? 'xMaxYMid' : 'xMinYMid'} /> : <g key={i} transform={`translate(${left(o)} ${o.y}) scale(${o.w / 140})`}><path d={MARK.leaf} fill="#12284c" /><g transform="translate(-9.2 -9.2) scale(1.32)"><path d={MARK.path} fill="none" stroke="#fff" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round" />{MARK.dots.map(([x, y]) => <circle key={x} cx={x} cy={y} r="7.5" fill="#f5a524" />)}</g></g>
        const right = (o.align === 'start') === rtl, x = o.align === 'center' ? left(o) + o.w / 2 : right ? left(o) + o.w : left(o)
        return <text key={i} x={x} y={o.y + o.size * 0.98} fontSize={o.size} fontWeight={o.bold ? 700 : 400} fill={o.color} direction={reads(o.s, rtl) ? 'rtl' : 'ltr'} textAnchor={o.align === 'center' ? 'middle' : right === reads(o.s, rtl) ? 'start' : 'end'}>{upright(o.s)}</text>
      })}
    </svg>
  )
}
function LabelSvg({ l, size, rtl }: { l: Label1; size: string; rtl: boolean }) {
  const [w, h] = LABELS[size]!, code = code128(l.code), b = code && barsPath(code), q = l.qr ? qrBits(l.code) : null
  return (
    <div className="paper label-paper" dir={rtl ? 'rtl' : 'ltr'} style={{ width: `${w}mm`, height: `${h}mm`, fontSize: `${Math.min(w / 50, h / 30) * 3}mm` }}>
      <div className="flex gap-[1mm] grow min-h-0 overflow-hidden"><div className="grow min-w-0"><b className="line-clamp-2 leading-tight">{l.title}</b>{l.lines.map((x, i) => <div key={i} style={{ fontSize: '.8em' }} className="truncate leading-snug">{x}</div>)}{l.big && <b style={{ fontSize: '1.35em' }}>{l.big}</b>}</div>
        {q && <svg viewBox={`0 0 ${q.length} ${q.length}`} className="shrink-0 h-full max-w-[38%]" shapeRendering="crispEdges"><path d={qrPath(q)} /></svg>}</div>
      {b && <svg viewBox={`0 0 ${b.n} 1`} preserveAspectRatio="none" style={{ height: '22%', width: '100%' }} shapeRendering="crispEdges"><path d={b.d} /></svg>}
      <div className="text-center num" style={{ fontSize: '.75em' }}>{l.code}</div>
    </div>
  )
}

/** Puts pages on the printer: they are alone on the sheet, whatever else is on screen. */
function Sheets({ children, size, done }: { children: ReactNode; size: string; done: () => void }) {
  useEffect(() => {
    const style = document.head.appendChild(Object.assign(document.createElement('style'), { textContent: `@page { size: ${size}; margin: 0 }` }))
    document.body.classList.add('printing')
    let over = false
    const end = () => { if (over) return; over = true; document.body.classList.remove('printing'); style.remove(); done() }
    const h = setTimeout(() => { printPage(); if (android) setTimeout(end, 60_000) }, 60) // the phone draws the pages after print() has returned
    window.addEventListener('afterprint', end)
    return () => { clearTimeout(h); window.removeEventListener('afterprint', end); document.body.classList.remove('printing'); style.remove() }
  }, [])
  return createPortal(<div id="sheets">{children}</div>, document.body)
}

const key = (code: string) => `output-${code}`
const remembered = (code: string): Partial<Options> => { try { return JSON.parse(localStorage.getItem(key(code)) ?? '{}') } catch { return {} } }
const Check = ({ label, on, set }: { label: Label; on: boolean; set: (v: boolean) => void }) => <label className="flex items-center gap-2 py-1"><input type="checkbox" className="size-4 accent-brand" checked={on} onChange={(e) => set(e.target.checked)} />{t(label)}</label>
const Choice = ({ label, value, set, options }: { label: Label; value: string | number; set: (v: string) => void; options: [string, string][] }) => <label className="block"><span className="text-mute">{t(label)}</span><select className="field mt-1" value={value} onChange={(e) => set(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
const share = async (name: string, blob: Blob) => { const file = new File([blob], name, { type: blob.type }); await navigator.share({ files: [file], title: name }) }
const canShare = () => { try { return !!navigator.canShare?.({ files: [new File([''], 'a.pdf', { type: 'application/pdf' })] }) } catch { return false } }
const fileName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 80)

/** Preview, options and the three ways out: printer, PDF, Excel. */
export function OutputDialog({ code, title, build, name, csv, onClose }: { code: string; title: Label; build: () => Spec[]; name: string; csv?: () => void; onClose: () => void }) {
  const look = useLookups(), set = (k: string) => (look?.settings?.find((s) => s.key === k)?.value ?? {}) as Row, company = set('company'), print = set('print')
  const [own, setOwn] = useState<Partial<Options>>(() => remembered(code)), [copies, setCopies] = useState(1), [loaded, setLoaded] = useState(false), [err, setErr] = useState<unknown>(), [busy, setBusy] = useState(''), [printing, setPrinting] = useState(false), [chosen, setForm] = useState<string | null>(null), [zoom, setZoom] = useState(innerWidth < 700 ? 0.42 : 0.62)
  const o: Options = { lang: (['ar', 'en'].includes(print.lang) ? print.lang : lang) as Lang, paper: print.paper ?? 'A4', turn: '', prices: true, signs: print.signatures ?? true, logo: print.logo ?? true, terms: true, mark: true, ...own, copies }
  const change = (p: Partial<Options>) => { const n = { ...own, ...p }; setOwn(n); try { localStorage.setItem(key(code), JSON.stringify(n)) } catch { /* private window */ } }
  useEffect(() => { fonts().then(() => setLoaded(true), setErr) }, [])
  const specs = useMemo(() => inLang(o.lang, build), [o.lang, build]), first = specs[0], one = specs.length === 1 && first?.doc, form = chosen ?? String(first?.form ?? ''), tongue: Lang = first?.bill ? 'en' : o.lang // a shipping bill is in English, whatever the screen is in
  const { data: past } = useApi<Row>(one ? `/outputs?doc_type=${one[0]}&doc_id=${one[1]}` : null)
  const papers = useMemo(() => inLang(tongue, () => specs.flatMap((s) => Array.from({ length: s.plain ? 1 : copies }, (_, i) => {
    const again = Number(past?.times ?? 0), stamp = s.status === 'draft' ? t(['مسودة', 'DRAFT']) : s.status === 'cancelled' || s.status === 'void' ? t(['ملغى', 'CANCELLED']) : !o.mark || s.plain ? undefined : again || i ? `${t(['نسخة', 'COPY'])} ${again + i}` : copies > 1 ? t(['الأصل', 'ORIGINAL']) : undefined
    return toPaper(form && s.forms ? { ...s, bill: s.forms[Number(form)]![1] } : s, { ...o, lang: tongue }, code, company, print, s.bill && o.paper !== '80mm' ? undefined : stamp)
  }))), [specs, form, JSON.stringify(o), company, print, past?.times])
  const sheets = useMemo(() => (loaded ? papers.map((p) => ({ p, ...layout(p, o.paper, o.turn ? o.turn === 'landscape' : !!p.landscape, measure) })) : []), [papers, loaded, o.paper, o.turn])
  const pages = sheets.flatMap((s, i) => Array.from({ length: s.pages }, (_, n) => ({ k: `${i}-${n}`, ops: s.ops.filter((x) => x.page === n), size: s.size, rtl: fromRight(s.p, o.paper), image: s.p.image })))
  const log = (format: string) => { for (const s of specs) if (s.doc) void api('/outputs', 'POST', { output: code, doc_type: s.doc[0], doc_id: s.doc[1], number: s.number, format, copies, lang: tongue }).catch(() => {}) }
  const go = async (what: string, fn: () => Promise<unknown>) => { setBusy(what); setErr(undefined); try { await fn() } catch (e) { if ((e as Error).name !== 'AbortError') setErr(e) } finally { setBusy('') } }
  const file = fileName(specs.length === 1 && first?.number ? first.number : `${name}-${today()}`)
  const pdf = async () => { const f = await fonts(), { toPdf } = await import('./out/pdf.ts'); return new Blob([await toPdf(papers, o.paper, o.turn ? o.turn === 'landscape' : null, f, qrBits) as BlobPart], { type: 'application/pdf' }) }
  const excel = async () => { const { writeXlsx } = await import('./out/xlsx.ts'); return writeXlsx(papers.filter((_, i) => first?.plain || i % copies === 0).map((x) => toSheet(x.bill && x.logo && !x.image ? { ...x, image: sign() } : x))) }
  const done = (format: string, ar: string, en: string) => { log(format); say('S', t([ar, en])) }
  const size = sheets[0] ? `${(sheets[0].size[0] / 72).toFixed(3)}in ${(sheets[0].size[1] / 72).toFixed(3)}in` : 'A4'
  return (
    <Modal wide title={`${t(title)} · ${code}`} onClose={onClose}>
      <div className="flex flex-wrap gap-2 mb-4">
        <button className="btn btn-main" disabled={!pages.length || !!busy} onClick={() => setPrinting(true)}><Printer size={16} />{t(['طباعة', 'Print'])}</button>
        <button className="btn" disabled={!loaded || !!busy} onClick={() => go('pdf', async () => { await saveFile(`${file}.pdf`, await pdf()); done('pdf', 'حُفظ ملف PDF', 'PDF file saved') })}><FileText size={16} />{busy === 'pdf' ? t(['جارٍ الإنشاء…', 'Creating…']) : 'PDF'}</button>
        <button className="btn" disabled={!!busy} onClick={() => go('xlsx', async () => { await saveFile(`${file}.xlsx`, await excel()); done('xlsx', 'حُفظ ملف Excel', 'Excel file saved') })}><FileSpreadsheet size={16} />Excel</button>
        {csv && <button className="btn" onClick={csv}><TableProperties size={16} />CSV</button>}
        {canShare() && <button className="btn" disabled={!loaded || !!busy} onClick={() => go('share', async () => { await share(`${file}.pdf`, await pdf()); log('pdf') })}><Share2 size={16} />{t(['مشاركة', 'Share'])}</button>}
      </div>
      <Alert error={err} />
      <div className="grid md:grid-cols-[14rem_minmax(0,1fr)] gap-5">
        <div className="grid grid-cols-2 md:grid-cols-1 gap-3 content-start">
          {first?.forms && <Choice label={['النسخة', 'Version']} value={form} set={setForm} options={[['', t(['حسب حالة الفاتورة', 'As the bill stands'])], ...first.forms.map(([l], i) => [String(i), t(l)] as [string, string])]} />}
          {!first?.bill && <Choice label={['اللغة', 'Language']} value={o.lang} set={(v) => change({ lang: v as Lang })} options={[['ar', 'العربية'], ['en', 'English']]} />}
          <Choice label={['الورق', 'Paper']} value={o.paper} set={(v) => change({ paper: v })} options={Object.keys(SIZES).map((k) => [k, k === '80mm' ? t(['إيصال 80 مم', 'Receipt 80 mm']) : k])} />
          <Choice label={['الاتجاه', 'Orientation']} value={o.turn} set={(v) => change({ turn: v as Options['turn'] })} options={[['', t(['تلقائي', 'Automatic'])], ['portrait', t(['طولي', 'Portrait'])], ['landscape', t(['عرضي', 'Landscape'])]]} />
          {!first?.plain && <Choice label={['عدد النسخ', 'Copies']} value={copies} set={(v) => setCopies(Number(v))} options={[1, 2, 3, 4, 5].map((n) => [String(n), String(n)])} />}
          <div className="col-span-2 md:col-span-1">
            {specs.some((s) => s.totals?.length || s.tables.some((x) => x.cols.some((c) => c.type === 'money' || c.priced))) && <Check label={['إظهار الأسعار والمبالغ', 'Show prices and amounts']} on={o.prices} set={(v) => change({ prices: v })} />}
            {!first?.plain && <><Check label={['الشعار', 'Logo']} on={o.logo} set={(v) => change({ logo: v })} /><Check label={['خانات التوقيع', 'Signature lines']} on={o.signs} set={(v) => change({ signs: v })} />{print.terms && <Check label={['الشروط والأحكام', 'Terms and conditions']} on={o.terms} set={(v) => change({ terms: v })} />}<Check label={['تمييز النسخ المعادة', 'Mark reprints as copies']} on={o.mark} set={(v) => change({ mark: v })} /></>}
          </div>
          {Number(past?.times) > 0 && <p className="text-mute col-span-2 md:col-span-1">{t([`سبق إخراجه ${past!.times} مرة، آخرها بواسطة ${past!.by ?? '—'}`, `Put out ${past!.times} times before, last by ${past!.by ?? '—'}`])}</p>}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1 mb-2 text-mute"><span className="me-auto">{t(['معاينة', 'Preview'])} · <span className="num">{pages.length}</span> {t(['صفحة', pages.length === 1 ? 'page' : 'pages'])}</span>
            <button type="button" className="btn btn-quiet px-2" aria-label={t(['تصغير', 'Zoom out'])} onClick={() => setZoom(Math.max(0.3, zoom - 0.12))}><ZoomOut size={16} /></button><button type="button" className="btn btn-quiet px-2" aria-label={t(['تكبير', 'Zoom in'])} onClick={() => setZoom(Math.min(1.4, zoom + 0.12))}><ZoomIn size={16} /></button></div>
          <div className="desk">{!loaded && !err ? <p className="text-mute p-8 text-center">{t(['جارٍ التجهيز…', 'Preparing…'])}</p> : pages.slice(0, 30).map((x) => <div key={x.k} className="mx-auto shrink-0" style={{ zoom }}><PageSvg {...x} /></div>)}
            {pages.length > 30 && <p className="text-center text-mute">{t([`تظهر أول 30 صفحة، ويُطبع الكل (${pages.length})`, `The first 30 pages are shown; all ${pages.length} are printed`])}</p>}</div>
        </div>
      </div>
      {printing && <Sheets size={size} done={() => { setPrinting(false); log('print') }}>{pages.map((x) => <PageSvg key={x.k} {...x} />)}</Sheets>}
    </Modal>
  )
}

/** The output button of a document or report. `build` runs in the language chosen for the paper. */
export function Output({ code, title = ['طباعة', 'Print'], build, name, main, label }: { code: string; title?: Label; build: () => Spec | Spec[]; name?: string; main?: boolean; label?: Label }) {
  const [make, setMake] = useState<(() => Spec[]) | null>(null)
  const open = () => setMake(() => () => [build()].flat())
  return <><button data-output className={`btn no-print ${main ? 'btn-main' : ''}`} onClick={open}><Printer size={16} />{t(label ?? ['طباعة وتصدير', 'Print / export'])}</button><On press="Print" run={open} />{make && <OutputDialog code={code} title={title} build={make} name={name ?? code} onClose={() => setMake(null)} />}</>
}
/** A list or report as an output: title, filters in words, table. */
export const listSpec = (title: Label, cols: Col[], rows: readonly Row[], meta: [Label, any][] = [], foot?: Row): Spec => ({ title, plain: true, meta, tables: [{ cols, rows, foot }] })

// ───────────── Labels with barcodes ─────────────
export function LabelsDialog({ labels, title, onClose }: { labels: () => (Label1 & { count?: number })[]; title: Label; onClose: () => void }) {
  const [size, setSize] = useState(() => { const s = localStorage.getItem('label-size') ?? ''; return LABELS[s] ? s : '50x30' }), [l, setL] = useState<Lang>(lang), [qr, setQr] = useState(false), [each, setEach] = useState(0), [printing, setPrinting] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>()
  const all = inLang(l, labels).flatMap((x) => Array.from({ length: Math.min(500, each || x.count || 1) }, () => ({ ...x, qr }))).slice(0, 2000)
  const [w, h] = LABELS[size]!
  return (
    <Modal wide title={t(title)} onClose={onClose}>
      <div className="flex flex-wrap gap-2 mb-4"><button className="btn btn-main" disabled={!all.length} onClick={() => setPrinting(true)}><Printer size={16} />{t(['طباعة', 'Print'])} (<span className="num">{all.length}</span>)</button>
        <button className="btn" disabled={busy || !all.length} onClick={async () => { setBusy(true); try { const { labelsToPdf } = await import('./out/pdf.ts'); await saveFile(`labels-${today()}.pdf`, new Blob([await labelsToPdf(all, size, l, await fonts(), qrBits) as BlobPart], { type: 'application/pdf' })) } catch (e) { setErr(e) } finally { setBusy(false) } }}><FileText size={16} />PDF</button></div>
      <Alert error={err} />
      <div className="grid sm:grid-cols-4 gap-3 mb-4"><Choice label={['مقاس الملصق (مم)', 'Label size (mm)']} value={size} set={(v) => { setSize(v); localStorage.setItem('label-size', v) }} options={Object.keys(LABELS).map((k) => [k, k.replace('x', ' × ')])} /><Choice label={['اللغة', 'Language']} value={l} set={(v) => setL(v as Lang)} options={[['ar', 'العربية'], ['en', 'English']]} />
        <label className="block"><span className="text-mute">{t(['ملصقات لكل صنف (0 = حسب الكمية)', 'Labels per item (0 = by quantity)'])}</span><input className="field mt-1 num" type="number" min={0} max={500} value={each} onChange={(e) => setEach(Math.max(0, Number(e.target.value)))} /></label><div className="self-end"><Check label={['مع رمز QR', 'With QR code']} on={qr} set={setQr} /></div></div>
      <div className="desk flex-row! flex-wrap">{all.slice(0, 24).map((x, i) => <LabelSvg key={i} l={x} size={size} rtl={l === 'ar'} />)}</div>
      {printing && <Sheets size={`${w}mm ${h}mm`} done={() => setPrinting(false)}>{all.map((x, i) => <LabelSvg key={i} l={x} size={size} rtl={l === 'ar'} />)}</Sheets>}
    </Modal>
  )
}
