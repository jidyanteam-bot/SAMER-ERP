import { useContext, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ENUM, UserContext, api, qty, query, t, today, useApi, useCan, useLookups, useSend, type Label, type Row, nameOf } from '../lib.tsx'
import { Codes, ScanBox, sendCodes, type Code } from '../codes.tsx'
import { Attachments } from './platform.tsx'
import { requisitionFields, rfqSuppliers, transferFields } from '../resources.tsx'
import { PrintDoc } from '../forms.tsx'
import { Output, listSpec } from '../output.tsx'
import { codeOf } from '../tx.ts'
import { Work } from '../work.tsx'
import { Action, Alert, Badge, Form, Loading, Modal, Stat, Table, Title, type Col, type Field, On } from '../ui.tsx'

const date: Field = { key: 'date', label: ['التاريخ', 'Date'], type: 'date', required: true }
export const n = (v: any) => <span className="num">{qty(v)}</span>
export const useDoc = (path: string) => { const { id } = useParams(); return useApi(`${path}/${id}`) }
export const Wait = ({ error }: { error: unknown }) => (error ? <Alert error={error} /> : <Loading />)
export const Card = ({ title, children, side }: { title?: Label; children: ReactNode; side?: ReactNode }) => <section className="card mt-4">{title && <div className="sap-group flex flex-wrap items-center gap-2"><h2 className="font-semibold me-auto">{t(title)}</h2>{side}</div>}{children}</section>
export const NumBox = ({ label, value, onChange, max, wide }: { label: string; value: any; onChange: (v: string) => void; max?: number; wide?: boolean }) => <input aria-label={label} className={`field num text-end ${wide ? 'w-28' : 'w-24'}`} type="number" step="any" min={0} max={max} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
export const SitePicker = ({ value, onChange, label = ['الموقع', 'Site'] }: { value: any; onChange: (v: number) => void; label?: Label }) => {
  const sites = useLookups()?.warehouses ?? []
  return <label className="block"><span className="text-mute">{t(label)}</span><select className="field mt-1" value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>{sites.map((w) => <option key={w.id} value={w.id}>{w.code} · {nameOf(w)}</option>)}</select></label>
}
export const useSite = () => { const [site, set] = useState<number>(), first = useLookups()?.warehouses?.[0]?.id as number | undefined; return [site ?? first, set] as const }

// ───────────── Goods receipt (GRN) ─────────────
type RLine = { key: number; line: Row; qty: string; damaged: string; code: string; expiry: string; codes: Code[]; bad: Code[] }
export function Receive({ path, lines }: { path: string; lines: Row[] }) {
  const [rows, setRows] = useState<RLine[] | null>(null), next = useRef(0)
  const open = (l: Row) => +(l.qty - l.moved_qty).toFixed(4), todo = lines.filter((l) => open(l) > 0)
  const fresh = (line: Row, q = '', more: Partial<RLine> = {}): RLine => ({ key: next.current++, line, qty: q, damaged: '', code: '', expiry: '', codes: [], bad: [], ...more })
  const patch = (key: number, p: Partial<RLine>) => setRows((s) => s!.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const scan = (r: Row) => {
    const line = todo.find((l) => l.product_id === r.id)
    if (!line) return t([`${r.name}: ليس ضمن المتبقي في هذا الأمر`, `${r.name}: not open on this order`])
    if (line.track_serials) { // one label, one unit
      if (r.lot) setRows((s) => s!.map((x) => (x.line.id !== line.id || x.codes.some((c) => c.code === r.lot) ? x : { ...x, codes: [...x.codes, { code: r.lot, qty: 1 }], qty: String(Math.max(Number(x.qty || 0), x.codes.length + 1)) })))
      return r.lot ? undefined : t(['امسح الرقم التسلسلي لا باركود الصنف', 'Scan the serial number, not the item barcode'])
    }
    setRows((s) => {
      const same = s!.find((x) => x.line.id === line.id && (!line.track_lots || !r.lot || x.code === r.lot || !x.code))
      if (!same) return [...s!, fresh(line, r.qty, { code: r.lot ?? '', expiry: r.expiry_date ?? '' })]
      return s!.map((x) => (x === same ? { ...x, qty: String(+(Number(x.qty || 0) + Number(r.qty)).toFixed(4)), code: x.code || (r.lot ?? ''), expiry: x.expiry || (r.expiry_date ?? '') } : x))
    })
  }
  if (!todo.length) return null
  const received = (id: number) => rows!.filter((r) => r.line.id === id).reduce((s, r) => s + Number(r.qty || 0), 0)
  return (
    <>
      <button className="btn btn-main" onClick={() => setRows(todo.map((l) => fresh(l, String(open(l)))))}>{t(['استلام', 'Receive'])}</button><On press="Receive" run={() => setRows(todo.map((l) => fresh(l, String(open(l)))))} />
      {rows && <Modal wide title={t(['إذن استلام بضاعة (GRN)', 'Goods receipt (GRN)'])} onClose={() => setRows(null)}>
        <div className="flex flex-wrap items-start gap-3"><div className="grow"><ScanBox onScan={scan} /></div><button type="button" className="btn" onClick={() => setRows(todo.map((l) => fresh(l)))}>{t(['تصفير للعدّ بالمسح', 'Clear to count by scanning'])}</button></div>
        <div className="overflow-x-auto mb-4"><table className="grid-table"><thead><tr><th>{t(['الصنف', 'Item'])}</th><th>{t(['المستلم', 'Received'])}</th><th>{t(['منه تالف', 'Of which damaged'])}</th><th>{t(['رقم التشغيلة', 'Batch'])}</th><th>{t(['الصلاحية', 'Expiry'])}</th><th /></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.key}><td>{nameOf(r.line, 'product')}<div className={received(r.line.id) > open(r.line) ? 'text-bad' : 'text-mute'}>{t(['المتبقي', 'Open'])} {n(open(r.line))}</div></td>
            <td><NumBox label={`${t(['المستلم', 'Received'])} ${nameOf(r.line, 'product')}`} value={r.qty} onChange={(v) => patch(r.key, { qty: v })} /></td><td><NumBox label={`${t(['تالف', 'Damaged'])} ${nameOf(r.line, 'product')}`} value={r.damaged} max={Number(r.qty)} onChange={(v) => patch(r.key, { damaged: v })} /></td>
            {r.line.track_serials ? <><td colSpan={3}><Codes serial fresh name={nameOf(r.line, 'product')} need={Number(r.qty || 0)} value={r.codes} onChange={(v) => patch(r.key, { codes: v })} />
              {Number(r.damaged) > 0 && <div className="mt-2 text-bad">{t(['أرقام التالف منها', 'Damaged ones'])}<Codes serial name={`${nameOf(r.line, 'product')} ${t(['تالف', 'damaged'])}`} need={Number(r.damaged)} value={r.bad} onChange={(v) => patch(r.key, { bad: v })} /></div>}</td></> : r.line.track_lots ? <><td><input className="field w-32" dir="ltr" aria-label={`${t(['رقم التشغيلة', 'Batch'])} ${nameOf(r.line, 'product')}`} value={r.code} onChange={(e) => patch(r.key, { code: e.target.value })} /></td><td><input className="field" type="date" aria-label={`${t(['الصلاحية', 'Expiry'])} ${nameOf(r.line, 'product')}`} value={r.expiry} onChange={(e) => patch(r.key, { expiry: e.target.value })} />{r.line.shelf_life_days && !r.expiry && <div className="text-mute text-xs">{t([`تُحسب تلقائياً: ${r.line.shelf_life_days} يوماً`, `automatic: ${r.line.shelf_life_days} days`])}</div>}</td>
              <td><button type="button" className="btn" onClick={() => setRows([...rows, fresh(r.line)])}>{t(['تشغيلة أخرى', 'Another batch'])}</button></td></> : <><td className="text-mute">—</td><td className="text-mute">—</td><td /></>}</tr>)}</tbody></table></div>
        <p className="text-mute mb-3">{t(['التالف يدخل المخزن في موقع معزول ولا يُباع، ويمكن إرجاعه للمورد من فاتورته.', 'Damaged goods go to a blocked location, cannot be sold, and can be returned to the supplier from the bill.'])}</p>
        <Form action={path} submit={['ترحيل الاستلام', 'Post receipt']} fields={[date, { key: 'delivery_note', label: ['رقم سند التسليم من المورد', "Supplier's delivery note"] }]} onDone={() => setRows(null)} transform={(b) => ({ ...b, lines: [...new Set(rows.filter((r) => Number(r.qty) > 0).map((r) => r.line))].map((line) => {
          const g = rows.filter((r) => r.line.id === line.id && Number(r.qty) > 0), add = (k: 'qty' | 'damaged') => String(+g.reduce((s, r) => s + Number(r[k] || 0), 0).toFixed(4))
          return { order_line_id: line.id, qty: add('qty'), damaged_qty: add('damaged'), ...(line.track_serials ? { lots: g.flatMap((r) => r.codes.map((c) => ({ code: c.code, qty: '1', damaged: r.bad.some((b) => b.code === c.code) ? '1' : '0' }))) } : line.track_lots && { lots: g.map((r) => ({ code: r.code, expiry_date: r.expiry || null, qty: r.qty, damaged: r.damaged || '0' })) }) }
        }) })} />
      </Modal>}
    </>
  )
}

