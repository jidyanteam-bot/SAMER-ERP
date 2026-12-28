import { ArrowDownToLine, Printer } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, printPage, qty, saveFile, t, today, useApi, useCan, useLookups, useSend, type Row, nameOf } from '../lib.tsx'
import { PrintDoc } from '../forms.tsx'
import { Action, Alert, Badge, List, Loading, Modal, Stat, Table, Title, type Field, On } from '../ui.tsx'
import { ScanBox } from '../codes.tsx'
import { Attachments } from './platform.tsx'
import { Card, NumBox, SitePicker, Wait, n, useDoc, useSite } from './supply.tsx'

/** Saves a file the server produced as { name, content }. */
export const FileButton = ({ path, label }: { path: string; label: string }) => {
  const [err, setErr] = useState<unknown>()
  return <><button className="btn" onClick={async () => { try { const f = await api(path); await saveFile(f.name, f.content, f.name.endsWith('.xml') ? 'application/xml' : 'text/plain') } catch (e) { setErr(e) } }}><ArrowDownToLine size={16} />{label}</button>{!!err && <Modal title={label} onClose={() => setErr(undefined)}><Alert error={err} /></Modal>}</>
}

// ───────────── Shelves ─────────────
export function Putaway() {
  const [site, setSite] = useSite(), can = useCan(), w = can('inventory:write'), { data, error } = useApi<Row[]>(site ? `/putaway?warehouse_id=${site}` : null), { data: bins } = useApi(site ? `/bins?warehouse_id=${site}&limit=500` : null)
  const [v, setV] = useState<Record<string, Row>>({}), [found, setFound] = useState<string>(), send = useSend(() => setV({})), key = (r: Row) => `${r.product_id}-${r.lot_id ?? 0}`
  const val = (r: Row) => ({ qty: qtyOf(r.qty), bin: r.suggested_id ?? r.same_id ?? '', ...v[key(r)] }), rows = (data ?? []).toSorted((a, b) => Number(`${b.sku}` === found) - Number(`${a.sku}` === found))
  const ready = rows.filter((r) => v[key(r)]?.on && Number(val(r).qty) > 0 && val(r).bin)
  const active = (bins?.rows ?? []).filter((b: Row) => b.active) as Row[]
  return (
    <>
      <Title sub={t(['بضاعة موجودة في الموقع لكنها ليست على رف بعد. اقتراح الرف: المعتاد للصنف، ثم رف فيه الصنف نفسه.', 'Goods at the site that are not on a shelf yet. The suggestion is the usual bin, then one already holding the item.'])} actions={w && <button className="btn btn-main" disabled={!ready.length || send.isPending} onClick={() => send.mutate({ path: '/putaway', body: { warehouse_id: site, lines: ready.map((r) => ({ product_id: r.product_id, lot_id: r.lot_id, to_bin_id: Number(val(r).bin), qty: String(val(r).qty) })) } })}>{t(['تأكيد الترفيف', 'Confirm put-away'])} ({ready.length})</button>}>{t(['الترفيف', 'Put-away'])}</Title>
      <div className="max-w-xs mb-3"><SitePicker value={site} onChange={(x) => { setSite(x); setV({}) }} /></div>
      {w && <ScanBox note={['امسح الصنف للوصول إليه', 'Scan an item to find it']} onScan={(r) => { const hit = data?.find((x) => x.product_id === r.id && (!r.lot || x.lot === r.lot)); if (!hit) return t([`${r.name}: لا شيء ينتظر الترفيف`, `${r.name}: nothing waiting`]); setFound(r.sku); setV((s) => ({ ...s, [key(hit)]: { ...s[key(hit)], on: true } })) }} />}
      <Alert error={error ?? send.error} />
      {bins && !active.length && <p className="card p-4 mb-3">{t(['لا توجد رفوف في هذا الموقع.', 'This site has no bins yet.'])} <Link className="text-brand underline" to="/bins">{t(['أنشئها أولاً', 'Create them first'])}</Link></p>}
      <section className="card">{data ? <Table rows={rows} cols={[...(w ? [{ key: 'on', label: ['اختيار', 'Choose'] as [string, string], render: (r: Row) => <input type="checkbox" className="size-4 accent-brand" aria-label={`${nameOf(r, 'product')} ${r.lot ?? ''}`} checked={!!v[key(r)]?.on} onChange={(e) => setV({ ...v, [key(r)]: { ...v[key(r)], on: e.target.checked } })} /> }] : []), { key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'lot', label: ['التشغيلة', 'Batch'] }, { key: 'expiry_date', label: ['الصلاحية', 'Expiry'] }, { key: 'qty', label: ['بلا رف', 'Not put away'], type: 'qty' },
        ...(w ? [{ key: 'q', label: ['تُرفَّف', 'Put away'] as [string, string], render: (r: Row) => <NumBox label={`${t(['الكمية', 'Quantity'])} ${nameOf(r, 'product')}`} max={Number(r.qty)} value={val(r).qty} onChange={(x) => setV({ ...v, [key(r)]: { ...v[key(r)], qty: x, on: true } })} /> }, { key: 'b', label: ['على رف', 'To bin'] as [string, string], render: (r: Row) => <select className="field min-w-28" aria-label={`${t(['الرف', 'Bin'])} ${nameOf(r, 'product')}`} value={val(r).bin} onChange={(e) => setV({ ...v, [key(r)]: { ...v[key(r)], bin: e.target.value, on: true } })}><option value="">—</option>{active.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}</select> }] : [])]} /> : !error && <Loading />}</section>
    </>
  )
}
const qtyOf = (v: any) => String(Number(v))

