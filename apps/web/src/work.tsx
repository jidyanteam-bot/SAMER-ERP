import { CircleCheck, CircleX, ClipboardCheck, Copy, FolderClock, ListPlus, Pause, Plus, Save, Trash2, TriangleAlert, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react'
import { ScanBox } from './codes.tsx'
import { api, money, nameOf, qty, query, queryClient, say, t, unsaved, useApi, useLookups, useSend, type Label, type Row } from './lib.tsx'
import { Alert, Input, Modal, Table, blank, optLabel, shown, tidy, type Field } from './ui.tsx'

// ───────────── Pieces of a working screen ─────────────
export type Tab = [key: string, label: Label, count?: number | false]
export const Tabs = ({ tabs, at, go, label }: { tabs: Tab[]; at: string; go: (k: string) => void; label: Label }) => (
  <div className="tabs" role="tablist" aria-label={t(label)}>{tabs.map(([k, l, n], i) => <button key={k} type="button" role="tab" aria-selected={k === at} tabIndex={k === at ? 0 : -1} onClick={() => go(k)}
    onKeyDown={(e) => { const d = e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? -1 : 0; if (!d) return; const s = document.dir === 'rtl' ? d : -d, next = tabs[(i + s + tabs.length) % tabs.length]!; go(next[0]); ((e.currentTarget.parentElement!.children[tabs.indexOf(next)]) as HTMLElement).focus() }}>{t(l)}{n ? <span className="tab-count num">{n}</span> : null}</button>)}</div>
)
export type Note = { type: 'S' | 'W' | 'E'; text: string }
export type Verdict = { notes: Note[]; entries?: Row[]; moves?: Row[] }
/** What the check found, like a message log: every line with its light, then what would be posted. */
export function VerdictBox({ v, onClose, posted }: { v: Verdict; onClose: () => void; posted?: boolean }) {
  const icon = { S: <CircleCheck size={17} className="text-good shrink-0" />, W: <TriangleAlert size={17} className="text-warn shrink-0" />, E: <CircleX size={17} className="text-bad shrink-0" /> }
  return (
    <section className="card mb-4" role="status" aria-live="polite">
      <div className="flex items-start gap-3 p-4"><ul className="grow space-y-1.5">{v.notes.map((n, i) => <li key={i} className="flex gap-2">{icon[n.type]}<span>{n.text}</span></li>)}</ul><button type="button" className="p-1 text-mute hover:text-brand" aria-label={t(['إغلاق', 'Close'])} onClick={onClose}><X size={16} /></button></div>
      {!!v.moves?.length && <><h3 className="sap-group">{t(posted ? ['حركات المخزون', 'Stock movements'] : ['حركات المخزون التي ستُسجل', 'Stock movements that would be posted'])}</h3><Table rows={v.moves} cols={[{ key: 'sku', label: ['الرمز', 'SKU'] }, { key: 'product', label: ['الصنف', 'Item'] }, { key: 'warehouse', label: ['الموقع', 'Site'] }, { key: 'qty', label: ['الكمية', 'Quantity'], type: 'qty' }, { key: 'uom', label: ['الوحدة', 'Unit'] }, { key: 'lots', label: ['التشغيلات', 'Batches'] }, { key: 'value', label: ['القيمة', 'Value'], type: 'money' }]} /></>}
      {!!v.entries?.length && <><h3 className="sap-group">{t(posted ? ['القيد المحاسبي', 'Accounting'] : ['القيد الذي سيُرحّل', 'Entry that would be posted'])}</h3><Table rows={v.entries} cols={[{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'name', label: ['الحساب', 'Account'] }, { key: 'debit', label: ['مدين', 'Debit'], type: 'money' }, { key: 'credit', label: ['دائن', 'Credit'], type: 'money' }]} /></>}
    </section>
  )
}

/** Documents a user has put aside, on the server: hold on the computer, go on with the phone. */
export function useHeld(kind: string) {
  const { data } = useApi<Row[]>(`/held${query({ kind })}`), [id, setId] = useState<number | null>(null), refresh = () => queryClient.invalidateQueries({ queryKey: [`/held${query({ kind })}`] })
  return {
    list: data ?? [], id, setId,
    hold: async (title: string, body: Row) => { const r = await api('/held', 'POST', { id, kind, title: title.slice(0, 200) || t(['بلا عنوان', 'Untitled']), data: body }); setId(r.id); unsaved.form = null; await refresh(); say('S', t(['عُلّق المستند؛ أكمله متى شئت من «المعلّقة»', 'Document is on hold; continue it any time from “On hold”'])) },
    drop: async (x = id) => { if (x) { await api(`/held/${x}/delete`, 'POST').catch(() => {}); if (x === id) setId(null); await refresh() } },
  }
}
export function HeldButton({ held, open }: { held: ReturnType<typeof useHeld>; open: (r: Row) => void }) {
  const [show, setShow] = useState(false)
  if (!held.list.length) return null
  return <><button type="button" className="btn" onClick={() => setShow(true)}><FolderClock size={16} />{t(['المعلّقة', 'On hold'])} <span className="tab-count num">{held.list.length}</span></button>
    {show && <Modal title={t(['مستنداتي المعلّقة', 'My documents on hold'])} onClose={() => setShow(false)}><ul className="divide-y divide-line">{held.list.map((r) => <li key={r.id} className="flex items-center gap-2 py-2"><button type="button" className="grow text-start hover:text-brand" onClick={() => { held.setId(r.id); open(r.data); setShow(false) }}><b className="font-medium">{r.title}</b><div className="text-mute num text-xs">{String(r.at).slice(0, 16).replace('T', ' ')}</div></button><button type="button" className="p-2 text-mute hover:text-bad" aria-label={`${t(['حذف', 'Delete'])} ${r.title}`} onClick={() => void held.drop(r.id)}><Trash2 size={16} /></button></li>)}</ul></Modal>}</>
}
export type Stock = Record<number, Row>
/** Stock of the items on the screen at their site, refreshed as lines are added. */
export function useStock(ids: number[], site?: number | null): Stock {
  const list = [...new Set(ids.filter(Boolean))].sort((a, b) => a - b).join(',')
  const { data } = useApi<Row[]>(list ? `/inventory/available${query({ ids: list, warehouse_id: site })}` : null, { placeholderData: (p: any) => p })
  return useMemo(() => Object.fromEntries((data ?? []).map((r) => [r.id, r])), [data])
}
export const StockFacts = ({ s, uom }: { s?: Row; uom?: string }) => s ? (
  <div className="space-y-3"><dl className="facts">{([[['الرصيد في الموقع', 'On hand at site'], s.on_hand], [['محجوز في الموقع', 'Held at site'], s.allocated], [['المتاح في الموقع', 'Free at site'], s.free, Number(s.free) <= 0], [['رصيد الشركة', 'Company stock'], s.company_on_hand], [['مطلوب ومحجوز', 'Demand and reservations'], s.reserved], [['قادم', 'Incoming'], s.incoming], [['معزول', 'Blocked'], s.blocked]] as [Label, any, boolean?][]).map(([l, v, bad]) => <div key={l[1]}><dt>{t(l)}</dt><dd className={bad ? 'text-bad' : ''}><span className="num">{qty(v)}</span> <bdi>{uom}</bdi></dd></div>)}{s.bin && <div><dt>{t(['الرف', 'Bin'])}</dt><dd>{s.bin}</dd></div>}</dl>
    {!!s.sites?.length && <p className="text-mute">{t(['حسب الموقع', 'By site'])}: {s.sites.map((x: Row) => <span key={nameOf(x, 'warehouse')} className="me-3"><bdi>{nameOf(x, 'warehouse')}</bdi> <b className="num font-medium text-ink">{qty(x.qty)}</b></span>)}</p>}</div>
) : <p className="text-mute">{t(['اختر صنفاً مخزنياً لعرض رصيده.', 'Choose a stocked item to see its stock.'])}</p>

/** Rows copied from Excel, as cells. */
export const pasted = (e: ClipboardEvent) => { const s = e.clipboardData.getData('text/plain'); return /[\t\n]/.test(s.trim()) ? s.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((l) => l.split('\t').map((x) => x.trim())) : null }
const figure = (s: string) => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[,٬\s]/g, '').replace('٫', '.')