// ───────────── Purchase requisition ─────────────
export function Requisition() {
  const { data: r, error } = useDoc('/requisitions'), can = useCan(), [edit, setEdit] = useState(false), [order, setOrder] = useState<Row | null>(null), suppliers = (useLookups()?.partners ?? []).filter((p) => p.is_supplier)
  const send = useSend(() => setOrder(null)), go = useNavigate()
  if (!r) return <Wait error={error} />
  const path = `/requisitions/${r.id}`, ask = can('purchase:write') || can('inventory:write'), left = (l: Row) => +(l.qty - l.ordered_qty).toFixed(4), todo = r.lines.filter((l: Row) => left(l) > 0)
  const convert = () => { send.reset(); setOrder(Object.fromEntries(todo.map((l: Row) => [l.id, { qty: left(l), supplier: l.supplier_id ?? '' }]))) }
  if (edit) return <><Title actions={<button className="btn" onClick={() => setEdit(false)}>{t(['رجوع', 'Back'])}</button>}>{t(['تغيير طلب شراء', 'Change requisition'])} · {r.number}</Title>{r.status !== 'draft' && <p className="mb-3 text-warn">{t(['بعد الحفظ يعود الطلب مسودة ويُرسل للاعتماد من جديد.', 'Once saved, the requisition is a draft again and has to be submitted for approval.'])}</p>}<Work kind={path} fields={requisitionFields} initial={{ ...r, lines: r.lines.map((l: Row) => ({ product_id: l.product_id, qty: Number(l.qty), supplier_id: l.supplier_id, price: l.price })) }} action={path} method="PUT" onDone={() => setEdit(false)} /></>
  return (
    <>
      <Title sub={<><span className="num">{r.date}</span> · {nameOf(r, 'warehouse')} · <Badge s={r.status} />{r.approver && ` · ${r.approver}`}</>} actions={<>
        <PrintDoc kind="requisition" row={r} />
        {['draft', 'pending', 'rejected'].includes(r.status) && ask && <><button className="btn" onClick={() => setEdit(true)}>{t(['تعديل', 'Edit'])}</button><On press="Edit" run={() => setEdit(true)} /></>}
        {r.status === 'draft' && ask && <><Action main label={['إرسال للاعتماد', 'Submit']} path={`${path}/submit`} /></>}
        {r.status === 'pending' && can('purchase:approve') && <><Action main label={['اعتماد', 'Approve']} path={`${path}/approve`} /><Action bad label={['رفض', 'Reject']} path={`${path}/reject`} confirm={['رفض هذا الطلب؟', 'Reject this requisition?']} /></>}
        {r.status === 'approved' && can('purchase:write') && <><button className="btn btn-main" onClick={convert}>{t(['تحويل إلى أوامر شراء', 'Convert to purchase orders'])}</button><On press="Convert to purchase orders" run={convert} /></>}
        {r.status === 'approved' && can('purchase:write') && <Action label={['طلب عروض أسعار', 'Request quotations']} path="/rfqs" fields={rfqSuppliers} transform={(b) => ({ ...b, warehouse_id: r.warehouse_id, requisition_id: r.id, suppliers: b.suppliers.map((x: Row) => x.id) })} onDone={(x) => go(`/rfqs/${x.id}`)} />}
        {['draft', 'pending', 'approved'].includes(r.status) && can('purchase:write') && <Action bad label={['إلغاء', 'Cancel']} path={`${path}/cancel`} confirm={['يُلغى ما لم يُطلب بعد. أوامر الشراء الصادرة لا تتأثر.', 'What is not ordered yet is cancelled. Existing purchase orders stay.']} />}
      </>}>{r.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['مقدم الطلب', 'Requested by']} value={r.creator ?? '—'} /><Stat label={['القسم', 'Department']} value={r.department ?? '—'} /><Stat label={['مطلوب قبل', 'Needed by']} value={r.required_date ?? '—'} /><Stat label={['نسبة ما طُلب', 'Ordered']} value={`${r.ordered_pct}%`} /></div>
      {r.reason && <p className="mt-3">{r.reason}</p>}
      <Card title={['الأصناف', 'Items']}><Table rows={r.lines} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'qty', label: ['المطلوب', 'Requested'], type: 'qty' }, { key: 'ordered_qty', label: ['صدر به أمر شراء', 'Ordered'], type: 'qty' }, { key: 'uom', label: ['الوحدة', 'Unit'] }, { key: 'supplier', label: ['المورد', 'Supplier'] }]} /></Card>
      <Card title={['أوامر الشراء الناتجة', 'Resulting purchase orders']}><Table rows={r.orders} cols={[{ key: 'number', label: ['الرقم', 'Number'], render: (o) => <Link className="text-brand underline" to={`/purchases/orders/${o.id}`}>{o.number}</Link> }, { key: 'partner', label: ['المورد', 'Supplier'] }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }, { key: 'total', label: ['الإجمالي', 'Total'], type: 'money' }, { key: 'currency', label: ['العملة', 'Currency'] }]} /></Card>
      <Attachments type="requisition" id={r.id} />
      {order && <Modal wide title={t(['تحويل إلى أوامر شراء', 'Convert to purchase orders'])} onClose={() => setOrder(null)}>
        <p className="text-mute mb-3">{t(['يصدر أمر شراء مسودة لكل مورد.', 'One draft purchase order is created per supplier.'])}</p>
        <div className="overflow-x-auto mb-4"><table className="grid-table"><thead><tr><th>{t(['الصنف', 'Item'])}</th><th>{t(['الكمية', 'Quantity'])}</th><th>{t(['المورد', 'Supplier'])}</th></tr></thead><tbody>{todo.map((l: Row) => { const v = order[l.id]; return <tr key={l.id}><td>{nameOf(l, 'product')}</td><td><NumBox label={`${t(['الكمية', 'Quantity'])} ${nameOf(l, 'product')}`} value={v.qty} max={left(l)} onChange={(x) => setOrder({ ...order, [l.id]: { ...v, qty: x } })} /></td><td><select className="field" aria-label={`${t(['المورد', 'Supplier'])} ${nameOf(l, 'product')}`} value={v.supplier} onChange={(e) => setOrder({ ...order, [l.id]: { ...v, supplier: e.target.value } })}><option value="">{t(['اختر…', 'Choose…'])}</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></td></tr> })}</tbody></table></div>
        <Alert error={send.error} /><button className="btn btn-main mt-2" disabled={send.isPending} onClick={() => send.mutate({ path: `${path}/order`, body: { lines: todo.filter((l: Row) => Number(order[l.id].qty) > 0).map((l: Row) => ({ line_id: l.id, qty: String(order[l.id].qty), supplier_id: Number(order[l.id].supplier) || null })) } })}>{t(['إنشاء الأوامر', 'Create orders'])}</button>
      </Modal>}
    </>
  )
}

