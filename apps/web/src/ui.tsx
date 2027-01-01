import { ChevronLeft, ChevronRight, Plus, Printer, Save, Search, Trash2, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { ENUM, STATUS, api, money, nameOf, qty, query, saveFile, t, today, unsaved, useApi, useLookups, useSend, whole, type Label, type Row } from './lib.tsx'
import { TX, codeOf } from './tx.ts'
import { OutputDialog, listSpec } from './output.tsx'
import { Work } from './work.tsx'

// ───────────── Small pieces ─────────────
export const Badge = ({ s }: { s: string }) => {
  const x = STATUS[s]
  const tone = { good: 'text-good', warn: 'text-warn', bad: 'text-bad', mute: 'text-mute', brand: 'text-brand' }[x?.[2] ?? 'mute']
  return <span className={`badge ${tone}`}><span className="size-1.5 rounded-full bg-current" />{x ? t([x[0], x[1]]) : s}</span>
}
export const Alert = ({ error }: { error: unknown }) => (error ? <p role="alert" className="rounded-md border border-bad/40 bg-bad/10 text-bad px-3 py-2">{(error as Error).message}</p> : null)
export const Loading = () => <p className="text-mute p-6">{t(['جارٍ التحميل…', 'Loading…'])}</p>
export const Title = ({ children, actions, sub }: { children: ReactNode; actions?: ReactNode; sub?: ReactNode }) => (
  <header className="sap-head"><div className="min-w-0 grow"><h1>{children}</h1>{sub && <div className="text-mute mt-0.5">{sub}</div>}</div>
    {actions && <div className="sap-bar">{actions}</div>}
  </header>
)

let answered = '' // the visit whose transaction code has already started its button
export const wasAnswered = (key: string) => answered === key
/** Starts a button on its own when the screen was opened with the transaction code that stands for it. */
export function usePress(name: string, run: () => void, path = '') {
  const loc = useLocation(), press = TX[new URLSearchParams(loc.search).get('t') ?? '']?.press, id = loc.state?.id
  useEffect(() => {
    if (press !== name || answered === loc.key || (id && !`${path}/`.includes(`/${id}/`))) return
    answered = loc.key; run()
  }, [loc.key, press, name])
}
export const On = ({ press, run }: { press: string; run: () => void }) => { usePress(press, run); return null }
export const Stat = ({ label, value, tone }: { label: Label; value: ReactNode; tone?: string }) => (
  <div className="card px-4 py-3.5"><div className="text-mute">{t(label)}</div><div className={`text-xl font-semibold mt-1 ${tone ?? ''}`}>{typeof value === 'string' && /^[-\d]/.test(value) ? <span className="num">{value}</span> : value}</div></div>
)

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose() }} className={`sap-window bg-bg text-ink w-[calc(100vw-1.5rem)] ${wide ? 'max-w-5xl' : 'max-w-xl'} max-h-[92dvh]`}>
      <div className="sap-caption sticky top-0 z-20">
        <h2>{title}</h2>
        <button onClick={onClose} aria-label={t(['إغلاق', 'Close'])}><X size={18} /></button>
      </div>
      <div className="p-5">{children}</div>
    </dialog>
  )
}

