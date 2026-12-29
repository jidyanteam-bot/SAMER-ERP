import { Printer, Search, Tags } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { FORMS, detail } from '../forms.tsx'
import { nameOf, qty, query, t, useApi, useCan, useLookups, type Label, type Row } from '../lib.tsx'
import { LabelsDialog, OutputDialog, type Spec } from '../output.tsx'
import { TX } from '../tx.ts'
import { Alert, Form, List, Loading, Table, Title, type Field } from '../ui.tsx'
import { stamp } from './parts.tsx'

/** Print many documents at once: choose the kind, find them, tick them. */
export function Outputs() {
  const can = useCan(), kinds = Object.entries(FORMS).filter(([, f]) => can(f.perm)), loc = useLocation(), go = useNavigate()
  const asked = TX[new URLSearchParams(loc.search).get('t') ?? '']?.init?.kind as string | undefined, kind = asked && kinds.some(([k]) => k === asked) ? asked : kinds[0]?.[0]
  if (!kind) return <Alert error={new Error(t(['لا تملك صلاحية هذه العملية', 'You are not authorized for this transaction']))} />
  return (
    <>
      <Title sub={t(['اختر نوع المستند، ثم حدد ما تريد وأخرجه دفعة واحدة: طباعة أو PDF أو Excel.', 'Choose a kind of document, tick what you need and put it all out at once: print, PDF or Excel.'])}>{t(['مركز الطباعة والمخرجات', 'Output centre'])}</Title>
      <div className="flex flex-wrap gap-2 mb-4" role="group" aria-label={t(['نوع المستند', 'Kind of document'])}>{kinds.map(([k, f]) => <button key={k} className="pill" aria-pressed={k === kind} onClick={() => go(`/outputs?t=${f.code}`, { replace: true })}>{t(f.title)} <span className="text-mute num text-xs">{f.code}</span></button>)}</div>
      <Batch key={kind} kind={kind} />
    </>
  )
}
function Batch({ kind }: { kind: string }) {
  const f = FORMS[kind]!, [q, setQ] = useState(''), [typed, setTyped] = useState(''), [offset, setOffset] = useState(0), [on, setOn] = useState<Record<string, Row>>({}), [docs, setDocs] = useState<Row[] | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>()
  useEffect(() => { const h = setTimeout(() => { setQ(typed); setOffset(0) }, 250); return () => clearTimeout(h) }, [typed])
  const { data, error } = useApi(f.list + query({ q, limit: 50, offset }), { placeholderData: (p: any) => p }), rows: Row[] = data?.rows ?? [], chosen = Object.values(on), all = rows.length > 0 && rows.every((r) => on[r.id])
  const flip = (list: Row[], v: boolean) => setOn((s) => { const n = { ...s }; for (const r of list) if (v) n[r.id] = r; else delete n[r.id]; return n })
  const read = async () => {
    setBusy(true); setErr(undefined)
    try { const out: Row[] = []; for (let i = 0; i < chosen.length; i += 6) out.push(...await Promise.all(chosen.slice(i, i + 6).map((r) => detail(kind, r)))); setDocs(out) } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  const build = useMemo(() => () => (docs ?? []).flatMap((d): Spec[] => [f.spec(d)].flat()), [docs])
  return (
    <section className="card">
      <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
        <label className="relative grow max-w-xs"><Search size={16} className="absolute start-2 top-1/2 -translate-y-1/2 text-mute" /><input className="field ps-8" type="search" aria-label={t(['بحث', 'Search'])} placeholder={t(['بحث', 'Search'])} value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
        <span className="text-mute">{t(['المحدد', 'Selected'])}: <span className="num">{chosen.length}</span></span>{chosen.length > 0 && <button className="btn btn-quiet" onClick={() => setOn({})}>{t(['إلغاء التحديد', 'Clear'])}</button>}
        <button className="btn btn-main ms-auto" disabled={!chosen.length || chosen.length > 200 || busy} onClick={read}><Printer size={16} />{busy ? t(['جارٍ التجهيز…', 'Preparing…']) : t(['إخراج المحدد', 'Put out selected'])}</button>
      </div>
      <Alert error={error ?? err} />
      {data ? <Table rows={rows} onRow={(r) => flip([r], !on[r.id])} cols={[{ key: 'pick', label: ['', ''], render: (r) => <input type="checkbox" tabIndex={-1} className="size-4 accent-brand align-middle" aria-label={r.number} checked={!!on[r.id]} readOnly /> }, ...f.cols]} /> : !error && <Loading />}
      {rows.length > 0 && <div className="flex flex-wrap items-center gap-2 p-3 border-t border-line"><button className="btn" onClick={() => flip(rows, !all)}>{all ? t(['إلغاء تحديد الصفحة', 'Clear this page']) : t(['تحديد كل الصفحة', 'Select this page'])}</button><span className="num text-mute ms-auto">{offset + 1}–{offset + rows.length} / {data.total}</span><button className="btn" disabled={!offset} onClick={() => setOffset(offset - 50)}>{t(['السابق', 'Previous'])}</button><button className="btn" disabled={offset + 50 >= data.total} onClick={() => setOffset(offset + 50)}>{t(['التالي', 'Next'])}</button></div>}
      {docs && <OutputDialog code={f.code} title={f.title} name={f.code} build={build} onClose={() => setDocs(null)} />}
    </section>
  )
}

/** Who printed or saved what. */
export const OutputLog = () => {
  const names = Object.fromEntries(Object.values(FORMS).map((f) => [f.code, f.title])) as Record<string, Label>
  return <><Title sub={t(['كل طباعة أو حفظ لمستند بصيغة PDF أو Excel، ومن قام بها.', 'Every print, PDF or Excel copy of a document, and who made it.'])}>{t(['سجل المخرجات', 'Output log'])}</Title>
    <List url="/outputs/log" name="outputs" title={['سجل المخرجات', 'Output log']} filters={[{ key: 'format', label: ['الصيغة', 'Format'], options: ['print', 'pdf', 'xlsx'] }, { key: 'lang', label: ['اللغة', 'Language'], options: ['ar', 'en'] }]}
      cols={[{ key: 'at', label: ['الوقت', 'Time'], render: (r) => <span className="num">{stamp(r.at)}</span> }, { key: 'number', label: ['المستند', 'Document'] }, { key: 'output', label: ['المخرج', 'Output'], render: (r) => `${r.output}${names[r.output] ? ` · ${t(names[r.output]!)}` : ''}` }, { key: 'format', label: ['الصيغة', 'Format'], type: 'enum' }, { key: 'copies', label: ['النسخ', 'Copies'], type: 'int' }, { key: 'lang', label: ['اللغة', 'Language'], type: 'enum' }, { key: 'user_name', label: ['المستخدم', 'User'] }]} /></>
}

const PRINT: Field[] = [
  { key: 'paper', label: ['الورق المعتاد', 'Usual paper'], type: 'select', required: true, options: ['A4', 'A5', 'Letter', '80mm'] }, { key: 'lang', label: ['لغة المستندات', 'Language of documents'], type: 'select', required: true, options: ['screen', 'ar', 'en'], valueLabels: { screen: ['لغة الشاشة', 'As on screen'] } },
  { key: 'logo', label: ['إظهار الشعار', 'Show the logo'], type: 'bool' }, { key: 'signatures', label: ['إظهار خانات التوقيع', 'Show signature lines'], type: 'bool' },
  { key: 'footer', label: ['تذييل كل صفحة', 'Foot of every page'], full: true }, { key: 'terms', label: ['الشروط والأحكام المطبوعة', 'Terms and conditions printed'], type: 'textarea' }]
/** Any picture the user picks becomes a PNG of at most 480 × 240, so that every document stays light. */
async function toLogo(f: File): Promise<string> {
  const url = URL.createObjectURL(f)
  try {
    const img = new Image(); await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error(t(['تعذر فتح الصورة', 'The picture could not be opened']))); img.src = url })
    for (let size = 480; size >= 90; size *= 0.75) {
      const k = Math.min(1, size / img.width, size / 2 / img.height), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k)); c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
      const png = c.toDataURL('image/png'); if (png.length < 190_000) return png
    }
    throw new Error(t(['الصورة كبيرة جداً', 'The picture is too large']))
  } finally { URL.revokeObjectURL(url) }
}
export function PrintSettings() {
  const { data: s, error } = useApi('/settings'), can = useCan(), [image, setImage] = useState<string | null>(null), [bad, setBad] = useState<unknown>(), may = can('admin:write'), logo = image ?? s?.print?.image ?? ''
  return <><Title sub={t(['ما يبدأ به كل مستخدم؛ ويمكنه تغييره عند كل طباعة.', 'Where everybody starts from; each user can change it when printing.'])}>{t(['إعدادات الطباعة', 'Print settings'])}</Title><Alert error={error} />
    {s && <section className="card p-5 max-w-3xl"><Alert error={bad} /><div className="flex flex-wrap items-center gap-4 mb-5 pb-5 border-b border-line"><div className="grid place-items-center w-40 h-20 rounded-lg border border-line bg-white p-2">{logo ? <img src={logo} alt={t(['شعار الشركة', 'Company logo'])} className="max-w-full max-h-full" /> : <span className="text-mute text-xs text-center">{t(['لا يوجد شعار؛ يُطبع رمز SAMER ERP', 'No logo; the SAMER ERP sign is printed'])}</span>}</div><div><p className="font-medium mb-2">{t(['شعار شركتك على المستندات', 'Your company logo on documents'])}</p>{may && <div className="flex gap-2"><label className="btn cursor-pointer">{t(['اختيار صورة', 'Choose picture'])}<input type="file" accept="image/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void toLogo(f).then((x) => { setImage(x); setBad(undefined) }, setBad) }} /></label>{logo && <button type="button" className="btn btn-quiet" onClick={() => setImage('')}>{t(['إزالة', 'Remove'])}</button>}</div>}<p className="text-mute text-xs mt-2">{t(['احفظ الإعدادات بعد الاختيار.', 'Save the settings after choosing.'])}</p></div></div><Form fields={PRINT} initial={s.print} readOnly={!can('admin:write')} action="/settings" method="PUT" transform={(b) => ({ print: { ...b, image: logo, footer: b.footer ?? '', terms: b.terms ?? '' } })} onDone={() => {}} /></section>}</>
}

/** Barcode labels for items, batches, shelves and equipment. */
type Kind = { label: Label; url?: string; perm: string; title: (r: Row) => string; lines: (r: Row) => (string | false | null | undefined)[]; code: (r: Row) => string; count?: (r: Row) => number }
const exp = (r: Row) => !!r.expiry_date && `${t(['الصلاحية', 'Expiry'])}: ${r.expiry_date}`
const LABEL: Record<string, Kind> = {
  items: { label: ['الأصناف', 'Items'], perm: 'inventory:read', title: (r) => nameOf(r), lines: (r) => [r.sku, r.uom], code: (r) => r.barcode || r.sku },
  lots: { label: ['التشغيلات والأرقام التسلسلية', 'Batches and serial numbers'], url: '/inventory/lots', perm: 'inventory:read', title: (r) => r.product, lines: (r) => [r.sku, exp(r), r.warehouse], code: (r) => r.code, count: (r) => Math.max(1, Math.min(500, Math.round(Number(r.qty ?? 1)))) },
  bins: { label: ['مواضع التخزين', 'Storage bins'], url: '/bins', perm: 'inventory:read', title: (r) => r.warehouse, lines: (r) => [r.zone && `${t(['المنطقة', 'Zone'])}: ${r.zone}`], code: (r) => r.code },
  equipment: { label: ['المعدات', 'Equipment'], url: '/equipment', perm: 'assets:read', title: (r) => r.name, lines: (r) => [r.location, r.serial], code: (r) => r.code },
}
export function Labels() {
  const can = useCan(), look = useLookups(), loc = useLocation(), first = (TX[new URLSearchParams(loc.search).get('t') ?? '']?.init?.kind as string) ?? 'items'
  const [kind, setKind] = useState(first), [q, setQ] = useState(''), [n, setN] = useState<Record<string, number>>({}), [kept, setKept] = useState<Record<string, Row>>({}), [show, setShow] = useState(false), k = LABEL[kind]!
  useEffect(() => { setKind(first); setN({}) }, [first])
  const { data, error } = useApi(k.url ? k.url + query({ q, limit: 100 }) : null, { placeholderData: (p: any) => p }), low = q.trim().toLowerCase()
  const rows: Row[] = k.url ? data?.rows ?? [] : (look?.products ?? []).filter((p) => p.type !== 'service' && `${p.sku} ${p.name} ${p.barcode ?? ''}`.toLowerCase().includes(low)).slice(0, 100)
  const set = (r: Row, v: number) => { setN({ ...n, [r.id]: Math.max(0, Math.min(500, Math.floor(v) || 0)) }); setKept({ ...kept, [r.id]: r }) }, chosen = Object.entries(n).filter(([, v]) => v > 0)
  return (
    <>
      <Title actions={<button className="btn btn-main" disabled={!chosen.length} onClick={() => setShow(true)}><Tags size={16} />{t(['طباعة الملصقات', 'Print labels'])}</button>} sub={t(['حدد عدد الملصقات لكل سطر. الرمز المطبوع يقرؤه أي قارئ باركود، ويقرؤه النظام في كل خانات المسح.', 'Say how many labels each line needs. Any barcode reader can read them, and so can every scan field here.'])}>{t(['ملصقات الباركود', 'Barcode labels'])}</Title>
      <div className="flex flex-wrap gap-2 mb-4">{Object.entries(LABEL).filter(([, x]) => can(x.perm)).map(([key, x]) => <button key={key} className="pill" aria-pressed={key === kind} onClick={() => { setKind(key); setN({}); setKept({}) }}>{t(x.label)}</button>)}</div>
      <section className="card"><div className="p-3 border-b border-line"><input className="field max-w-xs" type="search" aria-label={t(['بحث', 'Search'])} placeholder={t(['بحث', 'Search'])} value={q} onChange={(e) => setQ(e.target.value)} /></div><Alert error={error} />
        <Table rows={rows} cols={[{ key: 'c', label: ['الرمز المطبوع', 'Printed code'], render: (r) => <span className="num">{k.code(r)}</span> }, { key: 't', label: ['الوصف', 'Description'], render: (r) => k.title(r) }, { key: 'l', label: ['التفاصيل', 'Details'], render: (r) => k.lines(r).filter(Boolean).join(' · ') || '—' }, ...(kind === 'lots' ? [{ key: 'qty', label: ['الرصيد', 'On hand'] as Label, render: (r: Row) => <span className="num">{qty(r.qty)}</span> }] : []),
          { key: 'n', label: ['عدد الملصقات', 'Labels'], render: (r) => <span className="flex items-center gap-1.5"><input className="field num w-20" type="number" min={0} max={500} aria-label={`${t(['عدد الملصقات', 'Labels'])} ${k.code(r)}`} value={n[r.id] ?? 0} onChange={(e) => set(r, Number(e.target.value))} />{k.count && <button className="btn btn-quiet" onClick={() => set(r, k.count!(r))}>{t(['بعدد الرصيد', 'As in stock'])}</button>}</span> }]} /></section>
      {show && <LabelsDialog title={['ملصقات الباركود', 'Barcode labels']} labels={() => chosen.map(([id, count]) => { const r = kept[id]!; return { title: k.title(r), lines: k.lines(r).filter(Boolean) as string[], code: k.code(r), count } })} onClose={() => setShow(false)} />}
    </>
  )
}
