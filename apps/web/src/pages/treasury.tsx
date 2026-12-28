import { useEffect, useRef, useState } from 'react'
import { api, money, qty, query, t, today, useApi, useCan, useLookups, useSend, type Label, type Row, nameOf } from '../lib.tsx'
import { Action, Alert, Form, List, Loading, Modal, Stat, Table, Title, type Field, On } from '../ui.tsx'
import { bankField } from '../resources.tsx'
import { Card, NumBox } from './supply.tsx'

// ───────────── Bank reconciliation ─────────────
export function Bank() {
  const look = useLookups(), can = useCan(), w = can('finance:write'), banks = (look?.accounts ?? []).filter((a) => a.is_bank), [chosen, setAcc] = useState<number>(), [day, setDay] = useState(today()), acc = chosen ?? (banks.find((b) => b.code === '1102') ?? banks[0])?.id
  const { data: s, error } = useApi(acc ? `/bank/summary${query({ account_id: acc, date: day })}` : null), { data: open } = useApi(acc ? `/bank/lines?account_id=${acc}&status=open&limit=200` : null), { data: book } = useApi<Row[]>(acc ? `/bank/ledger?account_id=${acc}` : null)
  const [line, setLine] = useState<Row | null>(null), [on, setOn] = useState<number[]>([]), [all, setAll] = useState(false), [near, setNear] = useState(true), match = useSend(() => { setLine(null); setOn([]) })
  const chosenSum = Math.round((book ?? []).filter((b) => on.includes(b.id)).reduce((a, b) => a + Number(b.amount) * 100, 0)) / 100
  const shown = (book ?? []).filter((b) => !line || !near || on.includes(b.id) || Math.sign(Number(b.amount)) === Math.sign(Number(line.amount)))
  return (
    <>
      <Title sub={t(['استورد كشف البنك، فيُطابق ما تطابق وحده، وتطابق الباقي بيدك أو تسجله.', 'Import the bank statement; clear matches are made for you, the rest you match or book.'])} actions={w && acc && <><button className="btn" onClick={() => setAll(true)}>{t(['كل سطور الكشف', 'All statement lines'])}</button><Action label={['مطابقة آلية', 'Match again']} path="/bank/auto" body={{ account_id: acc }} /><ImportStatement account={acc} /></>}>{t(['التسوية البنكية', 'Bank reconciliation'])}</Title>
      <div className="flex flex-wrap gap-3 mb-3"><select className="field w-auto" aria-label={t(['الحساب', 'Account'])} value={acc ?? ''} onChange={(e) => { setAcc(Number(e.target.value)); setLine(null); setOn([]) }}>{banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</select><input className="field w-auto" type="date" aria-label={t(['حتى تاريخ', 'As of'])} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></div>
      <Alert error={error} />
      {s && <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['رصيد الدفاتر', 'Book balance']} value={money(s.books)} /><Stat label={['في الدفاتر ولم يظهر في الكشف', 'In books, not on statement']} value={money(s.not_on_statement)} /><Stat label={['في الكشف ولم يُسجل', 'On statement, not in books']} value={money(s.not_in_books)} tone={Number(s.not_in_books) ? 'text-warn' : ''} /><Stat label={['رصيد البنك المتوقع', 'Bank balance should be']} value={money(s.statement)} /></div>}
      <div className="grid xl:grid-cols-2 gap-x-4 items-start">
        <Card title={['سطور الكشف غير المطابقة', 'Statement lines to match']} side={<span className="num text-mute">{open?.total ?? ''}</span>}>{open ? <div className="max-h-[60dvh] overflow-y-auto"><Table rows={open.rows} onRow={w ? (r) => { match.reset(); setLine(line?.id === r.id ? null : r); setOn([]) } : undefined} cols={[{ key: 'date', label: ['التاريخ', 'Date'], render: (r) => <span className={line?.id === r.id ? 'font-bold text-brand' : ''}>{line?.id === r.id ? '● ' : ''}<span className="num">{r.date}</span></span> }, { key: 'description', label: ['البيان', 'Description'] }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }]}
          actions={(r) => w && <Action label={['تسجيل', 'Book it']} path={`/bank/lines/${r.id}/post`} initial={{ memo: r.description }} fields={[{ key: 'account_id', label: ['الحساب المقابل (مثال: رسوم بنكية)', 'Other account (e.g. bank charges)'], type: 'select', required: true, full: true, options: (l) => (l.accounts ?? []).filter((a) => !a.is_group && !a.is_control && a.id !== acc) }, { key: 'memo', label: ['البيان', 'Memo'], required: true, full: true }, { key: 'cost_center_id', label: ['مركز التكلفة', 'Cost center'], type: 'select', options: (l) => l.cost_centers ?? [] }]} />} /></div> : <Loading />}</Card>
        <Card title={['قيود الدفاتر غير المطابقة', 'Book entries to match']} side={line && <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand" checked={near} onChange={(e) => setNear(e.target.checked)} />{t(['الاتجاه نفسه فقط', 'Same direction only'])}</label>}>
          {line && <div className="p-3 border-b border-line flex flex-wrap items-center gap-3"><span className="me-auto">{t(['المحدد', 'Selected'])}: <b className="num">{money(chosenSum)}</b> / <span className="num">{money(line.amount)}</span></span><button className="btn btn-main" disabled={!on.length || chosenSum !== Number(line.amount) || match.isPending} onClick={() => match.mutate({ path: `/bank/lines/${line.id}/match`, body: { journal_line_ids: on } })}>{t(['مطابقة', 'Match'])}</button><div className="w-full empty:hidden"><Alert error={match.error} /></div></div>}
          {!line && w && <p className="text-mute px-4 py-2 border-b border-line">{t(['اختر سطراً من الكشف أولاً.', 'Choose a statement line first.'])}</p>}
          {book ? <div className="max-h-[60dvh] overflow-y-auto"><Table rows={shown} cols={[...(line ? [{ key: 'on', label: ['اختيار', 'Choose'] as Label, render: (r: Row) => <input type="checkbox" className="size-4 accent-brand" aria-label={`${r.number} ${r.amount}`} checked={on.includes(r.id)} onChange={(e) => setOn(e.target.checked ? [...on, r.id] : on.filter((x) => x !== r.id))} /> }] : []), { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'memo', label: ['البيان', 'Memo'], render: (r) => <>{r.payment ?? r.number} {r.partner && `· ${nameOf(r, 'partner')}`}<div className="text-mute">{r.reference ?? nameOf(r, 'memo')}</div></> }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }]} /></div> : <Loading />}</Card>
      </div>
      {all && <Modal wide title={t(['سطور الكشف', 'Statement lines'])} onClose={() => setAll(false)}><List url={`/bank/lines?account_id=${acc}`} name="bank-lines" filters={[{ key: 'status', label: ['الحالة', 'Status'], options: ['open', 'matched'] }]} cols={[{ key: 'date', label: ['التاريخ', 'Date'] }, { key: 'description', label: ['البيان', 'Description'] }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }, { key: 'entries', label: ['القيود', 'Entries'] }]} actions={(r) => w && r.status === 'matched' && <Action label={['فك المطابقة', 'Unmatch']} path={`/bank/lines/${r.id}/unmatch`} />} /></Modal>}
    </>
  )
}
function ImportStatement({ account }: { account: number }) {
  const [open, setOpen] = useState(false), [text, setText] = useState(''), [done, setDone] = useState<Row | null>(null), file = useRef<HTMLInputElement>(null), send = useSend(setDone)
  const read = async (f?: File) => { if (!f) return; const b = await f.arrayBuffer(); let s = new TextDecoder().decode(b); if (s.includes('\ufffd')) s = new TextDecoder('windows-1256').decode(b); setText(s) } // Arabic Excel still writes the old code page
  return (
    <>
      <button className="btn btn-main" onClick={() => { send.reset(); setDone(null); setText(''); setOpen(true) }}>{t(['استيراد كشف', 'Import statement'])}</button><On press="Import statement" run={() => setOpen(true)} />
      {open && <Modal title={t(['استيراد كشف البنك', 'Import bank statement'])} onClose={() => setOpen(false)}>
        {done ? <p role="status">{t([`أُضيف ${done.added} سطراً، وطوبق ${done.matched} آلياً.`, `${done.added} lines added, ${done.matched} matched automatically.`])} {done.duplicates > 0 && t([`${done.duplicates} مستورد من قبل.`, `${done.duplicates} were already imported.`])} {done.skipped > 0 && t([`${done.skipped} سطراً بلا تاريخ أو مبلغ تُرك.`, `${done.skipped} rows without a date or amount were left out.`])}</p>
          : <div className="space-y-3"><p className="text-mute">{t(['ملف CSV من موقع البنك، فيه عمود للتاريخ وعمود للمبلغ أو عمودان للمدين والدائن. استيراد الملف مرتين لا يكرر شيئاً.', 'A CSV from your bank with a date column and either an amount or debit and credit columns. Importing it twice repeats nothing.'])}</p>
            <input ref={file} type="file" accept=".csv,.txt,text/csv" aria-label={t(['ملف الكشف', 'Statement file'])} onChange={(e) => void read(e.target.files?.[0])} />
            {text && <pre dir="ltr" className="max-h-32 overflow-auto text-xs border border-line rounded p-2">{text.slice(0, 800)}</pre>}
            <Alert error={send.error} /><button className="btn btn-main" disabled={text.length < 5 || send.isPending} onClick={() => send.mutate({ path: '/bank/import', body: { account_id: account, content: text } })}>{t(['استيراد', 'Import'])}</button></div>}
      </Modal>}
    </>
  )
}

