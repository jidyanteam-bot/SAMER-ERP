import { Bell as BellIcon, Download, Paperclip, Trash2 } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { ApiError, ENUM, UserContext, api, lang, query, queryClient, saveFile, t, useApi, useCan, useSend, type Row } from '../lib.tsx'
import { Action, Alert, Form, List, Loading, Modal, Table, Title, type Field } from '../ui.tsx'

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const time = (v: string) => <span className="num">{new Date(v).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</span>
const blobOf = async (path: string, init?: RequestInit) => {
  const r = await fetch(`/api${path}`, init).catch(() => { throw new ApiError(t(['تعذر الاتصال بالخادم', 'Cannot reach the server']), 0) })
  if (!r.ok) throw new ApiError((await r.json().catch(() => null))?.error?.[lang] ?? `HTTP ${r.status}`, r.status)
  return r
}

/** Files kept with a document; whoever may open the document may open them. */
export function Attachments({ type, id, own }: { type: string; id: number; own?: boolean }) {
  const path = `/attachments${query({ doc_type: type, doc_id: id })}`, { data, error } = useApi<Row[]>(path), can = useCan(), me = useContext(UserContext), pick = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>()
  const mod = { sale: 'sales', purchase: 'purchase', requisition: 'purchase', rfq: 'purchase', contract: 'purchase', transfer: 'inventory', inspection: 'inventory', product: 'inventory', partner: 'partners', payment: 'finance', journal: 'finance', employee: 'hr', work: 'assets', equipment: 'assets', ticket: 'crm', claim: 'hr', certificate: 'purchase' }[type.split('_')[0]!] ?? type
  const run = async (f: () => Promise<unknown>) => { setBusy(true); setErr(undefined); try { await f() } catch (e) { setErr(e) } finally { setBusy(false) } }
  const add = (files: FileList | null) => run(async () => {
    try {
      for (const f of files ?? []) {
        if (f.size > 10 * 1024 * 1024) throw new Error(t([`${f.name}: أكبر من 10 ميجابايت`, `${f.name} is larger than 10 MB`]))
        await blobOf(`${path}&name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, headers: { 'content-type': f.type || 'application/octet-stream' } })
      }
    } finally { if (pick.current) pick.current.value = ''; await queryClient.invalidateQueries({ queryKey: [path] }) }
  })
  return (
    <section className="card mt-4 no-print">
      <div className="sap-group flex flex-wrap items-center gap-2"><h2 className="font-semibold me-auto">{t(['المرفقات', 'Attachments'])}</h2>
        {(own || can(`${mod}:write`)) && <><input ref={pick} type="file" multiple className="hidden" aria-label={t(['اختيار ملفات', 'Choose files'])} onChange={(e) => void add(e.target.files)} /><button className="btn" disabled={busy} onClick={() => pick.current?.click()}><Paperclip size={16} />{busy ? t(['جارٍ الرفع…', 'Uploading…']) : t(['إرفاق ملف', 'Attach file'])}</button></>}</div>
      {(error || err) ? <div className="p-3"><Alert error={error ?? err} /></div> : null}
      {data?.length ? <ul>{data.map((a) => <li key={a.id} className="flex flex-wrap items-center gap-x-3 px-4 py-2 border-b border-line last:border-0"><button className="text-brand underline inline-flex items-center gap-1.5 break-all text-start" onClick={() => void run(async () => saveFile(a.name, await (await blobOf(`/attachments/${a.id}/file`)).blob()))}><Download size={15} className="shrink-0" />{a.name}</button><span className="text-mute me-auto"><span className="num">{size(a.size)}</span> · {a.author} · {time(a.created_at)}</span>
        {(a.created_by === me.id || can(`${mod}:approve`)) && (own || can(`${mod}:write`)) && <button className="p-1.5 text-mute hover:text-bad" aria-label={`${t(['حذف', 'Delete'])} ${a.name}`} onClick={() => { if (confirm(t([`حذف ${a.name}؟`, `Delete ${a.name}?`]))) void run(async () => { await api(`/attachments/${a.id}/delete`, 'POST'); await queryClient.invalidateQueries({ queryKey: [path] }) }) }}><Trash2 size={16} /></button>}</li>)}</ul> : !error && <p className="text-mute px-4 py-3">{t(['لا توجد ملفات', 'No files'])}</p>}
    </section>
  )
}

export function FilesButton({ type, row }: { type: string; row: Row }) {
  const [open, setOpen] = useState(false), label = t(['المرفقات', 'Attachments'])
  return <><button className="btn px-2.5" aria-label={`${label} ${row.name ?? row.number}`} title={label} onClick={() => setOpen(true)}><Paperclip size={16} /></button>{open && <Modal title={row.name ?? row.number} onClose={() => setOpen(false)}><Attachments type={type} id={row.id} /></Modal>}</>
}

export function Bell() {
  const { data } = useApi('/notifications', { refetchInterval: 60_000 }), [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), go = useNavigate()
  const read = useSend()
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }, esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('pointerdown', away); addEventListener('keydown', esc)
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', esc) }
  }, [open])
  const n = data?.unread ?? 0
  return (
    <div ref={box} className="relative">
      <button className="tool relative" aria-expanded={open} aria-label={`${t(['الإشعارات', 'Notifications'])}${n ? ` (${n})` : ''}`} onClick={() => setOpen(!open)}><BellIcon />{n > 0 && <span className="absolute top-0.5 end-0.5 min-w-4 h-4 px-1 rounded-full bg-s2 text-white text-[10px] leading-4 text-center num">{n > 99 ? '99+' : n}</span>}</button>
      {open && <div className="fixed inset-x-3 top-14 lg:absolute lg:inset-x-auto lg:end-0 lg:top-full lg:mt-1 lg:w-80 z-50 card shadow-xl text-ink max-h-[70dvh] overflow-y-auto">
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-line sticky top-0 bg-card"><b>{t(['الإشعارات', 'Notifications'])}</b>{n > 0 && <button className="text-brand" onClick={() => read.mutate({ path: '/notifications/read' })}>{t(['تعليم الكل كمقروء', 'Mark all read'])}</button>}</div>
        {data?.rows.length ? <ul>{data.rows.map((x: Row) => <li key={x.id} className="border-b border-line last:border-0"><button className={`w-full text-start px-3 py-2 hover:bg-hover ${x.read_at ? 'text-mute' : 'font-medium'}`} onClick={() => { setOpen(false); if (x.link) go(x.link) }}>{x[lang]}<div className="text-xs text-mute font-normal">{time(x.created_at)}</div></button></li>)}</ul> : <p className="p-4 text-mute">{t(['لا توجد إشعارات', 'Nothing yet'])}</p>}</div>}
    </div>
  )
}

export function Emails() {
  const can = useCan()
  return (
    <>
      <Title sub={t(['يُرسل البريد كل دقيقة، ويعاد المحاولة خمس مرات قبل أن يُعد فاشلاً.', 'Mail goes out every minute and is retried before it counts as failed.'])} actions={can('admin:write') && <Action label={['رسالة تجريبية', 'Send a test message']} path="/emails/test" fields={[{ key: 'to', label: ['إلى', 'To'], required: true, full: true }]} />}>{t(['البريد الصادر', 'Outgoing mail'])}</Title>
      <List url="/emails" name="emails" filters={[{ key: 'status', label: ['الحالة', 'Status'], options: ['queued', 'sent', 'failed'] }]} cols={[{ key: 'created_at', label: ['الوقت', 'Time'], render: (r) => time(r.created_at) }, { key: 'recipient', label: ['إلى', 'To'] }, { key: 'subject', label: ['الموضوع', 'Subject'] }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }, { key: 'attempts', label: ['المحاولات', 'Attempts'], type: 'int' }, { key: 'error', label: ['الخطأ', 'Error'] }]}
        actions={(r) => r.status === 'failed' && can('admin:write') && <Action label={['إعادة المحاولة', 'Retry']} path={`/emails/${r.id}/retry`} />} />
    </>
  )
}

/** OB22: Sudanese pound or dollar, and what a dollar is worth today. */
export function Currency() {
  const { data: d, error } = useApi<Row>('/settings/currency'), can = useCan(), [saved, setSaved] = useState(false)
  return (
    <>
      <Title sub={t(['العملة التي تُمسك بها الدفاتر وتُكتب بها الأسعار والتقارير.', 'The currency of the books, the prices and the reports.'])}>{t(['عملة الشركة', 'Company currency'])}</Title>
      <Alert error={error} />
      {d ? <section className="card p-5 max-w-3xl">
        <p className="mb-3">{t(['العملة الحالية', 'Present currency'])}: <b>{ENUM[d.base] ? t(ENUM[d.base]!) : d.base}</b></p>
        {d.locked && <p className="text-mute mb-3">{t(['سُجلت مستندات بالعملة الحالية، فلم تعد تتغير. لاستخدام عملة أخرى أنشئ شركة جديدة من الكود OX02.', 'Documents exist in the present currency, so it no longer changes. To use another, create a new company with code OX02.'])}</p>}
        {d.locked && !['SDG', 'USD'].includes(d.base) ? null : <Form key={`${d.base}${d.usd_rate}`} readOnly={!can('admin:write')} initial={{ base: ['SDG', 'USD'].includes(d.base) ? d.base : 'SDG', usd_rate: d.usd_rate ?? '' }} action="/settings/currency" method="PUT" onDone={() => { setSaved(true); void queryClient.invalidateQueries() }}
          fields={[...(d.locked ? [] : [{ key: 'base', label: ['عملة الدفاتر', 'Currency of the books'], type: 'select', required: true, options: ['SDG', 'USD'], hint: ['اخترها قبل أول مستند. الأسعار التي كتبتها تبقى أرقامها كما هي ولا تُحوَّل.', 'Choose before the first document. Prices already entered keep their figures; they are not converted.'] } as Field]),
            { key: 'usd_rate', label: ['سعر الدولار بالجنيه', 'Pounds for one dollar'], type: 'number', hint: ['كم جنيهاً يساوي الدولار الواحد. لازم للتعامل بالعملتين معاً، ويمكن تحديثه كل يوم؛ المستندات السابقة لا تتأثر.', 'How many pounds one dollar is worth. Needed to deal in both currencies; update it as often as you like, earlier documents are not affected.'] }]}
          transform={(b) => ({ base: b.base ?? d.base, usd_rate: b.usd_rate })} />}
        {saved && <p role="status" className="text-good mt-2">{t(['تم الحفظ', 'Saved'])}</p>}
        <p className="text-mute mt-4">{t(['لبقية العملات، أو لتحديث الأسعار تلقائياً من نشرات البنوك والسوق الموازي، افتح', 'For other currencies, or to follow the banks or the parallel market automatically, open'])} <Link className="underline text-brand" to="/rates">{t(['أسعار الصرف (TBD4)', 'Exchange rates (TBD4)'])}</Link>.</p>
      </section> : !error && <Loading />}
    </>
  )
}

export function Companies() {
  const { data, error } = useApi<Row[]>('/companies'), can = useCan(), me = useContext(UserContext)
  return (
    <>
      <Title sub={t(['لكل شركة دفاترها ومستنداتها ومستخدموها، وتجتمع في «القوائم الموحدة».', 'Each company has its own books, documents and users; they meet in the consolidated statements.'])} actions={can('admin:write') && me.company_id === 1 && <Action main label={['شركة جديدة', 'New company']} path="/companies" fields={[{ key: 'name', label: ['اسم الشركة', 'Company name'], required: true }, { key: 'base_currency', label: ['العملة الأساسية (لا تتغير بعد أول مستند)', 'Base currency (fixed after the first document)'], type: 'select', options: ['SDG', 'USD'], def: 'SDG', required: true }]} onDone={() => void queryClient.invalidateQueries()} />}>{t(['الشركات', 'Companies'])}</Title>
      <Alert error={error} />
      <section className="card">{data ? <Table rows={data} cols={[{ key: 'name', label: ['الشركة', 'Company'] }, { key: 'currency', label: ['العملة', 'Currency'] }, { key: 'tax_number', label: ['الرقم الضريبي', 'Tax number'] }, { key: 'users', label: ['المستخدمون', 'Users'], type: 'int' }, { key: 'created_at', label: ['أُنشئت', 'Created'], render: (r) => time(r.created_at) }]} /> : !error && <Loading />}</section>
      <p className="text-mute mt-3">{t(['لإعطاء مستخدم صلاحية في شركة أخرى: انتقل إليها من القائمة الجانبية، ثم أضفه في «المستخدمون» بالبريد نفسه. وللمعاملات بين الشركات: اختر الشركة في بطاقة العميل أو المورد.', 'To give someone access to another company, switch to it and add them under Users with the same e-mail. For trade between companies, choose the company on the customer or supplier card.'])}</p>
    </>
  )
}
