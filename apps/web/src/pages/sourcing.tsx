import { Trophy } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { money, qty, t, today, useApi, useCan, useSend, type Row, nameOf } from '../lib.tsx'
import { PrintDoc } from '../forms.tsx'
import { Action, Alert, Badge, Form, List, Modal, Stat, Table, Title, On } from '../ui.tsx'
import { rfqSuppliers } from '../resources.tsx'
import { Attachments } from './platform.tsx'
import { Card, NumBox, Wait, n, useDoc } from './supply.tsx'

export function Rfq() {
  const { data: r, error } = useDoc('/rfqs'), can = useCan(), [quote, setQuote] = useState<Row | null>(null), [pick, setPick] = useState<Record<number, number>>({}), award = useSend(() => setPick({}))
  if (!r) return <Wait error={error} />
  const live = r.status === 'open' && can('purchase:write'), sup: Row[] = r.suppliers, lines: Row[] = r.lines, of = (l: Row, s: Row) => l.quotes.find((q: Row) => q.partner_id === s.partner_id) as Row | undefined
  const best = Object.fromEntries(lines.flatMap((l) => { const b = l.quotes.find((q: Row) => q.best); return b ? [[l.id, b.partner_id]] : [] })), chosen = lines.filter((l) => pick[l.id])
  return (
    <>
      <Title sub={<><span className="num">{r.date}</span> · {nameOf(r, 'warehouse')} · <Badge s={r.status} />{r.requisition && <> · <Link className="text-brand underline" to={`/requisitions/${r.requisition_id}`}>{r.requisition}</Link></>}</>} actions={<><PrintDoc kind="rfq" row={r} />{live && <>
        {Object.keys(best).length > 0 && <button className="btn" onClick={() => setPick(best)}>{t(['اختيار الأرخص لكل صنف', 'Pick the cheapest per item'])}</button>}
        <button className="btn btn-main" disabled={!chosen.length || award.isPending} onClick={() => award.mutate({ path: `/rfqs/${r.id}/award`, body: { awards: chosen.map((l) => ({ rfq_line_id: l.id, partner_id: pick[l.id] })) } })}><Trophy size={16} />{t(['ترسية وإصدار أوامر الشراء', 'Award and create orders'])}</button>
        <Action label={['تعديل', 'Edit']} path={`/rfqs/${r.id}`} method="PUT" fields={rfqSuppliers} initial={{ ...r, suppliers: sup.map((s) => ({ id: s.partner_id })) }} transform={(b) => ({ ...b, suppliers: b.suppliers.map((x: Row) => x.id) })} />
        <Action bad label={['إلغاء', 'Cancel']} path={`/rfqs/${r.id}/cancel`} confirm={['إلغاء طلب العروض؟', 'Cancel this request?']} /></>}</>}>{r.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['الأصناف', 'Items']} value={String(lines.length)} /><Stat label={['الموردون', 'Suppliers']} value={String(sup.length)} /><Stat label={['وصلت عروضهم', 'Quoted']} value={String(sup.filter((s) => s.quoted_at).length)} /><Stat label={['آخر موعد', 'Deadline']} value={r.due_date ?? '—'} /></div>
      {r.notes && <p className="mt-3">{r.notes}</p>}
      <div className="mt-3"><Alert error={award.error} /></div>
      <Card title={['مقارنة العروض', 'Quotes side by side']}>
        <div className="overflow-x-auto"><table className="grid-table"><thead><tr><th>{t(['الصنف', 'Item'])}</th><th style={{ textAlign: 'end' }}>{t(['الكمية', 'Quantity'])}</th><th style={{ textAlign: 'end' }}>{t(['آخر سعر شراء', 'Card price'])}</th>{sup.map((s) => <th key={s.partner_id}>{s.name}<div className="font-normal">{s.quoted_at ? <>{s.currency}{s.lead_days !== null && <> · <span className="num">{s.lead_days}</span> {t(['يوم', 'days'])}</>}{s.valid_until && <> · {t(['حتى', 'until'])} <span className="num">{s.valid_until}</span></>}</> : t(['لم يرد بعد', 'No answer yet'])}</div>{live && <button className="btn mt-1" onClick={() => setQuote(s)}>{t(s.quoted_at ? ['تعديل العرض', 'Edit quote'] : ['إدخال العرض', 'Enter quote'])}</button>}</th>)}</tr></thead>
          <tbody>{lines.map((l) => <tr key={l.id}><td>{l.sku} · {nameOf(l, 'product')}</td><td className="end">{n(l.qty)} {nameOf(l, 'uom')}</td><td className="end"><span className="num">{money(l.purchase_price)}</span></td>{sup.map((s) => { const q = of(l, s); return <td key={s.partner_id} className={q?.awarded || (live && pick[l.id] === s.partner_id) ? 'bg-hover' : ''}>{q ? <label className="flex items-center gap-2">{live && <input type="radio" name={`l${l.id}`} className="accent-brand" aria-label={`${s.name} ${nameOf(l, 'product')}`} checked={pick[l.id] === s.partner_id} onChange={() => setPick({ ...pick, [l.id]: s.partner_id })} />}<span><span className="num">{qty(q.price)}</span>{q.best && <span className="text-good"> · {t(['الأرخص', 'cheapest'])}</span>}{q.awarded && <span className="text-good"> · {t(['رست عليه', 'awarded'])}</span>}{Number(q.base_price) !== Number(q.price) && <div className="text-mute">≈ <span className="num">{qty(q.base_price)}</span></div>}</span></label> : <span className="text-mute">—</span>}</td> })}</tr>)}</tbody>
          <tfoot><tr className="font-semibold"><td colSpan={3}>{t(['الإجمالي بعملة الشركة', 'Total in company currency'])}</td>{sup.map((s) => <td key={s.partner_id}>{s.total ? <span className="num">{money(s.total)}</span> : <span className="text-mute font-normal">{s.quoted ? t(['عرض جزئي', 'Partial quote']) : '—'}</span>}</td>)}</tr></tfoot></table></div></Card>
      {r.orders.length > 0 && <Card title={['أوامر الشراء الناتجة', 'Resulting purchase orders']}><Table rows={r.orders} cols={[{ key: 'number', label: ['الرقم', 'Number'], render: (o) => <Link className="text-brand underline" to={`/purchases/orders/${o.id}`}>{o.number}</Link> }, { key: 'partner', label: ['المورد', 'Supplier'] }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }, { key: 'total', label: ['الإجمالي', 'Total'], type: 'money' }, { key: 'currency', label: ['العملة', 'Currency'] }]} /></Card>}
      <Attachments type="rfq" id={r.id} />
      {quote && <Modal wide title={`${t(['عرض', 'Quote from'])} ${quote.name}`} onClose={() => setQuote(null)}><Quote r={r} s={quote} done={() => setQuote(null)} /></Modal>}
    </>
  )
}
function Quote({ r, s, done }: { r: Row; s: Row; done: () => void }) {
  const [v, setV] = useState<Record<number, any>>(() => Object.fromEntries(r.lines.map((l: Row) => [l.id, l.quotes.find((q: Row) => q.partner_id === s.partner_id)?.price ?? ''])))
  return (
    <>
      <table className="grid-table mb-4"><thead><tr><th>{t(['الصنف', 'Item'])}</th><th>{t(['الكمية', 'Quantity'])}</th><th>{t(['سعر الوحدة (اتركه فارغاً إن لم يعرضه)', 'Unit price (empty if not offered)'])}</th></tr></thead><tbody>{r.lines.map((l: Row) => <tr key={l.id}><td>{nameOf(l, 'product')}</td><td>{n(l.qty)}</td><td><NumBox label={`${t(['السعر', 'Price'])} ${nameOf(l, 'product')}`} wide value={v[l.id]} onChange={(x) => setV({ ...v, [l.id]: x })} /></td></tr>)}</tbody></table>
      <Form action={`/rfqs/${r.id}/quote`} submit={['حفظ العرض', 'Save quote']} onDone={done} initial={{ currency: s.currency, lead_days: s.lead_days, valid_until: s.valid_until, notes: s.notes }}
        fields={[{ key: 'currency', label: ['العملة', 'Currency'], type: 'select', required: true, options: (l) => l.currencies ?? [], valueKey: 'code' }, { key: 'rate', label: ['سعر الصرف (فارغ = المسجل)', 'Exchange rate (empty = stored)'], type: 'number' }, { key: 'lead_days', label: ['مدة التوريد (يوم)', 'Lead time (days)'], type: 'number' }, { key: 'valid_until', label: ['صالح حتى', 'Valid until'], type: 'date' }, { key: 'notes', label: ['ملاحظات', 'Notes'], full: true }]}
        transform={(b) => ({ ...b, partner_id: s.partner_id, prices: r.lines.filter((l: Row) => v[l.id] !== '' && v[l.id] !== null).map((l: Row) => ({ rfq_line_id: l.id, price: String(v[l.id]) })) })} />
    </>
  )
}

