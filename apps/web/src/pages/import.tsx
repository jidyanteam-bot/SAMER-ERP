import { CircleCheck, Download, FileSpreadsheet } from 'lucide-react'
import { useRef, useState } from 'react'
import { api, queryClient, saveFile, t, useCan, useLookups, type Label, type Row } from '../lib.tsx'
import { match, readSheet, tidy, type Column } from '../sheet.ts'
import { Alert, Table, Title } from '../ui.tsx'
import { Card, SitePicker } from './supply.tsx'

const col = (key: string, ar: string, en: string, more: Partial<Column> = {}): Column => ({ key, label: [ar, en], ...more }), num = (key: string, ar: string, en: string, sample: string, also: string[] = []): Column => ({ key, label: [ar, en], type: 'number', sample, also })
const KINDS: Record<string, { label: Label; need: string; cols: Column[] }> = {
  partners: { label: ['العملاء والموردون', 'Customers and suppliers'], need: 'partners:write', cols: [col('code', 'الرمز', 'Code', { required: true, sample: 'C-100', also: ['كود', 'رقم العميل', 'رقم المورد', 'customer code', 'supplier code', 'no'] }), col('name', 'الاسم', 'Name', { required: true, sample: 'شركة المثال', also: ['اسم العميل', 'اسم المورد', 'العميل', 'المورد', 'customer', 'supplier', 'customer name'] }), col('is_customer', 'عميل (نعم/لا)', 'Customer (yes/no)', { sample: 'نعم', also: ['عميل', 'is customer'] }), col('is_supplier', 'مورد (نعم/لا)', 'Supplier (yes/no)', { sample: 'لا', also: ['مورد', 'is supplier'] }), col('tax_number', 'الرقم الضريبي', 'Tax number', { sample: '', also: ['vat', 'vat number', 'الرقم الضريبى'] }), col('phone', 'الهاتف', 'Phone', { sample: '0112345678', also: ['الجوال', 'جوال', 'mobile', 'tel'] }), col('email', 'البريد', 'E-mail', { sample: 'info@example.com', also: ['البريد الالكتروني', 'email'] }), col('address', 'العنوان', 'Address', { sample: 'الرياض' }), num('payment_days', 'مدة السداد (يوم)', 'Payment days', '30', ['مده السداد', 'payment terms']), num('credit_limit', 'حد الائتمان', 'Credit limit', '10000'), col('currency', 'العملة', 'Currency')] },
  products: { label: ['المنتجات والخدمات', 'Products and services'], need: 'inventory:write', cols: [col('sku', 'الرمز', 'SKU', { required: true, sample: 'P-100', also: ['كود', 'كود الصنف', 'رقم الصنف', 'رمز الصنف', 'code', 'item code', 'item no'] }), col('name', 'الاسم', 'Name', { required: true, sample: 'منتج مثال', also: ['الصنف', 'اسم الصنف', 'اسم المنتج', 'المنتج', 'item', 'product', 'description', 'item name', 'product name'] }), col('name_en', 'الاسم بالإنجليزية', 'English name', { sample: 'Sample product' }), col('type', 'النوع', 'Type', { sample: 'بضاعة' }), col('uom', 'الوحدة', 'Unit', { sample: 'قطعة', also: ['وحده القياس', 'uom'] }), col('barcode', 'الباركود', 'Barcode', { sample: '', also: ['باركود', 'ean', 'gtin'] }), num('sale_price', 'سعر البيع', 'Sale price', '100', ['السعر', 'price', 'selling price']), num('purchase_price', 'سعر الشراء', 'Purchase price', '70', ['التكلفة', 'cost', 'cost price']), col('tax', 'نسبة الضريبة', 'Tax rate', { type: 'number', sample: '15', also: ['الضريبة', 'tax', 'vat'] }), num('reorder_point', 'حد إعادة الطلب', 'Reorder point', '10', ['الحد الادنى', 'minimum']), num('reorder_qty', 'كمية إعادة الطلب', 'Reorder quantity', '50'), col('track_lots', 'تتبع التشغيلات (نعم/لا)', 'Track batches (yes/no)', { sample: 'لا', also: ['تتبع التشغيلات'] })] },
  employees: { label: ['الموظفون', 'Employees'], need: 'hr:write', cols: [col('code', 'الرقم الوظيفي', 'Employee no.', { required: true, sample: 'E-100', also: ['الرمز', 'code', 'رقم الموظف', 'id'] }), col('name', 'الاسم', 'Name', { required: true, sample: 'موظف مثال', also: ['اسم الموظف', 'الموظف', 'employee', 'employee name'] }), col('department', 'القسم', 'Department', { required: true, sample: 'المبيعات', also: ['الادارة'] }), col('job_title', 'الوظيفة', 'Job title', { required: true, sample: 'مندوب', also: ['المسمى الوظيفي', 'position', 'title'] }), col('hire_date', 'تاريخ التعيين', 'Hire date', { type: 'date', required: true, sample: '2026-01-01', also: ['تاريخ المباشرة', 'start date', 'joining date'] }), { ...num('basic', 'الراتب الأساسي', 'Basic salary', '5000', ['الراتب', 'الاساسي', 'salary', 'basic']), required: true }, num('housing', 'بدل السكن', 'Housing', '1250', ['السكن', 'housing allowance']), num('transport', 'بدل النقل', 'Transport', '500', ['النقل', 'transport allowance']), col('email', 'البريد', 'E-mail', { sample: '', also: ['البريد الالكتروني', 'email'] }), col('phone', 'الهاتف', 'Phone', { sample: '', also: ['الجوال', 'mobile'] }), col('iban', 'الآيبان', 'IBAN', { sample: '', also: ['رقم الحساب'] })] },
  stock: { label: ['الأرصدة الافتتاحية للمخزون', 'Opening stock'], need: 'inventory:write', cols: [col('sku', 'الرمز أو الباركود', 'SKU or barcode', { required: true, sample: 'P-100', also: ['الرمز', 'كود', 'كود الصنف', 'رمز الصنف', 'الباركود', 'code', 'sku', 'item code', 'barcode'] }), { ...num('qty', 'الكمية', 'Quantity', '25', ['الرصيد', 'العدد', 'qty', 'on hand', 'stock']), required: true }, { ...num('unit_cost', 'تكلفة الوحدة', 'Unit cost', '70', ['التكلفة', 'سعر الشراء', 'cost']), required: true }, col('lot', 'التشغيلة', 'Batch', { sample: '', also: ['رقم التشغيلة', 'lot'] }), col('expiry_date', 'تاريخ الانتهاء', 'Expiry date', { type: 'date', sample: '', also: ['الصلاحية', 'expiry'] })] },
}