// ───────────── Tables ─────────────
export type Col = { key: string; label: Label; type?: 'money' | 'qty' | 'int' | 'status' | 'enum' | 'bool' | 'pct'; render?: (r: Row) => ReactNode; text?: (r: Row) => string | number | null | undefined; priced?: boolean } // text: what `render` says, for paper and files; priced: hidden on papers without prices
export const numeric = new Set(['money', 'qty', 'int', 'pct'])
export const cell = (c: Col, r: Row): ReactNode => {
  if (c.render) return c.render(r)
  const v = r[c.key]
  switch (c.type) {
    case 'money': return <span className={`num ${Number(v) < 0 ? 'text-bad' : ''}`}>{money(v)}</span>
    case 'qty': return <span className="num">{qty(v)}</span>
    case 'int': return <span className="num">{v ?? '—'}</span>
    case 'pct': return <span className="num">{qty(v)}%</span>
    case 'status': return <Badge s={v} />
    case 'enum': return ENUM[v] ? t(ENUM[v]!) : v
    case 'bool': return v ? t(['نعم', 'Yes']) : t(['لا', 'No'])
    default: { const s = nameOf(r, c.key) || '—'; return /^[\w./-]{1,24}$/.test(s) ? <span className="whitespace-nowrap">{s}</span> : s } // codes and dates stay on one line
  }
}
export function Table({ cols, rows, onRow, foot, actions }: { cols: Col[]; rows: readonly Row[]; onRow?: (r: Row) => void; foot?: Row; actions?: (r: Row) => ReactNode }) {
  if (!rows.length) return <p className="text-mute p-6 text-center">{t(['لا توجد بيانات', 'Nothing here yet'])}</p>
  const cls = (c: Col) => (numeric.has(c.type ?? '') ? 'end' : /number$|date$/.test(c.key) ? 'whitespace-nowrap' : '')
  return (
    <div className="overflow-x-auto">
      <table className="grid-table">
        <thead><tr>{cols.map((c) => <th key={c.key} className={cls(c)} style={cls(c) === 'end' ? { textAlign: 'end' } : undefined}>{t(c.label)}</th>)}{actions && <th />}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.id ?? r.code ?? ''}-${i}`} onClick={onRow && (() => onRow(r))} onKeyDown={onRow && ((e) => e.key === 'Enter' && e.target === e.currentTarget && onRow(r))} tabIndex={onRow && 0} className={onRow ? 'hover:bg-hover cursor-pointer focus-visible:outline-2 outline-brand -outline-offset-2' : ''}>
              {cols.map((c) => <td key={c.key} className={cls(c)}>{cell(c, r)}</td>)}
              {actions && <td className="end" onClick={(e) => e.stopPropagation()}><div className="flex justify-end gap-1.5">{actions(r)}</div></td>}
            </tr>
          ))}
        </tbody>
        {foot && <tfoot><tr className="font-semibold">{cols.map((c) => <td key={c.key} className={cls(c)} style={{ borderTop: '1px solid var(--line)' }}>{foot[c.key] === undefined ? '' : cell({ ...c, render: undefined }, foot)}</td>)}{actions && <td />}</tr></tfoot>}
      </table>
    </div>
  )
}
export function downloadCsv(name: string, cols: Col[], rows: readonly Row[]) {
  // leading = + - @ would run as a formula in a spreadsheet
  const esc = (v: any) => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`; return `"${s.replaceAll('"', '""')}"` }
  const text = '\ufeff' + [cols.map((c) => esc(t(c.label))), ...rows.map((r) => cols.map((c) => esc(c.type === 'enum' && ENUM[r[c.key]] ? t(ENUM[r[c.key]]!) : c.type === 'status' && STATUS[r[c.key]] ? cellText(r[c.key]) : nameOf(r, c.key))))].map((l) => l.join(',')).join('\r\n')
  void saveFile(`${name}-${today()}.csv`, text, 'text/csv')
}
const cellText = (s: string) => t([STATUS[s]![0], STATUS[s]![1]])

