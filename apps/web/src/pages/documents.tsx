import { TX } from '../tx.ts'
import { MessageCircle } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ENUM, money, qty, t, useApi, useCan, useLookups, useSend, type Label, type Row, nameOf } from '../lib.tsx'
import { Codes, countCodes, sendCodes, type Code } from '../codes.tsx'
import { PrintDoc } from '../forms.tsx'
import { Attachments } from './platform.tsx'
import { Qr } from './pos.tsx'
import { FileButton } from './warehouse.tsx'
import { amendFields, bankField, orderFields } from '../resources.tsx'
import { Receive } from './supply.tsx'
import { Action, Alert, Badge, Form, List, Loading, Modal, Stat, Table, Title, type Field, On } from '../ui.tsx'
import { Work } from '../work.tsx'
import { Reserved } from './reservations.tsx'

const date: Field = { key: 'date', label: ['التاريخ', 'Date'], type: 'date', required: true }
const useDoc = (path: string) => { const { id } = useParams(); return { id, ...useApi(`${path}/${id}`) } }
const Section = ({ title, children }: { title: Label; children: ReactNode }) => <section className="card mt-4"><h2 className="sap-group">{t(title)}</h2>{children}</section>

/** Quantities per line, prefilled with what is still open: used for delivery, receipt, invoicing and returns. */
function Quantities({ label, path, lines, open, idKey, extra = [], price, main, codes, from }: { codes?: 'pick' | 'lots'; from?: number; label: Label; path: string; lines: Row[]; open: (l: Row) => number; idKey: string; extra?: Field[]; price?: boolean; main?: boolean }) {
  const [show, setShow] = useState(false)
  const todo = lines.filter((l) => open(l) > 0)
  const [q, setQ] = useState<Row>({}), [p, setP] = useState<Row>({}), [c, setC] = useState<Record<number, Code[]>>({})
  const start = () => { setQ(Object.fromEntries(todo.map((l) => [l.id, open(l)]))); setP(Object.fromEntries(todo.map((l) => [l.id, Number(l.price)]))); setC({}); setShow(true) }
  if (!todo.length) return null
  return (
    <>
      <button className={`btn ${main ? 'btn-main' : ''}`} onClick={start}>{t(label)}</button><On press={label[1]} run={start} />
      {show && <Modal title={t(label)} wide onClose={() => setShow(false)}>
        <table className="w-full mb-4 align-top"><thead><tr className="text-mute"><th className="text-start font-normal">{t(['البند', 'Item'])}</th><th className="font-normal text-end">{t(['المتبقي', 'Open'])}</th><th className="font-normal text-end">{t(['الكمية', 'Quantity'])}</th>{codes && todo.some((x) => x.track_lots) && <th className="font-normal text-start ps-3">{t(['التسلسلي / التشغيلة (فارغ = الأقرب انتهاءً)', 'Serial / batch (empty = first to expire)'])}</th>}{price && <th className="font-normal text-end">{t(['سعر الفاتورة', 'Billed price'])}</th>}</tr></thead>
          <tbody>{todo.map((l) => <tr key={l.id}><td className="py-1">{l.product ?? l.description}</td><td className="text-end"><span className="num">{qty(open(l))}</span></td>
            <td className="w-32 ps-3"><input aria-label={t(['الكمية', 'Quantity'])} className="field num text-end" type="number" step="any" min={0} max={open(l)} value={q[l.id]} onChange={(e) => setQ({ ...q, [l.id]: e.target.value })} /></td>
            {codes && todo.some((x) => x.track_lots) && <td className="ps-3 py-1">{l.track_lots && <Codes serial={!!l.track_serials} name={l.product ?? l.description} product={from ? l.product_id : undefined} from={from} need={Number(q[l.id] || 0)} value={c[l.id]} onChange={(v) => { setC({ ...c, [l.id]: v }); if (l.track_serials && countCodes(v) > Number(q[l.id] || 0)) setQ({ ...q, [l.id]: countCodes(v) }) }} />}</td>}
            {price && <td className="w-32 ps-3"><input aria-label={t(['سعر الفاتورة', 'Billed price'])} className="field num text-end" type="number" step="any" min={0} value={p[l.id]} onChange={(e) => setP({ ...p, [l.id]: e.target.value })} /></td>}</tr>)}</tbody></table>
        <Form fields={[date, ...extra]} action={path} submit={label} onDone={() => setShow(false)} transform={(b) => ({ ...b, lines: todo.filter((l) => Number(q[l.id]) > 0).map((l) => ({ [idKey]: l.id, qty: q[l.id], ...(codes && { [codes]: sendCodes(c[l.id]) }), ...(price && { price: p[l.id] }) })) })} />
      </Modal>}
    </>
  )
}