// ───────────── Stock transfer order (STO) ─────────────
export function Transfer() {
  const { data: s, error } = useDoc('/transfers'), can = useCan(), [edit, setEdit] = useState(false), [mode, setMode] = useState<'ship' | 'receive' | null>(null), [v, setV] = useState<Record<number, Row>>({})
  if (!s) return <Wait error={error} />
  const w = can('inventory:write'), path = `/transfers/${s.id}`
  const toShip = (l: Row) => +(l.qty - l.shipped_qty).toFixed(4), road = (l: Row) => +(l.shipped_qty - l.received_qty - l.damaged_qty - l.lost_qty).toFixed(4)
  const open = mode === 'ship' ? toShip : road, todo: Row[] = s.lines.filter((l: Row) => open(l) > 0)
  const start = (m: 'ship' | 'receive') => { const f = m === 'ship' ? toShip : road; setV(Object.fromEntries(s.lines.map((l: Row) => [l.id, { qty: f(l) }]))); setMode(m) }
  const put = (id: number, p: Row) => setV((x) => ({ ...x, [id]: { ...x[id], ...p } }))
  if (edit) return <><Title actions={<button className="btn" onClick={() => setEdit(false)}>{t(['رجوع', 'Back'])}</button>}>{t(['تغيير أمر نقل', 'Change stock transfer'])} · {s.number}</Title><Work kind={path} fields={s.status === 'draft' ? transferFields : transferFields.filter((f) => !['from_id', 'to_id', 'date'].includes(f.key))} transform={(b) => ({ from_id: s.from_id, to_id: s.to_id, date: s.date, ...b })} initial={{ ...s, lines: s.lines.map((l: Row) => ({ product_id: l.product_id, qty: Number(l.qty) })) }} action={path} method="PUT" onDone={() => setEdit(false)} /></>
  return (
    <>
      <Title sub={<>{s.from_site} {t(['←', '→'])} {s.to_site} · <span className="num">{s.date}</span> · <Badge s={s.state} /></>} actions={<>
        <PrintDoc kind="transfer" row={s} />
        {['draft', 'confirmed'].includes(s.status) && w && <><button className="btn" onClick={() => setEdit(true)}>{t(['تعديل', 'Edit'])}</button><On press="Edit" run={() => setEdit(true)} /></>}
        {s.status === 'draft' && w && <><Action main label={['تأكيد', 'Confirm']} path={`${path}/confirm`} /></>}
        {s.status === 'confirmed' && w && s.lines.some((l: Row) => toShip(l) > 0) && <><Action label={['تخصيص المخزون', 'Allocate stock']} path="/allocations/run" body={{ warehouse_id: s.from_id, transfer_id: s.id }} /><button className="btn btn-main" onClick={() => start('ship')}>{t(['شحن', 'Ship'])}</button><On press="Ship" run={() => start('ship')} /></>}
        {w && Number(s.in_transit) > 0 && <><button className="btn btn-main" onClick={() => start('receive')}>{t(['استلام', 'Receive'])}</button><On press="Receive" run={() => start('receive')} /></>}
        {['draft', 'confirmed'].includes(s.status) && w && <Action bad label={['إلغاء', 'Cancel']} path={`${path}/cancel`} confirm={['يُلغى الأمر، أو يُغلق ما لم يُشحن منه.', 'The transfer is cancelled, or its unshipped remainder closed.']} />}
      </>}>{s.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['الكمية', 'Quantity']} value={qty(s.qty)} /><Stat label={['شُحن', 'Shipped']} value={qty(s.shipped)} /><Stat label={['بالطريق الآن', 'On the road']} value={qty(s.in_transit)} /><Stat label={['موعد الوصول', 'Expected']} value={s.expected_date ?? '—'} /></div>
      <Card title={['الأصناف', 'Items']}><Table rows={s.lines} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'qty', label: ['المطلوب', 'Requested'], type: 'qty' }, { key: 'on_hand', label: ['رصيد المصدر', 'Source stock'], type: 'qty' }, { key: 'allocated', label: ['مخصص', 'Allocated'], type: 'qty' }, { key: 'shipped_qty', label: ['شُحن', 'Shipped'], type: 'qty' }, { key: 'received_qty', label: ['استُلم سليماً', 'Received'], type: 'qty' }, { key: 'damaged_qty', label: ['تالف', 'Damaged'], type: 'qty' }, { key: 'lost_qty', label: ['ناقص', 'Missing'], type: 'qty' }, { key: 'lots', label: ['تشغيلات بالطريق', 'Batches on the road'] }]} /></Card>
      <Attachments type="transfer" id={s.id} />
      <Card title={['حركة المخزون', 'Stock movements']}><Table rows={s.moves} cols={[{ key: 'date', label: ['التاريخ', 'Date'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'warehouse', label: ['الموقع', 'Site'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }, { key: 'value', label: ['القيمة', 'Value'], type: 'money' }]} /></Card>
      {mode && <Modal wide title={t(mode === 'ship' ? ['شحن من المصدر', 'Ship from source'] : ['استلام في الوجهة', 'Receive at destination'])} onClose={() => setMode(null)}>
        <ScanBox onScan={(r) => { const l = todo.find((x) => x.product_id === r.id); if (!l) return t(['الصنف ليس ضمن المتبقي', 'Item is not open here']); if (l.track_serials) { const key = mode === 'ship' ? 'pick' : 'good', have = (v[l.id]?.[key] ?? []) as Code[]; if (!r.lot) return t(['امسح الرقم التسلسلي', 'Scan the serial number']); if (!have.some((c) => c.code === r.lot)) put(l.id, { [key]: [...have, { code: r.lot, qty: 1 }], qty: have.length + 1 }); return } put(l.id, { qty: +((v[l.id]?.scanned ? Number(v[l.id]!.qty) : 0) + Number(r.qty)).toFixed(4), scanned: true }) }} />
        <div className="overflow-x-auto mb-4"><table className="grid-table"><thead><tr><th>{t(['الصنف', 'Item'])}</th><th>{t(['المتبقي', 'Open'])}</th><th>{t(mode === 'ship' ? ['الكمية', 'Quantity'] : ['سليم', 'Good'])}</th>{mode === 'receive' && <><th>{t(['تالف', 'Damaged'])}</th>{can('inventory:approve') && <th>{t(['ناقص (شطب)', 'Missing (write off)'])}</th>}</>}</tr></thead>
          <tbody>{todo.map((l) => <tr key={l.id}><td>{nameOf(l, 'product')}</td><td>{n(open(l))}</td><td><NumBox label={`${t(['الكمية', 'Quantity'])} ${nameOf(l, 'product')}`} value={v[l.id]?.qty} max={open(l)} onChange={(x) => put(l.id, { qty: x })} />{l.track_lots && <div className="mt-2"><Codes serial={l.track_serials} name={nameOf(l, 'product')} product={mode === 'ship' ? l.product_id : undefined} from={s.from_id} need={Number(v[l.id]?.qty || 0)} value={v[l.id]?.[mode === 'ship' ? 'pick' : 'good']} onChange={(c) => put(l.id, { [mode === 'ship' ? 'pick' : 'good']: c })} /></div>}</td>{mode === 'receive' && <><td><NumBox label={`${t(['تالف', 'Damaged'])} ${nameOf(l, 'product')}`} value={v[l.id]?.damaged} onChange={(x) => put(l.id, { damaged: x })} />{l.track_serials && Number(v[l.id]?.damaged) > 0 && <Codes serial name={`${nameOf(l, 'product')} ${t(['تالف', 'damaged'])}`} need={Number(v[l.id]!.damaged)} value={v[l.id]?.bad} onChange={(c) => put(l.id, { bad: c })} />}</td>{can('inventory:approve') && <td><NumBox label={`${t(['ناقص', 'Missing'])} ${nameOf(l, 'product')}`} value={v[l.id]?.lost} onChange={(x) => put(l.id, { lost: x })} />{l.track_serials && Number(v[l.id]?.lost) > 0 && <Codes serial name={`${nameOf(l, 'product')} ${t(['ناقص', 'missing'])}`} need={Number(v[l.id]!.lost)} value={v[l.id]?.gone} onChange={(c) => put(l.id, { gone: c })} />}</td>}</>}</tr>)}</tbody></table></div>
        {mode === 'receive' && <p className="text-mute mb-3">{s.lines.some((l: Row) => l.track_serials) && `${t(['الأرقام التسلسلية مطلوبة إن لم يصل كل ما شُحن سليماً.', 'Serial numbers are needed unless everything shipped arrived in good order.'])} `}{t(['ما لا تسجله يبقى «بالطريق» حتى يصل أو يُشطب بصلاحية اعتماد المخزون.', 'Anything you leave out stays on the road until it arrives or is written off by someone with inventory approval.'])}</p>}
        <Form action={`${path}/${mode}`} submit={mode === 'ship' ? ['ترحيل الشحن', 'Post shipment'] : ['ترحيل الاستلام', 'Post receipt']} fields={[date]} onDone={() => setMode(null)} transform={(b) => ({ ...b, lines: todo.map((l) => ({ line_id: l.id, qty: String(v[l.id]?.qty || 0), ...(l.track_lots && (mode === 'ship' ? { pick: sendCodes(v[l.id]?.pick) } : { codes: { good: sendCodes(v[l.id]?.good), damaged: sendCodes(v[l.id]?.bad), lost: sendCodes(v[l.id]?.gone) } })), ...(mode === 'receive' && { damaged_qty: String(v[l.id]?.damaged || 0), lost_qty: String(v[l.id]?.lost || 0) }) })).filter((l: Row) => Number(l.qty) + Number(l.damaged_qty ?? 0) + Number(l.lost_qty ?? 0) > 0) })} />
      </Modal>}
    </>
  )
}