// ───────────── A document: header, items, details of one item ─────────────
const TABS: [string, Label, RegExp][] = [
  ['terms', ['العملة والشروط', 'Currency and terms'], /^(currency|rate|price_list_id|due_date|payment|includes_tax|interval|every|next_date)/],
  ['delivery', ['المواعيد والأولوية', 'Dates and priority'], /^(expected_date|required_date|need_date|priority|end_date|valid|start)/],
  ['assign', ['التوجيه المحاسبي', 'Account assignment'], /^(cost_center_id|project_id|department_id|account_id|opportunity_id)/],
  ['text', ['الملاحظات', 'Texts'], /^(notes|reason|memo|description)/],
]
const tabOf = (f: Field) => TABS.find(([, , re]) => re.test(f.key))?.[0] ?? 'more'

export function Work({ fields, initial, readOnly, action, method, transform, onDone, kind, submit, head }: { fields: Field[]; initial?: Row; readOnly?: boolean; action: string; method?: string; transform?: (b: Row) => unknown; onDone: (r: any) => void; kind: string; submit?: Label; head?: ReactNode }) {
  const pickInitial = (r?: Row) => Object.fromEntries(Object.entries(r ?? {}).filter(([k]) => fields.some((f) => f.key === k)))
  const [form, setForm] = useState<Row>(() => ({ ...blank(fields), ...pickInitial(initial) })), [at, setAt] = useState(0), [tab, setTab] = useState(''), [itab, setItab] = useState('stock'), [verdict, setVerdict] = useState<Verdict | null>(null), [busy, setBusy] = useState(false)
  const look = useLookups(), held = useHeld(kind), box = useRef<HTMLFormElement>(null), me = useRef({}), creating = !initial?.id
  const send = useSend((r) => { void held.drop(); onDone(r) })
  useEffect(() => () => { if (unsaved.form === me.current) unsaved.form = null }, [])
  const touch = () => { unsaved.form = me.current; setVerdict(null) }, set = (patch: Row) => { touch(); setForm((s) => ({ ...s, ...patch })) }
  const visible = fields.filter((f) => f.type !== 'lines' && f.type !== 'hidden' && (!f.show || f.show(form))), lines = fields.filter((f) => f.type === 'lines' && (!f.show || f.show(form))), main = lines.find((f) => f.key === 'lines') ?? lines[0]!, extra = lines.filter((f) => f !== main)
  const top = visible.filter((f) => (f.required && f.type !== 'bool') || f.key === 'date'), rest = visible.filter((f) => !top.includes(f))
  const tabs: Tab[] = [...TABS.map(([k, l]): Tab => [k, l]), ['more', ['بيانات إضافية', 'More data']] as Tab].filter(([k]) => rest.some((f) => tabOf(f) === k)).concat(extra.map((f): Tab => [f.key, f.label, form[f.key]?.length])), here = tabs.some(([k]) => k === tab) ? tab : tabs[0]?.[0] ?? ''
  const cols = shown(main), rows = form[main.key] as Row[], cur = Math.min(at, Math.max(0, rows.length - 1)), setLine = (i: number, patch: Row) => set({ [main.key]: rows.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const key = cols.find((c) => c.required)?.key ?? cols[0]!.key, has = (k: string) => cols.some((c) => c.key === k), goods = has('product_id'), priced = has('price') && has('qty'), ledger = has('debit') && has('credit')
  const site = form.warehouse_id ?? form.from_id ?? initial?.warehouse_id ?? initial?.from_id, stock = useStock(goods ? rows.map((r) => r.product_id) : [], site), out = /sales\/orders|transfers|reservations|ship-bills/.test(action) || (kind === 'stock-docs' && ['transfer', 'damage', 'scrap'].includes(form.kind))
  const product = (r?: Row) => look?.products?.find((p) => p.id === r?.product_id)
  const price = (r: Row) => (r.price === null || r.price === '' || r.price === undefined ? Number(product(r)?.[action.includes('sales') ? 'sale_price' : 'purchase_price'] ?? 0) : Number(r.price)), guess = (r: Row) => priced && r[key] && (r.price === null || r.price === '' || r.price === undefined)
  const value = (r: Row) => { const net = Math.round(Number(r.qty || 0) * price(r) * (100 - Number(r.discount || 0))) / 100, tax = Math.round(net * Number(look?.taxes?.find((x) => x.id === r.tax_id)?.rate ?? 0)) / 100; return { net, tax } }
  const sums = rows.reduce((s, r) => { const v = value(r); return { net: s.net + v.net, tax: s.tax + v.tax, qty: s.qty + Number(r.qty || r.request_qty || 0), debit: s.debit + Number(r.debit || 0), credit: s.credit + Number(r.credit || 0) } }, { net: 0, tax: 0, qty: 0, debit: 0, credit: 0 })
  const need = (id: number) => rows.filter((r) => r.product_id === id).reduce((s, r) => s + Number(r.qty || 0), 0), short = (r: Row) => out && !!stock[r.product_id] && need(r.product_id) > Number(stock[r.product_id]!.free)
  const add = (i = rows.length, row = blank(main.fields!)) => { set({ [main.key]: [...rows.slice(0, i), row, ...rows.slice(i)] }); setAt(i); requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>(`[data-line="${i}"] input, [data-line="${i}"] select`)?.focus()) }
  const body = () => { const b = tidy(fields, form); return transform ? transform(b) : b }
  const check = async () => {
    if (!box.current?.reportValidity()) return
    setBusy(true)
    try {
      const r = await api(action, method ?? 'POST', body(), true), warn = rows.filter(short).map((l): Note => ({ type: 'W', text: t([`${product(l)?.sku}: المتاح ${qty(stock[l.product_id]!.free)} والمطلوب ${qty(need(l.product_id))}`, `${product(l)?.sku}: ${qty(stock[l.product_id]!.free)} free, ${qty(need(l.product_id))} required`]) }))
      setVerdict({ notes: [{ type: 'S', text: t(['المستند سليم ويمكن حفظه.', 'The document is correct and can be saved.']) + (r.total ? ` ${t(['الإجمالي', 'Total'])}: ${money(r.total)}` : '') }, ...new Map(warn.map((n) => [n.text, n])).values()], entries: r.entries })
    } catch (e) { setVerdict({ notes: [{ type: 'E', text: (e as Error).message }] }) } finally { setBusy(false) }
  }
  const title = () => { const who = fields.find((f) => f.type === 'select' && f.required && typeof f.options === 'function' && form[f.key]), row = who && (who.options as Function)(look ?? {}, form).find((o: Row) => o[who.valueKey ?? 'id'] === form[who.key]); return [row && nameOf(row), form.date, priced && sums.net ? money(sums.net + sums.tax) : ''].filter(Boolean).join(' · ') }
  const paste = (i: number, c: number) => (e: ClipboardEvent) => {
    const cells = pasted(e)
    if (!cells) return
    e.preventDefault()
    const missing: string[] = [], next = [...rows]
    cells.forEach((line, y) => {
      let row: Row = { ...(next[i + y] ?? blank(main.fields!)) }
      line.forEach((raw, x) => {
        const f = cols[c + x]
        if (!f || !raw) return
        if (f.type === 'number') row[f.key] = figure(raw)
        else if (f.type === 'select' && typeof f.options === 'function') { const o = (f.options(look ?? {}, form) as Row[]).find((r) => [r.sku, r.code, r.barcode, r.name, r.name_en].some((v) => v && String(v).toLowerCase() === raw.toLowerCase())); if (o) row = { ...row, [f.key]: o[f.valueKey ?? 'id'], ...f.onPick?.(o, row) }; else if (y || cells.length < 2) missing.push(raw) }
        else row[f.key] = raw
      })
      next[i + y] = row
    })
    set({ [main.key]: next.filter((r, y) => r[key] || y < i) }); say(missing.length ? 'W' : 'S', missing.length ? t([`لم يُعثر على: ${missing.slice(0, 5).join(t(['، ', ', ']))}`, `Not found: ${missing.slice(0, 5).join(', ')}`]) : t([`لُصق ${cells.length} سطراً`, `${cells.length} lines pasted`]))
  }
  const scan = (r: Row) => {
    const i = rows.findIndex((l) => l.product_id === r.id)
    if (i >= 0) { setLine(i, { qty: +(Number(rows[i]!.qty || 0) + Number(r.qty)).toFixed(4) }); setAt(i) } else { const p = look?.products?.find((x) => x.id === r.id), f = cols.find((x) => x.key === 'product_id')!, kept = rows.filter((l) => l[key]); if (!p) return t(['الصنف غير موجود', 'Item not found']); set({ [main.key]: [...kept, { ...blank(main.fields!), product_id: p.id, qty: Number(r.qty), ...f.onPick?.(p, {}) }] }); setAt(kept.length) }
  }
  const field = (f: Field) => <div key={f.key} className={`sap-field ${f.full || f.type === 'textarea' ? 'sm:col-span-2 xl:col-span-3' : ''}`}><label htmlFor={`w-${f.key}`}>{t(f.label)}{f.required && f.type !== 'bool' && <span className="text-bad"> *</span>}</label><div className="min-w-0"><Input f={f} form={form} set={set} id={`w-${f.key}`} />{f.hint && <p className="text-mute text-xs mt-1">{t(f.hint)}</p>}</div></div>
  const line = rows[cur], v = line && value(line), dirtyLines = rows.filter((r) => r[key]).length
  const itabs: Tab[] = [...(goods ? [['stock', ['المخزون', 'Stock']] as Tab] : []), ...(priced ? [['price', ['الأسعار', 'Conditions']] as Tab] : [])], ihere = itabs.some(([k]) => k === itab) ? itab : itabs[0]?.[0]
  const small = (f: Field, l: Row[], setAll: (l: Row[]) => void) => <div className="overflow-x-auto has-[[role=listbox]]:pb-60"><table className="grid-table"><thead><tr>{shown(f).map((c) => <th key={c.key}>{t(c.label)}</th>)}<th /></tr></thead><tbody>{l.map((r, i) => <tr key={i}>{shown(f).map((c) => <td key={c.key} className="min-w-44"><Input f={c} form={r} set={(p) => setAll(l.map((x, j) => (j === i ? { ...x, ...p } : x)))} /></td>)}<td>{!readOnly && <button type="button" className="p-2 text-mute hover:text-bad" aria-label={t(['حذف السطر', 'Remove line'])} onClick={() => setAll(l.filter((_, j) => j !== i))}><Trash2 size={16} /></button>}</td></tr>)}</tbody></table>{!readOnly && <button type="button" className="btn mt-2" onClick={() => setAll([...l, blank(f.fields!)])}><Plus size={16} />{t(['سطر جديد', 'Add line'])}</button>}</div>
  return (
    <form ref={box} className="work" data-save={!readOnly || undefined} onSubmit={(e) => { e.preventDefault(); if (!send.isPending) send.mutate({ path: action, method, body: body() }) }}>
      {!readOnly && <div className="work-bar"><button className="btn btn-main" disabled={send.isPending}><Save size={16} />{t(submit ?? ['حفظ', 'Save'])}</button>
        <button type="button" className="btn" disabled={busy} onClick={check}><ClipboardCheck size={16} />{busy ? t(['جارٍ الفحص…', 'Checking…']) : t(['فحص', 'Check'])}</button>
        {creating && <button type="button" className="btn" onClick={() => void held.hold(title(), form).catch((e) => say('E', e.message))}><Pause size={16} />{t(['تعليق', 'Hold'])}</button>}{creating && <HeldButton held={held} open={(d) => { setForm({ ...blank(fields), ...d }); setAt(0); setVerdict(null) }} />}{head}</div>}
      <Alert error={send.error} />
      {verdict && <VerdictBox v={verdict} onClose={() => setVerdict(null)} />}
      <fieldset disabled={readOnly} className="contents">
        <section className="card mb-4">{top.length > 0 && <div className="work-top">{top.map(field)}</div>}
          {tabs.length > 0 && <><Tabs label={['بيانات الترويسة', 'Header data']} tabs={tabs} at={here} go={setTab} /><div className="work-pane" role="tabpanel">{extra.some((f) => f.key === here) ? small(extra.find((f) => f.key === here)!, form[here] ?? [], (l) => set({ [here]: l })) : <div className="work-fields">{rest.filter((f) => tabOf(f) === here).map(field)}</div>}</div></>}</section>
        <section className="card">
          <div className="work-tools"><h2>{t(main.label)} <span className="tab-count num">{dirtyLines}</span></h2>
            {!readOnly && <><button type="button" className="btn btn-quiet" onClick={() => add()}><Plus size={16} />{t(['سطر جديد', 'Add line'])}</button><button type="button" className="btn btn-quiet" disabled={!line} onClick={() => add(cur)}><ListPlus size={16} />{t(['إدراج', 'Insert'])}</button><button type="button" className="btn btn-quiet" disabled={!line} onClick={() => { const { id: _, ...copy } = line!; add(cur + 1, copy) }}><Copy size={16} />{t(['نسخ', 'Copy'])}</button><button type="button" className="btn btn-quiet" disabled={!line} onClick={() => { set({ [main.key]: rows.filter((_, j) => j !== cur) }); setAt(Math.max(0, cur - 1)) }}><Trash2 size={16} />{t(['حذف', 'Delete'])}</button></>}
            {goods && !readOnly && <div className="work-scan"><ScanBox onScan={scan} /></div>}</div>
          <div className="overflow-x-auto has-[[role=listbox]]:pb-60"><table className="grid-table work-grid"><thead><tr><th>{t(['البند', 'No.'])}</th>{cols.map((c) => <th key={c.key} className={c.type === 'number' ? 'end' : ''} style={c.type === 'number' ? { textAlign: 'end' } : undefined}>{t(c.label)}{c.required && <span className="text-bad"> *</span>}</th>)}{goods && <th>{t(['الوحدة', 'Unit'])}</th>}{goods && site && <th style={{ textAlign: 'end' }}>{t(['المتاح', 'Free'])}</th>}{priced && <th style={{ textAlign: 'end' }}>{t(['الصافي', 'Net'])}</th>}</tr></thead>
            <tbody>{rows.map((l, i) => { const p = product(l), s = stock[l.product_id]; return <tr key={i} data-line={i} aria-selected={i === cur} onFocus={() => setAt(i)} onClick={() => setAt(i)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.defaultPrevented && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); if (i === rows.length - 1) add(); else box.current?.querySelector<HTMLInputElement>(`[data-line="${i + 1}"] input`)?.focus() } }}>
              <td><button type="button" className="work-no num" aria-label={`${t(['البند', 'Item'])} ${(i + 1) * 10}`} onClick={() => setAt(i)}>{(i + 1) * 10}{l[key] && <span className={`light ${short(l) ? 'bg-warn' : 'bg-good'}`} />}</button></td>
              {cols.map((c, n) => <td key={c.key} className={c.type === 'number' ? 'w-28 min-w-24' : c.type === 'select' ? 'min-w-52' : c.type === 'bool' ? 'w-16' : 'min-w-40'} onPaste={paste(i, n)}><Input f={c} form={l} set={(x) => setLine(i, x)} /></td>)}
              {goods && <td className="text-mute">{p?.uom}</td>}{goods && site && <td className={`end ${short(l) ? 'text-warn' : 'text-mute'}`}>{s ? <span className="num">{qty(s.free)}</span> : ''}</td>}{priced && <td className="end">{l[key] ? <span className={`num ${guess(l) ? 'text-mute' : ''}`}>{guess(l) && '≈ '}{money(value(l).net)}</span> : ''}</td>}</tr> })}</tbody></table></div>
          {!rows.length && <p className="text-mute p-6 text-center">{t(['لا توجد بنود بعد.', 'No items yet.'])}</p>}
          <div className="work-sum">{goods && <span>{t(['مجموع الكميات', 'Total quantity'])} <b className="num">{qty(sums.qty)}</b></span>}{priced && <><span>{t(['قبل الضريبة', 'Subtotal'])} <b className="num">{money(sums.net)}</b></span>{has('tax_id') && <><span>{t(['الضريبة', 'Tax'])} <b className="num">{money(sums.tax)}</b></span><span className="work-total">{t(['الإجمالي', 'Total'])} <b className="num">{rows.some(guess) && '≈ '}{money(sums.net + sums.tax)}</b> {form.currency}</span></>}</>}
            {ledger && <><span>{t(['مدين', 'Debit'])} <b className="num">{money(sums.debit)}</b></span><span>{t(['دائن', 'Credit'])} <b className="num">{money(sums.credit)}</b></span><span className={`work-total ${Math.abs(sums.debit - sums.credit) < 0.005 ? 'text-good' : 'text-bad'}`}>{t(['الفرق', 'Difference'])} <b className="num">{money(sums.debit - sums.credit)}</b></span></>}{!readOnly && <span className="ms-auto text-mute text-xs max-md:hidden">{t(['يمكن لصق صفوف من Excel مباشرة في الجدول', 'Rows copied from Excel can be pasted into the grid'])}</span>}</div>
        </section>
        {itabs.length > 0 && line?.[key] && <section className="card mt-4"><h2 className="sap-group">{t(['تفاصيل البند', 'Item details'])} <span className="num">{(cur + 1) * 10}</span> · {product(line) ? optLabel(product(line)!) : ''}</h2><Tabs label={['تفاصيل البند', 'Item details']} tabs={itabs} at={ihere!} go={setItab} />
          <div className="work-pane" role="tabpanel">{ihere === 'stock' ? <StockFacts s={stock[line.product_id]} uom={product(line)?.uom} /> : <dl className="facts">{([[['السعر', 'Price'], qty(price(line))], [['القيمة قبل الخصم', 'Gross value'], money(Number(line.qty || 0) * price(line))], [['الخصم', 'Discount'], `${qty(line.discount || 0)}%`], [['الصافي', 'Net'], money(v!.net)], [['الضريبة', 'Tax'], money(v!.tax)], [['الإجمالي', 'Total'], money(v!.net + v!.tax)]] as [Label, string][]).map(([l, x]) => <div key={l[1]}><dt>{t(l)}</dt><dd className="num">{x}</dd></div>)}{guess(line) && <div className="col-span-full text-mute">{t(['السعر تقديري من بطاقة الصنف، ويُحسم عند الحفظ حسب قوائم الأسعار والعقود.', 'Estimated from the item card; saving applies price lists and contracts.'])}</div>}</dl>}</div></section>}
      </fieldset>
    </form>
  )
}