/** Freight, customs and insurance spread over the receipts they belong to. */
export function LandedCosts() {
  const can = useCan(), [open, setOpen] = useState(false), [show, setShow] = useState<Row | null>(null)
  return (
    <>
      <Title sub={t(['وزّع الشحن والجمارك والتأمين على البضاعة المستلمة، فتدخل في تكلفتها وهامش ربحها.', 'Spread freight, customs and insurance over goods received, so they count in cost and margin.'])} actions={can('finance:write') && <><button className="btn btn-main" onClick={() => setOpen(true)}>{t(['تكلفة جديدة', 'New landed cost'])}</button><On press="New landed cost" run={() => setOpen(true)} /></>}>{t(['تكاليف الاستيراد والشحن', 'Landed costs'])}</Title>
      <List url="/landed-costs" name="landed-costs" onRow={setShow} cols={[{ key: 'number', label: ['الرقم', 'Number'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'memo', label: ['البيان', 'Memo'] }, { key: 'receipts', label: ['إذون الاستلام', 'Receipts'] }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }, { key: 'to_stock', label: ['على المخزون', 'To stock'], type: 'money' }, { key: 'to_cost', label: ['على المبيع', 'To cost of sales'], type: 'money' }, { key: 'creator', label: ['أنشأه', 'Created by'] }]} />
      <p className="text-mute mt-3">{t(['سجّل فاتورة شركة الشحن أو المخلّص كفاتورة مصروف على حساب «2117 تكاليف استيراد تحت التوزيع»، فيُقفل الحساب مع هذا المستند.', 'Enter the freight or customs bill as an expense bill on account 2117 (landed cost clearing); it nets to zero with this document.'])}</p>
      {open && <Modal wide title={t(['تكلفة على بضاعة مستلمة', 'Landed cost'])} onClose={() => setOpen(false)}><NewLanded done={() => setOpen(false)} /></Modal>}
      {show && <Modal wide title={show.number} onClose={() => setShow(null)}><Table rows={show.lines ?? []} cols={[{ key: 'product', label: ['الصنف', 'Item'] }, { key: 'qty', label: ['الكمية المستلمة', 'Received'], type: 'qty' }, { key: 'amount', label: ['نصيبه', 'Share'], type: 'money' }, { key: 'to_stock', label: ['منه على المخزون', 'Of which to stock'], type: 'money' }]} /></Modal>}
    </>
  )
}
function NewLanded({ done }: { done: () => void }) {
  const { data } = useApi<Row[]>('/landed-costs/receipts'), [on, setOn] = useState<number[]>([]), [q, setQ] = useState('')
  const rows = (data ?? []).filter((r) => on.includes(r.id) || `${r.number} ${r.partner}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <input className="field max-w-xs mb-2" type="search" aria-label={t(['بحث في الاستلامات', 'Search receipts'])} placeholder={t(['رقم الاستلام أو المورد', 'Receipt number or supplier'])} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-56 overflow-y-auto mb-4 border border-line rounded-md"><Table rows={rows} cols={[{ key: 'id', label: ['اختيار', 'Choose'], render: (r) => <input type="checkbox" className="size-4 accent-brand" aria-label={r.number} checked={on.includes(r.id)} onChange={(e) => setOn(e.target.checked ? [...on, r.id] : on.filter((x) => x !== r.id))} /> }, { key: 'number', label: ['الاستلام', 'Receipt'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'partner', label: ['المورد', 'Supplier'] }, { key: 'value', label: ['القيمة', 'Value'], type: 'money' }, { key: 'landed', label: ['وُزع عليه سابقاً', 'Already landed'], type: 'money' }]} /></div>
      <Form action="/landed-costs" onDone={done} submit={['توزيع وترحيل', 'Allocate and post']} transform={(b) => ({ ...b, method: b.method.replace('by_', ''), shipments: on })} fields={[{ key: 'memo', label: ['البيان (مثال: شحن بحري)', 'Memo (e.g. sea freight)'], required: true }, { key: 'amount', label: ['المبلغ قبل الضريبة، بعملة الشركة', 'Amount before tax, company currency'], type: 'number', required: true, min: -1e12 }, { key: 'method', label: ['طريقة التوزيع', 'Allocation'], type: 'select', required: true, options: ['value', 'by_qty', 'weight'] }, { key: 'date', label: ['التاريخ', 'Date'], type: 'date', required: true, def: today }]} />
    </>
  )
}