// ───────────── Allocation ─────────────
const waveFields: Field[] = [date, { key: 'type', label: ['الطلبات', 'Demand'], type: 'select', required: true, options: ['all', 'sale_only', 'transfer_only'] }, { key: 'strategy', label: ['عند نقص الرصيد', 'When stock is short'], type: 'select', required: true, options: ['priority', 'fair'] }, { key: 'until', label: ['المطلوب حتى تاريخ', 'Due until'], type: 'date' }, { key: 'max_documents', label: ['أقصى عدد مستندات', 'Maximum documents'], type: 'number', def: 50 }]
const toWave = (site?: number) => (b: Row) => ({ ...b, type: b.type.replace('_only', ''), warehouse_id: b.warehouse_id ?? site })
export function Allocation() {
  const [site, setSite] = useSite(), { data, error } = useApi<Row[]>(site ? `/allocations?warehouse_id=${site}` : null), can = useCan(), go = useNavigate(), w = can('inventory:write')
  return (
    <>
      <Title sub={t(['يحجز الرصيد المتاح لأوامر البيع وأوامر النقل المؤكدة، فلا يأخذه غيرها، ثم يُصرف في موجات.', 'Promises free stock to confirmed sales orders and transfers so nobody else can take it, then releases it in waves.'])} actions={w && site && <>
        <Action label={['تخصيص بالأولوية', 'Allocate by priority']} path="/allocations/run" body={{ warehouse_id: site }} /><Action label={['تخصيص بالتناسب', 'Fair share']} path="/allocations/run" body={{ warehouse_id: site, strategy: 'fair' }} />
        <Action main label={['إطلاق موجة صرف', 'Release a wave']} path="/waves" fields={waveFields} transform={toWave(site)} onDone={(r) => go(`/waves/${r.id}`)} /></>}>{t(['تخصيص المخزون', 'Stock allocation'])}</Title>
      <div className="max-w-xs"><SitePicker value={site} onChange={setSite} /></div>
      <Alert error={error} />
      <Card title={['الطلب المفتوح', 'Open demand']}>{data ? <Table rows={data} cols={[{ key: 'number', label: ['المستند', 'Document'], render: (r) => <Link className="text-brand underline" to={`/${r.type === 'sale' ? 'sales/orders' : 'transfers'}/${r.doc_id}`}>{r.number}</Link> }, { key: 'party', label: ['العميل / الموقع', 'Customer / site'] }, { key: 'priority', label: ['الأولوية', 'Priority'], type: 'int' }, { key: 'expected_date', label: ['الموعد', 'Due'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'open', label: ['المطلوب', 'Open'], type: 'qty' }, { key: 'allocated', label: ['المخصص', 'Allocated'], render: (r) => <span className={`num ${Number(r.allocated) >= Number(r.open) ? 'text-good' : Number(r.allocated) > 0 ? 'text-warn' : 'text-mute'}`}>{qty(r.allocated)}</span> }, { key: 'free', label: ['المتاح للتخصيص', 'Free'], type: 'qty' }, { key: 'wave', label: ['الموجة', 'Wave'] }]}
        actions={(r) => w && Number(r.allocated) > 0 && !r.wave && <Action label={['تحرير', 'Release']} path="/allocations/release" body={r.type === 'sale' ? { order_id: r.doc_id } : { transfer_id: r.doc_id }} />} /> : !error && <Loading />}</Card>
    </>
  )
}

export function Distribution() {
  const [site, setSite] = useSite(), look = useLookups(), can = useCan(), [f, setF] = useState<Row>({ method: 'need', qty: '' }), [rows, setRows] = useState<Row[] | null>(null), [err, setErr] = useState<unknown>(), [done, setDone] = useState<string[]>()
  const send = useSend((r) => { setDone(r.created); setRows(null) })
  const show = async () => { setErr(undefined); setDone(undefined); try { setRows(await api(`/distribution${query({ warehouse_id: site, product_id: f.product, qty: f.qty, method: f.method })}`)) } catch (e) { setErr(e); setRows(null) } }
  const picked = (rows ?? []).filter((r) => Number(r.qty) > 0)
  return (
    <>
      <Title sub={t(['يقسم كمية من المستودع الرئيسي على الفروع التي يغذيها، ويصدر أمر نقل مسودة لكل فرع.', 'Splits a depot quantity across the sites it supplies and drafts one transfer per site.'])}>{t(['توزيع على الفروع', 'Store distribution'])}</Title>
      <form className="card p-4 grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end" onSubmit={(e) => { e.preventDefault(); void show() }}>
        <SitePicker label={['من', 'From']} value={site} onChange={(x) => { setSite(x); setRows(null) }} />
        <label className="block"><span className="text-mute">{t(['الصنف', 'Item'])}</span><select required className="field mt-1" value={f.product ?? ''} onChange={(e) => { setF({ ...f, product: e.target.value }); setRows(null) }}><option value="">{t(['اختر…', 'Choose…'])}</option>{(look?.products ?? []).filter((p) => p.type !== 'service').map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</select></label>
        <label className="block"><span className="text-mute">{t(['الكمية', 'Quantity'])}</span><input required className="field num text-end mt-1" type="number" step="any" min={0} value={f.qty} onChange={(e) => { setF({ ...f, qty: e.target.value }); setRows(null) }} /></label>
        <label className="block"><span className="text-mute">{t(['طريقة التوزيع', 'Method'])}</span><select className="field mt-1" value={f.method} onChange={(e) => { setF({ ...f, method: e.target.value }); setRows(null) }}>{['need', 'by_sales', 'equal'].map((x) => <option key={x} value={x.replace('by_', '')}>{t(ENUM[x]!)}</option>)}</select></label>
        <button className="btn btn-main justify-center">{t(['احسب', 'Calculate'])}</button>
      </form>
      <div className="mt-3"><Alert error={err ?? send.error} /></div>
      {done && <p role="status" className="card p-3">{t(['أُنشئت أوامر النقل', 'Transfers created'])}: {done.join(t(['، ', ', ']))}</p>}
      {rows && <Card title={['النتيجة، ويمكن تعديلها', 'Result, editable']} side={can('inventory:write') && picked.length > 0 && <button className="btn btn-main" disabled={send.isPending} onClick={() => send.mutate({ path: '/distribution', body: { warehouse_id: site, product_id: Number(f.product), sites: picked.map((r) => ({ id: r.id, qty: String(r.qty) })) } })}>{t(['إنشاء أوامر النقل', 'Create transfers'])}</button>}>
        <Table rows={rows} cols={[{ key: 'site', label: ['الموقع', 'Site'] }, { key: 'on_hand', label: ['رصيده', 'Its stock'], type: 'qty' }, { key: 'basis', label: ['أساس التوزيع', 'Basis'], type: 'qty' }, { key: 'qty', label: ['الحصة', 'Share'], render: (r) => <NumBox label={nameOf(r, 'site')} value={r.qty} onChange={(x) => setRows(rows.map((y) => (y === r ? { ...y, qty: x } : y)))} /> }]} /></Card>}
    </>
  )
}

// ───────────── Wave picking ─────────────
export function Wave() {
  const { data: w, error } = useDoc('/waves'), can = useCan(), me = useContext(UserContext), [v, setV] = useState<Record<number, string>>({}), [other, setOther] = useState<Record<number, string>>({}), [mine, setMine] = useState(location.search.includes('mine')), [split, setSplit] = useState<number[] | null>(null)
  const clear = () => { setV({}); setOther({}) }, send = useSend(clear), assign = useSend(() => setSplit(null)), { data: pickers } = useApi<Row[]>(split ? '/pickers' : null)
  if (!w) return <Wait error={error} />
  const live = w.status === 'open' && can('inventory:write'), all: Row[] = w.lines, lines = mine ? all.filter((l) => l.assigned_to === me.id || !l.assigned_to) : all, shown = (l: Row) => v[l.id] ?? (l.picked_qty === null ? '' : String(+l.picked_qty))
  const left = lines.filter((l) => l.picked_qty === null).length, allLeft = all.some((l) => l.picked_qty === null), changed = Object.keys(v).length + Object.keys(other).length > 0
  const scan = (r: Row) => {
    const want = lines.filter((x) => x.product_id === r.id)
    if (r.lot && want.some((x) => x.track_serials)) { // the unit in the picker's hand, even when the list suggested another one
      if (lines.some((x) => (other[x.id] ?? x.lot) === r.lot && Number(shown(x) || 0) > 0)) return t(['هذا الرقم التُقط من قبل', 'This one is already picked'])
      const l = want.find((x) => x.lot === r.lot) ?? want.find((x) => !Number(shown(x) || 0))
      if (!l) return t(['اكتملت كمية هذا الصنف', 'This item is complete'])
      if (l.lot !== r.lot) setOther((s) => ({ ...s, [l.id]: r.lot }))
      return void setV((s) => ({ ...s, [l.id]: '1' }))
    }
    const l = want.find((x) => (!r.lot || !x.lot || x.lot === r.lot) && Number(shown(x) || 0) + Number(r.qty) <= Number(x.qty))
    if (!l) return want.length ? t(['الكمية المطلوبة اكتملت أو التشغيلة مختلفة', 'Already complete, or a different batch']) : t([`${r.name}: ليس في هذه الموجة`, `${r.name}: not in this wave`])
    setV((s) => ({ ...s, [l.id]: String(+(Number(shown(l) || 0) + Number(r.qty)).toFixed(4)) }))
  }
  const save = () => send.mutate({ path: `/waves/${w.id}/pick`, body: { lines: lines.filter((l) => (v[l.id] ?? other[l.id]) !== undefined && shown(l) !== '').map((l) => ({ id: l.id, qty: shown(l), ...(other[l.id] && other[l.id] !== l.lot && { lot: other[l.id] }) })) } })
  return (
    <>
      <Title sub={<>{nameOf(w, 'warehouse')} · <span className="num">{w.date}</span> · <Badge s={w.status} /></>} actions={<span className="no-print flex flex-wrap gap-2">
        <PrintDoc kind="wave" row={w} />
        {live && <><button className="btn" onClick={() => { assign.reset(); setSplit([]) }}>{t(['إسناد للملتقطين', 'Assign pickers'])}</button><On press="Assign pickers" run={() => { assign.reset(); setSplit([]) }} /><button className="btn" disabled={send.isPending} onClick={() => setV(Object.fromEntries(lines.map((l) => [l.id, String(+l.qty)])))}>{t(['التُقط كله كما هو', 'All picked as listed'])}</button>
          <button className={`btn ${changed ? 'btn-main' : ''}`} disabled={!changed || send.isPending} onClick={save}>{t(['حفظ الالتقاط', 'Save picks'])}</button>
          {!changed && !allLeft && <Action main label={['ترحيل التسليم والنقل', 'Post shipments']} path={`/waves/${w.id}/ship`} fields={[date]} />}
          <Action bad label={['إلغاء الموجة', 'Cancel wave']} path={`/waves/${w.id}/cancel`} confirm={['تُلغى الموجة ويبقى المخزون مخصصاً لأوامره.', 'The wave is cancelled; stock stays allocated to its orders.']} /></>}
      </span>}>{w.number}</Title>
      <Alert error={send.error} />
      {live && <div className="no-print mt-2"><ScanBox onScan={scan} />
        {all.some((l) => l.assigned_to) && <label className="inline-flex items-center gap-2 mb-2"><input type="checkbox" className="size-4 accent-brand" checked={mine} onChange={(e) => { setMine(e.target.checked); clear() }} />{t(['ما أُسند إليّ فقط', 'Only what is assigned to me'])}</label>}
        <p className="text-mute">{left ? t([`بقي ${left} سطراً للالتقاط. إن لم تجد الكمية كاملة فاكتب ما وجدته، ولو صفراً.`, `${left} lines left to pick. If you find less, enter what you found, even zero.`]) : t(['كل الأسطر ملتقطة.', 'All lines are picked.'])}</p></div>}
      <Card><Table rows={lines} cols={[{ key: 'bin', label: ['الرف', 'Bin'], render: (l) => <b className="num">{l.bin ?? '—'}</b> }, { key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'lot', label: ['التشغيلة / التسلسلي', 'Batch / serial'], render: (l) => (live && l.track_serials ? <input className="field w-36" dir="ltr" aria-label={`${t(['الرقم التسلسلي', 'Serial number'])} ${nameOf(l, 'product')} ${l.document}`} value={other[l.id] ?? l.lot} onChange={(e) => setOther({ ...other, [l.id]: e.target.value })} /> : <span className="num">{l.lot ?? '—'}</span>) }, { key: 'expiry_date', label: ['الصلاحية', 'Expiry'] }, { key: 'document', label: ['المستند', 'Document'] }, { key: 'party', label: ['إلى', 'To'] }, { key: 'qty', label: ['المطلوب', 'Required'], type: 'qty' }, { key: 'picked_qty', label: ['الملتقط', 'Picked'], render: (l) => (live ? <NumBox label={`${t(['الملتقط', 'Picked'])} ${nameOf(l, 'product')} ${l.document} ${l.lot ?? ''}`} max={Number(l.qty)} value={shown(l)} onChange={(x) => setV({ ...v, [l.id]: x })} /> : n(l.picked_qty)) }, ...(all.some((l) => l.assigned_to) ? [{ key: 'assignee', label: ['مُسند إلى', 'Assigned to'] as Label }] : []), { key: 'picker', label: ['التقطه', 'Picked by'] }]} /></Card>
      {w.shipments.length > 0 && <Card title={['إذون التسليم الناتجة', 'Resulting deliveries']}><ul className="p-4 flex flex-wrap gap-x-6 gap-y-1">{w.shipments.map((s: Row) => <li key={s.number}><Link className="text-brand underline" to={`/sales/orders/${s.order_id}`}>{s.number}</Link></li>)}</ul></Card>}
      {split && <Modal title={t(['إسناد الالتقاط', 'Assign picking'])} onClose={() => setSplit(null)}>
        <p className="text-mute mb-3">{t(['تُقسم الأسطر المتبقية بترتيب الرفوف، فيأخذ كل ملتقط جزءاً متصلاً من المسار.', 'Remaining lines are split in shelf order, so each picker walks one stretch of the route.'])}</p>
        <ul className="space-y-1 mb-3">{pickers?.map((u) => <li key={u.id}><label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand" checked={split.includes(u.id)} onChange={(e) => setSplit(e.target.checked ? [...split, u.id] : split.filter((x) => x !== u.id))} />{u.name}{u.open > 0 && <span className="text-mute">· {t(['لديه', 'has'])} <span className="num">{u.open}</span> {t(['سطر', 'lines'])}</span>}</label></li>)}</ul>
        <Alert error={assign.error} /><button className="btn btn-main mt-2" disabled={!split.length || assign.isPending} onClick={() => assign.mutate({ path: `/waves/${w.id}/assign`, body: { users: split } })}>{t(['إسناد', 'Assign'])}</button></Modal>}
    </>
  )
}

// ───────────── Planning ─────────────
export function Planning() {
  const [p, setP] = useState({ cover_days: '14', safety_days: '3' }), valid = Number(p.cover_days) >= 1 && p.safety_days !== '', { data, error } = useApi<Row[]>(valid ? `/planning${query(p)}` : null, { placeholderData: (x: any) => x }), can = useCan(), [done, setDone] = useState<Row | null>(null)
  const groups = [...Map.groupBy(data ?? [], (r) => r.warehouse as string)]
  const box = (k: keyof typeof p, l: Label) => <label className="flex items-center gap-2"><span className="text-mute">{t(l)}</span><NumBox label={t(l)} value={p[k]} onChange={(x) => setP({ ...p, [k]: x })} /></label>
  return (
    <>
      <Title sub={t(['يتوقع البيع من آخر 13 أسبوعاً لكل موقع، ويقترح النقل من المستودع المغذي أو الشراء أو التصنيع مع مدة التوريد.', 'Forecasts each site from the last 13 weeks and proposes transfers, purchases or production within lead time.'])} actions={can('inventory:write') && !!data?.length && <Action main label={['إنشاء المستندات المقترحة', 'Create proposed documents']} path="/planning/run" body={{ cover_days: p.cover_days, safety_days: p.safety_days }} onDone={setDone} />}>{t(['تخطيط التجديد', 'Replenishment planning'])}</Title>
      <div className="card p-3 flex flex-wrap gap-5">{box('cover_days', ['أيام التغطية', 'Days of cover'])}{box('safety_days', ['أيام الأمان', 'Safety days'])}</div>
      <div className="mt-3"><Alert error={error} /></div>
      {done && <p role="status" className="card p-3">{t(['أُنشئت', 'Created'])}: {done.created.join(t(['، ', ', '])) || '—'}{done.skipped.length > 0 && ` · ${t(['يحتاج صلاحية التصنيع', 'needs manufacturing permission'])}: ${done.skipped.join(t(['، ', ', ']))}`}</p>}
      {data && !data.length && <p className="card p-6 text-mute text-center">{t(['كل المواقع مغطاة، لا يلزم تجديد.', 'Every site is covered; nothing to replenish.'])}</p>}
      {groups.map(([site, rows]) => <Card key={site} title={[site, site]}><Table rows={rows} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'on_hand', label: ['الرصيد', 'On hand'], type: 'qty' }, { key: 'reserved', label: ['محجوز', 'Reserved'], type: 'qty' }, { key: 'incoming', label: ['قادم', 'Incoming'], type: 'qty' }, { key: 'dependent', label: ['طلب الفروع', 'Site demand'], type: 'qty' }, { key: 'forecast_week', label: ['توقع الأسبوع', 'Weekly forecast'], type: 'qty' }, { key: 'reorder', label: ['حد الطلب', 'Reorder at'], type: 'qty' }, { key: 'target', label: ['المستهدف', 'Target'], type: 'qty' }, { key: 'action', label: ['الإجراء', 'Action'], type: 'enum' }, { key: 'source', label: ['من', 'From'] }, { key: 'qty', label: ['المقترح', 'Proposed'], render: (r) => <span className="num font-semibold">{qty(r.qty)}</span> }]} /></Card>)}
      {!data && !error && <Loading />}
    </>
  )
}

// ───────────── Scan and count ─────────────
type Item = { id: number; sku: string; name: string; uom: string; track_lots: boolean; lot: string; expiry: string; qty: string }
const TASKS: [string, Label][] = [['count', ['جرد', 'Stock count']], ['damage', ['تسجيل تالف', 'Report damage']], ['transfer', ['أمر نقل', 'Transfer order']], ['requisition', ['طلب شراء', 'Purchase requisition']]]
export function Scan() {
  const [last, setLast] = useState<Row | null>(null), [items, setItems] = useState<Item[]>([]), [task, setTask] = useState('count'), [site, setSite] = useSite(), [to, setTo] = useState<number>(), [made, setMade] = useState<Row>()
  const can = useCan(), look = useLookups(), send = useSend((r) => { setMade({ ...r, to: { transfer: `/transfers/${r.id}`, requisition: `/requisitions/${r.id}` }[task] }); setItems([]) })
  const dest = to ?? look?.warehouses?.find((x) => x.id !== site)?.id
  const patch = (i: number, p: Partial<Item>) => setItems((s) => s.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const add = (r: Row) => {
    setLast(r); setMade(undefined)
    if (r.type === 'service') return t(['هذا الصنف خدمة وليس مخزنياً', 'This is a service, not a stocked item'])
    setItems((s) => {
      const i = s.findIndex((x) => x.id === r.id && (!r.lot || x.lot === r.lot))
      if (i >= 0) return s.map((x, j) => (j === i ? { ...x, qty: String(+(Number(x.qty) + Number(r.qty)).toFixed(4)) } : x))
      return [...s, { id: r.id, sku: r.sku, name: r.name, uom: r.uom, track_lots: r.track_lots, lot: r.lot ?? '', expiry: r.expiry_date ?? '', qty: r.qty }]
    })
  }
  const post = () => {
    const perProduct = [...Map.groupBy(items, (x) => x.id)].map(([product_id, g]) => ({ product_id, qty: String(+g.reduce((s, x) => s + Number(x.qty), 0).toFixed(4)) }))
    if (task === 'transfer') return send.mutate({ path: '/transfers', body: { date: today(), from_id: site, to_id: dest, lines: perProduct } })
    if (task === 'requisition') return send.mutate({ path: '/requisitions', body: { date: today(), warehouse_id: site, lines: perProduct } })
    send.mutate({ path: '/inventory/docs', body: { kind: task, date: today(), warehouse_id: site, lines: items.map((x) => ({ product_id: x.id, qty: x.qty, lot: x.lot || null, expiry_date: task === 'count' ? x.expiry || null : null })) } })
  }
  const lots = task === 'count' || task === 'damage'
  return (
    <>
      <Title sub={t(['UPC وEAN وGTIN وGS1-128. يعمل مع أي قارئ يكتب كلوحة مفاتيح.', 'UPC, EAN, GTIN and GS1-128. Works with any keyboard-type scanner.'])}>{t(['إدخال بالباركود', 'Barcode entry'])}</Title>
      <ScanBox onScan={add} />
      {last && <Card title={[`${last.sku} · ${last.name}`, `${last.sku} · ${last.name}`]}><div className="p-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3"><div><div className="text-mute">{t(['الكود', 'Code'])}</div><span className="num">{last.code}</span></div><div><div className="text-mute">{t(['لكل مسحة', 'Per scan'])}</div>{n(last.qty)} {nameOf(last, 'uom')}</div><div><div className="text-mute">{t(['التشغيلة والصلاحية', 'Batch and expiry'])}</div>{last.lot ?? '—'} · <span className="num">{last.expiry_date ?? '—'}</span></div><div><div className="text-mute">{t(['الرصيد', 'Stock'])}</div>{last.stock.length ? <ul>{last.stock.map((s: Row) => <li key={s.id}>{nameOf(s, 'warehouse')}: {n(s.qty)}{s.bin && ` · ${s.bin}`}</li>)}</ul> : '—'}</div></div></Card>}
      {made && <p role="status" className="card p-3 mt-4 text-good">{t(['تم إنشاء', 'Created'])} {made.to ? <Link className="underline" to={made.to}>{made.number}</Link> : made.number}</p>}
      {items.length > 0 && <Card title={['الأصناف الممسوحة', 'Scanned items']} side={<button className="btn btn-bad" onClick={() => setItems([])}>{t(['مسح القائمة', 'Clear list'])}</button>}>
        <Table rows={items.map((x, i) => ({ ...x, i }))} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'name', label: ['الصنف', 'Item'] }, { key: 'qty', label: ['الكمية', 'Quantity'], render: (r) => <NumBox label={`${t(['الكمية', 'Quantity'])} ${r.name}`} value={r.qty} onChange={(x) => patch(r.i, { qty: x })} /> },
          ...(lots && items.some((x) => x.track_lots) ? [{ key: 'lot', label: ['التشغيلة', 'Batch'] as Label, render: (r: Row) => r.track_lots ? <input className="field w-32" dir="ltr" aria-label={`${t(['التشغيلة', 'Batch'])} ${r.name}`} value={r.lot} onChange={(e) => patch(r.i, { lot: e.target.value })} /> : '—' }, { key: 'expiry', label: ['الصلاحية', 'Expiry'] as Label, render: (r: Row) => r.track_lots && task === 'count' ? <input type="date" className="field" aria-label={`${t(['الصلاحية', 'Expiry'])} ${r.name}`} value={r.expiry} onChange={(e) => patch(r.i, { expiry: e.target.value })} /> : '—' }] : [])]} />
        <div className="p-4 border-t border-line grid sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <label className="block"><span className="text-mute">{t(['حوّلها إلى', 'Turn into'])}</span><select className="field mt-1" value={task} onChange={(e) => { send.reset(); setTask(e.target.value) }}>{TASKS.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
          <SitePicker value={site} onChange={setSite} />{task === 'transfer' && <SitePicker label={['إلى', 'To']} value={dest} onChange={setTo} />}
          {can('inventory:write') && <button className="btn btn-main justify-center" disabled={send.isPending} onClick={post}>{t(['إنشاء', 'Create'])}</button>}</div>
        <div className="px-4 pb-4"><Alert error={send.error} /></div></Card>}
    </>
  )
}