export type Filter = { key: string; label: Label; options: string[] }
/** Server-side searched, filtered and paged list. */
export function List({ url, cols, filters = [], preset: given = {}, onRow, actions, name, title }: { title?: Label; url: string; cols: Col[]; filters?: Filter[]; preset?: Row; onRow?: (r: Row) => void; actions?: (r: Row) => ReactNode; name: string }) {
  const asked = new URLSearchParams(useLocation().search).get('q') ?? ''
  const [q, setQ] = useState(asked), [typed, setTyped] = useState(asked), [page, setPage] = useState(0), [f, setF] = useState<Row>(given), [err, setErr] = useState<unknown>()
  useEffect(() => { setTyped(asked); setQ(asked) }, [asked])
  useEffect(() => { const h = setTimeout(() => { setQ(typed); setPage(0) }, 250); return () => clearTimeout(h) }, [typed])
  const size = 25
  const [path, preset] = url.split('?')
  const link = (page: Row) => path + query({ ...Object.fromEntries(new URLSearchParams(preset)), q, ...f, ...page })
  const { data, error } = useApi(link({ limit: size, offset: page * size }), { placeholderData: (p: any) => p })
  const [out, setOut] = useState<Row[] | null>(null), [reading, setReading] = useState(false)
  const readAll = async () => {
    setReading(true); setErr(undefined)
    try {
      const rows: Row[] = []
      for (;;) { const r = await api(link({ limit: 500, offset: rows.length })); rows.push(...r.rows); if (!r.rows.length || rows.length >= r.total) break }
      setOut(rows)
    } catch (e) { setErr(e) } finally { setReading(false) }
  }
  const total = data?.total ?? 0
  return (
    <section className="card">
      <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
        <label className="relative grow max-w-xs"><Search size={16} className="absolute start-2 top-1/2 -translate-y-1/2 text-mute" /><input className="field ps-8" type="search" placeholder={t(['بحث', 'Search'])} aria-label={t(['بحث', 'Search'])} value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
        {filters.map((x) => (
          <select key={x.key} className="field w-auto" aria-label={t(x.label)} value={f[x.key] ?? ''} onChange={(e) => { setF({ ...f, [x.key]: e.target.value }); setPage(0) }}>
            <option value="">{t(x.label)}: {t(['الكل', 'All'])}</option>
            {x.options.map((o) => <option key={o} value={o}>{STATUS[o] ? cellText(o) : ENUM[o] ? t(ENUM[o]!) : o}</option>)}
          </select>
        ))}
        <button data-output className="btn ms-auto" disabled={reading} onClick={readAll}><Printer size={16} />{t(['طباعة وتصدير', 'Print / export'])}</button>
      </div>
      {out && <OutputDialog code={TX[new URLSearchParams(location.search).get('t') ?? '']?.code ?? codeOf(location.pathname.slice(1), 'go') ?? 'LIST'} title={title ?? ['قائمة', 'List']} name={name} csv={() => downloadCsv(name, cols, out)} onClose={() => setOut(null)}
        build={() => [listSpec(title ?? ['قائمة', 'List'], cols, out, [[['بحث', 'Search'], q], ...filters.filter((x) => f[x.key]).map((x): [Label, any] => [x.label, STATUS[f[x.key]] ? cellText(f[x.key]) : ENUM[f[x.key]] ? t(ENUM[f[x.key]]!) : f[x.key]]), [['عدد السجلات', 'Records'], whole(out.length)]])]} />}
      {(error || err) ? <div className="p-3"><Alert error={error ?? err} /></div> : null}
      {data ? <Table cols={cols} rows={data.rows} onRow={onRow} actions={actions} /> : !error && <Loading />}
      {total > size && (
        <div className="flex items-center justify-between p-3 border-t border-line text-mute">
          <span className="num">{page * size + 1}–{Math.min(total, (page + 1) * size)} / {whole(total)}</span>
          <div className="flex gap-1.5">
            <button className="hidden" tabIndex={-1} data-page="first" disabled={!page} onClick={() => setPage(0)} /><button className="hidden" tabIndex={-1} data-page="last" disabled={(page + 1) * size >= total} onClick={() => setPage(Math.ceil(total / size) - 1)} />
            <button className="btn px-2" data-page="prev" aria-label={t(['السابق', 'Previous'])} disabled={!page} onClick={() => setPage(page - 1)}><ChevronRight size={16} className="ltr:rotate-180" /></button>
            <button className="btn px-2" data-page="next" aria-label={t(['التالي', 'Next'])} disabled={(page + 1) * size >= total} onClick={() => setPage(page + 1)}><ChevronLeft size={16} className="ltr:rotate-180" /></button>
          </div>
        </div>
      )}
    </section>
  )
}