export function Import() {
  const can = useCan(), allowed = Object.keys(KINDS).filter((k) => can(KINDS[k]!.need)), [kind, setKind] = useState(allowed[0] ?? 'partners'), k = KINDS[kind]!, look = useLookups(), file = useRef<HTMLInputElement>(null)
  const [sheet, setSheet] = useState<{ name: string; head: string[]; rows: string[][] }>(), [map, setMap] = useState<string[]>([]), [update, setUpdate] = useState(false), [site, setSite] = useState<number>(), [r, setR] = useState<Row>(), [error, setError] = useState<unknown>(), [busy, setBusy] = useState(false)
  const reset = () => { setSheet(undefined); setR(undefined); setError(undefined) }, warehouse = site ?? look?.warehouses?.[0]?.id
  const open = async (f: File) => {
    reset()
    try {
      if (f.size > 10e6) throw new Error('too-big')
      const [head, ...rows] = await readSheet(f.name, await f.arrayBuffer())
      if (!head || !rows.length) throw new Error('empty')
      if (rows.length > 2000) throw new Error('rows')
      setSheet({ name: f.name, head, rows }); setMap(match(head, k.cols))
    } catch (e) {
      const why: Record<string, Label> = { 'old-xls': ['ملف xls قديم. احفظه من إكسل بصيغة xlsx ثم أعد المحاولة.', 'This is an old .xls file. Save it as .xlsx in Excel and try again.'], 'too-big': ['الملف كبير جداً. الحد 10 ميجابايت.', 'The file is too big. The limit is 10 MB.'], empty: ['لا توجد صفوف تحت سطر العناوين.', 'There are no rows below the headings.'], rows: ['الحد 2000 صف في الملف. قسّمه إلى أكثر من ملف.', 'The limit is 2,000 rows. Split the file.'] }
      setError(new Error(t(why[(e as Error).message] ?? ['تعذرت قراءة الملف. استخدم xlsx أو CSV.', 'The file could not be read. Use .xlsx or .csv.'])))
    } finally { if (file.current) file.current.value = '' }
  }
  const missing = sheet ? k.cols.filter((c) => c.required && !map.includes(c.key) && !(update && c.key !== k.cols[0]!.key)) : []
  const run = async (trial: boolean) => {
    setBusy(true); setError(undefined)
    try {
      const rows = sheet!.rows.map((x) => Object.fromEntries(map.flatMap((key, i) => (key ? [[key, tidy(x[i] ?? '', k.cols.find((c) => c.key === key)!.type)]] : []))))
      const d = await api(`/import/${kind}`, 'POST', { rows, trial, update, warehouse_id: kind === 'stock' ? warehouse : null })
      setR(d); if (d.saved) await queryClient.invalidateQueries()
    } catch (e) { setR(undefined); setError(e) } finally { setBusy(false) }
  }
  const change = (f: () => void) => { f(); setR(undefined) }
  return (
    <>
      <Title sub={t(['من إكسل أو CSV. لا يُحفظ شيء قبل أن تنجح كل الصفوف.', 'From Excel or CSV. Nothing is kept unless every row is right.'])}>{t(['استيراد من إكسل', 'Import from Excel'])}</Title>
      <section className="card p-4 flex flex-wrap items-end gap-3">
        <label className="block"><span className="text-mute">{t(['ماذا تستورد؟', 'What are you importing?'])}</span><select className="field mt-1" value={kind} onChange={(e) => { setKind(e.target.value); reset() }}>{allowed.map((x) => <option key={x} value={x}>{t(KINDS[x]!.label)}</option>)}</select></label>
        {kind === 'stock' && <SitePicker value={warehouse} onChange={(v) => change(() => setSite(v))} />}
        <button className="btn" onClick={() => void saveFile(`${kind}.csv`, `\ufeff${[k.cols.map((c) => t(c.label)), k.cols.map((c) => c.sample ?? '')].map((x) => x.map((v) => `"${v}"`).join(',')).join('\r\n')}\r\n`, 'text/csv')}><Download size={16} />{t(['نموذج فارغ', 'Template'])}</button>
        <input ref={file} type="file" accept=".xlsx,.csv,.txt,.xls" className="hidden" aria-label={t(['اختيار الملف', 'Choose the file'])} onChange={(e) => { const f = e.target.files?.[0]; if (f) void open(f) }} />
        <button className="btn btn-main" onClick={() => file.current?.click()}><FileSpreadsheet size={16} />{t(['اختيار ملف', 'Choose file'])}</button>
        {kind !== 'stock' && <label className="flex items-center gap-2 h-9"><input type="checkbox" className="size-4 accent-brand" checked={update} onChange={(e) => change(() => setUpdate(e.target.checked))} />{t(['تحديث الموجود بالرمز نفسه', 'Update records with the same code'])}</label>}
      </section>
      <div className="mt-3"><Alert error={error} /></div>
      {sheet && <Card title={[`${sheet.name}: ${sheet.rows.length} صف`, `${sheet.name}: ${sheet.rows.length} rows`]}>
        <div className="overflow-x-auto"><table className="grid-table"><thead>
          <tr>{sheet.head.map((h, i) => <th key={i}>{h || '—'}</th>)}</tr>
          <tr>{sheet.head.map((h, i) => <th key={i}><select className="field min-w-36" aria-label={`${t(['الحقل', 'Field'])}: ${h}`} value={map[i]} onChange={(e) => change(() => setMap(map.map((m, j) => (j === i ? e.target.value : m === e.target.value ? '' : m))))}><option value="">{t(['تجاهل', 'Ignore'])}</option>{k.cols.map((c) => <option key={c.key} value={c.key}>{t(c.label)}</option>)}</select></th>)}</tr></thead>
          <tbody>{sheet.rows.slice(0, 5).map((x, i) => <tr key={i}>{sheet.head.map((_, j) => <td key={j}>{x[j]}</td>)}</tr>)}</tbody></table></div>
        <div className="p-4 space-y-3">
          {missing.length > 0 && <p className="text-bad">{t(['حدّد عموداً لكل من:', 'Choose a column for:'])} {missing.map((c) => t(c.label)).join(t(['، ', ', ']))}</p>}
          <div className="flex flex-wrap gap-2"><button className="btn" disabled={busy || missing.length > 0} onClick={() => void run(true)}>{t(['فحص بلا حفظ', 'Check only'])}</button><button className="btn btn-main" disabled={busy || missing.length > 0 || !r || r.errors.length > 0 || r.saved} onClick={() => void run(false)}>{t(['استيراد', 'Import'])}</button></div>
          {r && !r.errors.length && <p role="status" className="flex items-center gap-2 text-good"><CircleCheck size={18} />{r.saved ? t([`تم: ${r.added} جديد، ${r.changed} محدّث.`, `Done: ${r.added} added, ${r.changed} updated.`]) : t([`كل الصفوف سليمة: ${r.added} جديد، ${r.changed} محدّث. اضغط «استيراد» للحفظ.`, `Every row is right: ${r.added} new, ${r.changed} to update. Press Import to keep them.`])}</p>}
          {r && r.errors.length > 0 && <><p role="alert" className="text-bad">{t([`لم يُحفظ شيء. صحّح ${r.errors.length} صفاً في الملف ثم اختره من جديد.`, `Nothing was kept. Correct ${r.errors.length} rows in the file and choose it again.`])}</p><Table rows={r.errors} cols={[{ key: 'row', label: ['صف الملف', 'Row in file'], render: (e) => (e.row ? <span className="num">{e.row + 1}</span> : '—') }, { key: 'ar', label: ['المشكلة', 'Problem'], render: (e) => t([e.ar, e.en]) }]} /></>}
        </div></Card>}
    </>
  )
}