export function Order({ side }: { side: 'sale' | 'purchase' }) {
  const path = side === 'sale' ? '/sales/orders' : '/purchases/orders', mod = side === 'sale' ? 'sales' : 'purchase', inv = side === 'sale' ? '/sales/invoices' : '/purchases/invoices'
  const { data: o, error } = useDoc(path), can = useCan(), go = useNavigate(), [edit, setEdit] = useState(false)
  if (!o) return error ? <Alert error={error} /> : <Loading />
  const live = o.status === 'confirmed' || o.status === 'done', draft = o.status === 'draft', left = (l: Row) => +(l.qty - l.moved_qty - l.waiting).toFixed(4)
  const flow: [Label, Row[], (r: Row) => ReactNode][] = [
    [side === 'sale' ? ['التسليم', 'Deliveries'] : ['الاستلام', 'Receipts'], [...o.flow.deliveries.filter((d: Row) => side === 'sale' && d.status === 'open'), ...o.flow.shipments], (r) => r.status === 'open' ? <><Link className="text-brand underline" to={`/deliveries/${r.id}?t=VL02N`}>{r.number}</Link> · <span className="num">{qty(r.qty)}</span> <Badge s="open" /></> : <>{r.id && can('inventory:read') ? <Link className="text-brand underline" to={`/shipments/${r.id}`}>{r.number}</Link> : r.number} · {t(ENUM[r.kind]!)} · <span className="num">{money(r.value)}</span>{Number(r.damaged) > 0 && <span className="text-bad"> · {t(['تالف', 'damaged'])} <span className="num">{qty(r.damaged)}</span></span>}{r.delivery_note && ` · ${r.delivery_note}`}{r.lots && <div className="text-mute">{t(['تشغيلات', 'Batches'])}: {r.lots}</div>}</>],
    [['الفواتير', 'Invoices'], o.flow.invoices, (r) => <Link className="text-brand underline" to={`${inv}/${r.id}`}>{r.number} · <span className="num">{money(r.total)}</span></Link>],
    [['المدفوعات', 'Payments'], o.flow.payments, (r) => <>{r.number} · <span className="num">{money(r.amount)}</span> <Badge s={r.status} /></>],
    [['القيود المحاسبية', 'Journal entries'], o.flow.entries, (r) => can('finance:read') ? <Link className="text-brand underline" to={`/journal/${r.id}`}>{r.number} · <span className="num">{money(r.total)}</span></Link> : r.number],
  ]
  if (edit) return (
    <>
      <Title sub={<>{o.partner} · <span className="num">{o.date}</span> · <Badge s={o.status} />{!draft && <div className="mt-1">{t(['لا تنقص الكمية عما نُفذ أو وُضع على تسليم، ويثبت السعر بعد بدء التنفيذ. إذا زادت القيمة يُعاد فحص الاعتماد.', 'Quantities stay above what was processed or put on a delivery, and prices are fixed once goods have moved. A higher value is checked for approval again.'])}</div>}</>} actions={<button className="btn" onClick={() => setEdit(false)}>{t(['رجوع', 'Back'])}</button>}>{t(side === 'sale' ? ['تغيير أمر بيع', 'Change sales order'] : ['تغيير أمر شراء', 'Change purchase order'])} · {o.number}</Title>
      <Work kind={path} fields={draft ? orderFields(side) : amendFields(side)} transform={draft ? undefined : (b) => ({ partner_id: o.partner_id, warehouse_id: o.warehouse_id, date: o.date, currency: o.currency, ...b })} initial={{ ...o, lines: o.lines.map((l: Row) => ({ id: l.id, product_id: l.product_id, qty: Number(l.qty), price: Number(l.price), discount: Number(l.discount), tax_id: l.tax_id })) }} action={`${path}/${o.id}`} method="PUT" onDone={() => setEdit(false)} />
    </>
  )
  return (
    <>
      <Title sub={<>{o.partner} · <span className="num">{o.date}</span> · <Badge s={o.status} />{o.status === 'pending' && ` — ${o.pending_reason}`}{o.requisition && <> · <Link className="text-brand underline" to={`/requisitions/${o.requisition_id}`}>{o.requisition}</Link></>}</>} actions={<>
        <PrintDoc kind={`${side}_order`} row={o} />
        {['draft', 'pending', 'confirmed'].includes(o.status) && can(`${mod}:write`) && <><button className="btn" onClick={() => setEdit(true)}>{t(['تعديل', 'Edit'])}</button><On press="Edit" run={() => setEdit(true)} /></>}
        {o.status === 'draft' && can(`${mod}:write`) && <><Action main label={['تأكيد', 'Confirm']} path={`${path}/${o.id}/confirm`} /></>}
        {o.status === 'pending' && can(`${mod}:approve`) && <Action main label={['اعتماد', 'Approve']} path={`${path}/${o.id}/approve`} />}
        {o.status === 'confirmed' && side === 'sale' && can('inventory:write') && o.lines.some((l: Row) => l.type !== 'service' && Number(l.moved_qty) < Number(l.qty)) && (o.lines.some((l: Row) => Number(l.allocated) > 0) ? <Action label={['تحرير التخصيص', 'Release stock']} path="/allocations/release" body={{ order_id: o.id }} /> : <Action label={['تخصيص المخزون', 'Allocate stock']} path="/allocations/run" body={{ warehouse_id: o.warehouse_id, order_id: o.id }} />)}
        {o.status === 'confirmed' && side === 'purchase' && can('inventory:write') && <Receive path={`${path}/${o.id}/ship`} lines={o.lines} />}
        {o.status === 'confirmed' && side === 'sale' && can('inventory:write') && o.lines.some((l: Row) => left(l) > 0) && <><Action main label={['إنشاء تسليم', 'Create delivery']} path="/deliveries" fields={[{ ...date, label: ['تاريخ التسليم', 'Delivery date'] }]} transform={(b) => ({ ...b, order_id: o.id })} onDone={(d) => go(`/deliveries/${d.id}?t=VL02N`)} /><Quantities codes="pick" from={o.warehouse_id} label={['تسليم فوري', 'Deliver']} path={`${path}/${o.id}/ship`} lines={o.lines} open={left} idKey="order_line_id" /></>}
        {live && side === 'purchase' && <FileButton path={`/edi/orders/${o.id}`} label="EDI" />}
        {live && can(`${mod}:write`) && <Quantities main label={['إصدار فاتورة', 'Invoice']} path={`${path}/${o.id}/invoice`} lines={o.lines} open={(l) => +(l.moved_qty - l.invoiced_qty).toFixed(4)} idKey="order_line_id" price={side === 'purchase'} extra={side === 'purchase' ? [{ key: 'external_ref', label: ['رقم فاتورة المورد', 'Supplier invoice no.'], required: true }] : []} />}
        {['draft', 'pending', 'confirmed'].includes(o.status) && can(`${mod}:write`) && <Action bad label={['إلغاء', 'Cancel']} path={`${path}/${o.id}/cancel`} confirm={['سيُلغى الأمر، أو يُغلق المتبقي منه إذا نُفذ جزء منه.', 'The order is cancelled, or its remainder closed if part of it was already processed.']} />}
      </>}>{o.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['قبل الضريبة', 'Subtotal']} value={money(o.subtotal)} /><Stat label={['الضريبة', 'Tax']} value={money(o.tax_total)} /><Stat label={['الإجمالي', 'Total']} value={`${money(o.total)} ${o.currency}`} /><Stat label={['أنشأه', 'Created by']} value={o.creator ?? '—'} /></div>
      <Section title={['البنود', 'Lines']}><Table rows={o.lines} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['المنتج', 'Product'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }, { key: 'price', label: ['السعر', 'Price'], type: 'qty' }, { key: 'discount', label: ['خصم', 'Discount'], type: 'pct' }, { key: 'net', label: ['الصافي', 'Net'], type: 'money' }, { key: 'moved_qty', label: side === 'sale' ? ['المسلَّم', 'Delivered'] : ['المستلم', 'Received'], type: 'qty' }, { key: 'invoiced_qty', label: ['المفوتر', 'Invoiced'], type: 'qty' }, { key: 'returned_qty', label: ['المرتجع', 'Returned'], type: 'qty' }, { key: 'on_hand', label: ['الرصيد', 'On hand'], type: 'qty', render: (l) => l.type === 'service' ? '—' : <span className="num">{qty(l.on_hand)}</span> }, ...(side === 'sale' ? [{ key: 'allocated', label: ['مخصص', 'Allocated'] as Label, type: 'qty' as const }] : [])]} /></Section>
      <Section title={['مسار المستند عبر الإدارات', 'Document flow across departments']}>
        <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4 p-4">{flow.map(([label, rows, show]) => <div key={label[1]}><h3 className="text-mute mb-1.5">{t(label)}</h3>{rows.length ? <ul className="space-y-1">{rows.map((r, i) => <li key={i}>{show(r)}</li>)}</ul> : '—'}</div>)}</div>
      </Section>
      <Attachments type={`${side}_order`} id={o.id} />
    </>
  )
}