// ───────────── Forms ─────────────
export type Field = {
  key: string; label: Label; type?: 'text' | 'number' | 'date' | 'select' | 'bool' | 'textarea' | 'lines' | 'password' | 'month' | 'hidden' | 'suggest' // suggest: free text with proposals
  options?: string[] | ((l: Record<string, Row[]>, form: Row) => Row[]) // enum keys, or rows from lookups
  valueKey?: string; required?: boolean; def?: any; full?: boolean; fields?: Field[]; min?: number; hint?: Label; placeholder?: Label
  show?: (form: Row) => boolean
  valueLabels?: Record<string, Label> // other words for the options than the usual ones
  onPick?: (row: Row, line: Row) => Row // copy defaults from the chosen record
}
export const optLabel = (o: Row) => [o.sku ?? o.code, nameOf(o)].filter(Boolean).join(' · ')

/** Type-to-filter picker; stays usable with thousands of records. */
function Combo({ id, options, value, valueKey, onChange, required, label }: { id?: string; options: Row[]; value: any; valueKey: string; onChange: (r: Row | null) => void; required?: boolean; label: string }) {
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [hi, setHi] = useState(0)
  const listId = useId()
  const cur = options.find((o) => o[valueKey] === value)
  const hits = options.filter((o) => optLabel(o).toLowerCase().includes(q.trim().toLowerCase())).slice(0, 50)
  const choose = (o: Row | null) => { onChange(o); setOpen(false); setQ('') }
  return (
    <div className="relative">
      <input id={id} role="combobox" aria-expanded={open} aria-controls={listId} aria-label={label} autoComplete="off" className="field" required={required} placeholder={t(['اختر…', 'Choose…'])}
        value={open ? q : cur ? optLabel(cur) : ''} onFocus={() => { setOpen(true); setHi(0) }} onBlur={() => { setOpen(false); setQ('') }}
        onChange={(e) => { setQ(e.target.value); setHi(0); setOpen(true); if (!e.target.value) onChange(null) }}
        onKeyDown={(e) => {
          if (e.key === 'F4') { e.preventDefault(); setOpen(!open) }
          else if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi(Math.min(hi + 1, hits.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(hi - 1, 0)) }
          else if (e.key === 'Enter' && open) { e.preventDefault(); if (hits[hi]) choose(hits[hi]!) }
          else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false) }
        }} />
      {open && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 min-w-full w-max max-w-80 max-h-56 overflow-auto rounded-xl border border-line bg-card shadow-lg py-1">
          {hits.map((o, i) => <li key={o[valueKey]} role="option" aria-selected={i === hi} onMouseDown={(e) => { e.preventDefault(); choose(o) }} onMouseEnter={() => setHi(i)} className={`px-3 py-1.5 cursor-pointer ${i === hi ? 'bg-hover' : ''}`}>{optLabel(o)}</li>)}
          {!hits.length && <li className="px-3 py-1.5 text-mute">{t(['لا نتائج', 'No matches'])}</li>}
        </ul>
      )}
    </div>
  )
}

function Suggest({ id, f, v, onChange }: { id?: string; f: Field; v: any; onChange: (v: string) => void }) {
  const list = useId(), { data } = useApi<string[]>('/me/categories'), all = [...new Set([...(f.options as string[]), ...(data ?? [])])]
  return <><input id={id} aria-label={t(f.label)} className="field" list={list} required={f.required} value={v ?? ''} onChange={(e) => onChange(e.target.value)} /><datalist id={list}>{all.map((o) => <option key={o} value={o} />)}</datalist></>
}
export function Input({ f, form, set, id }: { f: Field; form: Row; set: (patch: Row) => void; id?: string }) {
  const look = useLookups()
  const v = form[f.key]
  const label = t(f.label)
  if (f.type === 'suggest') return <Suggest id={id} f={f} v={v} onChange={(x) => set({ [f.key]: x })} />
  if (f.type === 'select' && Array.isArray(f.options))
    return <select id={id} aria-label={label} className="field" value={v ?? ''} required={f.required} onChange={(e) => set({ [f.key]: e.target.value })}>{!f.required && <option value="">—</option>}{f.options.map((o) => <option key={o} value={o}>{f.valueLabels?.[o] ? t(f.valueLabels[o]) : ENUM[o] ? t(ENUM[o]!) : STATUS[o] ? cellText(o) : o}</option>)}</select>
  if (f.type === 'select') {
    const opts = look ? (f.options as Function)(look, form) as Row[] : []
    return <Combo id={id} label={label} options={opts} value={v} valueKey={f.valueKey ?? 'id'} required={f.required} onChange={(o) => set({ [f.key]: o ? o[f.valueKey ?? 'id'] : null, ...(o && f.onPick?.(o, form)) })} />
  }
  if (f.type === 'bool') return <input id={id} type="checkbox" className="size-4 accent-brand" checked={!!v} onChange={(e) => set({ [f.key]: e.target.checked })} />
  if (f.type === 'textarea') return <textarea id={id} className="field" value={v ?? ''} onChange={(e) => set({ [f.key]: e.target.value })} />
  const type = f.type ?? 'text'
  return <input id={id} aria-label={label} placeholder={f.placeholder && t(f.placeholder)} className={`field ${type === 'number' ? 'num text-end' : ''}`} type={type} step={type === 'number' ? 'any' : undefined} min={type === 'number' ? f.min ?? 0 : undefined} required={f.required} value={v ?? ''} onChange={(e) => set({ [f.key]: e.target.value })} />
}

