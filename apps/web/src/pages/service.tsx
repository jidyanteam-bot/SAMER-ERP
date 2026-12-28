import { useState } from 'react'
import { Link } from 'react-router'
import { ENUM, money, qty, t, useCan, useSend, type Row } from '../lib.tsx'
import { claim, ticket, workOrder } from '../resources.tsx'
import { Action, Alert, Badge, Stat, Table, Title, type Field } from '../ui.tsx'
import { PrintDoc } from '../forms.tsx'
import { stamp } from './parts.tsx'
import { Attachments } from './platform.tsx'
import { Reserved } from './reservations.tsx'
import { Card, Wait, useDoc } from './supply.tsx'

const date: Field = { key: 'date', label: ['التاريخ', 'Date'], type: 'date', required: true }
const Entries = ({ list }: { list: Row[] }) => { const can = useCan(); return list.length > 0 ? <p className="text-mute mt-3">{t(['القيود', 'Ledger entries'])}: {list.map((e, i) => <span key={e.id}>{i > 0 && '، '}{can('finance:read') ? <Link className="text-brand underline num" to={`/journal/${e.id}`}>{e.number}</Link> : <span className="num">{e.number}</span>}</span>)}</p> : null }

export function WorkOrder() {
  const { data: w, error } = useDoc('/work-orders'), can = useCan()
  if (!w) return <Wait error={error} />
  const open = w.status === 'open' && can('assets:write')
  return (
    <>
      <Title sub={<>{w.equipment_code} · {w.equipment} · {t(ENUM[w.kind]!)} · <Badge s={w.status} /></>} actions={<><PrintDoc kind="work_order" row={w} />{open && <>
        <Action label={['تعديل', 'Edit']} path={`/work-orders/${w.id}`} method="PUT" fields={workOrder} initial={w} />
        <Action main wide label={['إنجاز', 'Complete']} path={`/work-orders/${w.id}/complete`} fields={[date, { key: 'hours', label: ['ساعات العمل', 'Hours worked'], type: 'number', def: 0 }, { key: 'downtime', label: ['ساعات توقف المعدة', 'Hours out of service'], type: 'number', def: 0 }, { key: 'warehouse_id', label: ['مستودع قطع الغيار', 'Spare parts from'], type: 'select', options: (l) => l.warehouses ?? [] }, { key: 'notes', label: ['ما تم عمله', 'What was done'], type: 'textarea' },
          ...(can('inventory:write') ? [{ key: 'parts', label: ['قطع الغيار المستخدمة', 'Spare parts used'], type: 'lines', fields: [{ key: 'product_id', label: ['القطعة', 'Part'], type: 'select', required: true, options: (l) => (l.products ?? []).filter((p) => p.type !== 'service') }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'number', required: true }, { key: 'lot', label: ['التشغيلة (إن وجدت)', 'Batch, if any'] }] } satisfies Field] : [])]} />
        <Action bad label={['إلغاء الأمر', 'Cancel order']} path={`/work-orders/${w.id}/cancel`} confirm={['يُلغى أمر الصيانة. لم تُصرف له أي قطعة.', 'The order is cancelled. No part was issued for it.']} />
      </>}</>}>{t(['أمر صيانة', 'Maintenance order'])} {w.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['التاريخ', 'Date']} value={w.date} tone={w.late ? 'text-bad' : ''} /><Stat label={['ساعات العمل', 'Hours worked']} value={qty(w.hours)} /><Stat label={['ساعات التوقف', 'Downtime hours']} value={qty(w.downtime)} /><Stat label={['قطع الغيار', 'Spare parts']} value={money(w.parts_cost)} /></div>
      <Card title={['العمل', 'Work']}><div className="p-4 space-y-3 whitespace-pre-line"><p>{w.description}</p>{w.employee && <p className="text-mute">{t(['الفني', 'Technician'])}: {w.employee}</p>}{w.notes && <p>{w.notes}</p>}</div></Card>
      {w.parts.length > 0 && <Card title={['قطع الغيار', 'Spare parts']}><Table rows={w.parts} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['القطعة', 'Part'] }, { key: 'warehouse', label: ['المستودع', 'Warehouse'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }, { key: 'cost', label: ['التكلفة', 'Cost'], type: 'money' }]} /></Card>}
      <Reserved by={{ work_order_id: w.id }} init={{ purpose: 'maintenance', work_order_id: w.id, need_date: w.date }} add={w.status === 'open'} />
      <Entries list={w.entries} />
      <Attachments type="work_order" id={w.id} />
    </>
  )
}