/** A local number such as 0501234567 as WhatsApp wants it. Empty lets the user choose the contact. */
const whatsapp = (p?: string) => { const d = (p ?? '').replace(/\D/g, '').replace(/^00/, ''); return /^05\d{8}$/.test(d) ? `966${d.slice(1)}` : /^5\d{8}$/.test(d) ? `966${d}` : d.length >= 10 && !d.startsWith('0') ? d : '' }

export function Invoice({ side }: { side: 'sale' | 'purchase' }) {
  const path = side === 'sale' ? '/sales/invoices' : '/purchases/invoices'
  const { data: i, error } = useDoc(path), can = useCan(), company = useLookups()?.settings?.find((s) => s.key === 'company')?.value
  if (!i) return error ? <Alert error={error} /> : <Loading />
  const heading: Label = i.kind === 'credit' ? ['إشعار دائن/مدين', 'Credit / debit note'] : side === 'sale' ? ['فاتورة ضريبية', 'Tax invoice'] : ['فاتورة مورد', 'Supplier invoice']
  const party = (p: Row, title: Label) => <div><div className="text-mute">{t(title)}</div><div className="font-semibold">{p?.name}</div>{p?.tax_number && <div>{t(['الرقم الضريبي', 'Tax no.'])}: <span className="num">{p.tax_number}</span></div>}<div>{p?.address}</div><div><span className="num">{p?.phone}</span></div></div>
  return (
    <>
      <div className="no-print"><Title sub={<Badge s={i.status} />} actions={<>
        <PrintDoc kind={`${side}_invoice`} row={i} />
        {side === 'sale' && can('sales:write') && <Action label={['إرسال بالبريد', 'E-mail']} path={`/sales/invoices/${i.id}/email`} initial={{ to: i.partner_info?.email }} fields={[{ key: 'to', label: ['البريد الإلكتروني', 'E-mail address'], required: true, full: true }]} />}
        {side === 'sale' && <a className="btn" target="_blank" rel="noreferrer" href={`https://wa.me/${whatsapp(i.partner_info?.phone)}?text=${encodeURIComponent(t([`السلام عليكم، فاتورتكم رقم ${i.number} من ${company?.name ?? ''} بتاريخ ${i.date} بمبلغ ${money(i.total)} ${i.currency}، المتبقي ${money(i.open)}، وتستحق في ${i.due_date}. شكراً لكم.`, `Hello, your invoice ${i.number} from ${company?.name ?? ''} dated ${i.date} is ${money(i.total)} ${i.currency}, ${money(i.open)} open, due on ${i.due_date}. Thank you.`]))}`}><MessageCircle size={16} />{t(['واتساب', 'WhatsApp'])}</a>}
        {can('finance:write') && <Action label={['تعديل', 'Edit']} path={`${path}/${i.id}`} method="PUT" initial={i} fields={[{ key: 'due_date', label: ['الاستحقاق', 'Due date'], type: 'date', required: true }, { key: 'external_ref', label: side === 'sale' ? ['مرجع العميل', 'Customer reference'] : ['رقم فاتورة المورد', 'Supplier invoice no.'], required: side === 'purchase' && i.kind === 'invoice' }, ...(i.einvoice ? [] : [{ key: 'notes', label: ['ملاحظات', 'Notes'] as Label, type: 'textarea' as const }])]} transform={(b) => ({ notes: i.notes, ...b })} />}
        {i.einvoice && <FileButton path={`/einvoices/${i.id}/xml`} label="XML" />}{side === 'sale' && <FileButton path={`/edi/invoic/${i.id}`} label="EDI" />}
        {i.kind === 'invoice' && i.origin !== 'asset' && can(`${side === 'sale' ? 'sales' : 'purchase'}:write`) && can('inventory:write') && <Quantities codes="lots" label={['مرتجع', 'Return']} path={`${path}/${i.id}/return`} lines={i.lines} open={(l) => +(l.qty - l.returned_qty).toFixed(4)} idKey="invoice_line_id" extra={[{ key: 'reason', label: ['السبب', 'Reason'] }, { key: 'blocked', type: 'bool', label: side === 'sale' ? ['بضاعة تالفة: تُعزل ولا تعود للبيع', 'Damaged: set aside, not back to sale'] : ['من البضاعة التالفة المعزولة', 'Take from set-aside damaged goods'] }]} />}
        {can('finance:write') && Number(i.open) > 0 && <Link className="btn btn-main" to={`/payments?partner=${i.partner_id}`}>{t(['تسجيل دفعة', 'Record payment'])}</Link>}
      </>}>{i.number}</Title></div>
      <article className="card p-6 space-y-6">
        <div className="flex flex-wrap justify-between gap-6"><div><h2 className="text-lg font-semibold">{t(heading)}</h2><div>{i.number}</div>{i.external_ref && <div className="text-mute">{i.external_ref}</div>}</div><div className="text-end"><div>{t(['التاريخ', 'Date'])}: <span className="num">{i.date}</span></div><div>{t(['الاستحقاق', 'Due'])}: <span className="num">{i.due_date}</span></div>{i.order_number && <div>{t(['الأمر', 'Order'])}: {i.order_number}</div>}</div></div>
        <div className="grid sm:grid-cols-2 gap-6">{side === 'sale' ? <>{party(company, ['البائع', 'Seller'])}{party(i.partner_info, ['العميل', 'Customer'])}</> : <>{party(i.partner_info, ['المورد', 'Supplier'])}{party(company, ['المشتري', 'Buyer'])}</>}</div>
        <Table rows={i.lines} cols={[{ key: 'description', label: ['البيان', 'Description'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }, { key: 'price', label: ['السعر', 'Price'], type: 'qty' }, { key: 'discount', label: ['خصم', 'Discount'], type: 'pct' }, { key: 'net', label: ['الصافي', 'Net'], type: 'money' }, { key: 'tax_rate', label: ['الضريبة %', 'Tax %'], type: 'pct' }, { key: 'tax', label: ['الضريبة', 'Tax'], type: 'money' }]} />
        <div className="flex flex-wrap items-end justify-between gap-6">{i.qr ? <div><Qr text={i.qr} />{i.einvoice && <div className="text-mute text-xs mt-1">{t(['الفاتورة الإلكترونية رقم', 'E-invoice no.'])} <span className="num">{i.einvoice.icv}</span></div>}</div> : <span />}<dl className="w-full max-w-xs space-y-1">{([[['قبل الضريبة', 'Subtotal'], i.subtotal], [['الضريبة', 'Tax'], i.tax_total], [['الإجمالي', 'Total'], i.total], [['المسدد', 'Settled'], i.settled], [['المتبقي', 'Balance due'], i.open]] as [Label, string][]).map(([l, v], k) => <div key={k} className={`flex justify-between gap-8 ${k === 2 || k === 4 ? 'font-semibold border-t border-line pt-1' : ''}`}><dt>{t(l)}</dt><dd className="num">{money(v)} {i.currency}</dd></div>)}</dl></div>
        {i.payments.length > 0 && <div className="no-print text-mute">{t(['الدفعات', 'Payments'])}: {i.payments.map((p: Row) => `${p.number} (${money(p.amount)}${p.status === 'void' ? ` ${t(['ملغاة', 'void'])}` : ''})`).join(t(['، ', ', ']))}</div>}
      </article>
      <Attachments type={`${side}_invoice`} id={i.id} />
    </>
  )
}

export function Journal() {
  const { data: e, error } = useDoc('/journal'), can = useCan(), go = useNavigate()
  if (!e) return error ? <Alert error={error} /> : <Loading />
  return (
    <>
      <Title sub={<><span className="num">{e.date}</span> · {t(ENUM[e.kind]!)} · {e.creator}{e.reversed_by && ` · ${t(['معكوس بالقيد', 'Reversed by'])} ${e.reversed_by}`}</>} actions={<><PrintDoc kind="journal" row={e} />{can('finance:approve') && <><Action label={['تعديل البيان', 'Edit']} path={`/journal/${e.id}`} method="PUT" initial={e} fields={[{ key: 'memo', label: ['البيان', 'Memo'], required: true, full: true }]} />{e.kind === 'manual' && !e.reversed_by && <Action bad label={['عكس القيد', 'Reverse']} path={`/journal/${e.id}/reverse`} fields={[date]} onDone={(r) => go(`/journal/${r.id}`)} />}</>}</>}>{e.number}</Title>
      <p className="mb-3">{nameOf(e, 'memo')}</p>
      <section className="card"><Table rows={e.lines} foot={{ code: t(['المجموع', 'Total']), debit: e.total, credit: e.total }} cols={[{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'account', label: ['الحساب', 'Account'] }, { key: 'debit', label: ['مدين', 'Debit'], type: 'money' }, { key: 'credit', label: ['دائن', 'Credit'], type: 'money' }, { key: 'partner', label: ['الطرف', 'Partner'] }, { key: 'cost_center', label: ['مركز التكلفة', 'Cost center'] }, { key: 'project', label: ['المشروع', 'Project'] }]} /></section>
      <Attachments type="journal" id={e.id} />
    </>
  )
}

export function Payroll() {
  const { data: r, error } = useDoc('/payroll'), can = useCan()
  if (!r) return error ? <Alert error={error} /> : <Loading />
  return (
    <>
      <Title sub={<><span className="num">{r.month}/{r.year}</span> · <Badge s={r.status} /></>} actions={<>
        <PrintDoc kind="payslip" row={r} />
        {r.status === 'draft' && can('hr:write') && <Action label={['إعادة احتساب', 'Recalculate']} path="/payroll" body={{ year: r.year, month: r.month }} />}
        {r.status === 'draft' && can('hr:approve') && <Action main label={['اعتماد وترحيل', 'Approve and post']} path={`/payroll/${r.id}/post`} />}
        {r.status === 'posted' && can('finance:write') && <Action main label={['صرف الرواتب', 'Pay salaries']} path={`/payroll/${r.id}/pay`} fields={[date, bankField()]} />}
      </>}>{r.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4"><Stat label={['الإجمالي', 'Gross']} value={money(r.gross)} /><Stat label={['الاستقطاعات', 'Deductions']} value={money(r.deductions)} /><Stat label={['الصافي', 'Net']} value={money(r.net)} /><Stat label={['تأمينات صاحب العمل', 'Employer insurance']} value={money(r.employer_cost)} /></div>
      <section className="card"><Table rows={r.lines} cols={[{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'employee', label: ['الموظف', 'Employee'] }, { key: 'cost_center', label: ['مركز التكلفة', 'Cost center'] }, { key: 'salary', label: ['الراتب', 'Salary'], type: 'money' }, { key: 'overtime', label: ['إضافي', 'Overtime'], type: 'money' }, { key: 'unpaid_leave', label: ['إجازة بدون راتب', 'Unpaid leave'], type: 'money' }, { key: 'insurance', label: ['تأمينات', 'Insurance'], type: 'money' }, { key: 'net', label: ['الصافي', 'Net'], type: 'money' }]} /></section>
    </>
  )
}

const picksField = (components: Row[]): Field => ({ key: 'picks', label: ['التشغيلات أو الأرقام التسلسلية المصروفة (إلزامية لذات الرقم التسلسلي)', 'Batches or serial numbers used (required for serial items)'], type: 'lines', fields: [{ key: 'product_id', label: ['المادة', 'Component'], type: 'select', options: () => components.filter((c) => c.track_lots).map((c) => ({ id: c.product_id, sku: c.sku, name: c.product })) }, { key: 'code', label: ['الرقم', 'Number'], required: true }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'number', def: 1 }] })
export function Production() {
  const { data: m, error } = useDoc('/production'), can = useCan()
  if (!m) return error ? <Alert error={error} /> : <Loading />
  const w = can('manufacturing:write'), total = Number(m.material_cost) + Number(m.operation_cost)
  return (
    <>
      <Title sub={<>{nameOf(m, 'product')} · {nameOf(m, 'warehouse')} · <Badge s={m.status} /></>} actions={<><PrintDoc kind="production" row={m} />{w && <>
        {['draft', 'issued'].includes(m.status) && <Action label={['تعديل', 'Edit']} path={`/production/${m.id}`} method="PUT" initial={{ ...m, qty: Number(m.qty) }} transform={(b) => ({ product_id: m.product_id, warehouse_id: m.warehouse_id, qty: m.qty, date: m.date, ...b })}
          fields={[...(m.status === 'draft' ? [{ key: 'qty', label: ['الكمية', 'Quantity'], type: 'number', required: true }, { key: 'warehouse_id', label: ['المستودع', 'Warehouse'], type: 'select', required: true, options: (l: Record<string, Row[]>) => l.warehouses ?? [] }, date] as Field[] : []), { key: 'due_date', label: ['تاريخ الاستحقاق', 'Due date'], type: 'date' }]} />}
        {m.status === 'draft' && <><Action main label={['صرف المواد', 'Issue materials']} path={`/production/${m.id}/issue`} fields={[date, ...(m.components.some((c: Row) => c.track_lots) ? [picksField(m.components)] : [])]} wide={m.components.some((c: Row) => c.track_lots)} transform={(b) => ({ ...b, picks: b.picks?.length ? b.picks : undefined })} /><Action bad label={['إلغاء', 'Cancel']} path={`/production/${m.id}/cancel`} confirm={['إلغاء أمر الإنتاج؟', 'Cancel this production order?']} /></>}
        {m.status === 'issued' && <Action main label={['إتمام الإنتاج', 'Complete']} path={`/production/${m.id}/complete`} fields={[date, { key: 'qty', label: ['الكمية السليمة المنتجة', 'Good quantity produced'], type: 'number', def: Number(m.qty), required: true }, ...(m.track_serials ? [{ key: 'serials', label: ['الأرقام التسلسلية للمنتج، رقم لكل قطعة', 'Serial numbers produced, one per unit'] as Label, type: 'textarea' as const, required: true }] : [])]} transform={(b) => ({ ...b, serials: b.serials ? b.serials.split(/[\s,،;]+/).filter(Boolean) : undefined })} />}
      </>}</>}>{m.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4"><Stat label={['المخطط / المنتج', 'Planned / produced']} value={`${qty(m.qty)} / ${qty(m.produced_qty)}`} /><Stat label={['تكلفة المواد', 'Materials']} value={money(m.material_cost)} /><Stat label={['تكلفة التشغيل', 'Operations']} value={money(m.operation_cost)} /><Stat label={['تكلفة الوحدة', 'Unit cost']} value={Number(m.produced_qty) ? money(total / Number(m.produced_qty)) : '—'} /></div>
      <section className="card"><Table rows={m.components} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['المادة', 'Component'] }, { key: 'qty', label: ['المطلوب', 'Required'], type: 'qty' }, { key: 'uom', label: ['الوحدة', 'Unit'] }, { key: 'on_hand', label: ['الرصيد', 'On hand'], type: 'qty' }, { key: 'value', label: ['التكلفة المصروفة', 'Issued value'], type: 'money' }]} /></section>
      <Reserved by={{ production_id: m.id }} init={{ purpose: 'production', production_id: m.id, warehouse_id: m.warehouse_id, need_date: m.due_date }} add={['draft', 'issued'].includes(m.status)} />
    </>
  )
}

