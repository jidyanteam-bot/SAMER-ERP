import { ArrowDownToLine, ChevronLeft, ChevronRight, Plus, Search, Trash2, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { ENUM, STATUS, api, money, nameOf, qty, query, saveFile, t, today, useApi, useLookups, useSend, whole, type Label, type Row } from './lib.tsx'

// ───────────── Small pieces ─────────────
export const Badge = ({ s }: { s: string }) => {
  const x = STATUS[s]
  const tone = { good: 'text-good', warn: 'text-warn', bad: 'text-bad', mute: 'text-mute', brand: 'text-brand' }[x?.[2] ?? 'mute']
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${tone}`}><span className="size-1.5 rounded-full bg-current" />{x ? t([x[0], x[1]]) : s}</span>
}
export const Alert = ({ error }: { error: unknown }) => (error ? <p role="alert" className="rounded-md border border-bad/40 bg-bad/10 text-bad px-3 py-2">{(error as Error).message}</p> : null)
export const Loading = () => <p className="text-mute p-6">{t(['جارٍ التحميل…', 'Loading…'])}</p>
export const Title = ({ children, actions, sub }: { children: ReactNode; actions?: ReactNode; sub?: ReactNode }) => (
  <header className="flex flex-wrap items-center gap-2 mb-4">
    <div className="me-auto"><h1 className="text-xl font-semibold">{children}</h1>{sub && <div className="text-mute mt-0.5">{sub}</div>}</div>{actions}
  </header>
)
export const Stat = ({ label, value, tone }: { label: Label; value: ReactNode; tone?: string }) => (
  <div className="card px-4 py-3"><div className="text-mute">{t(label)}</div><div className={`text-xl font-semibold mt-1 ${tone ?? ''}`}>{typeof value === 'string' && /^[-\d]/.test(value) ? <span className="num">{value}</span> : value}</div></div>
)

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose() }} className={`bg-card text-ink rounded-lg border border-line w-[calc(100vw-1.5rem)] ${wide ? 'max-w-5xl' : 'max-w-xl'} max-h-[92dvh]`}>
      <div className="flex items-center justify-between px-5 py-3 border-b border-line sticky top-0 bg-card z-20">
        <h2 className="text-base font-semibold">{title}</h2>
        <button onClick={onClose} aria-label={t(['إغلاق', 'Close'])} className="p-1.5 rounded hover:bg-hover"><X size={18} /></button>
      </div>
      <div className="p-5">{children}</div>
    </dialog>
  )
}

// ───────────── Tables ─────────────
export type Col = { key: string; label: Label; type?: 'money' | 'qty' | 'int' | 'status' | 'enum' | 'bool' | 'pct'; render?: (r: Row) => ReactNode }
const numeric = new Set(['money', 'qty', 'int', 'pct'])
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
  const cls = (c: Col) => (numeric.has(c.type ?? '') ? 'end' : '')
  return (
    <div className="overflow-x-auto">
      <table className="grid-table">
        <thead><tr>{cols.map((c) => <th key={c.key} className={cls(c)} style={cls(c) ? { textAlign: 'end' } : undefined}>{t(c.label)}</th>)}{actions && <th />}</tr></thead>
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
export function List({ url, cols, filters = [], onRow, actions, name }: { url: string; cols: Col[]; filters?: Filter[]; onRow?: (r: Row) => void; actions?: (r: Row) => ReactNode; name: string }) {
  const [q, setQ] = useState(''), [typed, setTyped] = useState(''), [page, setPage] = useState(0), [f, setF] = useState<Row>({}), [err, setErr] = useState<unknown>()
  useEffect(() => { const h = setTimeout(() => { setQ(typed); setPage(0) }, 250); return () => clearTimeout(h) }, [typed])
  const size = 25
  const [path, preset] = url.split('?')
  const link = (page: Row) => path + query({ ...Object.fromEntries(new URLSearchParams(preset)), q, ...f, ...page })
  const { data, error } = useApi(link({ limit: size, offset: page * size }), { placeholderData: (p: any) => p })
  const exportAll = async () => {
    try {
      const rows: Row[] = []
      for (;;) { const r = await api(link({ limit: 500, offset: rows.length })); rows.push(...r.rows); if (!r.rows.length || rows.length >= r.total) break }
      downloadCsv(name, cols, rows)
    } catch (e) { setErr(e) }
  }
  const total = data?.total ?? 0
  return (
    <section className="card">
      <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
        <label className="relative grow max-w-xs"><Search size={16} className="absolute start-2.5 top-2.5 text-mute" /><input className="field ps-8" type="search" placeholder={t(['بحث', 'Search'])} aria-label={t(['بحث', 'Search'])} value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
        {filters.map((x) => (
          <select key={x.key} className="field w-auto" aria-label={t(x.label)} value={f[x.key] ?? ''} onChange={(e) => { setF({ ...f, [x.key]: e.target.value }); setPage(0) }}>
            <option value="">{t(x.label)}: {t(['الكل', 'All'])}</option>
            {x.options.map((o) => <option key={o} value={o}>{STATUS[o] ? cellText(o) : ENUM[o] ? t(ENUM[o]!) : o}</option>)}
          </select>
        ))}
        <button className="btn ms-auto" onClick={exportAll}><ArrowDownToLine size={16} />{t(['تصدير CSV', 'Export CSV'])}</button>
      </div>
      {(error || err) ? <div className="p-3"><Alert error={error ?? err} /></div> : null}
      {data ? <Table cols={cols} rows={data.rows} onRow={onRow} actions={actions} /> : !error && <Loading />}
      {total > size && (
        <div className="flex items-center justify-between p-3 border-t border-line text-mute">
          <span className="num">{page * size + 1}–{Math.min(total, (page + 1) * size)} / {whole(total)}</span>
          <div className="flex gap-1.5">
            <button className="btn px-2" aria-label={t(['السابق', 'Previous'])} disabled={!page} onClick={() => setPage(page - 1)}><ChevronRight size={16} className="ltr:rotate-180" /></button>
            <button className="btn px-2" aria-label={t(['التالي', 'Next'])} disabled={(page + 1) * size >= total} onClick={() => setPage(page + 1)}><ChevronLeft size={16} className="ltr:rotate-180" /></button>
          </div>
        </div>
      )}
    </section>
  )
}

// ───────────── Forms ─────────────
export type Field = {
  key: string; label: Label; type?: 'text' | 'number' | 'date' | 'select' | 'bool' | 'textarea' | 'lines' | 'password' | 'month'
  options?: string[] | ((l: Record<string, Row[]>, form: Row) => Row[]) // enum keys, or rows from lookups
  valueKey?: string; required?: boolean; def?: any; full?: boolean; fields?: Field[]; min?: number; hint?: Label; placeholder?: Label
  show?: (form: Row) => boolean
  onPick?: (row: Row, line: Row) => Row // copy defaults from the chosen record
}
const optLabel = (o: Row) => [o.sku ?? o.code, nameOf(o)].filter(Boolean).join(' · ')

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
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi(Math.min(hi + 1, hits.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(hi - 1, 0)) }
          else if (e.key === 'Enter' && open) { e.preventDefault(); if (hits[hi]) choose(hits[hi]!) }
          else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false) }
        }} />
      {open && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 min-w-full w-max max-w-80 max-h-56 overflow-auto rounded-md border border-line bg-card shadow-lg py-1">
          {hits.map((o, i) => <li key={o[valueKey]} role="option" aria-selected={i === hi} onMouseDown={(e) => { e.preventDefault(); choose(o) }} onMouseEnter={() => setHi(i)} className={`px-3 py-1.5 cursor-pointer ${i === hi ? 'bg-hover' : ''}`}>{optLabel(o)}</li>)}
          {!hits.length && <li className="px-3 py-1.5 text-mute">{t(['لا نتائج', 'No matches'])}</li>}
        </ul>
      )}
    </div>
  )
}

function Input({ f, form, set, id }: { f: Field; form: Row; set: (patch: Row) => void; id?: string }) {
  const look = useLookups()
  const v = form[f.key]
  const label = t(f.label)
  if (f.type === 'select' && Array.isArray(f.options))
    return <select id={id} aria-label={label} className="field" value={v ?? ''} required={f.required} onChange={(e) => set({ [f.key]: e.target.value })}>{!f.required && <option value="">—</option>}{f.options.map((o) => <option key={o} value={o}>{ENUM[o] ? t(ENUM[o]!) : STATUS[o] ? cellText(o) : o}</option>)}</select>
  if (f.type === 'select') {
    const opts = look ? (f.options as Function)(look, form) as Row[] : []
    return <Combo id={id} label={label} options={opts} value={v} valueKey={f.valueKey ?? 'id'} required={f.required} onChange={(o) => set({ [f.key]: o ? o[f.valueKey ?? 'id'] : null, ...(o && f.onPick?.(o, form)) })} />
  }
  if (f.type === 'bool') return <input id={id} type="checkbox" className="size-4 accent-brand" checked={!!v} onChange={(e) => set({ [f.key]: e.target.checked })} />
  if (f.type === 'textarea') return <textarea id={id} className="field" value={v ?? ''} onChange={(e) => set({ [f.key]: e.target.value })} />
  const type = f.type ?? 'text'
  return <input id={id} aria-label={label} placeholder={f.placeholder && t(f.placeholder)} className={`field ${type === 'number' ? 'num text-end' : ''}`} type={type} step={type === 'number' ? 'any' : undefined} min={type === 'number' ? f.min ?? 0 : undefined} required={f.required} value={v ?? ''} onChange={(e) => set({ [f.key]: e.target.value })} />
}

const blank = (fields: Field[]): Row => Object.fromEntries(fields.map((f) => [f.key, f.type === 'lines' ? [blank(f.fields!)] : typeof f.def === 'function' ? f.def() : f.def ?? (f.type === 'bool' ? false : f.type === 'date' && f.required ? today() : f.type === 'select' && Array.isArray(f.options) && f.required ? f.options[0] : null)]))
const tidy = (fields: Field[], form: Row): Row => Object.fromEntries(fields.filter((f) => !f.show || f.show(form)).flatMap((f) => {
  const v = form[f.key]
  if (f.type === 'lines') return [[f.key, (v as Row[]).filter((l) => l[f.fields!.find((x) => x.required)!.key]).map((l) => tidy(f.fields!, l))]]
  return v === '' || v === null || v === undefined ? (f.type === 'number' ? [] : [[f.key, null]]) : [[f.key, v]]
}))

export function Form({ fields, initial, submit, onDone, action, method, transform, summary }: { fields: Field[]; initial?: Row; submit?: Label; onDone: (r: any) => void; action: string; method?: string; transform?: (b: Row) => unknown; summary?: (form: Row) => ReactNode }) {
  const [form, setForm] = useState<Row>(() => ({ ...blank(fields), ...Object.fromEntries(Object.entries(initial ?? {}).filter(([k]) => fields.some((f) => f.key === k))) }))
  const send = useSend(onDone)
  const uid = useId()
  const set = (patch: Row) => setForm((s) => ({ ...s, ...patch }))
  const setLine = (key: string, i: number, patch: Row) => setForm((s) => ({ ...s, [key]: s[key].map((l: Row, j: number) => (j === i ? { ...l, ...patch } : l)) }))
  return (
    <form className="grid sm:grid-cols-2 gap-x-4 gap-y-3" onSubmit={(e) => { e.preventDefault(); const b = tidy(fields, form); send.mutate({ path: action, method, body: transform ? transform(b) : b }) }}>
      {fields.filter((f) => !f.show || f.show(form)).map((f) => f.type === 'lines' ? (
        <fieldset key={f.key} className="sm:col-span-2 min-w-0">
          <legend className="font-medium mb-1.5">{t(f.label)}</legend>
          <div className="overflow-x-auto pb-1 has-[[role=listbox]]:pb-60">
            <table className="w-full min-w-max">
              <thead><tr className="text-mute">{f.fields!.map((x) => <th key={x.key} className="text-start font-normal pb-1 pe-2">{t(x.label)}</th>)}<th /></tr></thead>
              <tbody>{(form[f.key] as Row[]).map((l, i) => (
                <tr key={i}>{f.fields!.map((x) => <td key={x.key} className={`pe-2 pb-1.5 ${x.type === 'number' ? 'w-28' : x.type === 'select' ? 'min-w-48' : 'min-w-36'}`}><Input f={x} form={l} set={(p) => setLine(f.key, i, p)} /></td>)}
                  <td className="pb-1.5"><button type="button" className="p-2 text-mute hover:text-bad" aria-label={t(['حذف السطر', 'Remove line'])} onClick={() => set({ [f.key]: form[f.key].filter((_: Row, j: number) => j !== i) })}><Trash2 size={16} /></button></td></tr>
              ))}</tbody>
            </table>
          </div>
          <button type="button" className="btn" onClick={() => set({ [f.key]: [...form[f.key], blank(f.fields!)] })}><Plus size={16} />{t(['سطر جديد', 'Add line'])}</button>
        </fieldset>
      ) : (
        <div key={f.key} className={f.full || f.type === 'textarea' ? 'sm:col-span-2' : ''}>
          <label htmlFor={uid + f.key} className={`block mb-1 text-mute ${f.type === 'bool' ? 'sm:mt-0' : ''}`}>{t(f.label)}{f.required && f.type !== 'bool' && <span className="text-bad"> *</span>}</label>
          <Input f={f} form={form} set={set} id={uid + f.key} />
          {f.hint && <p className="text-mute text-xs mt-1">{t(f.hint)}</p>}
        </div>
      ))}
      {summary && <div className="sm:col-span-2">{summary(form)}</div>}
      <div className="sm:col-span-2 flex flex-col gap-2 mt-1"><Alert error={send.error} /><button className="btn btn-main justify-center" disabled={send.isPending}>{t(submit ?? ['حفظ', 'Save'])}</button></div>
    </form>
  )
}

/** Button for a state change; optionally asks for a few fields first. */
export function Action({ label, path, body, fields, main, bad, confirm, onDone, wide, initial, transform }: { label: Label; path: string; body?: Row; fields?: Field[]; main?: boolean; bad?: boolean; confirm?: Label; onDone?: (r: any) => void; wide?: boolean; initial?: Row; transform?: (b: Row) => unknown }) {
  const [open, setOpen] = useState(false)
  const send = useSend((r) => { setOpen(false); onDone?.(r) })
  const ask = !!(fields || confirm)
  return (
    <>
      <button className={`btn ${main ? 'btn-main' : ''} ${bad ? 'btn-bad' : ''}`} disabled={send.isPending} onClick={() => { send.reset(); ask ? setOpen(true) : send.mutate({ path, body }) }}>{t(label)}</button>
      {!ask && send.error && <Modal title={t(label)} onClose={() => send.reset()}><Alert error={send.error} /></Modal>}
      {open && <Modal title={t(label)} onClose={() => setOpen(false)} wide={wide}>
        {fields ? <Form fields={fields} initial={initial} action={path} submit={label} transform={transform} onDone={(r) => { setOpen(false); onDone?.(r) }} />
          : <div className="space-y-4"><p>{t(confirm!)}</p><Alert error={send.error} /><button className={`btn ${bad ? 'btn-bad' : 'btn-main'}`} disabled={send.isPending} onClick={() => send.mutate({ path, body })}>{t(label)}</button></div>}
      </Modal>}
    </>
  )
}

export type Resource = { title: Label; add?: Label; url: string; cols: Col[]; fields?: Field[]; write?: string | string[]; edit?: boolean | ((r: Row) => boolean); transform?: (b: Row) => unknown; filters?: Filter[]; to?: (r: Row) => string; wide?: boolean; idKey?: string; actions?: (r: Row) => ReactNode; extra?: ReactNode; note?: Label }
/** List + create/edit form for one kind of record, described by data. */
export function ResourcePage({ r, can }: { r: Resource; can: (p?: string) => boolean }) {
  const [edit, setEdit] = useState<Row | null>(null)
  const go = useNavigate()
  const writable = r.fields && [r.write].flat().some((p) => can(p))
  const editable = writable && r.edit !== false, open = typeof r.edit === 'function' ? (x: Row) => { if ((r.edit as (r: Row) => boolean)(x)) setEdit(x) } : setEdit
  const id = r.idKey ?? 'id'
  return (
    <>
      <Title sub={r.note && t(r.note)} actions={<>{r.extra}{writable && <button className="btn btn-main" onClick={() => setEdit({})}><Plus size={16} />{t(r.add ?? ['إضافة', 'New'])}</button>}</>}>{t(r.title)}</Title>
      <List key={r.url} url={r.url} cols={r.cols} filters={r.filters} name={r.url.slice(1).split('?')[0]!.replaceAll('/', '-')} onRow={r.to ? (x) => go(r.to!(x)) : editable ? open : undefined} actions={r.actions} />
      {edit && <Modal title={edit[id] ? t(['تعديل', 'Edit']) : t(r.add ?? ['إضافة', 'New'])} onClose={() => setEdit(null)} wide={r.wide}>
        <Form fields={r.fields!} initial={edit} action={r.url.split('?')[0] + (edit[id] ? `/${edit[id]}` : '')} method={edit[id] ? 'PUT' : 'POST'} transform={r.transform} onDone={(x) => { setEdit(null); if (r.to && x?.id && !edit[id]) go(r.to(x)) }} />
      </Modal>}
    </>
  )
}
