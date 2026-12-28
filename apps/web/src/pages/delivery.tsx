import { PackageCheck, Save, Truck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { ENUM, qty, t, unsaved, useCan, useSend, type Row, nameOf } from '../lib.tsx'
import { Codes, sendCodes, type Code } from '../codes.tsx'
import { PrintDoc } from '../forms.tsx'
import { Action, Alert, Badge, Stat, Table, Title, type Field } from '../ui.tsx'
import { TX } from '../tx.ts'
import { Attachments } from './platform.tsx'
import { Card, NumBox, Wait, useDoc } from './supply.tsx'

const when: Field = { key: 'date', label: ['تاريخ صرف البضاعة', 'Goods issue date'], type: 'date', required: true }

/** Outbound delivery: open it can be changed freely, posted only its address and notes. The same screen displays it (VL03N). */
export function Delivery() {
  const { data: d, error } = useDoc('/deliveries')
  return d ? <Sheet key={`${d.id}${d.status}`} d={d} /> : <Wait error={error} />
}
function Sheet({ d }: { d: Row }) {
  const can = useCan(), code = new URLSearchParams(useLocation().search).get('t') ?? '', me = useRef({})
  const write = can('inventory:write') && TX[code]?.mode !== 'show', open = d.status === 'open' && write, head = d.status !== 'cancelled' && write
  const [h, setH] = useState<Row>({ date: d.date, ship_to: d.ship_to, contact: d.contact, phone: d.phone, notes: d.notes })
  const [q, setQ] = useState<Record<number, string>>(() => Object.fromEntries(d.lines.map((l: Row) => [l.id, String(Number(l.qty))])))
  const [c, setC] = useState<Record<number, Code[]>>(() => Object.fromEntries(d.lines.filter((l: Row) => l.picks).map((l: Row) => [l.id, l.picks])))
  const [dirty, setDirty] = useState(false), send = useSend(() => setDirty(false))
  useEffect(() => () => { if (unsaved.form === me.current) unsaved.form = null }, [])
  const touch = () => { unsaved.form = me.current; setDirty(true) }
  const lines: Row[] = d.lines.filter((l: Row) => Number(l.qty) > 0 || (open && Number(l.open) > 0))
  const body = () => ({ ...h, ...(open && { lines: lines.filter((l) => !l.wave_id).map((l) => ({ order_line_id: l.id, qty: String(Number(q[l.id] || 0)), picks: l.track_lots ? sendCodes(c[l.id]) ?? null : null })) }) })
  const text = (key: string, ar: string, en: string, more: { full?: boolean; type?: string; hint?: string; off?: boolean } = {}) => (
    <label className={`sap-field ${more.full ? 'sm:col-span-2' : ''}`}><span>{t([ar, en])}</span><input className="field" type={more.type ?? 'text'} dir={key === 'phone' ? 'ltr' : undefined} disabled={!head || more.off} placeholder={more.hint} value={h[key] ?? ''} onChange={(e) => { setH({ ...h, [key]: e.target.value }); touch() }} /></label>)
  const left = lines.reduce((s, l) => s + Number(q[l.id] || 0) * Number(l.weight ?? 0), 0)
  return (
    <>
      <Title sub={<>{d.partner} · {nameOf(d, 'warehouse')} · <Link className="text-brand underline" to={`/sales/orders/${d.order_id}`}>{d.order_number}</Link> · <Badge s={d.status} /></>} actions={<>
        <PrintDoc kind="delivery" row={d} />
        {head && <button type="submit" form="delivery" className="btn" disabled={send.isPending || !dirty}><Save size={15} />{t(['حفظ', 'Save'])}</button>}
        {open && <Action main label={['ترحيل صرف البضاعة', 'Post goods issue']} path={`/deliveries/${d.id}/post`} fields={[when]} initial={{ date: h.date }} transform={(b) => ({ ...body(), ...b })} />}
        {open && <Action bad label={['إلغاء التسليم', 'Cancel delivery']} path={`/deliveries/${d.id}/cancel`} confirm={['يُلغى التسليم وتعود كمياته متبقية في أمر البيع. لم تخرج أي بضاعة.', 'The delivery is cancelled and its quantities return to the order. No goods have left.']} />}
        {d.status === 'posted' && <Link className="btn btn-main" to={`/shipments/${d.shipment_id}`}><Truck size={15} />{t(['سند التسليم والشحن', 'Delivery note and shipping'])}</Link>}
        {d.status === 'posted' && write && <Action bad label={['عكس صرف البضاعة', 'Reverse goods issue']} path={`/deliveries/${d.id}/reverse`} fields={[{ ...when, label: ['تاريخ العكس', 'Reversal date'] }]} />}
      </>}>{t(['تسليم', 'Delivery'])} {d.number}</Title>
      <Alert error={send.error} />
      <form id="delivery" data-save={head || undefined} onSubmit={(e) => { e.preventDefault(); if (dirty) send.mutate({ path: `/deliveries/${d.id}`, method: 'PUT', body: body() }) }}>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['الأصناف', 'Items']} value={String(lines.filter((l) => Number(q[l.id]) > 0).length)} /><Stat label={['الكمية', 'Quantity']} value={qty(lines.reduce((s, l) => s + Number(q[l.id] || 0), 0))} /><Stat label={['الوزن (كجم)', 'Weight (kg)']} value={qty(+left.toFixed(3))} /><Stat label={['أنشأه', 'Created by']} value={d.creator ?? '—'} /></div>
        <Card title={['بيانات التسليم', 'Header']}><div className="p-4 grid sm:grid-cols-2 gap-x-6 gap-y-2">
          {text('date', 'تاريخ التسليم', 'Delivery date', { type: 'date', off: !open })}{text('contact', 'المستلم', 'Contact')}{text('phone', 'هاتف المستلم', 'Phone', { hint: d.to_phone ?? '' })}{text('ship_to', 'عنوان التسليم', 'Ship to', { hint: d.address ?? '' })}{text('notes', 'ملاحظات', 'Notes', { full: true })}</div></Card>
        <Card title={['البنود', 'Lines']}><div className="overflow-x-auto"><table className="grid-table">
          <thead><tr><th>{t(['الصنف', 'Item'])}</th><th className="end">{t(['المطلوب', 'Ordered'])}</th><th className="end">{t(['المتاح للتسليم', 'Open'])}</th><th className="end">{t(['الرصيد', 'On hand'])}</th><th>{t(['كمية التسليم', 'Delivery quantity'])}</th><th>{t(['التشغيلة / التسلسلي', 'Batch / serial'])}</th></tr></thead>
          <tbody>{lines.map((l) => { const short = open && l.type !== 'service' && Number(q[l.id] || 0) > Number(l.on_hand); return <tr key={l.id}><td><b className="font-medium">{nameOf(l, 'product')}</b><div className="text-mute">{l.sku}</div></td><td className="end"><span className="num">{qty(l.ordered)}</span></td><td className="end"><span className="num">{qty(l.open)}</span></td><td className={`end ${short ? 'text-bad' : ''}`}><span className="num">{l.type === 'service' ? '—' : qty(l.on_hand)}</span></td>
            <td>{open && !l.wave_id ? <NumBox label={`${t(['الكمية', 'Quantity'])} ${nameOf(l, 'product')}`} value={q[l.id]} max={Number(l.open)} onChange={(v) => { setQ({ ...q, [l.id]: v }); touch() }} /> : <span className="num">{qty(l.qty)}</span>} {nameOf(l, 'uom')}{l.wave_id && <div className="text-warn">{t(['ضمن موجة صرف', 'In a picking wave'])}</div>}</td>
            <td>{!l.track_lots ? '—' : open ? <Codes serial={l.track_serials} name={nameOf(l, 'product')} product={l.product_id} from={d.warehouse_id} need={Number(q[l.id] || 0)} value={c[l.id]} onChange={(v) => { setC({ ...c, [l.id]: v }); touch() }} /> : (l.picks ?? []).map((p: Row) => p.code).join(t(['، ', ', '])) || t(['تلقائي: الأقرب انتهاءً', 'Automatic: first to expire'])}</td></tr> })}</tbody></table></div></Card>
      </form>
      {d.issues.length > 0 && <Card title={['حركات صرف البضاعة', 'Goods issues']}><Table rows={d.issues} cols={[{ key: 'number', label: ['المستند', 'Document'], render: (r) => <Link className="text-brand underline" to={`/shipments/${r.id}`}>{r.number}</Link> }, { key: 'kind', label: ['النوع', 'Type'], render: (r) => t(ENUM[r.kind]!) }, { key: 'date', label: ['التاريخ', 'Date'] }]} /></Card>}
      <Attachments type="delivery" id={d.id} />
      {open && <p className="text-mute mt-3 flex items-center gap-1.5"><PackageCheck size={15} />{t(['لا يتحرك المخزون ولا القيود حتى ترحيل صرف البضاعة.', 'Stock and ledger do not move until goods issue is posted.'])}</p>}
    </>
  )
}