export function Payments() {
  const can = useCan(), from = Number(new URLSearchParams(location.search).get('partner')) || null
  const [show, setShow] = useState(!!from), [view, setView] = useState<Row | null>(null)
  return (
    <>
      <Title actions={can('finance:write') && <><button className="btn btn-main" onClick={() => setShow(true)}>{t(['سند جديد', 'New voucher'])}</button><On press="New voucher" run={() => setShow(true)} /></>}>{t(['المقبوضات والمدفوعات', 'Receipts and payments'])}</Title>
      <List url="/payments" name="payments" title={['المقبوضات والمدفوعات', 'Receipts and payments']} filters={[{ key: 'direction', label: ['النوع', 'Type'], options: ['in', 'out'] }, { key: 'status', label: ['الحالة', 'Status'], options: ['posted', 'void'] }]} onRow={setView}
        cols={[{ key: 'number', label: ['الرقم', 'Number'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'direction', label: ['النوع', 'Type'], type: 'enum' }, { key: 'partner', label: ['الطرف', 'Partner'] }, { key: 'bank', label: ['الحساب', 'Account'] }, { key: 'method', label: ['الطريقة', 'Method'], type: 'enum' }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }, { key: 'currency', label: ['العملة', 'Currency'] }, { key: 'unallocated', label: ['دفعة مقدمة متبقية', 'Advance left'], render: (r) => (Number(r.unallocated) ? <span className="num text-warn">{money(r.unallocated)}</span> : '—') }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }]}
        actions={(r) => r.status === 'posted' && <>{can('finance:write') && <Action label={['تعديل', 'Edit']} path={`/payments/${r.id}`} method="PUT" initial={r} fields={[{ key: 'method', label: ['الطريقة', 'Method'], type: 'select', required: true, options: ['transfer', 'cash', 'cheque', 'card'] }, { key: 'reference', label: ['المرجع', 'Reference'] }]} />}{Number(r.unallocated) > 0 && can('finance:write') && <Action label={['استخدام في الفواتير', 'Use on invoices']} path={`/payments/${r.id}/allocate`} fields={[date]} />}{can('finance:approve') && <Action bad label={['إلغاء السند', 'Void']} path={`/payments/${r.id}/void`} fields={[date]} />}</>} />
      {view && <Modal title={`${view.number} · ${view.partner}`} onClose={() => setView(null)}><p className="mb-3"><PrintDoc kind="payment" row={view} load /></p><Attachments type="payment" id={view.id} /></Modal>}
      {show && <Modal wide title={t(['سند قبض / صرف', 'Receipt / payment'])} onClose={() => setShow(false)}><NewPayment partner={from} done={() => setShow(false)} /></Modal>}
    </>
  )
}
function NewPayment({ partner, done }: { partner: number | null; done: () => void }) {
  const [who, setWho] = useState<number | null>(partner), [group, setGroup] = useState<string>(), [amounts, setAmounts] = useState<Row>({}), [extra, setExtra] = useState('')
  const look = useLookups(), { data: items } = useApi<Row[]>(who ? `/open-items?partner_id=${who}` : null), p = look?.partners?.find((x) => x.id === who)
  // open invoices first; without any, money can still move as an advance
  const groups = [...new Set([...(items ?? []).map((i) => `${i.direction}|${i.currency}`), ...(p ? [...(p.is_customer ? [`in|${p.currency}`] : []), ...(p.is_supplier ? [`out|${p.currency}`] : [])] : [])])]
  const wanted = TX[new URLSearchParams(location.search).get('t') ?? '']?.init?.direction
  const g = group && groups.includes(group) ? group : groups.find((x) => x.startsWith(`${wanted}|`)) ?? groups[0]
  const rows = (items ?? []).filter((i) => `${i.direction}|${i.currency}` === g)
  const settled = rows.reduce((s, r) => s + Math.round(Number(amounts[r.id] ?? r.open) * 100), 0), total = (settled + Math.round(Number(extra || 0) * 100)) / 100
  const [direction, currency] = (g ?? '|').split('|')
  return (
    <div className="space-y-4">
      <label className="block"><span className="text-mute">{t(['الطرف', 'Partner'])}</span><select className="field mt-1" value={who ?? ''} onChange={(e) => { setWho(Number(e.target.value) || null); setAmounts({}); setExtra('') }}><option value="">—</option>{look?.partners?.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
      {groups.length > 1 && <div className="flex flex-wrap gap-2">{groups.map((x) => { const [d, c] = x.split('|'); return <button key={x} aria-pressed={x === g} className={`btn ${x === g ? 'btn-main' : ''}`} onClick={() => { setGroup(x); setAmounts({}) }}>{t(ENUM[d!]!)} {c}</button> })}</div>}
      {who && items && !rows.length && <p className="text-mute">{t(['لا توجد فواتير مفتوحة لهذا الطرف؛ يمكنك تسجيل دفعة مقدمة.', 'This partner has no open invoices; you can record an advance.'])}</p>}
      {who && items && g && <>
        {rows.length > 0 && <table className="w-full"><thead><tr className="text-mute"><th className="text-start font-normal">{t(['الفاتورة', 'Invoice'])}</th><th className="text-start font-normal">{t(['الاستحقاق', 'Due'])}</th><th className="text-end font-normal">{t(['المتبقي', 'Open'])}</th><th className="text-end font-normal">{t(['يُسدد الآن', 'Pay now'])}</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}><td className="py-1">{r.number}</td><td><span className="num">{r.due_date}</span></td><td className="text-end"><span className="num">{money(r.open)}</span></td><td className="w-36 ps-3"><input aria-label={r.number} className="field num text-end" type="number" step="0.01" min={0} max={r.open} value={amounts[r.id] ?? r.open} onChange={(e) => setAmounts({ ...amounts, [r.id]: e.target.value })} /></td></tr>)}</tbody></table>}
        <label className="flex flex-wrap items-center gap-3"><span>{t(['دفعة مقدمة لم تصدر فاتورتها بعد', 'Advance not invoiced yet'])}</span><input className="field num text-end w-36" type="number" step="0.01" min={0} value={extra} onChange={(e) => setExtra(e.target.value)} /></label>
        <p className="font-semibold">{t(ENUM[direction!]!)}: <span className="num">{money(total)} {currency}</span></p>
        {total > 0 && <Form key={g} action="/payments" onDone={done} submit={['ترحيل السند', 'Post voucher']} fields={[bankField(), date, { key: 'method', label: ['الطريقة', 'Method'], type: 'select', required: true, options: ['transfer', 'cash', 'cheque', 'card'] }, { key: 'reference', label: ['المرجع', 'Reference'] }, { key: 'rate', label: ['سعر الصرف (للعملة الأجنبية)', 'Exchange rate (foreign currency)'], type: 'number' }]}
          transform={(b) => ({ ...b, direction, currency, partner_id: who, amount: total.toFixed(2), advance: Number(extra) > 0, allocations: rows.map((r) => ({ invoice_id: r.id, amount: String(amounts[r.id] ?? r.open) })).filter((a) => Number(a.amount) > 0) })} />}
      </>}
    </div>
  )
}

