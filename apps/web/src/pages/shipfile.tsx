import { CheckCircle2, Download, FileSpreadsheet, Save } from 'lucide-react'
import { useRef, useState, type DragEvent } from 'react'
import { Link } from 'react-router'
import { shippingSpec, unit } from '../forms.tsx'
import { STATUS, api, inLang, nameOf, queryClient, saveFile, say, t, useCan, useLookups, type Label, type Row } from '../lib.tsx'
import { billSheet, type Bill, type Fill } from '../out/bill.ts'
import { readBills } from '../out/billfile.ts'
import { shape, type Paper } from '../out/paper.ts'
import type { Sheet, XCell } from '../out/xlsx.ts'
import { sign } from '../output.tsx'
import { readBook } from '../sheet.ts'
import { Alert, Badge, On, Table, Title, type Col } from '../ui.tsx'
import { Choices, useSpan } from './shipping.tsx'
import { Card } from './supply.tsx'

const n = (v: any) => Number(v) || 0
/** The form of one route: filled with its bill if there is one, else with its crew and the items it usually takes. */
function formOf(r: Row, items: Row[], date: string, trip: string, paper: Omit<Paper, 'bill'>): Sheet {
  const b: Row | null = r.bill, loaded = !!b && b.status !== 'draft'
  const base = shippingSpec(b ?? { ...r, status: 'draft', date, trip: n(trip), route: r.code, number: '', crates_out: 0, crates_back: 0, crates_damaged: 0, lines: [], checker: '', note: '', docs: [] }).bill!
  const listed = r.usual.length ? items.filter((p) => r.usual.includes(p.id)) : items.length <= 40 ? items : [], rows = base.rows.filter((x) => x.cells[0] !== 'CRATES'), crates = base.rows.find((x) => x.cells[0] === 'CRATES')
  const blank = (code = '', name = '', unit = '') => ({ cells: [code, name, '', unit, '', '', ''], n: Array(7).fill(null) as null[] })
  const usual = loaded ? [] : listed.filter((p) => !rows.some((x) => x.cells[0] === p.sku)).map((p) => blank(p.sku, nameOf(p), unit(p.uom))), more = loaded ? 0 : listed.length ? 8 : 20
  const bill: Bill = { ...base, note: '', left: base.left.map(([k, v]) => [k, k === 'Route' ? r.code : v]), right: base.right.map(([k, v, red]) => [k, k === 'Delivery Date' ? b?.date ?? date : k === 'Document status' && !b ? '' : v, red]), under: ['Route', r.code], rows: [crates ?? blank('CRATES', 'CRATES', 'PIECE'), ...rows, ...usual, ...Array.from({ length: more }, () => blank())] }
  const lines = new Map<string, Row>((b?.lines ?? []).map((l: Row) => [l.sku, l])), at = (k: string) => String(b?.[k] ?? '')
  const fill: Fill = {
    loaded, lists: { sheet: 'Lists', items: items.length, routes: 0 }, free: bill.rows.map((x) => n(lines.get(x.cells[0]!)?.free_qty) || null), batch: bill.rows.map(() => ''),
    more: [['Trip', String(b?.trip ?? trip), 'whole'], ['Driver', at('driver') || r.driver || ''], ['Seal NO', at('seal_no')], ['Note', at('note')], ['Arrival Date', at('expected_date'), 'date'], ['Return Date', '', 'date']],
  }
  return { ...billSheet({ ...paper, bill }, paper.image ? shape(paper.image) : 1, fill), name: r.code }
}
const GUIDE: Label[] = [
  ['كيف تملأ فواتير الشحن في هذا الملف', 'How to fill in the shipping bills in this file'],
  ['لكل خط ورقة بشكل فاتورة الشحن. اكتب في الخانات الصفراء فقط.', 'Every route has a sheet that looks like its shipping bill. Type in the yellow boxes only.'],
  ['عند الخروج: اكتب كمية التحميل أمام كل صنف، وعدد الصناديق في السطر الأول. الصنف بلا كمية يُتجاهل.', 'Going out: type the load of every item, and the number of crates in the first line. An item without a quantity is ignored.'],
  ['لإضافة صنف: اختر رمزه من القائمة في سطر فارغ، فيظهر اسمه ووحدته.', 'To add an item, choose its code from the list in an empty line; its name and unit appear.'],
  ['عند العودة: اكتب التالف والمنتهي والمرتجع في الملف نفسه أو في قالب جديد، ثم استورده.', 'Coming back: type damage, perished and return in the same file or a new template, and import it.'],
  ['يمين الفاتورة: الرحلة والسائق ورقم الختم وتاريخ الوصول والعودة والمجاني والتشغيلات. التشغيلات تُكتب هكذا: ‏A=20, B=4', 'Beside the bill: trip, driver, seal number, arrival and return dates, free goods and batches. Batches are written like this: A=20, B=4'],
  ['الأرقام هي الإجمالي وليست إضافة: استيراد الملف نفسه مرتين لا يكرر الحركة.', 'The figures are totals, not additions: importing the same file twice does not repeat anything.'],
  ['رحلة ثانية للخط في اليوم نفسه: انسخ ورقته واكتب 2 في خانة الرحلة وامسح رقم الفاتورة.', 'A second trip on the same day: copy the sheet of the route, type 2 in the box Trip and clear the serial number.'],
]
/** The workbook to fill in: a form for every route, the lists behind its boxes, and how to use it. */
export async function template(d: Row, date: string, trip: string, company: Row, print: Row): Promise<Blob> {
  const { writeXlsx } = await import('../out/xlsx.ts'), head = (s: string): XCell => ({ v: s, s: 'head' }), word = (s: any): XCell => ({ v: String(s ?? ''), s: 'text' })
  const sheets = inLang('en', () => {
    const paper: Omit<Paper, 'bill'> = { lang: 'en', title: 'Shipping Bill', logo: true, image: print.image || sign(), company: { name: company.name ?? '', lines: [] }, meta: [], parties: [], tables: [], totals: [], notes: [], signs: [], printed: 'ZVSTMPL', page: ['Page', 'of'] }
    return d.routes.map((r: Row) => { const s = formOf(r, d.items, date, trip, paper); return { ...s, rules: s.rules!.map((x) => (x.list?.includes('$E$') ? { ...x, list: `Lists!$E$2:$E$${d.routes.length + 1}` } : x)) } }) as Sheet[]
  })
  const lists: Sheet = { name: 'Lists', rtl: false, widths: [18, 44, 12, 3, 14, 34], header: 0, rows: [[head('Code'), head('Description'), head('Unit'), null, head('Route'), head('Name')], ...Array.from({ length: Math.max(d.items.length, d.routes.length) }, (_, i): XCell[] => inLang('en', () => { const p = d.items[i], r = d.routes[i]; return [...(p ? [word(p.sku), word(nameOf(p)), word(unit(p.uom))] : [null, null, null]), null, ...(r ? [word(r.code), word(nameOf(r))] : [])] }))] }
  const guide: Sheet = { name: 'Guide', rtl: true, widths: [70, 70], rows: GUIDE.map((g, i) => g.map((x): XCell => ({ v: i ? `${x}` : x, s: i ? 'text' : 'title' }))) }
  return writeXlsx([...sheets, lists, guide])
}