/** Columns of a line table; hidden ones only travel along, such as the id of the line being changed. */
export const shown = (f: Field) => f.fields!.filter((x) => x.type !== 'hidden')
export const blank = (fields: Field[]): Row => Object.fromEntries(fields.map((f) => [f.key, f.type === 'lines' ? [blank(f.fields!)] : typeof f.def === 'function' ? f.def() : f.def ?? (f.type === 'bool' ? false : f.type === 'date' && f.required ? today() : f.type === 'select' && Array.isArray(f.options) && f.required ? f.options[0] : null)]))
export const tidy = (fields: Field[], form: Row): Row => Object.fromEntries(fields.filter((f) => !f.show || f.show(form)).flatMap((f) => {
  const v = form[f.key]
  if (f.type === 'lines') return [[f.key, (v as Row[]).filter((l) => l[f.fields!.find((x) => x.required)!.key]).map((l) => tidy(f.fields!, l))]]
  return v === '' || v === null || v === undefined ? (f.type === 'number' ? [] : [[f.key, null]]) : [[f.key, v]]
}))

export function Form({ fields, initial, readOnly, submit, onDone, action, method, transform, summary }: { fields: Field[]; initial?: Row; readOnly?: boolean; submit?: Label; onDone: (r: any) => void; action: string; method?: string; transform?: (b: Row) => unknown; summary?: (form: Row) => ReactNode }) {
  const [form, setForm] = useState<Row>(() => ({ ...blank(fields), ...Object.fromEntries(Object.entries(initial ?? {}).filter(([k]) => fields.some((f) => f.key === k))) }))
  const send = useSend(onDone)
  const uid = useId(), me = useRef({})
  useEffect(() => () => { if (unsaved.form === me.current) unsaved.form = null }, [])
  const set = (patch: Row) => { unsaved.form = me.current; setForm((s) => ({ ...s, ...patch })) }
  const setLine = (key: string, i: number, patch: Row) => setForm((s) => ({ ...s, [key]: s[key].map((l: Row, j: number) => (j === i ? { ...l, ...patch } : l)) }))
  return (
    <form data-save={!readOnly || undefined} onSubmit={(e) => { e.preventDefault(); const b = tidy(fields, form); send.mutate({ path: action, method, body: transform ? transform(b) : b }) }}>
      <fieldset disabled={readOnly} className="grid sm:grid-cols-2 gap-x-6 gap-y-2 min-w-0">
      {fields.filter((f) => !f.show || f.show(form)).map((f) => f.type === 'lines' ? (
        <fieldset key={f.key} className="sm:col-span-2 min-w-0">
          <legend className="font-medium mb-1.5">{t(f.label)}</legend>
          <div className="overflow-x-auto pb-1 has-[[role=listbox]]:pb-60">
            <table className="w-full">
              <thead><tr className="text-mute">{shown(f).map((x) => <th key={x.key} className="text-start font-normal pb-1 pe-2">{t(x.label)}</th>)}<th /></tr></thead>
              <tbody>{(form[f.key] as Row[]).map((l, i) => (
                <tr key={i}>{shown(f).map((x) => <td key={x.key} className={`pe-2 pb-1.5 ${x.type === 'number' ? 'w-28 min-w-24' : x.type === 'select' ? 'min-w-48' : 'min-w-36'}`}><Input f={x} form={l} set={(p) => setLine(f.key, i, p)} /></td>)}
                  <td className="pb-1.5"><button type="button" className="p-2 text-mute hover:text-bad" aria-label={t(['حذف السطر', 'Remove line'])} onClick={() => set({ [f.key]: form[f.key].filter((_: Row, j: number) => j !== i) })}><Trash2 size={16} /></button></td></tr>
              ))}</tbody>
            </table>
          </div>
          <button type="button" className="btn" onClick={() => set({ [f.key]: [...form[f.key], blank(f.fields!)] })}><Plus size={16} />{t(['سطر جديد', 'Add line'])}</button>
        </fieldset>
      ) : (
        <div key={f.key} className={`sap-field ${f.full || f.type === 'textarea' ? 'sm:col-span-2' : ''}`}>
          <label htmlFor={uid + f.key}>{t(f.label)}{f.required && f.type !== 'bool' && <span className="text-bad"> *</span>}</label>
          <div className="min-w-0"><Input f={f} form={form} set={set} id={uid + f.key} />
            {f.hint && <p className="text-mute text-xs mt-1">{t(f.hint)}</p>}</div>
        </div>
      ))}
      {summary && <div className="sm:col-span-2">{summary(form)}</div>}
      {!readOnly && <div className="sm:col-span-2 flex flex-col items-start gap-2 mt-1"><Alert error={send.error} /><button className="btn btn-main" disabled={send.isPending}><Save size={15} />{t(submit ?? ['حفظ', 'Save'])}</button></div>}
      </fieldset>
    </form>
  )
}