export function Mrp() {
  const { data, error } = useApi<Row[]>('/mrp'), can = useCan(), [done, setDone] = useState<Row | null>(null)
  return (
    <>
      <Title sub={t(['يقارن الطلب من المبيعات والإنتاج بالمخزون والوارد، ثم يقترح ما يُشترى وما يُصنّع.', 'Compares demand from sales and production with stock and supply, then proposes what to buy and make.'])} actions={can('manufacturing:write') && can('purchase:write') && !!data?.length && <Action main label={['إنشاء الأوامر المقترحة', 'Create proposed orders']} path="/mrp/run" onDone={setDone} fields={[{ key: 'warehouse_id', label: ['المستودع', 'Warehouse'], type: 'select', required: true, full: true, options: (l) => l.warehouses ?? [] }]} />}>{t(['تخطيط الاحتياجات (MRP)', 'Material planning (MRP)'])}</Title>
      <Alert error={error} />
      {done && <p role="status" className="card p-3 mb-3">{t(['أُنشئت المسودات', 'Drafts created'])}: {done.created.join(t(['، ', ', '])) || '—'}{done.skipped.length > 0 && ` · ${t(['بلا مورد مفضل', 'no preferred supplier'])}: ${done.skipped.join(t(['، ', ', ']))}`}</p>}
      <section className="card">{data ? <Table rows={data} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['المنتج', 'Product'] }, { key: 'on_hand', label: ['الرصيد', 'On hand'], type: 'qty' }, { key: 'reserved', label: ['محجوز', 'Reserved'], type: 'qty' }, { key: 'incoming', label: ['قادم', 'Incoming'], type: 'qty' }, { key: 'dependent', label: ['احتياج التصنيع', 'Dependent demand'], type: 'qty' }, { key: 'reorder_point', label: ['حد الطلب', 'Reorder point'], type: 'qty' }, { key: 'action', label: ['الإجراء', 'Action'], type: 'enum' }, { key: 'qty', label: ['الكمية المقترحة', 'Proposed'], type: 'qty' }, { key: 'supplier', label: ['المورد', 'Supplier'] }]} /> : <Loading />}</section>
    </>
  )
}

