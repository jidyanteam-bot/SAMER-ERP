import { Play, Plus, X } from 'lucide-react'
import { useContext, useState } from 'react'
import { ENUM, STATUS, UserContext, api, t, useApi, useCan, useSend, type Label, type Row } from '../lib.tsx'
import { Action, Alert, Loading, Table, Title, type Col } from '../ui.tsx'
import { Output } from '../output.tsx'
import { Bars } from './parts.tsx'
import { Card } from './supply.tsx'

const HOW: Record<string, Label> = { sum: ['مجموع', 'Sum of'], avg: ['متوسط', 'Average'], min: ['أقل', 'Lowest'], max: ['أعلى', 'Highest'], count: ['عدد', 'Count of'] }
const OPS: Record<string, Label> = { is: ['يساوي', 'is'], not: ['لا يساوي', 'is not'], has: ['يحتوي', 'contains'], gte: ['من', 'at least'], lte: ['حتى', 'at most'] }
const PERIOD: Record<string, Label> = { day: ['باليوم', 'by day'], month: ['بالشهر', 'by month'], quarter: ['بالربع', 'by quarter'], year: ['بالسنة', 'by year'] }
const FIRST: Record<string, Row> = { sales: { group: ['partner'], values: [{ key: 'net', how: 'sum' }] }, purchases: { group: ['partner'], values: [{ key: 'net', how: 'sum' }] }, stock: { group: ['product'], values: [{ key: 'qty_in', how: 'sum' }, { key: 'qty_out', how: 'sum' }] }, ledger: { group: ['account'], values: [{ key: 'net', how: 'sum' }] }, payroll: { group: ['department'], values: [{ key: 'net', how: 'sum' }] }, tickets: { group: ['assignee'], values: [{ key: 'tickets', how: 'sum' }] } }
const fresh = (source: string): Row => ({ source, from: `${new Date().getFullYear()}-01-01`, to: '', period: 'month', filters: [], ...structuredClone(FIRST[source]) })
const word = (v: any) => (v == null ? '—' : ENUM[v] ? t(ENUM[v]!) : STATUS[v] ? t([STATUS[v]![0], STATUS[v]![1]]) : v === 'income' ? t(['إيراد', 'Income']) : String(v))