/** Button for a state change; optionally asks for a few fields first. */
export function Action({ label, path, method, body, fields, main, bad, confirm, onDone, wide, initial, transform }: { label: Label; path: string; method?: string; body?: Row; fields?: Field[]; main?: boolean; bad?: boolean; confirm?: Label; onDone?: (r: any) => void; wide?: boolean; initial?: Row; transform?: (b: Row) => unknown }) {
  const [open, setOpen] = useState(false), ask = !!(fields || confirm)
  const send = useSend((r) => { setOpen(false); onDone?.(r) })
  usePress(label[1], () => { send.reset(); setOpen(true) }, path) // a code never posts by itself: it always asks first
  return (
    <>
      <button className={`btn ${main ? 'btn-main' : ''} ${bad ? 'btn-bad' : ''}`} disabled={send.isPending} onClick={() => { send.reset(); ask ? setOpen(true) : send.mutate({ path, method, body }) }}>{t(label)}</button>
      {!ask && !open && send.error && <Modal title={t(label)} onClose={() => send.reset()}><Alert error={send.error} /></Modal>}
      {open && <Modal title={t(label)} onClose={() => setOpen(false)} wide={wide}>
        {fields ? <Form fields={fields} initial={initial} action={path} method={method} submit={method === 'PUT' ? undefined : label} transform={body ? (b) => ({ ...body, ...((transform ? transform(b) : b) as Row) }) : transform} onDone={(r) => { setOpen(false); onDone?.(r) }} />
          : <div className="space-y-4"><p>{t(confirm ?? ['تنفيذ هذه العملية؟', 'Carry out this step?'])}</p><Alert error={send.error} /><button className={`btn ${bad ? 'btn-bad' : 'btn-main'}`} disabled={send.isPending} onClick={() => send.mutate({ path, method, body })}>{t(label)}</button></div>}
      </Modal>}
    </>
  )
}