const MODULES: [string, Label][] = [['finance', ['المالية', 'Finance']], ['sales', ['المبيعات', 'Sales']], ['purchase', ['المشتريات', 'Purchasing']], ['inventory', ['المخزون', 'Inventory']], ['manufacturing', ['التصنيع', 'Manufacturing']], ['hr', ['الموارد البشرية', 'HR']], ['assets', ['الأصول', 'Assets']], ['crm', ['علاقات العملاء', 'CRM']], ['projects', ['المشاريع', 'Projects']], ['partners', ['العملاء والموردون', 'Partners']], ['admin', ['الإدارة', 'Administration']]]
const LEVELS: [string, Label][] = [['read', ['عرض', 'View']], ['write', ['إدخال', 'Edit']], ['approve', ['اعتماد', 'Approve']]]
export function Users() {
  const { data: roles } = useApi('/roles?limit=100'), can = useCan(), [user, setUser] = useState<Row | null>(null), [role, setRole] = useState<Row | null>(null)
  const send = useSend(() => setRole(null)), w = can('admin:write'), domain = useApi('/settings').data?.email_domain as string | undefined
  const fields: Field[] = [{ key: 'name', label: ['الاسم', 'Name'], required: true }, { key: 'username', label: ['اسم المستخدم للدخول', 'User name for signing in'], required: true, hint: ['أحرف إنجليزية وأرقام بلا مسافات، مثل sara.', 'Latin letters and digits without spaces, such as sara.'] }, { key: 'email', label: ['بريد الشركة', 'Company e-mail'], required: !domain, ...(domain && { hint: [`اتركه فارغاً ليكون اسم المستخدم متبوعاً بـ @${domain}`, `Leave empty for the user name followed by @${domain}`] as Label }) }, { key: 'role_id', label: ['الدور', 'Role'], type: 'select', required: true, options: () => roles?.rows ?? [] }, { key: 'password', label: ['كلمة المرور (10 أحرف فأكثر)', 'Password (10+ characters)'], type: 'password', required: !user?.id }, { key: 'active', label: ['نشط', 'Active'], type: 'bool', def: true }]
  return (
    <>
      <Title actions={w && <><button className="btn btn-main" onClick={() => setUser({})}>{t(['مستخدم جديد', 'New user'])}</button><On press="New user" run={() => setUser({})} /><On press="New role" run={() => setRole({ name: '', name_en: '', permissions: [] })} /></>}>{t(['المستخدمون والصلاحيات', 'Users and permissions'])}</Title>
      <List url="/users" name="users" onRow={w ? setUser : undefined} cols={[{ key: 'name', label: ['الاسم', 'Name'] }, { key: 'username', label: ['اسم المستخدم', 'User name'] }, { key: 'email', label: ['البريد', 'E-mail'] }, { key: 'role', label: ['الدور', 'Role'] }, { key: 'two_step', label: ['بخطوتين', 'Two-step'], type: 'bool' }, { key: 'active', label: ['نشط', 'Active'], type: 'bool' }]} />
      <div className="mt-6"><Title actions={w && <button className="btn" onClick={() => { send.reset(); setRole({ name: '', name_en: '', permissions: [] }) }}>{t(['دور جديد', 'New role'])}</button>}>{t(['الأدوار', 'Roles'])}</Title></div>
      <section className="card">{roles && <Table rows={roles.rows} onRow={w ? (r) => { if (!r.permissions.includes('*')) { send.reset(); setRole(r) } } : undefined} cols={[{ key: 'name', label: ['الدور', 'Role'] }, { key: 'users', label: ['المستخدمون', 'Users'], type: 'int' }, { key: 'permissions', label: ['الإدارات', 'Departments'], render: (r) => r.permissions.includes('*') ? t(['كل الصلاحيات', 'Everything']) : MODULES.filter(([m]) => r.permissions.some((p: string) => p.startsWith(`${m}:`))).map(([, l]) => t(l)).join(t(['، ', ', '])) }]} />}</section>
      {user && <Modal title={t(['مستخدم', 'User'])} onClose={() => setUser(null)}><Form fields={fields} initial={user} action={user.id ? `/users/${user.id}` : '/users'} method={user.id ? 'PUT' : 'POST'} onDone={() => setUser(null)} />{user.two_step && <div className="mt-4 border-t border-line pt-4"><Action label={['إيقاف التحقق بخطوتين لهذا المستخدم', 'Turn off two-step sign-in for this user']} path={`/users/${user.id}/totp-reset`} confirm={['استخدمه فقط بعد التأكد من أن صاحب الحساب فقد جواله.', 'Use this only once you are sure the owner of the account has lost their phone.']} onDone={() => setUser(null)} /></div>}</Modal>}
      {role && <Modal title={t(['الدور وصلاحياته', 'Role and permissions'])} onClose={() => setRole(null)}>
        <form data-save className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate({ path: role.id ? `/roles/${role.id}` : '/roles', method: role.id ? 'PUT' : 'POST', body: { name: role.name, name_en: role.name_en, permissions: role.permissions } }) }}>
          <div className="grid grid-cols-2 gap-3"><input className="field" required aria-label={t(['الاسم بالعربية', 'Arabic name'])} placeholder={t(['الاسم بالعربية', 'Arabic name'])} value={role.name} onChange={(e) => setRole({ ...role, name: e.target.value })} /><input className="field" required aria-label={t(['الاسم بالإنجليزية', 'English name'])} placeholder={t(['الاسم بالإنجليزية', 'English name'])} value={role.name_en} onChange={(e) => setRole({ ...role, name_en: e.target.value })} /></div>
          <table className="w-full"><thead><tr><th />{LEVELS.map(([k, l]) => <th key={k} className="font-normal text-mute">{t(l)}</th>)}</tr></thead><tbody>{MODULES.map(([m, l]) => <tr key={m}><td className="py-1">{t(l)}</td>{LEVELS.map(([k, ll]) => { const p = `${m}:${k}`, on = role.permissions.includes(p); return <td key={k} className="text-center"><input type="checkbox" className="size-4 accent-brand" aria-label={`${t(l)} ${t(ll)}`} checked={on} onChange={() => setRole({ ...role, permissions: on ? role.permissions.filter((x: string) => x !== p) : [...role.permissions, p] })} /></td> })}</tr>)}</tbody></table>
          <Alert error={send.error} /><button className="btn btn-main" disabled={send.isPending}>{t(['حفظ', 'Save'])}</button>
        </form></Modal>}
    </>
  )
}

