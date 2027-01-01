import { ArrowUpFromLine } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { PrintDoc } from '../forms.tsx'
import { ENUM, money, qty, query, t, today, useApi, useCan, type Row, nameOf } from '../lib.tsx'
import { Output } from '../output.tsx'
import { reservationFields } from '../resources.tsx'
import { Action, Alert, Badge, Loading, On, Table, Title, type Col } from '../ui.tsx'
import { Work } from '../work.tsx'
import { Card, Wait, useDoc } from './supply.tsx'

export const MAY_RESERVE = ['inventory:write', 'manufacturing:write', 'assets:write', 'projects:write', 'purchase:write']
export function Reservation() {
  const { data: r, error } = useDoc('/reservations'), can = useCan(), go = useNavigate(), [edit, setEdit] = useState(false)
  if (!r) return <Wait error={error} />
  const may = MAY_RESERVE.some((p) => can(p)), open = r.status === 'open', store = can('inventory:write'), action = r.purpose === 'transfer' ? 'transfer' : 'issue'
  if (edit) return <><Title actions={<button className="btn" onClick={() => setEdit(false)}>{t(['رجوع', 'Back'])}</button>}>{t(['تغيير حجز', 'Change reservation'])} · {r.number}</Title>
    <Work kind="reservations" fields={reservationFields.map((f) => f.key === 'lines' ? { ...f, fields: [...f.fields!.slice(0, 3), { key: 'closed', label: ['مغلق', 'Closed'], type: 'bool' }, ...f.fields!.slice(3)] } : f)} initial={{ ...r, hold: true, lines: r.lines.map((l: Row) => ({ id: l.id, product_id: l.product_id, qty: Number(l.qty), note: l.note, closed: l.closed })) }} action={`/reservations/${r.id}`} method="PUT" onDone={() => setEdit(false)} /></>
  const short = r.lines.filter((l: Row) => Number(l.open) > Math.max(0, Number(l.free))), facts: [[string, string], any][] = [[['الغرض', 'Purpose'], t(ENUM[r.purpose]!)], [['لصالح', 'For'], r.project_id ? <Link className="text-brand underline" to="/projects">{r.target}</Link> : r.production_id ? <Link className="text-brand underline" to={`/production/${r.production_id}`}>{r.target}</Link> : r.work_order_id ? <Link className="text-brand underline" to={`/work-orders/${r.work_order_id}`}>{r.target}</Link> : r.target], [['المستلم', 'Recipient'], r.recipient], [['يُصرف من', 'Issue from'], nameOf(r, 'warehouse')], [['مطلوب في', 'Needed on'], <span className={r.late ? 'text-bad' : ''}>{r.need_date}</span>], [['الأولوية', 'Priority'], r.priority], [['تاريخ الحجز', 'Reserved on'], r.date], [['أنشأه', 'Created by'], r.creator], [['ملاحظات', 'Notes'], r.notes]]
  return (
    <>
      <Title sub={<><Badge s={r.state} />{r.late && <> <Badge s="overdue" /></>} · {r.target}</>} actions={<>
        <PrintDoc kind="reservation" row={r} />
        {open && may && <><button className="btn" onClick={() => setEdit(true)}>{t(['تعديل', 'Edit'])}</button><On press="Edit" run={() => setEdit(true)} /></>}
        {open && store && <><Link className="btn btn-main" to={`/migo?action=${action}&ref=reservation&id=${r.id}`}><ArrowUpFromLine size={16} />{t(r.purpose === 'transfer' ? ['نقل المواد', 'Transfer goods'] : ['صرف المواد', 'Issue goods'])}</Link><On press="Issue goods" run={() => go(`/migo?action=${action}&ref=reservation&id=${r.id}`, { replace: true })} /></>}
        {open && store && (Number(r.held) > 0 ? <Action label={['تحرير المحجوز', 'Release stock']} path="/allocations/release" body={{ reservation_id: r.id }} /> : <Action label={['حجز المتاح', 'Hold stock']} path={`/reservations/${r.id}`} method="PUT" body={{ purpose: r.purpose, warehouse_id: r.warehouse_id, cost_center_id: r.purpose === 'maintenance' ? null : r.cost_center_id, project_id: r.project_id, production_id: r.production_id, work_order_id: r.work_order_id, to_warehouse_id: r.to_warehouse_id, account_id: r.account_id, recipient: r.recipient, date: r.date, need_date: r.need_date, priority: r.priority, notes: r.notes, hold: true, lines: r.lines.map((l: Row) => ({ id: l.id, product_id: l.product_id, qty: l.qty, note: l.note, closed: l.closed })) }} />)}
        {open && store && short.length > 0 && <Action label={['طلب شراء النقص', 'Request the shortage']} path={`/reservations/${r.id}/requisition`} confirm={['يُنشأ طلب شراء بما لا يغطيه المخزون.', 'Creates a purchase requisition for what the stock cannot cover.']} onDone={(x) => go(`/requisitions/${x.id}`)} />}
        {open && may && <Action bad label={['إغلاق الحجز', 'Close reservation']} path={`/reservations/${r.id}/cancel`} confirm={['يُلغى ما لم يُصرف ويعود المخزون المحجوز متاحاً.', 'What is not issued is cancelled, and stock held for it is free again.']} />}
      </>}>{t(['حجز', 'Reservation'])} {r.number}</Title>
      <section className="card p-4"><dl className="facts">{facts.filter(([, v]) => v).map(([k, v]) => <div key={k[1]}><dt>{t(k)}</dt><dd>{v}</dd></div>)}</dl></section>
      <Card title={['الأصناف', 'Items']}><Table rows={r.lines} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'], render: (l) => <>{nameOf(l, 'product')}{l.note && <div className="text-mute text-xs">{l.note}</div>}</> }, { key: 'bin', label: ['الرف', 'Bin'] }, { key: 'qty', label: ['المطلوب', 'Required'], type: 'qty' }, { key: 'issued_qty', label: ['المصروف', 'Issued'], type: 'qty' }, { key: 'open', label: ['المتبقي', 'Open'], type: 'qty' }, { key: 'allocated', label: ['المحجوز', 'Held'], type: 'qty' }, { key: 'on_hand', label: ['الرصيد', 'On hand'], type: 'qty' }, { key: 'uom', label: ['الوحدة', 'Unit'] },
        { key: 's', label: ['الحالة', 'Status'], render: (l) => <Badge s={l.closed ? 'closed' : Number(l.open) <= 0 ? 'done' : Number(l.allocated) >= Number(l.open) ? 'held' : Number(l.free) >= Number(l.open) ? 'open' : 'short'} /> }]} /></Card>
      {r.docs.length > 0 && <Card title={['مستندات الصرف والإرجاع', 'Issues and returns']}><Table rows={r.docs} cols={[{ key: 'number', label: ['المستند', 'Document'], render: (x) => <Link className="text-brand underline" to={`/material-docs/inventory/${x.id}`}>{x.number}</Link> }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'kind', label: ['النوع', 'Type'], type: 'enum' }, { key: 'value', label: ['القيمة', 'Value'], render: (x) => <span className="num">{money(Math.abs(Number(x.value)))}</span> }, { key: 'creator', label: ['سجّله', 'Posted by'] }]} /></Card>}
    </>
  )
}