export function BinStock() {
  const can = useCan(), [move, setMove] = useState<Row | null>(null)
  return (
    <>
      <Title sub={t(['ماذا يوجد على كل رف. اضغط السطر لنقله.', 'What lies on each shelf. Choose a line to move it.'])}>{t(['محتويات الرفوف', 'Bin contents'])}</Title>
      <List url="/bins/stock" name="bin-stock" onRow={can('inventory:write') ? setMove : undefined} cols={[{ key: 'warehouse', label: ['الموقع', 'Site'] }, { key: 'bin', label: ['الرف', 'Bin'] }, { key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'lot', label: ['التشغيلة', 'Batch'] }, { key: 'expiry_date', label: ['الصلاحية', 'Expiry'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }]} />
      {move && <MoveBin r={move} done={() => setMove(null)} />}
    </>
  )
}
function MoveBin({ r, done }: { r: Row; done: () => void }) {
  const { data } = useApi(`/bins?warehouse_id=${r.warehouse_id}&limit=500`), [to, setTo] = useState(''), [q, setQ] = useState(qtyOf(r.qty)), send = useSend(done)
  return (
    <Modal title={`${nameOf(r, 'product')} — ${r.bin}`} onClose={done}>
      <div className="grid sm:grid-cols-2 gap-3"><label><span className="text-mute">{t(['إلى رف', 'To bin'])}</span><select className="field mt-1" value={to} onChange={(e) => setTo(e.target.value)}><option value="">{t(['إنزال من الرف', 'Take off the shelf'])}</option>{data?.rows.filter((b: Row) => b.active && b.id !== r.bin_id).map((b: Row) => <option key={b.id} value={b.id}>{b.code}</option>)}</select></label>
        <label><span className="text-mute">{t(['الكمية', 'Quantity'])}</span><input className="field num text-end mt-1" type="number" step="any" min={0} max={Number(r.qty)} value={q} onChange={(e) => setQ(e.target.value)} /></label></div>
      <div className="my-3"><Alert error={send.error} /></div><button className="btn btn-main" disabled={send.isPending || !(Number(q) > 0)} onClick={() => send.mutate({ path: '/putaway', body: { warehouse_id: r.warehouse_id, lines: [{ product_id: r.product_id, lot_id: r.lot_id, from_bin_id: r.bin_id, to_bin_id: Number(to) || null, qty: q }] } })}>{t(['نقل', 'Move'])}</button>
    </Modal>
  )
}

// ───────────── Carriers ─────────────
const parcelFields: Field[] = [{ key: 'carrier_id', label: ['الناقل', 'Carrier'], type: 'select', required: true, options: (l) => l.carriers ?? [] }, { key: 'tracking_no', label: ['رقم التتبع', 'Tracking number'] }, { key: 'boxes', label: ['عدد الطرود', 'Boxes'], type: 'number', def: 1, required: true, min: 1 }, { key: 'weight', label: ['الوزن (كجم)', 'Weight (kg)'], type: 'number' }, { key: 'cost', label: ['أجرة الشحن', 'Freight cost'], type: 'number' }]
export function Shipment() {
  const { data: s, error } = useDoc('/shipments'), can = useCan(), company = useLookups()?.settings?.find((x) => x.key === 'company')?.value, [label, setLabel] = useState<Row | null>(null)
  if (!s) return <Wait error={error} />
  const w = can('inventory:write'), weight = s.lines.reduce((a: number, l: Row) => a + Number(l.weight ?? 0), 0)
  if (label) return (
    <>
      <div className="no-print flex gap-2 mb-4"><button className="btn btn-main" onClick={printPage}><Printer size={16} />{t(['طباعة', 'Print'])}</button><button className="btn" onClick={() => setLabel(null)}>{t(['رجوع', 'Back'])}</button></div>
      {Array.from({ length: label.boxes }, (_, i) => <article key={i} className="card label p-4 max-w-md mb-4 break-after-page"><div className="flex justify-between border-b border-line pb-2"><b>{label.carrier}</b><span className="num font-semibold">{i + 1} / {label.boxes}</span></div><div className="py-2 border-b border-line"><div className="text-mute">{t(['من', 'From'])}</div>{company?.name} — {company?.phone}</div><div className="py-3 text-lg"><div className="text-mute text-sm">{t(['إلى', 'To'])}</div><b>{s.partner}</b>{s.contact && <div>{s.contact}</div>}<div>{s.address}</div><div className="num">{s.phone}</div></div><div className="flex justify-between border-t border-line pt-2"><span>{s.number}</span><span>{s.order_number}</span></div>{label.tracking_no && <div className="text-center text-xl font-semibold num mt-2">{label.tracking_no}</div>}</article>)}
    </>
  )
  return (
    <>
      <Title sub={<><span className="num">{s.date}</span> · {s.partner} · {nameOf(s, 'warehouse')} · <Link className="text-brand underline" to={`/${s.side === 'sale' ? 'sales' : 'purchases'}/orders/${s.order_id}`}>{s.order_number}</Link></>} actions={<>
        {s.reversed_by && <span className="text-bad">{t(['عُكس بالمستند', 'Reversed by'])} {s.reversed_by}</span>}
        {s.delivery_id && <Link className="btn" to={`/deliveries/${s.delivery_id}?t=VL02N`}>{t(['تعديل التسليم', 'Change delivery'])}</Link>}
        {s.kind === 'receipt' && w && <Action label={['تعديل', 'Edit']} path={`/shipments/${s.id}`} method="PUT" fields={[{ key: 'delivery_note', label: ['رقم سند التسليم من المورد', "Supplier's delivery note"], full: true }]} initial={s} />}
        {s.kind === 'delivery' && <FileButton path={`/edi/desadv/${s.id}`} label="EDI DESADV" />}
        <PrintDoc kind="shipment" row={s} />
        {w && <Action main label={['تسليم لناقل', 'Hand to carrier']} path={`/shipments/${s.id}/parcels`} fields={parcelFields} initial={{ weight: weight || null, boxes: 1 }} />}</>}>{s.number}</Title>
      <Card title={['المحتويات', 'Contents']}><Table rows={s.lines} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }, { key: 'uom', label: ['الوحدة', 'Unit'] }, { key: 'lots', label: ['التشغيلات / التسلسلي', 'Batches / serials'] }, { key: 'weight', label: ['الوزن', 'Weight'], type: 'qty' }]} /></Card>
      <Parcels rows={s.parcels} onLabel={setLabel} />
    </>
  )
}
function Parcels({ rows, onLabel }: { rows: Row[]; onLabel?: (p: Row) => void }) {
  const w = useCan()('inventory:write'), when: Field = { key: 'date', label: ['التاريخ', 'Date'], type: 'date', required: true, def: today }
  return (
    <div className="no-print"><Card title={['الشحن مع الناقل', 'Carrier parcels']}><Table rows={rows} cols={[{ key: 'carrier', label: ['الناقل', 'Carrier'] }, { key: 'tracking_no', label: ['رقم التتبع', 'Tracking'], render: (p) => (p.tracking_no && p.tracking_url ? <a className="text-brand underline num" href={p.tracking_url.replace('{no}', encodeURIComponent(p.tracking_no))} target="_blank" rel="noreferrer">{p.tracking_no}</a> : <span className="num">{p.tracking_no ?? '—'}</span>) }, { key: 'boxes', label: ['الطرود', 'Boxes'], type: 'int' }, { key: 'weight', label: ['الوزن', 'Weight'], type: 'qty' }, { key: 'cost', label: ['الأجرة', 'Cost'], type: 'money' }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }, { key: 'shipped_on', label: ['شُحن', 'Shipped'] }, { key: 'delivered_on', label: ['وصل', 'Arrived'] }]}
      actions={(p) => <>{onLabel && <button className="btn" onClick={() => onLabel(p)}>{t(['ملصق', 'Label'])}</button>}{w && ['packed', 'shipped'].includes(p.status) && <Action label={['تعديل الطرد', 'Edit parcel']} path={`/parcels/${p.id}`} method="PUT" fields={parcelFields} initial={p} />}{w && p.status === 'packed' && <Action label={['شُحن', 'Shipped']} path={`/parcels/${p.id}/status`} fields={[when, { key: 'tracking_no', label: ['رقم التتبع', 'Tracking number'] }]} initial={{ tracking_no: p.tracking_no, date: today() }} transform={(b) => ({ ...b, status: 'shipped' })} />}{w && p.status === 'shipped' && <><Action label={['سُلّم', 'Delivered']} path={`/parcels/${p.id}/status`} fields={[when]} transform={(b) => ({ ...b, status: 'delivered' })} /><Action label={['أعيد', 'Returned']} path={`/parcels/${p.id}/status`} fields={[when]} transform={(b) => ({ ...b, status: 'returned' })} /></>}</>} /></Card></div>
  )
}