const COMPANY: Field[] = [{ key: 'name', label: ['اسم الشركة', 'Company name'], required: true }, { key: 'tax_number', label: ['الرقم الضريبي (15 رقماً)', 'VAT number (15 digits)'] }, { key: 'cr_number', label: ['السجل التجاري', 'Commercial registration'] }, { key: 'phone', label: ['الهاتف', 'Phone'] }, { key: 'street', label: ['الشارع', 'Street'] }, { key: 'building', label: ['رقم المبنى', 'Building no.'] }, { key: 'district', label: ['الحي', 'District'] }, { key: 'city', label: ['المدينة', 'City'] }, { key: 'postal', label: ['الرمز البريدي', 'Postal code'] }, { key: 'gln', label: ['رقم GLN (للتبادل الإلكتروني EDI)', 'GLN (for EDI)'] }, { key: 'address', label: ['العنوان كما يظهر في المطبوعات', 'Address as printed'], full: true }, { key: 'zero_code', label: ['رمز سبب الضريبة الصفرية (مثال VATEX-SA-32)', 'Zero-rate reason code (e.g. VATEX-SA-32)'] }, { key: 'zero_reason', label: ['سبب الضريبة الصفرية', 'Zero-rate reason'] }]
const SMTP: Field[] = [{ key: 'host', label: ['الخادم', 'Host'], placeholder: ['smtp.example.com', 'smtp.example.com'] }, { key: 'port', label: ['المنفذ', 'Port'], type: 'number', def: 587 }, { key: 'user', label: ['اسم المستخدم', 'User name'] }, { key: 'from', label: ['المرسل', 'From address'] }, { key: 'secure', label: ['اتصال مشفر مباشر (منفذ 465)', 'Direct TLS (port 465)'], type: 'bool' }]
export function Settings() {
  const { data: s, error } = useApi('/settings'), can = useCan(), [saved, setSaved] = useState(0), ok = (n: number) => () => setSaved(n), done = <p role="status" className="text-good mt-2">{t(['تم الحفظ', 'Saved'])}</p>
  if (!s) return error ? <Alert error={error} /> : <Loading />
  const company = COMPANY.map((f) => f.key), smtp = SMTP.map((f) => f.key), tidyText = (b: Row, keys: string[]) => Object.fromEntries(keys.map((k) => [k, b[k] ?? '']))
  const lan: string[] = s.lan_addresses
  return (
    <>
      <Title sub={<><Link className="link" to="/currency">{t(['عملة الشركة', 'Company currency'])}: {ENUM[s.base_currency] ? t(ENUM[s.base_currency]!) : s.base_currency}</Link></>}>{t(['إعدادات النظام', 'Settings'])}</Title>
      <section className="card p-5 max-w-3xl"><h2 className="font-semibold mb-3">{t(['بيانات الشركة والفوترة الإلكترونية', 'Company and e-invoicing'])}</h2><Form initial={{ ...s.company, einvoicing: s.einvoicing, email_domain: s.email_domain }} action="/settings" method="PUT" fields={[...COMPANY, { key: 'email_domain', label: ['نطاق بريد الشركة', 'Company e-mail domain'], full: true, placeholder: ['company.com', 'company.com'], hint: ['يُكوَّن منه بريد كل مستخدم جديد من اسم دخوله، فمثلاً sara يصبح sara@company.com.', 'The e-mail of each new user is made from it and the user name: sara becomes sara@company.com.'] }, { key: 'einvoicing', label: ['إصدار فواتير إلكترونية (رمز QR وملف XML وسلسلة بصمات)', 'Issue e-invoices (QR, XML and hash chain)'], type: 'bool', full: true, hint: ['الربط المباشر مع منصة «فاتورة» (المرحلة الثانية) يحتاج تسجيل المنشأة لدى الهيئة، ولا يرسل النظام الفواتير إليها.', 'Direct integration with ZATCA Fatoora (phase 2) needs your registration with the authority; the system does not submit invoices to it.'] }]} transform={(b) => ({ company: tidyText(b, company), email_domain: b.email_domain ?? '', einvoicing: b.einvoicing })} onDone={ok(1)} />{saved === 1 && done}</section>
      <section className="card p-5 max-w-3xl mt-6"><h2 className="font-semibold mb-3">{t(['السياسات', 'Policies'])}</h2><Form initial={s} action="/settings" method="PUT" onDone={ok(2)}
        fields={[{ key: 'po_approval_limit', label: ['حد اعتماد أوامر الشراء', 'Purchase approval limit'], type: 'number', hint: ['0 يعني بلا اعتماد', '0 disables approval'] }, { key: 'price_tolerance_pct', label: ['التفاوت المسموح في سعر المورد %', 'Supplier price tolerance %'], type: 'number' }, { key: 'insurance_employee_pct', label: ['تأمينات الموظف %', 'Employee insurance %'], type: 'number' }, { key: 'insurance_employer_pct', label: ['تأمينات صاحب العمل %', 'Employer insurance %'], type: 'number' }, { key: 'overtime_factor', label: ['معامل العمل الإضافي', 'Overtime factor'], type: 'number' }, { key: 'four_eyes', label: ['الفصل بين المهام: المنشئ لا يعتمد', 'Segregation of duties: creator cannot approve'], type: 'bool' }]} />{saved === 2 && done}</section>
      <section className="card p-5 max-w-3xl mt-6"><h2 className="font-semibold mb-3">{t(['خادم البريد', 'Mail server'])}</h2><Form initial={{ ...s.smtp, email_notifications: s.email_notifications }} action="/settings" method="PUT" onDone={ok(3)} fields={[...SMTP, { key: 'smtp_password', label: ['كلمة مرور البريد (تُترك فارغة للإبقاء عليها)', 'Mail password (leave empty to keep)'], type: 'password' }, { key: 'email_notifications', label: ['إرسال الإشعارات بالبريد أيضاً', 'Send notifications by e-mail too'], type: 'bool' }]} transform={(b) => ({ smtp: { ...tidyText(b, smtp), port: b.port ?? 587, secure: b.secure }, email_notifications: b.email_notifications, ...(b.smtp_password && { smtp_password: b.smtp_password }) })} />{saved === 3 && done}</section>
      {lan.length > 0 && <section className="card p-5 max-w-2xl mt-6"><h2 className="font-semibold">{t(['الاتصال من الجوال والأجهزة الأخرى', 'Connect phones and other computers'])}</h2><p className="text-mute">{t(['اكتب أحد هذه العناوين في تطبيق أندرويد أو المتصفح، على الشبكة نفسها:', 'Enter one of these in the Android app or a browser on the same network:'])}</p><ul className="mt-2">{lan.map((x) => <li key={x}><span className="num select-all font-medium">{x}</span></li>)}</ul>{s.phone_app && <div className="mt-4 flex flex-wrap items-center gap-4"><Qr text={`${lan[0]}/phone`} size={148} /><div className="grow min-w-56"><h3 className="font-medium">{t(['تثبيت التطبيق على الجوال', 'Install the app on a phone'])}</h3><p className="text-mute">{t(['امسح الرمز بكاميرا جوال أندرويد متصل بالشبكة نفسها، ثم افتح الملف بعد تنزيله.', 'Scan with the camera of an Android phone on the same network, then open the downloaded file.'])}</p><a className="btn mt-2" href="/phone" download>{t(['تنزيل APK', 'Download APK'])}</a></div></div>}</section>}
      {can('finance:read') && <AccountMap can={can('admin:write')} />}
    </>
  )
}
function AccountMap({ can }: { can: boolean }) {
  const { data } = useApi<Row[]>('/account-map'), look = useLookups(), send = useSend()
  return (
    <section className="card mt-6"><div className="px-4 py-3 border-b border-line"><h2 className="font-semibold">{t(['ربط الإدارات بالحسابات', 'Account determination'])}</h2><p className="text-mute">{t(['الحساب الذي تُرحّل إليه كل عملية تلقائياً', 'The account each business event posts to'])}</p></div><div className="px-4 pt-2"><Alert error={send.error} /></div>
      <Table rows={data ?? []} cols={[{ key: 'label', label: ['العملية', 'Event'] }, { key: 'account', label: ['الحساب', 'Account'], render: (r) => can ? <select className="field" aria-label={r.label} value={r.account_id} onChange={(e) => send.mutate({ path: `/account-map/${r.key}`, method: 'PUT', body: { account_id: Number(e.target.value) } })}>{look?.accounts?.filter((a) => !a.is_group).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select> : `${r.code} ${r.account}` }]} /></section>
  )
}