/** Build a report by choosing: what to look at, by what to group it, and which numbers. */
export function ReportBuilder() {
  const { data: sources, error } = useApi<Row[]>('/report-builder/sources'), { data: saved } = useApi<Row[]>('/saved-reports'), [q, setQ] = useState<Row>(), [open, setOpen] = useState<Row>()
  const [out, setOut] = useState<{ q: Row; r: Row }>(), [err, setErr] = useState<unknown>(), [busy, setBusy] = useState(false), can = useCan(), me = useContext(UserContext), del = useSend(() => setOpen(undefined))
  if (!sources) return error ? <Alert error={error} /> : <Loading />
  if (!sources.length) return <p className="text-mute">{t(['لا توجد بيانات تملك صلاحية عرضها.', 'There is no data you may see.'])}</p>
  const d = q ?? fresh(sources[0]!.key), s = sources.find((x) => x.key === d.source)!, col = (k: string, from = s) => from.cols.find((c: Row) => c.key === k), numbers = s.cols.filter((c: Row) => c.kind === 'number')
  const set = (p: Row) => setQ({ ...d, ...p }), body = (x: Row) => ({ ...x, from: x.from || null, to: x.to || null, group: x.group.filter(Boolean), filters: x.filters.filter((f: Row) => f.value !== '') })
  const run = async (x: Row) => { setBusy(true); setErr(undefined); try { setOut({ q: x, r: await api('/report-builder/run', 'POST', body(x)) }) } catch (e) { setOut(undefined); setErr(e) } finally { setBusy(false) } }
  const load = (r: Row) => { const x = { filters: [], from: '', to: '', period: 'month', ...r.definition }; setOpen(r); setQ(x); void run(x) }
  const from = out && sources.find((x) => x.key === out.q.source)!, groups: string[] = out?.q.group.filter(Boolean) ?? [], name = (v: Row) => `${t(HOW[v.how]!)} ${t(col(v.key, from)!.label)}`
  const cols: Col[] = out ? [...groups.map((g, i): Col => ({ key: `g${i}`, label: col(g, from)!.label, render: (r) => word(r[`g${i}`]) })), ...out.q.values.map((v: Row, i: number): Col => ({ key: `v${i}`, label: [`${HOW[v.how]![0]} ${col(v.key, from)!.label[0]}`, `${HOW[v.how]![1]} ${col(v.key, from)!.label[1]}`], type: v.how === 'count' ? 'int' : /qty|hours|tickets|rating/.test(v.key) ? 'qty' : 'money' }))] : []
  const pick = (value: any, onChange: (v: string) => void, list: [string, Label][], label: Label) => <select className="field w-auto" aria-label={t(label)} value={value} onChange={(e) => onChange(e.target.value)}>{list.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select>
  const swap = (key: string, i: number, p: any) => set({ [key]: d[key].map((x: any, j: number) => (j === i ? (typeof p === 'string' ? p : { ...x, ...p }) : x)) }), drop = (key: string, i: number) => <button className="p-1.5 text-mute hover:text-bad" aria-label={t(['إزالة', 'Remove'])} onClick={() => set({ [key]: d[key].filter((_: any, j: number) => j !== i) })}><X size={15} /></button>
  const every = s.cols.map((c: Row) => [c.key, c.label]) as [string, Label][], save = [{ key: 'name', label: ['اسم التقرير', 'Report name'] as Label, required: true }, { key: 'shared', label: ['متاح لزملائي (لمن يملك الصلاحية)', 'For my colleagues too (those with the permission)'] as Label, type: 'bool' as const }]
  return (
    <>
      <div className="no-print"><Title sub={open && <>{open.name}{!open.mine && ` · ${open.author}`}</>} actions={<>
        <Action label={['حفظ باسم', 'Save as']} path="/saved-reports" fields={save} transform={(b) => ({ ...b, definition: body(d) })} onDone={setOpen} />
        {open && (open.user_id === me.id || can('admin:write')) && <><Action label={['حفظ التعديل', 'Save changes']} path={`/saved-reports/${open.id}`} method="PUT" body={{ name: open.name, shared: open.shared, definition: body(d) }} /><button className="btn btn-bad" onClick={() => { if (confirm(t([`حذف التقرير «${open.name}»؟`, `Delete the report “${open.name}”?`]))) del.mutate({ path: `/saved-reports/${open.id}/delete` }) }}>{t(['حذف التقرير', 'Delete report'])}</button></>}
      </>}>{t(['منشئ التقارير', 'Report builder'])}</Title></div>
      {!!saved?.length && <div className="flex flex-wrap gap-2 mb-4 no-print" role="group" aria-label={t(['التقارير المحفوظة', 'Saved reports'])}>{saved.map((r) => <button key={r.id} className="pill" aria-pressed={open?.id === r.id} onClick={() => load(r)}>{r.name}</button>)}</div>}
      <section className="card p-4 space-y-3 no-print" id="builder">
        <div className="flex flex-wrap items-center gap-2"><b className="w-24 font-medium">{t(['البيانات', 'Data'])}</b>{pick(d.source, (v) => setQ(fresh(v)), sources.map((x) => [x.key, x.label]), ['البيانات', 'Data'])}<span>{t(['من', 'from'])}</span><input type="date" className="field w-auto" aria-label={t(['من تاريخ', 'From date'])} value={d.from ?? ''} onChange={(e) => set({ from: e.target.value })} /><span>{t(['إلى', 'to'])}</span><input type="date" className="field w-auto" aria-label={t(['إلى تاريخ', 'To date'])} value={d.to ?? ''} onChange={(e) => set({ to: e.target.value })} /></div>
        <div className="flex flex-wrap items-center gap-2"><b className="w-24 font-medium">{t(['مجمّعة حسب', 'Grouped by'])}</b>{d.group.map((g: string, i: number) => <span key={i} className="inline-flex items-center">{pick(g, (v) => swap('group', i, v), every, ['التجميع', 'Group'])}{drop('group', i)}</span>)}{d.group.includes('date') && pick(d.period, (v) => set({ period: v }), Object.entries(PERIOD), ['الفترة', 'Period'])}{d.group.length < 3 && <button className="btn" onClick={() => set({ group: [...d.group, every.find(([k]) => !d.group.includes(k))![0]] })}><Plus size={15} />{t(['تجميع', 'Group'])}</button>}</div>
        <div className="flex flex-wrap items-center gap-2"><b className="w-24 font-medium">{t(['الأرقام', 'Numbers'])}</b>{d.values.map((v: Row, i: number) => <span key={i} className="inline-flex items-center gap-1">{pick(v.how, (how) => swap('values', i, how === 'count' || col(v.key)!.kind === 'number' ? { how } : { how, key: numbers[0]!.key }), Object.entries(HOW), ['الحساب', 'Calculation'])}{pick(v.key, (key) => swap('values', i, { key }), v.how === 'count' ? every : numbers.map((c: Row) => [c.key, c.label]), ['الرقم', 'Number'])}{d.values.length > 1 && drop('values', i)}</span>)}{d.values.length < 6 && <button className="btn" onClick={() => set({ values: [...d.values, { key: numbers[0]!.key, how: 'sum' }] })}><Plus size={15} />{t(['رقم', 'Number'])}</button>}</div>
        <div className="flex flex-wrap items-center gap-2"><b className="w-24 font-medium">{t(['بشرط', 'Only where'])}</b>{d.filters.map((f: Row, i: number) => <span key={i} className="inline-flex items-center gap-1">{pick(f.key, (key) => swap('filters', i, { key }), every, ['العمود', 'Column'])}{pick(f.op, (op) => swap('filters', i, { op }), Object.entries(OPS), ['الشرط', 'Condition'])}<input className="field w-36" aria-label={t(['القيمة', 'Value'])} value={f.value} onChange={(e) => swap('filters', i, { value: e.target.value })} />{drop('filters', i)}</span>)}{d.filters.length < 8 && <button className="btn" onClick={() => set({ filters: [...d.filters, { key: every[1]![0], op: 'has', value: '' }] })}><Plus size={15} />{t(['شرط', 'Condition'])}</button>}</div>
        <button className="btn btn-main" disabled={busy} onClick={() => void run(d)}><Play size={15} />{t(['عرض التقرير', 'Run report'])}</button>
      </section>
      <div className="mt-3"><Alert error={err ?? del.error} /></div>
      {out && <Card title={[`${from!.label[0]}: ${out.r.groups} نتيجة`, `${from!.label[1]}: ${out.r.groups} results`]} side={<span className="flex gap-2 no-print"><Output code="SQ01" title={['تقرير مخصص', 'Custom report']} name={open?.name ?? 'report'} build={() => ({ title: open ? [open.name, open.name] : from!.label, plain: true, meta: [[['من', 'From'], out.q.from], [['إلى', 'To'], out.q.to]], tables: [{ cols, rows: out.r.rows, foot: groups.length ? out.r.totals : undefined }] })} /></span>}>
        {groups.length > 0 && out.r.rows.length > 1 && <Bars title={`${name(out.q.values[0])} — ${groups.map((g) => t(col(g, from)!.label)).join(' / ')}${out.r.rows.length > 15 ? ` (${t(['أول 15', 'first 15'])})` : ''}`} data={out.r.rows.slice(0, 15).map((r: Row) => ({ label: groups.map((_, i) => word(r[`g${i}`])).join(' / '), value: Number(r.v0) }))} />}
        <Table rows={out.r.rows} cols={cols} foot={groups.length ? out.r.totals : undefined} />
        {out.r.groups > out.r.rows.length && <p className="text-mute px-4 py-2">{t([`يعرض ${out.r.rows.length} من ${out.r.groups}. الإجمالي لكل النتائج.`, `Showing ${out.r.rows.length} of ${out.r.groups}. The total covers all of them.`])}</p>}
      </Card>}
    </>
  )
}