const DID: Record<string, Label> = { create: ['فاتورة جديدة', 'New bill'], change: ['تعديل البيانات', 'Details changed'], load: ['تحميل', 'Load out'], back: ['مرتجع وتالف', 'Return and damage'] }
const WHY: Record<string, Label> = {
  'old-xls': ['ملف xls قديم. احفظه من إكسل بصيغة xlsx ثم أعد المحاولة.', 'This is an old .xls file. Save it as .xlsx in Excel and try again.'], locked: ['الملف محمي بكلمة سر. احفظ نسخة بلا كلمة سر ثم أعد المحاولة.', 'The file has a password. Save a copy without one and try again.'],
  'too-big': ['الملف كبير جداً. الحد 10 ميجابايت.', 'The file is too big. The limit is 10 MB.'], none: ['لا توجد فاتورة شحن في الملف. استعمل القالب الجاهز.', 'There is no shipping bill in the file. Use the template.'], empty: ['لا توجد كميات في الملف. اكتبها في الخانات الصفراء ثم احفظ الملف.', 'There are no quantities in the file. Type them in the yellow boxes and save the file.'], many: ['الحد 100 فاتورة في الملف.', 'The limit is 100 bills in a file.'],
}
/** Shipping bills from a workbook: download the template, fill it in, and bring it back. */
export function BillFiles() {
  const [f, set] = useSpan(), can = useCan(), store = can('inventory:write'), look = useLookups(), pick = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ name: string; bills: Row[]; skipped: number } | null>(null), [load, setLoad] = useState(false), [r, setR] = useState<Row | null>(null), [error, setError] = useState<unknown>(), [busy, setBusy] = useState(''), [over, setOver] = useState(false)
  const go = async (what: string, job: () => Promise<unknown>) => { setBusy(what); setError(undefined); try { await job() } catch (e) { const w = WHY[(e as Error).message]; setError(w ? new Error(t(w)) : e instanceof SyntaxError || e instanceof TypeError || (e as Error).message === 'not-xlsx' || (e as Error).message === 'not-zip' ? new Error(t(['تعذرت قراءة الملف. استخدم القالب بصيغة xlsx.', 'The file could not be read. Use the template, as .xlsx.'])) : e) } finally { setBusy('') } }
  const setting = (k: string) => (look?.settings?.find((s) => s.key === k)?.value ?? {}) as Row
  const download = () => go('template', async () => {
    const d = await api<Row>(`/shipping/template?date=${f.date}&trip=${f.trip}${f.kind ? `&kind=${f.kind}` : ''}`)
    if (!d.routes.length) throw new Error(t(['لا خطوط شحن بعد.', 'There are no shipping routes yet.']))
    await saveFile(`Shipping-Bills-${f.date}.xlsx`, await template(d, f.date, String(f.trip), setting('company'), setting('print')))
    say('S', t(['حُفظ قالب إكسل', 'Excel template saved']))
  })
  const send = async (bills: Row[], trial: boolean, loading: boolean) => { const d = await api<Row>('/shipping/import', 'POST', { trial, load: loading, bills }); setR(d); if (d.saved) { say('S', t([`حُفظت فواتير الشحن: ${d.bills.length}`, `Shipping bills saved: ${d.bills.length}`])); await queryClient.invalidateQueries() } }
  const open = (x: File) => go('read', async () => {
    setR(null); setFile(null)
    if (x.size > 10e6) throw new Error('too-big')
    const all = readBills(await readBook(x.name, await x.arrayBuffer())), bills = all.filter((b) => b.lines.some((l) => [l.load, l.return, l.damage, l.perished].some((v) => v && v !== '0')))
    if (!bills.length) throw new Error(all.length ? 'empty' : 'none')
    if (bills.length > 100) throw new Error('many')
    setFile({ name: x.name, bills, skipped: all.length - bills.length }); await send(bills, true, load)
  })
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); const x = e.dataTransfer.files[0]; if (x) void open(x) }
  const qtyCol = (key: string, ar: string, en: string): Col => ({ key, label: [ar, en], type: 'qty' })
  const cols: Col[] = [{ key: 'sheet', label: ['الورقة', 'Sheet'] }, { key: 'route', label: ['الخط', 'Route'], render: (x) => `${x.route} · ${nameOf(x, 'route_name')}` }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'trip', label: ['الرحلة', 'Trip'], type: 'int' },
    { key: 'number', label: ['الفاتورة', 'Bill'], render: (x) => (x.id && x.number ? <Link className="text-brand underline" to={`/shipping/${x.id}`}>{x.number}</Link> : <span className="text-mute">{t(['جديدة', 'New'])}</span>) }, { key: 'done', label: ['ما يحدث', 'What happens'], render: (x) => (x.done.length ? x.done.map((k: string) => t(DID[k]!)).join(' + ') : <span className="text-mute">{t(['لا تغيير', 'No change'])}</span>) },
    { key: 'items', label: ['الأصناف', 'Items'], type: 'int' }, qtyCol('load', 'التحميل', 'Load'), qtyCol('damage', 'التالف', 'Damage'), qtyCol('perished', 'المنتهي', 'Perished'), qtyCol('return', 'المرتجع', 'Return'), { key: 'status', label: ['الحالة', 'Status'], render: (x) => <Badge s={x.status} />, text: (x) => STATUS[x.status]?.[0] ?? '' }]
  const errors: Row[] = r?.errors ?? [], work = (r?.bills ?? []).some((b: Row) => b.done.length)
  return (
    <>
      <Title sub={t(['نزّل القالب، املأه في إكسل، ثم ارفعه: تُنشأ الفواتير بكل تفاصيلها.', 'Download the template, fill it in with Excel, and upload it: the bills are made with all their details.'])}>{t(['فواتير الشحن من إكسل', 'Shipping bills from Excel'])}</Title>
      <section className="card"><div className="sap-group"><h2 className="font-semibold">{t(['1. نزّل القالب', '1. Download the template'])}</h2></div>
        <Choices f={f} set={set} keys={['date', 'trip']}><button type="button" className="btn btn-main" disabled={!!busy || !look} onClick={() => void download()}><Download size={16} />{t(busy === 'template' ? ['جارٍ التجهيز…', 'Preparing…'] : ['تنزيل القالب', 'Download template'])}</button><On press="Template" run={() => void download()} /></Choices>
        <p className="p-4 text-mute">{t(['ورقة لكل خط بشكل فاتورة الشحن نفسها، وفيها المندوب والشاحنة وأصناف الخط. وإن كانت للخط فاتورة في هذا اليوم جاءت معبأة لتكتب المرتجع والتالف والمنتهي.', 'One sheet for every route in the very form of the shipping bill, with its salesman, truck and items. A route that already has a bill on this day comes filled in, ready for return, damage and perished.'])}</p></section>
      <section className="card mt-4"><div className="sap-group"><h2 className="font-semibold">{t(['2. ارفع الملف بعد ملئه', '2. Upload the file when it is filled in'])}</h2></div>
        <div className={`m-4 p-6 rounded-xl border-2 border-dashed text-center ${over ? 'border-brand' : 'border-line'}`} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}>
          <input ref={pick} type="file" accept=".xlsx,.xlsm,.csv,.xls" className="hidden" aria-label={t(['اختيار الملف', 'Choose the file'])} onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) void open(x) }} />
          <button type="button" className="btn btn-main" disabled={!!busy} onClick={() => pick.current?.click()}><FileSpreadsheet size={16} />{t(busy === 'read' ? ['جارٍ القراءة…', 'Reading…'] : ['اختيار ملف', 'Choose file'])}</button>
          <p className="text-mute mt-2">{file ? <bdi>{file.name}</bdi> : t(['أو اسحب الملف إلى هنا', 'or drop the file here'])}</p></div>
        {store && <label className="flex items-center gap-2 px-4 pb-4"><input type="checkbox" className="size-4 accent-brand" checked={load} disabled={!!busy || r?.saved} onChange={(e) => { const v = e.target.checked; setLoad(v); if (file) void go('check', () => send(file.bills, true, v)) }} />{t(['تحميل الشاحنات أيضاً: خروج البضاعة من المستودع', 'Load the trucks as well: the goods leave the warehouse'])}</label>}
      </section>
      <div className="mt-3"><Alert error={error} /></div>
      {r && errors.length > 0 && <Card title={[`أخطاء يجب تصحيحها في الملف (${errors.length})`, `Mistakes to correct in the file (${errors.length})`]}><Table rows={errors.map((e, id) => ({ ...e, id }))} cols={[{ key: 'sheet', label: ['الورقة', 'Sheet'] }, { key: 'row', label: ['السطر', 'Row'], render: (e) => (e.row ? <span className="num">{e.row}</span> : '—') }, { key: 'why', label: ['السبب', 'Reason'], render: (e) => <span className="text-bad">{t([e.ar, e.en])}</span> }]} /></Card>}
      {r && r.bills.length > 0 && <Card title={r.saved ? ['حُفظت الفواتير', 'Bills saved'] : ['3. راجع ثم احفظ', '3. Check, then save']} side={r.saved ? <span className="text-good flex items-center gap-1"><CheckCircle2 size={16} />{t(['تم', 'Done'])}</span> : <button type="button" className="btn btn-main" disabled={!!busy || errors.length > 0 || !work} onClick={() => void go('save', () => send(file!.bills, false, load))}><Save size={15} />{t([`حفظ الفواتير (${r.bills.length})`, `Save bills (${r.bills.length})`])}</button>}>
        <Table rows={r.bills.map((b: Row, i: number) => ({ ...b, id: b.id ?? `new${i}` }))} cols={cols} foot={{ sheet: t(['المجموع', 'Total']), ...Object.fromEntries(['load', 'damage', 'perished', 'return'].map((k) => [k, r.bills.reduce((a: number, b: Row) => a + n(b[k]), 0)])) }} />
        {!r.saved && file!.skipped > 0 && <p className="p-3 text-mute">{t([`أوراق بلا كميات تُركت: ${file!.skipped}`, `Sheets without quantities left out: ${file!.skipped}`])}</p>}</Card>}
    </>
  )
}