/** Turns a customer's ORDERS file into draft sales orders. */
export function EdiImport() {
  const [open, setOpen] = useState(false), [site, setSite] = useSite(), [text, setText] = useState(''), [customer, setCustomer] = useState(''), [done, setDone] = useState<Row | null>(null), file = useRef<HTMLInputElement>(null), send = useSend(setDone), customers = (useLookups()?.partners ?? []).filter((p) => p.is_customer)
  return (
    <>
      <button className="btn" onClick={() => { send.reset(); setDone(null); setText(''); setOpen(true) }}>{t(['استيراد EDI', 'Import EDI'])}</button><On press="Import EDI" run={() => setOpen(true)} />
      {open && <Modal title={t(['استيراد أوامر عميل (EDIFACT ORDERS)', 'Import customer orders (EDIFACT ORDERS)'])} onClose={() => setOpen(false)}>
        {done ? <div className="space-y-3"><p role="status">{t(['أُنشئت مسودات', 'Drafts created'])}: {done.created.map((o: Row) => <Link key={o.id} className="text-brand underline me-2" to={`/sales/orders/${o.id}`}>{o.number} ({o.partner})</Link>)}</p>{done.warnings.length > 0 && <div className="text-warn"><p>{t(['أسعار العميل تختلف عن أسعارنا؛ طُبقت أسعارنا:', 'The customer expected other prices; ours were used:'])}</p><ul dir="ltr">{done.warnings.map((x: string) => <li key={x}>{x}</li>)}</ul></div>}</div>
          : <div className="space-y-3">
            <SitePicker value={site} onChange={setSite} label={['يُصرف من', 'Ship from']} />
            <label className="block"><span className="text-mute">{t(['العميل (فارغ = يُعرف من رقم GLN في الملف)', 'Customer (empty = found by the GLN in the file)'])}</span><select className="field mt-1" value={customer} onChange={(e) => setCustomer(e.target.value)}><option value="">—</option>{customers.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
            <input ref={file} type="file" className="block" accept=".edi,.txt,.edifact" aria-label={t(['ملف EDI', 'EDI file'])} onChange={async (e) => setText((await e.target.files?.[0]?.text()) ?? '')} />
            <textarea className="field" dir="ltr" aria-label={t(['محتوى الملف', 'File content'])} placeholder="UNB+UNOC:3+…" value={text} onChange={(e) => setText(e.target.value)} />
            <Alert error={send.error} /><button className="btn btn-main" disabled={text.length < 10 || send.isPending} onClick={() => send.mutate({ path: '/edi/import', body: { content: text, warehouse_id: site, partner_id: Number(customer) || null } })}>{t(['استيراد', 'Import'])}</button></div>}
      </Modal>}
    </>
  )
}

// ───────────── Quality ─────────────
export function Inspection() {
  const { data: i, error } = useDoc('/quality/inspections'), can = useCan(), go = useNavigate(), [v, setV] = useState<Record<number, Row>>({}), [ok, setOk] = useState<string>(), [notes, setNotes] = useState(''), send = useSend(() => go('/quality/inspections'))
  if (!i) return <Wait error={error} />
  const open = i.status === 'open' && can('inventory:write'), put = (id: number, p: Row) => setV({ ...v, [id]: { ...v[id], ...p } })
  const bad = (r: Row) => { const x = v[r.id]; if (!x) return false; return r.kind === 'measure' ? [x.low, x.high].some((k) => k !== undefined && k !== '' && ((r.min !== null && Number(k) < Number(r.min)) || (r.max !== null && Number(k) > Number(r.max)))) : Number(x.failed || 0) > i.accept_number }
  const failed = i.results.some(bad), accepted = ok ?? (failed ? '0' : String(Number(i.qty))), numBox = (r: Row, k: string, l: [string, string]) => <label className="inline-flex items-center gap-1.5"><span className="text-mute">{t(l)}</span><input className="field num text-end w-24" type="number" step="any" aria-label={`${t(l)} ${r.name}`} value={v[r.id]?.[k] ?? ''} onChange={(e) => put(r.id, { [k]: e.target.value })} /></label>
  return (
    <>
      <Title sub={<>{i.sku} · {nameOf(i, 'product')} · {nameOf(i, 'warehouse')} · <Badge s={i.status} /></>} actions={<PrintDoc kind="inspection" row={i} />}>{i.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3"><Stat label={['الكمية المحجوزة للفحص', 'Held for inspection']} value={<><span className="num">{qty(i.qty)}</span> {nameOf(i, 'uom')}</>} /><Stat label={['حجم العينة', 'Sample size']} value={qty(i.sample_size)} /><Stat label={['أقصى معيب مقبول في العينة', 'Defects allowed in sample']} value={String(i.accept_number)} /><Stat label={['المستند', 'Document']} value={i.document ?? '—'} /><Stat label={['التشغيلة / المورد', 'Batch / supplier']} value={[i.lot, i.partner].filter(Boolean).join(' · ') || '—'} /></div>
      <Card title={['بنود الفحص', 'Checks']}><Table rows={i.results} cols={[{ key: 'name', label: ['البند', 'Check'] }, { key: 'limits', label: ['الحدود', 'Limits'], render: (r) => (r.kind === 'measure' ? <span className="num">{r.min === null ? '…' : qty(r.min)} – {r.max === null ? '…' : qty(r.max)} {r.unit}</span> : t(['مطابق أو معيب', 'Pass or fail'])) },
        { key: 'x', label: ['النتيجة', 'Result'], render: (r) => (open ? (r.kind === 'measure' ? <div className="flex flex-wrap gap-3">{numBox(r, 'low', ['أقل قراءة', 'Lowest'])}{numBox(r, 'high', ['أعلى قراءة', 'Highest'])}</div> : numBox(r, 'failed', ['عدد المعيب', 'Defects'])) : r.kind === 'measure' ? <span className="num">{qty(r.low)} – {qty(r.high)}</span> : n(r.failed)) },
        { key: 'ok', label: ['الحكم', 'Verdict'], render: (r) => (open ? (v[r.id] ? <span className={bad(r) ? 'text-bad' : 'text-good'}>{bad(r) ? t(['خارج الحدود', 'Out of limits']) : t(['ضمن الحدود', 'Within limits'])}</span> : '—') : r.ok === null ? '—' : <span className={r.ok ? 'text-good' : 'text-bad'}>{r.ok ? t(['ناجح', 'Passed']) : t(['راسب', 'Failed'])}</span>) }]} /></Card>
      {open ? <section className="card mt-4 p-4 space-y-3 max-w-2xl">
        <div className="flex flex-wrap gap-4 items-end"><label className="block"><span className="text-mute">{t(['الكمية المقبولة', 'Accepted quantity'])}</span><div className="mt-1"><NumBox label={t(['الكمية المقبولة', 'Accepted quantity'])} wide max={Number(i.qty)} value={accepted} onChange={setOk} /></div></label><p className="text-mute pb-2">{t(['المرفوض', 'Rejected'])}: {n(Math.max(0, Number(i.qty) - Number(accepted || 0)))}</p></div>
        <label className="block"><span className="text-mute">{t(['ملاحظات', 'Notes'])}</span><input className="field mt-1" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        {failed && Number(accepted) > 0 && <p className="text-warn">{t(['الفحص راسب. قبول البضاعة رغم ذلك يحتاج صلاحية اعتماد المخزون.', 'The inspection failed. Accepting goods anyway needs inventory approval.'])}</p>}
        <Alert error={send.error} />
        <button className="btn btn-main" disabled={send.isPending} onClick={() => send.mutate({ path: `/quality/inspections/${i.id}/decide`, body: { results: i.results.map((r: Row) => ({ id: r.id, ...(r.kind === 'measure' ? { low: v[r.id]?.low || null, high: v[r.id]?.high || v[r.id]?.low || null } : { failed: Number(v[r.id]?.failed || 0) }) })), accepted_qty: accepted || '0', notes: notes || null } })}>{t(['تسجيل القرار', 'Record decision'])}</button>
        <p className="text-mute">{t(['المقبول يعود للبيع، والمرفوض يبقى معزولاً حتى يُرجع للمورد أو يُتلف.', 'Accepted goods become available; rejected goods stay set aside until returned or scrapped.'])}</p>
      </section> : i.decided_at && <p className="mt-4">{t(['قُبل', 'Accepted'])} {n(i.accepted_qty)} {t(['من', 'of'])} {n(i.qty)} · {i.inspector}{i.notes && ` · ${i.notes}`}</p>}
      <Attachments type="inspection" id={i.id} />
    </>
  )
}
