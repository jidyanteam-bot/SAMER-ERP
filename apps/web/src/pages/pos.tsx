import qrcode from 'qrcode-generator'
import { Minus, Plus, Printer, Search, Trash2, WifiOff } from 'lucide-react'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { ApiError, UserContext, api, claimFocus, money, nameOf, printPage, qty, queryClient, t, useApi, useCan, useLookups, useSend, type Row } from '../lib.tsx'
import { Action, Alert, Badge, Loading, Modal, Stat, Table, Title, On } from '../ui.tsx'
import { CameraButton, Codes, countCodes, sendCodes, type Code } from '../codes.tsx'
import { Card, NumBox, Wait } from './supply.tsx'

export function Qr({ text, size = 132 }: { text: string; size?: number }) {
  const path = useMemo(() => { const q = qrcode(0, 'M'); q.addData(text); q.make(); const k = q.getModuleCount(); let d = ''; for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`; return { d, k } }, [text])
  return <svg role="img" aria-label="QR" width={size} height={size} viewBox={`-3 -3 ${path.k + 6} ${path.k + 6}`} shapeRendering="crispEdges"><rect x={-3} y={-3} width={path.k + 6} height={path.k + 6} fill="#fff" /><path d={path.d} fill="#000" /></svg>
}

/** 80 mm simplified tax invoice. */
export function Receipt({ r }: { r: Row }) {
  const c = useLookups()?.settings?.find((s) => s.key === 'company')?.value ?? {}, credit = r.kind === 'credit', line = (l: [string, string], v: any, bold?: boolean) => <div className={`flex justify-between gap-3 ${bold ? 'font-bold text-base' : ''}`}><span>{t(l)}</span><span className="num">{money(v)}</span></div>
  return (
    <article className="receipt mx-auto bg-white text-black p-3 text-[13px] leading-snug">
      <div className="text-center"><b className="text-base">{c.name}</b><div>{c.address}</div>{c.tax_number && <div>{t(['الرقم الضريبي', 'VAT no.'])}: <span className="num">{c.tax_number}</span></div>}<b className="block mt-1">{t(credit ? ['إشعار دائن', 'Credit note'] : ['فاتورة ضريبية مبسطة', 'Simplified tax invoice'])}</b></div>
      <div className="border-y border-dashed border-black/50 my-2 py-1"><div className="flex justify-between"><span>{r.number}</span><span className="num">{new Date(r.issued_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</span></div><div className="flex justify-between"><span>{r.register}</span><span>{r.cashier}</span></div>{r.original && <div>{t(['عن الفاتورة', 'For invoice'])} {r.original}</div>}{r.partner_tax && <div>{r.partner} · <span className="num">{r.partner_tax}</span></div>}</div>
      {r.lines.map((l: Row) => <div key={l.id} className="mb-1"><div>{l.description}</div><div className="flex justify-between"><span className="num">{qty(l.qty)} × {money((Number(l.net) + Number(l.tax)) / Number(l.qty))}</span><span className="num">{money(Number(l.net) + Number(l.tax))}</span></div></div>)}
      <div className="border-t border-dashed border-black/50 mt-2 pt-1">{line(['قبل الضريبة', 'Before VAT'], r.subtotal)}{line(['الضريبة', 'VAT'], r.tax_total)}{line(['الإجمالي', 'Total'], r.total, true)}{!credit && Number(r.card) > 0 && line(['بطاقة', 'Card'], r.card)}{!credit && Number(r.tendered) > 0 && line(['نقداً', 'Cash'], r.tendered)}{!credit && Number(r.change) > 0 && line(['الباقي', 'Change'], r.change)}</div>
      {r.qr && <div className="flex justify-center mt-2"><Qr text={r.qr} /></div>}
      <p className="text-center mt-1">{t(['شكراً لزيارتكم', 'Thank you'])}</p>
    </article>
  )
}

type Line = { id: number; qty: string; discount: string; codes: Code[] }
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, '0')).join('') // randomUUID is missing on plain http
const AR = /[\u0600-\u06ff]/
export function Till() {
  const me = useContext(UserContext), { data, error } = useApi('/pos/registers?limit=100'), [cash, setCash] = useState('0'), open = useSend(), can = useCan(), [reg, setReg] = useState<number>()
  if (!data) return <Wait error={error} />
  const mine = data.rows.find((r: Row) => r.user_id === me.id && r.session_id) as Row | undefined
  if (mine) return <Selling reg={mine} />
  const free = data.rows.filter((r: Row) => r.active && !r.session_id) as Row[], chosen = reg ?? free[0]?.id
  return (
    <>
      <Title>{t(['نقطة البيع', 'Point of sale'])}</Title>
      <section className="card p-5 max-w-md space-y-3">
        {free.length ? <><label className="block"><span className="text-mute">{t(['نقطة البيع', 'Register'])}</span><select className="field mt-1" value={chosen} onChange={(e) => setReg(Number(e.target.value))}>{free.map((r) => <option key={r.id} value={r.id}>{r.name} — {nameOf(r, 'warehouse')}</option>)}</select></label>
          <label className="block"><span className="text-mute">{t(['النقد في الدرج الآن', 'Cash in the drawer now'])}</span><input className="field num text-end mt-1" type="number" min={0} step="0.01" value={cash} onChange={(e) => setCash(e.target.value)} /></label>
          <Alert error={open.error} /><button className="btn btn-main" disabled={open.isPending || !can('sales:write')} onClick={() => open.mutate({ path: '/pos/sessions', body: { register_id: chosen, opening_cash: cash || '0' } })}>{t(['فتح الوردية', 'Open session'])}</button></>
          : <p className="text-mute">{data.rows.length ? t(['كل نقاط البيع مفتوحة لدى زملائك.', 'Every register is in use by a colleague.']) : t(['لم تُعرّف نقطة بيع بعد. أضفها من «نقاط البيع».', 'No register is set up yet. Add one under Registers.'])}</p>}
        {data.rows.some((r: Row) => r.session_id) && <ul className="text-mute border-t border-line pt-3">{data.rows.filter((r: Row) => r.session_id).map((r: Row) => <li key={r.id}>{r.name}: {r.cashier}</li>)}</ul>}
      </section>
    </>
  )
}

function Selling({ reg }: { reg: Row }) {
  const { data: items, error } = useApi<Row[]>(`/pos/items?register_id=${reg.id}`, { staleTime: 60_000 }), can = useCan(), look = useLookups()
  const [cart, setCart] = useState<Line[]>([]), [q, setQ] = useState(''), [msg, setMsg] = useState<string>(), [paying, setPaying] = useState(false), [serials, setSerials] = useState<number | null>(null), [customer, setCustomer] = useState(''), [slip, setSlip] = useState<Row | null>(null), [refunding, setRefunding] = useState(false)
  const key = useRef(newKey()), box = useRef<HTMLInputElement>(null)
  // ready for the scanner once the items are here, unless someone is already typing elsewhere, such as a code above
  useEffect(() => { if (items && !slip) claimFocus(box.current) }, [!items, !slip])
  if (!items) return <Wait error={error} />
  const by = new Map(items.map((x) => [x.id as number, x])), patch = (id: number, p: Partial<Line>) => setCart((s) => s.map((l) => (l.id === id ? { ...l, ...p } : l)))
  const add = (x: Row, count = 1, serial?: string) => {
    setMsg(undefined)
    if (x.track_serials && !serial) { setCart((s) => (s.some((l) => l.id === x.id) ? s : [...s, { id: x.id, qty: '1', discount: '0', codes: [] }])); return setSerials(x.id) }
    setCart((s) => {
      const l = s.find((y) => y.id === x.id)
      if (serial) { const codes = [...(l?.codes ?? []).filter((c) => c.code !== serial), { code: serial, qty: 1 }]; return l ? s.map((y) => (y === l ? { ...l, codes, qty: String(codes.length) } : y)) : [...s, { id: x.id, qty: '1', discount: '0', codes }] }
      return l ? s.map((y) => (y === l ? { ...l, qty: String(+(Number(l.qty || 0) + count).toFixed(4)) } : y)) : [...s, { id: x.id, qty: String(count), discount: '0', codes: [] }]
    })
  }
  const scan = async (raw: string) => {
    const code = raw.trim()
    if (!code) return
    setQ('')
    const plain = items.find((x) => x.barcode === code || x.sku.toLowerCase() === code.toLowerCase())
    if (plain) return add(plain)
    if (AR.test(code) || code.includes(' ')) { const named = items.filter((x) => `${x.name} ${x.name_en ?? ''}`.toLowerCase().includes(code.toLowerCase())); if (named.length === 1) return add(named[0]!); if (named.length) return setQ(raw) } // a name: several items match, so they stay on the screen to choose from
    try { const r = await api(`/scan?code=${encodeURIComponent(code)}`), x = by.get(r.id); if (!x) setMsg(t([`${r.name}: لا يُباع هنا`, `${r.name}: not sold here`])); else add(x, Number(r.qty), x.track_serials ? r.lot : undefined) } catch (e) { setMsg((e as Error).message) }
  }
  const gross = (l: Line) => Math.round(Number(l.qty || 0) * Number(by.get(l.id)!.shelf) * (100 - Number(l.discount || 0))) / 100, total = Math.round(cart.reduce((s, l) => s + gross(l), 0) * 100) / 100
  const words = q.trim().toLowerCase(), shown = items.filter((x) => !words || `${x.sku} ${x.name} ${x.name_en ?? ''} ${x.barcode ?? ''}`.toLowerCase().includes(words)).slice(0, 60)
  const missing = cart.find((l) => by.get(l.id)!.track_serials && countCodes(l.codes) !== Number(l.qty)), finish = (r: Row) => { setSlip(r); setPaying(false); setCart([]); setCustomer(''); key.current = newKey(); void queryClient.invalidateQueries() }
  if (slip) return <><div className="no-print flex justify-center gap-2 mb-4"><button autoFocus className="btn btn-main" onClick={() => setSlip(null)}>{t(['بيع جديد', 'New sale'])}</button><button className="btn" onClick={printPage}><Printer size={16} />{t(['طباعة الإيصال', 'Print receipt'])}</button></div>{slip.kind === 'invoice' && Number(slip.change) > 0 && <p className="no-print text-center text-xl font-semibold mb-3">{t(['الباقي للعميل', 'Change due'])}: <span className="num">{money(slip.change)}</span></p>}<Receipt r={slip} /></>
  return (
    <>
      <Title sub={<>{nameOf(reg, 'warehouse')} · {reg.cashier}</>} actions={<>
        <button className="btn" onClick={() => setRefunding(true)}>{t(['مرتجع', 'Refund'])}</button><On press="Refund" run={() => setRefunding(true)} />
        <Action label={['إيداع / سحب نقدي', 'Cash in / out']} path={`/pos/sessions/${reg.session_id}/cash`} fields={[{ key: 'direction', label: ['العملية', 'Operation'], type: 'select', required: true, options: ['out', 'in'] }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'number', required: true }, { key: 'account_id', label: ['الحساب المقابل', 'Other account'], type: 'select', required: true, options: (l) => (l.accounts ?? []).filter((a) => !a.is_group && !a.is_control) }, { key: 'memo', label: ['البيان', 'Memo'], required: true }]} transform={({ direction, ...b }) => ({ ...b, amount: String(direction === 'out' ? -Number(b.amount) : b.amount) })} />
        <Action label={['إغلاق الوردية', 'Close session']} path={`/pos/sessions/${reg.session_id}/close`} fields={[{ key: 'counted_cash', label: ['النقد المعدود في الدرج', 'Cash counted in the drawer'], type: 'number', required: true, full: true }]} /></>}>{reg.name}</Title>
      <div className="grid lg:grid-cols-[1fr_24rem] gap-4 items-start">
        <section>
          <div className="flex gap-2 mb-3"><label className="relative grow"><Search size={16} className="absolute start-2.5 top-2.5 text-mute" /><input ref={box} className="field ps-8" autoComplete="off" placeholder={t(['امسح الباركود أو ابحث بالاسم', 'Scan a barcode or search'])} aria-label={t(['بحث أو باركود', 'Search or barcode'])} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (words && shown.length === 1 && !/^\d{6,}$/.test(q.trim())) { add(shown[0]!); setQ('') } else void scan(q) } }} /></label><CameraButton onCode={(c) => void scan(c)} /></div>
          {msg && <p role="alert" className="text-bad mb-2">{msg}</p>}
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2">{shown.map((x) => <button key={x.id} className="card p-3 text-start hover:bg-hover active:scale-[.98]" onClick={() => { add(x); box.current?.focus() }}><div className="font-medium line-clamp-2 min-h-10">{nameOf(x)}</div><div className="flex justify-between items-end mt-1"><span className="num font-semibold">{money(x.shelf)}</span>{x.type !== 'service' && <span className={`text-xs num ${Number(x.on_hand) > 0 ? 'text-mute' : 'text-bad'}`}>{qty(x.on_hand)}</span>}</div></button>)}</div>
          {!shown.length && <p className="text-mute p-4">{t(['لا نتائج', 'No matches'])}</p>}
        </section>
        <section className="card lg:sticky lg:top-4 flex flex-col lg:max-h-[calc(100dvh-2rem)]">
          <ul className="grow overflow-y-auto">{cart.map((l) => { const x = by.get(l.id)!; return <li key={l.id} className="px-3 py-2 border-b border-line"><div className="flex justify-between gap-2"><span className="font-medium">{nameOf(x)}</span><span className="num">{money(gross(l))}</span></div>
            <div className="flex items-center gap-1.5 mt-1">{x.track_serials ? <button className={`btn ${countCodes(l.codes) === Number(l.qty) ? '' : 'text-warn'}`} onClick={() => setSerials(l.id)}>{t(['التسلسلي', 'Serials'])} <span className="num">{l.codes.length}</span></button> : <><button className="btn px-2" aria-label={t(['إنقاص', 'Less'])} onClick={() => (Number(l.qty) > 1 ? patch(l.id, { qty: String(+(Number(l.qty) - 1).toFixed(4)) }) : setCart(cart.filter((y) => y !== l)))}><Minus size={16} /></button><NumBox label={`${t(['الكمية', 'Quantity'])} ${nameOf(x)}`} value={l.qty} onChange={(v) => patch(l.id, { qty: v })} /><button className="btn px-2" aria-label={t(['زيادة', 'More'])} onClick={() => add(x)}><Plus size={16} /></button></>}
              {can('sales:approve') && <label className="inline-flex items-center gap-1 text-mute ms-auto">%<input className="field num w-16 text-end" type="number" min={0} max={100} aria-label={`${t(['خصم', 'Discount'])} ${nameOf(x)}`} value={l.discount} onChange={(e) => patch(l.id, { discount: e.target.value })} /></label>}<button className={`p-2 text-mute hover:text-bad ${can('sales:approve') ? '' : 'ms-auto'}`} aria-label={`${t(['حذف', 'Remove'])} ${nameOf(x)}`} onClick={() => setCart(cart.filter((y) => y !== l))}><Trash2 size={16} /></button></div></li> })}{!cart.length && <li className="p-8 text-center text-mute">{t(['السلة فارغة', 'The basket is empty'])}</li>}</ul>
          <div className="p-3 border-t border-line space-y-2">
            <select className="field" aria-label={t(['العميل', 'Customer'])} value={customer} onChange={(e) => setCustomer(e.target.value)}><option value="">{reg.customer}</option>{(look?.partners ?? []).filter((p) => p.is_customer && p.id !== reg.customer_id).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select>
            <div className="flex justify-between text-xl font-semibold"><span>{t(['الإجمالي', 'Total'])}</span><span className="num">{money(total)}</span></div>
            <button className="btn btn-main w-full justify-center h-12 text-base" disabled={!cart.length || !(total > 0)} onClick={() => (missing ? setSerials(missing.id) : setPaying(true))}>{t(['الدفع', 'Pay'])}</button></div>
        </section>
      </div>
      {serials !== null && cart.some((l) => l.id === serials) && <Modal title={nameOf(by.get(serials)!)} onClose={() => setSerials(null)}><Codes serial name={nameOf(by.get(serials)!)} product={serials} from={reg.warehouse_id} value={cart.find((l) => l.id === serials)!.codes} onChange={(codes) => patch(serials, { codes, qty: String(Math.max(1, codes.length)) })} /><button className="btn btn-main mt-4" onClick={() => setSerials(null)}>{t(['تم', 'Done'])}</button></Modal>}
      {paying && <Pay total={total} body={{ session_id: reg.session_id, key: key.current, customer_id: Number(customer) || null, lines: cart.map((l) => ({ product_id: l.id, qty: l.qty, discount: l.discount || '0', lots: sendCodes(l.codes) })) }} onClose={() => setPaying(false)} done={finish} />}
      {refunding && <Refund session={reg.session_id} onClose={() => setRefunding(false)} done={(r) => { setRefunding(false); setSlip(r); void queryClient.invalidateQueries() }} />}
    </>
  )
}

function Pay({ total, body, onClose, done }: { total: number; body: Row; onClose: () => void; done: (r: Row) => void }) {
  const [card, setCard] = useState(''), [given, setGiven] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>()
  const due = Math.max(0, Math.round((total - Number(card || 0)) * 100) / 100), cash = given === '' ? due : Number(given), notes = [...new Set([due, ...[5, 10, 50, 100, 500].map((x) => Math.ceil(due / x) * x)])].filter((x) => x > 0).slice(0, 5)
  const go = async (c = card, g = String(cash)) => {
    setBusy(true); setErr(undefined)
    try { done(await api('/pos/sales', 'POST', { ...body, card: c || '0', tendered: g || '0' })) } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  return (
    <Modal title={t(['الدفع', 'Payment'])} onClose={() => !busy && onClose()}>
      <div className="text-center mb-4"><div className="text-mute">{t(['المطلوب', 'Due'])}</div><div className="text-3xl font-semibold num">{money(total)}</div></div>
      <div className="grid grid-cols-2 gap-3">
        <label><span className="text-mute">{t(['بالبطاقة', 'By card'])}</span><input className="field num text-end mt-1" type="number" min={0} max={total} step="0.01" value={card} onChange={(e) => setCard(e.target.value)} /></label>
        <label><span className="text-mute">{t(['نقداً من العميل', 'Cash received'])}</span><input autoFocus className="field num text-end mt-1" type="number" min={0} step="0.01" placeholder={String(due)} value={given} onChange={(e) => setGiven(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void go() }} /></label></div>
      <div className="flex flex-wrap gap-2 mt-3">{notes.map((x) => <button key={x} className="btn" onClick={() => setGiven(String(x))}><span className="num">{money(x)}</span></button>)}<button className="btn" disabled={busy} onClick={() => void go(String(total), '0')}>{t(['كله بالبطاقة', 'All by card'])}</button></div>
      <p className="my-3 text-lg">{t(['الباقي', 'Change'])}: <b className="num">{money(Math.max(0, cash - due))}</b></p>
      {(err as ApiError)?.status === 0 ? <p role="alert" className="rounded-md border border-warn text-warn px-3 py-2 mb-3 flex gap-2"><WifiOff size={18} className="shrink-0" />{t(['انقطع الاتصال. أعد المحاولة بأمان: إن كان البيع قد سُجل فلن يتكرر.', 'Connection lost. It is safe to try again: a sale that was recorded will not be repeated.'])}</p> : <div className="mb-3"><Alert error={err} /></div>}
      <button className="btn btn-main w-full justify-center h-12 text-base" disabled={busy || cash < due} onClick={() => void go()}>{busy ? t(['جارٍ التسجيل…', 'Recording…']) : t(['إتمام البيع', 'Complete sale'])}</button>
    </Modal>
  )
}

function Refund({ session, onClose, done }: { session: number; onClose: () => void; done: (r: Row) => void }) {
  const [no, setNo] = useState(''), [r, setR] = useState<Row | null>(null), [v, setV] = useState<Record<number, string>>({}), [codes, setCodes] = useState<Record<number, Code[]>>({}), [method, setMethod] = useState('cash'), [bad, setBad] = useState(false), [err, setErr] = useState<unknown>(), [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<void>) => { setErr(undefined); setBusy(true); try { await f() } catch (e) { setErr(e) } finally { setBusy(false) } }
  const left = (l: Row) => +(Number(l.qty) - Number(l.returned_qty)).toFixed(4), lines = (r?.lines ?? []).filter((l: Row) => Number(v[l.id]) > 0) as Row[]
  return (
    <Modal wide title={t(['مرتجع نقطة البيع', 'Refund'])} onClose={onClose}>
      <form className="flex gap-2 mb-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { setR(await api(`/pos/receipts/${encodeURIComponent(no.trim())}`)); setV({}); setCodes({}) }) }}><input autoFocus required className="field max-w-xs" dir="ltr" aria-label={t(['رقم الفاتورة', 'Invoice number'])} placeholder={t(['رقم الفاتورة على الإيصال', 'Invoice number on the receipt'])} value={no} onChange={(e) => setNo(e.target.value)} /><button className="btn" disabled={busy}>{t(['بحث', 'Find'])}</button></form>
      {r && (r.kind === 'credit' ? <p className="text-bad">{t(['هذا إيصال مرتجع', 'This is already a refund'])}</p> : <><Table rows={r.lines} cols={[{ key: 'description', label: ['الصنف', 'Item'] }, { key: 'qty', label: ['المباع', 'Sold'], type: 'qty' }, { key: 'returned_qty', label: ['أُرجع', 'Returned'], type: 'qty' }, { key: 'x', label: ['يُرجع الآن', 'Return now'], render: (l) => <><NumBox label={`${t(['المرتجع', 'Return'])} ${l.description}`} max={left(l)} value={v[l.id] ?? ''} onChange={(x) => setV({ ...v, [l.id]: x })} />{l.track_serials && Number(v[l.id]) > 0 && <Codes serial name={l.description} need={Number(v[l.id])} value={codes[l.id]} onChange={(c) => setCodes({ ...codes, [l.id]: c })} />}</> }]} />
        <div className="flex flex-wrap items-center gap-4 my-3"><label className="flex items-center gap-2">{t(['رد المبلغ', 'Refund by'])}<select className="field w-auto" value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">{t(['نقداً', 'Cash'])}</option><option value="card">{t(['على البطاقة', 'Card'])}</option></select></label><label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand" checked={bad} onChange={(e) => setBad(e.target.checked)} />{t(['بضاعة تالفة لا تعود للبيع', 'Damaged, not back to sale'])}</label></div>
        <button className="btn btn-main" disabled={!lines.length || busy} onClick={() => void run(async () => done(await api('/pos/refunds', 'POST', { session_id: session, invoice_id: r.id, method, blocked: bad, lines: lines.map((l) => ({ invoice_line_id: l.id, qty: v[l.id], lots: sendCodes(codes[l.id]) })) })))}>{t(['تسجيل المرتجع', 'Record refund'])}</button></>)}
      <div className="mt-3"><Alert error={err} /></div>
    </Modal>
  )
}

export function PosSession() {
  const { id } = useParams(), { data: s, error } = useApi(`/pos/sessions/${id}`), [slip, setSlip] = useState<Row | null>(null)
  if (!s) return error ? <Alert error={error} /> : <Loading />
  const show = async (r: Row) => setSlip(await api(`/pos/receipts/${r.number}`)), diff = s.counted_cash === null ? null : Number(s.counted_cash) - Number(s.expected_cash), sum = (k: string) => s.sales.reduce((a: number, x: Row) => a + Number(x[k]), 0)
  return (
    <>
      <Title sub={<>{s.register} · {s.cashier} · <Badge s={s.status} /></>}>{s.number}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3"><Stat label={['رصيد الافتتاح', 'Opening cash']} value={money(s.opening_cash)} /><Stat label={['نقداً', 'Cash sales']} value={money(sum('cash'))} /><Stat label={['بطاقات', 'Card sales']} value={money(sum('card'))} /><Stat label={['المتوقع في الدرج', 'Expected in drawer']} value={money(s.expected_cash ?? s.expected_now)} /><Stat label={['فرق العدّ', 'Difference']} value={money(diff)} tone={diff ? 'text-bad' : ''} /></div>
      <Card title={['الإيصالات', 'Receipts']}><Table rows={s.sales} onRow={(r) => void show(r)} cols={[{ key: 'number', label: ['الفاتورة', 'Invoice'] }, { key: 'kind', label: ['النوع', 'Type'], type: 'enum' }, { key: 'cash', label: ['نقداً', 'Cash'], type: 'money' }, { key: 'card', label: ['بطاقة', 'Card'], type: 'money' }, { key: 'total', label: ['الإجمالي', 'Total'], type: 'money' }]} /></Card>
      <Card title={['حركات نقدية أخرى', 'Other cash movements']}><Table rows={s.cash_moves} cols={[{ key: 'memo', label: ['البيان', 'Memo'] }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }]} /></Card>
      {slip && <Modal title={slip.number} onClose={() => setSlip(null)}><Receipt r={slip} /></Modal>}
    </>
  )
}