export type Resource = { title: Label; add?: Label; url: string; cols: Col[]; fields?: Field[]; editFields?: Field[]; write?: string | string[]; edit?: boolean | ((r: Row) => boolean); transform?: (b: Row) => unknown; filters?: Filter[]; to?: (r: Row) => string; form?: boolean; wide?: boolean; idKey?: string; actions?: (r: Row) => ReactNode; extra?: ReactNode; note?: Label }
/** List, and the form to create, change or display one record, described by data. The address says which: ?t=<transaction code>. */
export function ResourcePage({ k, r, can }: { k: string; r: Resource; can: (p?: string) => boolean }) {
  const go = useNavigate(), loc = useLocation(), id = r.idKey ?? 'id'
  const tx = TX[new URLSearchParams(loc.search).get('t') ?? ''], mode = tx?.path === k && ['new', 'edit', 'show'].includes(tx.mode) ? tx.mode : null, row = loc.state?.row as Row | undefined
  const writable = !!r.fields && [r.write].flat().some((p) => can(p)), changeable = (x: Row) => writable && (typeof r.edit === 'function' ? r.edit(x) : r.edit !== false)
  const code = { new: codeOf(k, 'new'), edit: codeOf(k, 'edit'), show: codeOf(k, 'show') }
  const open = (x: Row) => { const c = changeable(x) ? code.edit : code.show; if (c) go(`/${k}?t=${encodeURIComponent(c)}`, { state: { row: x } }) }
  if (mode && mode !== 'new' && !row) return <Navigate replace to={`/tx${loc.search}`} />
  const locked = mode === 'show' || (mode === 'edit' && !changeable(row!)), leave = () => (history.state?.idx > 0 ? go(-1) : go(`/${k}`, { replace: true }))
  return (
    <>
      {mode && r.fields && <><Title>{t(tx!.title)}{row && <> · {row.number ?? row.code ?? row.sku ?? nameOf(row)}</>}</Title>
        {mode === 'edit' && locked && <p role="status" className="card p-3 mb-3 text-warn">{t(writable ? ['هذا السجل للعرض فقط: حالته الحالية لا تسمح بتغييره.', 'Display only: the current status of this record does not allow changes.'] : ['هذا السجل للعرض فقط: لا تملك صلاحية تغييره.', 'Display only: you are not authorized to change it.'])}</p>}
        {mode === 'new' && !writable ? <Alert error={new Error(t(['لا تملك صلاحية هذه العملية', 'You are not authorized for this transaction']))} /> : r.wide && ((mode !== 'new' && r.editFields) || r.fields).some((f) => f.type === 'lines') ? <Work key={loc.key} kind={k} fields={(mode !== 'new' && r.editFields) || r.fields} initial={row ?? { ...tx!.init, ...(loc.state as any)?.init }} readOnly={locked} action={r.url.split('?')[0] + (row ? `/${row[id]}` : '')} method={row ? 'PUT' : 'POST'} transform={r.transform} onDone={(x) => { if (r.to && x?.id && !row) go(r.to(x), { replace: true }); else leave() }} /> : <section className={`card p-4 ${r.wide ? '' : 'max-w-4xl'}`}>
          <Form key={loc.key} fields={(mode !== 'new' && r.editFields) || r.fields} initial={row ?? { ...tx!.init, ...(loc.state as any)?.init }} readOnly={locked} action={r.url.split('?')[0] + (row ? `/${row[id]}` : '')} method={row ? 'PUT' : 'POST'} transform={r.transform} onDone={(x) => { if (r.to && x?.id && !row) go(r.to(x), { replace: true }); else leave() }} /></section>}</>}
      <div className={mode ? 'hidden' : ''}>
        <Title sub={r.note && t(r.note)} actions={<>{writable && code.new && <button className="btn btn-main" onClick={() => go(`/${k}?t=${encodeURIComponent(code.new!)}`)}><Plus size={15} />{t(r.add ?? ['إضافة', 'New'])}</button>}{r.extra}</>}>{t(r.title)}</Title>
        <List key={r.url} title={r.title} url={r.url} cols={r.cols} filters={r.filters} name={r.url.slice(1).split('?')[0]!.replaceAll('/', '-')} onRow={r.to ? (x) => go(r.to!(x)) : code.edit || code.show ? open : undefined} actions={r.actions} />
      </div>
    </>
  )
}