/** The reservations of one order or project, and a new one already filled in for it. */
export function Reserved({ by, init, add = true }: { by: Row; init: Row; add?: boolean }) {
  const can = useCan(), go = useNavigate(), { data } = useApi(['inventory:read', ...MAY_RESERVE].some((p) => can(p)) ? `/reservations${query({ ...by, limit: 50 })}` : null), may = add && MAY_RESERVE.some((p) => can(p)), rows: Row[] = data?.rows ?? []
  if (!may && !rows.length) return null
  return <Card title={['المواد المحجوزة', 'Reserved material']} side={may && <button type="button" className="btn" onClick={() => go('/reservations?t=MB21', { state: { init } })}>{t(['حجز مواد', 'Reserve material'])}</button>}>{rows.length ? <Table rows={rows} onRow={(r) => go(`/reservations/${r.id}`)} cols={[{ key: 'number', label: ['الحجز', 'Reservation'] }, { key: 'need_date', label: ['مطلوب في', 'Needed on'] }, { key: 'recipient', label: ['المستلم', 'Recipient'] }, { key: 'items', label: ['الأصناف', 'Items'], type: 'int' }, { key: 'open', label: ['المتبقي', 'Open'], type: 'qty' }, { key: 'held', label: ['المحجوز', 'Held'], type: 'qty' }, { key: 'state', label: ['الحالة', 'Status'], type: 'status' }]} /> : <p className="p-4 text-mute">{t(['لا توجد مواد محجوزة.', 'No material is reserved.'])}</p>}</Card>
}