export function Ticket() {
  const { data: x, error } = useDoc('/tickets'), can = useCan(), [note, setNote] = useState(''), send = useSend(() => setNote(''))
  if (!x) return <Wait error={error} />
  const live = x.status !== 'closed' && can('crm:write'), to = (status: string) => ({ path: `/tickets/${x.id}/status`, body: { status } })
  return (
    <>
      <Title sub={<>{x.partner ?? t(['بلا عميل', 'No customer'])} · <Badge s={x.priority} /> · <Badge s={x.status} /></>} actions={live && <>
        <Action label={['تعديل', 'Edit']} path={`/tickets/${x.id}`} method="PUT" fields={ticket} initial={x} />
        {['new', 'doing'].includes(x.status) && <Action label={['بانتظار العميل', 'Waiting for customer']} {...to('waiting')} />}
        {['waiting', 'solved'].includes(x.status) && <Action label={['متابعة العمل', 'Work on it again']} {...to('doing')} />}
        {x.status !== 'solved' && <Action main label={['حُلّت', 'Solve']} path={`/tickets/${x.id}/status`} body={{ status: 'solved' }} fields={[{ key: 'rating', label: ['تقييم العميل من 5', 'Customer rating out of 5'], type: 'number', min: 1 }]} transform={(b) => ({ ...b, status: 'solved' })} />}
        {x.status === 'solved' && <Action main label={['إغلاق', 'Close ticket']} {...to('closed')} />}
      </>}>{x.number}: {x.subject}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['فُتحت', 'Opened']} value={stamp(x.created_at)} /><Stat label={['موعد الحل', 'Due']} value={stamp(x.due_at)} tone={x.late ? 'text-bad' : ''} /><Stat label={['المسؤول', 'Assignee']} value={x.assignee ?? '—'} /><Stat label={['التقييم', 'Rating']} value={x.rating ? `${x.rating} / 5` : '—'} /></div>
      {(x.description || x.contact) && <Card title={['المشكلة', 'Problem']}><div className="p-4 whitespace-pre-line">{x.description}{x.contact && <p className="text-mute mt-2">{t(['المتصل', 'Caller'])}: {x.contact}</p>}</div></Card>}
      <Card title={['المتابعة', 'Follow-up']}>
        <ul>{x.notes.map((n: Row) => <li key={n.id} className="px-4 py-3 border-b border-line"><div className="text-mute text-xs">{n.author} · {stamp(n.at)}</div><div className="whitespace-pre-line">{n.body}</div></li>)}</ul>
        {live && <form className="p-4 space-y-2" onSubmit={(e) => { e.preventDefault(); send.mutate({ path: `/tickets/${x.id}/note`, body: { body: note } }) }}><Alert error={send.error} /><textarea className="field" required aria-label={t(['ملاحظة', 'Note'])} placeholder={t(['ما الذي تم مع العميل؟', 'What was done with the customer?'])} value={note} onChange={(e) => setNote(e.target.value)} /><button className="btn" disabled={send.isPending || !note.trim()}>{t(['إضافة ملاحظة', 'Add note'])}</button></form>}
        {!live && !x.notes.length && <p className="text-mute p-4">{t(['لا ملاحظات', 'No notes'])}</p>}
      </Card>
      <Attachments type="ticket" id={x.id} />
    </>
  )
}

export function Claim() {
  const { data: x, error } = useDoc('/claims'), can = useCan()
  if (!x) return <Wait error={error} />
  const pending = x.status === 'pending'
  return (
    <>
      <Title sub={<>{x.employee} · <span className="num">{x.date}</span> · <Badge s={x.status} /></>} actions={<>
        <PrintDoc kind="claim" row={x} />
        {pending && <Action wide label={['تعديل', 'Edit']} path={`/claims/${x.id}`} method="PUT" fields={claim} initial={x} />}
        {pending && can('hr:approve') && <><Action main label={['اعتماد', 'Approve']} path={`/claims/${x.id}/decide`} fields={[date]} transform={(b) => ({ ...b, approve: true })} /><Action bad label={['رفض', 'Reject']} path={`/claims/${x.id}/decide`} fields={[{ key: 'reason', label: ['السبب', 'Reason'], required: true, full: true }]} transform={(b) => ({ ...b, approve: false })} /></>}
        {x.status === 'approved' && can('finance:write') && <Action main label={['صرف للموظف', 'Pay employee']} path={`/claims/${x.id}/pay`} fields={[date, { key: 'bank_account_id', label: ['من حساب', 'From account'], type: 'select', required: true, options: (l) => (l.accounts ?? []).filter((a) => a.is_bank) }]} />}
      </>}>{t(['مطالبة مصروفات', 'Expense claim'])} {x.number}</Title>
      <Card title={[x.purpose, x.purpose]}><Table rows={x.lines} foot={{ amount: x.total }} cols={[{ key: 'date', label: ['التاريخ', 'Date'] }, { key: 'description', label: ['البيان', 'Description'] }, { key: 'account', label: ['نوع المصروف', 'Expense account'] }, { key: 'cost_center', label: ['مركز التكلفة', 'Cost center'], render: (r) => r.cost_center ?? r.project ?? '—' }, { key: 'tax', label: ['منه ضريبة', 'Of which tax'], type: 'money' }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }]} /></Card>
      {x.reason && <p className="mt-3 text-bad">{t(['سبب الرفض', 'Reason for rejecting'])}: {x.reason}</p>}
      <Entries list={x.entries} />
      <Attachments type="claim" id={x.id} own={x.own} />
    </>
  )
}