// ───────────── Batches, scorecards ─────────────
export function Lot() {
  const { id } = useParams(), { data: l, error } = useApi(`/inventory/lots/${id}/trace`)
  return l ? <LotView l={l} /> : <Wait error={error} />
}
const LotView = ({ l }: { l: Row }) => { const can = useCan(); return (
  <>
    <Title sub={<>{l.sku} · {nameOf(l, 'product')} · {t(['الصلاحية', 'Expiry'])} <span className="num">{l.expiry_date ?? '—'}</span></>} actions={<><Output code="MB56" title={['تتبع التشغيلة', 'Batch trace']} build={() => ({ title: ['تتبع التشغيلة', 'Batch trace'], number: l.code, meta: [[['الصنف', 'Item'], `${l.sku} · ${nameOf(l, 'product')}`], [['الصلاحية', 'Expiry'], l.expiry_date]], tables: [{ title: ['العملاء الذين استلموها', 'Customers who received it'], cols: TRACE.customers, rows: l.customers }, { title: ['الموجود منها الآن', 'In stock now'], cols: TRACE.stock, rows: l.stock }, { title: ['كل الحركات', 'All movements'], cols: TRACE.moves, rows: l.moves }] })} />{can('inventory:approve') && <Action label={['تعديل', 'Edit']} path={`/inventory/lots/${l.id}`} method="PUT" fields={[{ key: 'expiry_date', label: ['تاريخ الصلاحية', 'Expiry date'], type: 'date' }]} initial={l} />}</>}>{t(['تتبع التشغيلة', 'Batch trace'])} {l.code}</Title>
    <Card title={['العملاء الذين استلموها (للاستدعاء)', 'Customers who received it (recall)']}><Table rows={l.customers} cols={TRACE.customers} /></Card>
    <Card title={['الموجود منها الآن', 'In stock now']}><Table rows={l.stock} cols={TRACE.stock} /></Card>
    <Card title={['كل الحركات', 'All movements']}><Table rows={l.moves} cols={TRACE.moves} /></Card>
  </>
) }
const TRACE_customers: Col[] = [{ key: 'name', label: ['العميل', 'Customer'] }, { key: 'phone', label: ['الهاتف', 'Phone'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }]
const TRACE_stock: Col[] = [{ key: 'warehouse', label: ['الموقع', 'Site'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }]
const TRACE_moves: Col[] = [{ key: 'date', label: ['التاريخ', 'Date'] }, { key: 'document', label: ['المستند', 'Document'] }, { key: 'partner', label: ['الطرف', 'Partner'] }, { key: 'warehouse', label: ['الموقع', 'Site'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }]
const TRACE = { customers: TRACE_customers, stock: TRACE_stock, moves: TRACE_moves }
const pct = (key: string, ar: string, en: string): Col => ({ key, label: [ar, en], render: (r) => (r[key] === null ? '—' : <span className="num">{Number(r[key])}%</span>) })
const ANALYSIS: Record<string, { title: Label; note: Label; url: string; cols: Col[] }> = {
  suppliers: { title: ['تقييم الموردين', 'Supplier scorecard'], note: ['آخر 12 شهراً، من أوامر الشراء والاستلام الفعلي.', 'Last 12 months, from purchase orders and actual receipts.'], url: '/supply/suppliers', cols: [{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'name', label: ['المورد', 'Supplier'] }, { key: 'orders', label: ['الأوامر', 'Orders'], type: 'int' }, { key: 'lead_days', label: ['متوسط أيام التوريد', 'Average lead days'], type: 'qty' }, pct('on_time_pct', 'في الموعد', 'On time'), pct('fill_pct', 'نسبة التوريد', 'Fill rate'), pct('damage_pct', 'تالف عند الاستلام', 'Damaged on receipt'), pct('return_pct', 'مرتجع', 'Returned')] },
  abc: { title: ['تصنيف الأصناف ABC / XYZ', 'ABC / XYZ analysis'], note: ['آخر 6 أشهر. A أعلى 80% من المبيعات، ثم B حتى 95%، ثم C. وX طلب مستقر وZ متقلب.', 'Last 6 months. A: top 80% of sales, B: up to 95%, C: the rest. X: steady demand, Z: erratic.'], url: '/supply/abc', cols: [{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'name', label: ['الصنف', 'Item'] }, { key: 'value', label: ['المبيعات', 'Sales'], type: 'money' }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }, pct('share', 'الحصة', 'Share'), pct('cumulative', 'التراكمي', 'Cumulative'), { key: 'abc', label: ['القيمة', 'Value class'], render: (r) => <b>{r.abc}</b> }, { key: 'xyz', label: ['الثبات', 'Stability'], render: (r) => <b>{r.xyz}</b> }] },
}
export function Analysis({ id }: { id: string }) {
  const a = ANALYSIS[id]!, { data, error } = useApi<Row[]>(a.url)
  return <><Title sub={t(a.note)} actions={!!data?.length && <Output code={codeOf(`analysis/${id}`, 'go') ?? id} title={a.title} name={id} build={() => listSpec(a.title, a.cols, data)} />}>{t(a.title)}</Title><Alert error={error} /><section className="card">{data ? <Table rows={data} cols={a.cols} /> : !error && <Loading />}</section></>
}