// ───────────── Foreign currency at period end ─────────────
const monthEnd = () => { const [y, m] = today().split('-').map(Number); return new Date(Date.UTC(y!, m! - 1, 0)).toISOString().slice(0, 10) }
export function Fx() {
  const [day, setDay] = useState(monthEnd), [rates, setRates] = useState<Record<string, string>>({}), { data, error } = useApi<Row[]>(`/fx/exposure?date=${day}`), can = useCan(), run = useSend()
  const rate = (r: Row) => rates[r.currency] ?? String(Number(r.rate)), value = (r: Row) => Math.round(Number(r.fc) * Number(rate(r)) * 100) / 100, gain = (r: Row) => (r.side === 'sale' ? 1 : -1) * (value(r) - Number(r.carried)), net = (data ?? []).reduce((s, r) => s + gain(r), 0)
  return (
    <>
      <Title sub={t(['يقيّم ما لنا وما علينا بالعملات الأجنبية بسعر آخر الفترة، ويعكس القيد في اليوم التالي.', 'Values open foreign receivables and payables at the closing rate and reverses the entry the next day.'])} actions={can('finance:approve') && <button className="btn btn-main" disabled={!data?.length || run.isPending} onClick={() => run.mutate({ path: '/fx/revaluations', body: { date: day, rates: Object.fromEntries((data ?? []).map((r) => [r.currency, String(rate(r))])) } })}>{t(['ترحيل التقييم', 'Post revaluation'])}</button>}>{t(['تقييم العملات', 'Currency revaluation'])}</Title>
      <label className="inline-flex items-center gap-2 mb-3"><span className="text-mute">{t(['بتاريخ', 'As of'])}</span><input className="field w-auto" type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>
      <Alert error={error ?? run.error} />
      {run.data && !run.isPending && <p role="status" className="card p-3 my-3 text-good">{t(['رُحّل', 'Posted'])} {run.data.number}: <span className="num">{money(run.data.amount)}</span></p>}
      <section className="card">{data ? <Table rows={data} foot={{ side: t(['صافي الربح أو الخسارة غير المحققة', 'Net unrealised gain or loss']), g: net }} cols={[{ key: 'side', label: ['الجهة', 'Side'], render: (r) => t(r.side === 'sale' ? ['لنا عند العملاء', 'Receivable'] : ['علينا للموردين', 'Payable']) }, { key: 'currency', label: ['العملة', 'Currency'] }, { key: 'fc', label: ['الرصيد بالعملة', 'Balance'], type: 'money' }, { key: 'carried', label: ['قيمته في الدفاتر', 'Book value'], type: 'money' }, { key: 'rate', label: ['سعر الإقفال', 'Closing rate'], render: (r) => <NumBox label={`${t(['سعر', 'Rate'])} ${r.currency}`} value={rate(r)} onChange={(x) => setRates({ ...rates, [r.currency]: x })} /> }, { key: 'v', label: ['القيمة بسعر الإقفال', 'Closing value'], render: (r) => <span className="num">{money(value(r))}</span> }, { key: 'g', label: ['ربح / خسارة', 'Gain / loss'], type: 'money', render: (r) => <span className={`num ${gain(r) < 0 ? 'text-bad' : ''}`}>{money(gain(r))}</span> }]} /> : <Loading />}</section>
      <Card title={['التقييمات السابقة', 'Earlier runs']}><div className="[&>section]:border-0"><List url="/fx/revaluations" name="fx" cols={[{ key: 'number', label: ['الرقم', 'Number'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'amount', label: ['الأثر', 'Effect'], type: 'money' }, { key: 'rates', label: ['الأسعار', 'Rates'], render: (r) => <span className="num">{Object.entries(r.rates).map(([k, v]) => `${k} ${qty(v)}`).join(' · ')}</span> }, { key: 'creator', label: ['بواسطة', 'By'] }]} /></div></Card>
    </>
  )
}

// ───────────── End of service ─────────────
const REASONS = ['resignation', 'termination', 'end_of_contract', 'cause']
export function Eos() {
  const [day, setDay] = useState(today()), { data, error } = useApi<Row[]>(`/eos?date=${day}`), can = useCan(), [who, setWho] = useState<Row | null>(null), [y, m] = monthEnd().split('-').map(Number), sum = (k: string) => (data ?? []).reduce((s, r) => s + Number(r[k]), 0)
  return (
    <>
      <Title sub={t(['حسب المادتين 84 و85 من نظام العمل السعودي: نصف شهر عن كل سنة من الخمس الأولى، ثم شهر عن كل سنة بعدها.', 'Saudi labour law, articles 84 and 85: half a month per year for five years, then a month per year.'])} actions={can('hr:approve') && <Action main label={['احتساب مخصص الشهر', 'Provide for the month']} path="/eos/provision" initial={{ year: y, month: m }} fields={[{ key: 'year', label: ['السنة', 'Year'], type: 'number', required: true }, { key: 'month', label: ['الشهر', 'Month'], type: 'number', required: true, min: 1 }]} />}>{t(['مكافأة نهاية الخدمة', 'End-of-service benefits'])}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3"><Stat label={['المستحق للموظفين', 'Earned so far']} value={money(sum('entitlement'))} /><Stat label={['المخصص المسجل', 'Provided in books']} value={money(sum('provided'))} /><Stat label={['غير المسجل', 'Not provided yet']} value={money(sum('entitlement') - sum('provided'))} /><label className="card px-4 py-3"><span className="text-mute">{t(['بتاريخ', 'As of'])}</span><input className="field mt-1" type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label></div>
      <Alert error={error} />
      <section className="card">{data ? <Table rows={data} cols={[{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'name', label: ['الموظف', 'Employee'] }, { key: 'department', label: ['القسم', 'Department'] }, { key: 'hire_date', label: ['التعيين', 'Hired'] }, { key: 'years', label: ['سنوات الخدمة', 'Years'], type: 'qty' }, { key: 'wage', label: ['الأجر', 'Wage'], type: 'money' }, { key: 'entitlement', label: ['المستحق', 'Earned'], type: 'money' }, { key: 'if_resigned', label: ['لو استقال اليوم', 'If they resigned'], type: 'money' }, { key: 'provided', label: ['المخصص', 'Provided'], type: 'money' }]} actions={(r) => can('hr:approve') && can('finance:write') && <button className="btn" onClick={() => setWho(r)}>{t(['تصفية', 'Settle'])}</button>} /> : <Loading />}</section>
      <Card title={['التصفيات', 'Settlements']}><div className="[&>section]:border-0"><List url="/eos/settlements" name="settlements" filters={[{ key: 'reason', label: ['السبب', 'Reason'], options: REASONS }]} cols={[{ key: 'number', label: ['الرقم', 'Number'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'employee', label: ['الموظف', 'Employee'] }, { key: 'reason', label: ['السبب', 'Reason'], type: 'enum' }, { key: 'years', label: ['السنوات', 'Years'], type: 'qty' }, { key: 'award', label: ['المكافأة', 'Award'], type: 'money' }, { key: 'leave_pay', label: ['بدل الإجازات', 'Leave pay'], type: 'money' }, { key: 'deductions', label: ['خصومات', 'Deductions'], type: 'money' }, { key: 'net', label: ['الصافي', 'Net'], type: 'money' }]} /></div></Card>
      {who && <Modal wide title={`${t(['تصفية', 'Settlement of'])} ${who.name}`} onClose={() => setWho(null)}><Form action="/eos/settlements" submit={['ترحيل التصفية والصرف', 'Post and pay']} transform={(b) => ({ ...b, employee_id: who.id })} onDone={() => setWho(null)} summary={(f) => <Preview employee={who.id} f={f} />}
        fields={[{ key: 'reason', label: ['سبب انتهاء الخدمة', 'Reason'], type: 'select', required: true, options: REASONS }, { key: 'date', label: ['آخر يوم عمل', 'Last working day'], type: 'date', required: true }, { key: 'leave_days', label: ['أيام الإجازة غير المستخدمة', 'Unused leave days'], type: 'number', def: 0 }, { key: 'deductions', label: ['خصومات (سلف وعهد)', 'Deductions (advances)'], type: 'number', def: 0 }, { ...bankField(), required: false } as Field]} /></Modal>}
    </>
  )
}
function Preview({ employee, f }: { employee: number; f: Row }) {
  const key = JSON.stringify({ employee_id: employee, reason: f.reason, date: f.date, leave_days: Number(f.leave_days) || 0, deductions: String(Number(f.deductions) || 0) }), [r, setR] = useState<{ key: string; v?: Row; e?: unknown }>()
  useEffect(() => { if (f.date) api('/eos/preview', 'POST', JSON.parse(key)).then((v) => setR({ key, v })).catch((e) => setR({ key, e })) }, [key])
  if (!r || r.key !== key) return <p className="text-mute">{t(['جارٍ الحساب…', 'Calculating…'])}</p>
  if (!r.v) return <Alert error={r.e} />
  return <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 border border-line rounded-md p-3">{([[['سنوات الخدمة', 'Years'], qty(r.v.years)], [['المكافأة', 'Award'], money(r.v.award)], [['بدل الإجازات', 'Leave pay'], money(r.v.leave_pay)], [['الصافي المستحق', 'Net due'], money(r.v.net)]] as [Label, string][]).map(([l, v]) => <div key={l[1]}><dt className="text-mute">{t(l)}</dt><dd className="font-semibold num">{v}</dd></div>)}</dl>
}