/** Everything reserved and not yet issued, line by line, in walking order. */
export function Picking() {
  const [f, setF] = useState<Row>({ state: '', q: '' }), { data, error } = useApi(`/reservations/lines${query({ ...f, limit: 500 })}`, { placeholderData: (p: any) => p }), can = useCan(), rows: Row[] = data?.rows ?? []
  const cols: Col[] = [{ key: 'need_date', label: ['مطلوب في', 'Needed on'], render: (r) => <span className={`num ${r.need_date < today() ? 'text-bad font-medium' : ''}`}>{r.need_date}</span> }, { key: 'number', label: ['الحجز', 'Reservation'], render: (r) => <Link className="text-brand underline" to={`/reservations/${r.reservation_id}`}>{r.number}</Link> }, { key: 'target', label: ['لصالح', 'For'] }, { key: 'warehouse', label: ['المستودع', 'Warehouse'] }, { key: 'bin', label: ['الرف', 'Bin'] }, { key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'open', label: ['المتبقي', 'Open'], type: 'qty' }, { key: 'allocated', label: ['المحجوز', 'Held'], type: 'qty' }, { key: 'on_hand', label: ['الرصيد', 'On hand'], type: 'qty' }, { key: 'uom', label: ['الوحدة', 'Unit'] }, { key: 'state', label: ['الحالة', 'Status'], type: 'status' }]
  const count = (s: string) => rows.filter((r) => r.state === s).length
  return (
    <>
      <Title sub={t(['كل ما حُجز ولم يُصرف بعد، بنداً بنداً، مرتباً بالموعد.', 'Everything reserved and not issued yet, line by line, by date.'])} actions={rows.length > 0 && <Output code="MB26" title={['قائمة صرف الحجوزات', 'Reservation pick list']} name="picking" build={() => ({ title: ['قائمة صرف الحجوزات', 'Reservation pick list'], plain: true, meta: [[['عدد البنود', 'Lines'], rows.length]], tables: [{ cols: [...cols, { key: 'picked', label: ['صُرف فعلياً', 'Picked'], text: () => '' }], rows: [...rows].sort((a, b) => String(a.warehouse).localeCompare(b.warehouse) || String(a.bin ?? '~').localeCompare(b.bin ?? '~')) }], signs: [['الملتقط', 'Picker'], ['أمين المستودع', 'Storekeeper']] })} />}>{t(['التقاط وصرف الحجوزات', 'Pick reservations'])}</Title>
      <section className="card"><div className="flex flex-wrap items-center gap-2 p-3 border-b border-line"><input className="field max-w-xs" type="search" aria-label={t(['بحث', 'Search'])} placeholder={t(['بحث', 'Search'])} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        {([['', ['الكل', 'All']], ['held', ['محجوز وجاهز', 'Held and ready']], ['open', ['متاح غير محجوز', 'Free, not held']], ['short', ['ناقص', 'Short']]] as const).map(([k, l]) => <button key={k} className="pill" aria-pressed={f.state === k} onClick={() => setF({ ...f, state: k })}>{t(l as any)}{!f.state && k && <span className="tab-count num">{qty(count(k))}</span>}</button>)}</div>
        <Alert error={error} />{data ? <Table rows={rows} cols={cols} actions={can('inventory:write') ? (r) => r.state !== 'short' && <Link className="btn" to={`/migo?action=${r.purpose === 'transfer' ? 'transfer' : 'issue'}&ref=reservation&id=${r.reservation_id}`}>{t(['صرف', 'Issue'])}</Link> : undefined} /> : !error && <Loading />}</section>
    </>
  )
}
