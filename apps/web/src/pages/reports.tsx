import { CircleAlert, CircleCheck, Lock, LockOpen } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ENUM, money, nameOf, qty, query, t, today, useApi, useCan, useLookups, whole, type Label, type Row } from '../lib.tsx'
import { Action, Alert, Loading, Stat, Table, Title, type Col } from '../ui.tsx'
import { Output, type Spec } from '../output.tsx'
import { codeOf } from '../tx.ts'

const yearStart = () => `${today().slice(0, 4)}-01-01`
const m = (key: string, ar: string, en: string): Col => ({ key, label: [ar, en], type: 'money' })
const acc: Col[] = [{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'name', label: ['الحساب', 'Account'] }]
type P = Row & { from: string; to: string }
type Report = { title: Label; url: (p: P) => string | null; params: ('from' | 'to' | 'side' | 'cc' | 'project' | 'account' | 'partner' | 'year')[]; rows?: (d: any) => Row[]; cols?: Col[]; view?: (d: any) => ReactNode; foot?: string[]; paper?: (d: any) => Pick<Spec, 'tables' | 'totals'> } // paper: for reports with their own layout

const Lines = ({ title, rows, total }: { title: Label; rows: Row[]; total: string }) => (
  <div><h3 className="font-semibold px-3 pt-4 pb-1">{t(title)}</h3><table className="grid-table"><tbody>{rows.map((r, i) => <tr key={i}><td className="w-20 num text-start">{r.code}</td><td>{nameOf(r)}</td><td className="end"><span className="num">{money(r.amount)}</span></td></tr>)}<tr className="font-semibold"><td /><td>{t(['المجموع', 'Total'])}</td><td className="end"><span className="num">{money(total)}</span></td></tr></tbody></table></div>
)
const part = (title: Label, rows: Row[], total: any): Spec['tables'][number] => ({ title, cols: [...acc, m('amount', 'المبلغ', 'Amount')], rows, foot: { name: t(['المجموع', 'Total']), amount: total } })
const book = (d: any): Spec['tables'] => { const cols = [...acc, ...d.companies.map((c: Row): Col => ({ key: `c${c.id}`, label: [c.name, c.name], type: 'money' })), m('elimination', 'استبعاد البيني', 'Intercompany'), m('total', 'المجموعة', 'Group')], flat = (l: Row[]) => l.map((r) => ({ ...r, ...Object.fromEntries(d.companies.map((c: Row) => [`c${c.id}`, r.by[c.id] ?? 0])) })); return [{ title: ['قائمة الدخل', 'Income statement'], cols, rows: flat(d.income) }, { title: ['المركز المالي', 'Balance sheet'], cols, rows: flat(d.balance) }] }
const VAT: Col[] = [{ key: 'side', label: ['الجانب', 'Side'], render: (r) => r.side === 'sale' ? t(['مبيعات', 'Sales']) : t(['مشتريات', 'Purchases']) }, { key: 'tax_rate', label: ['النسبة', 'Rate'], type: 'pct' }, m('net', 'الوعاء', 'Taxable'), m('tax', 'الضريبة', 'Tax')], CASH: Col[] = [{ key: 'source', label: ['المصدر', 'Source'], render: (r) => ENUM[r.source] ? t(ENUM[r.source]!) : r.source }, m('inflow', 'داخل', 'In'), m('outflow', 'خارج', 'Out'), m('net', 'الصافي', 'Net')]
export const REPORTS: Record<string, Report> = {
  'trial-balance': { title: ['ميزان المراجعة', 'Trial balance'], params: ['from', 'to'], url: (p) => `/reports/trial-balance${query({ from: p.from, to: p.to })}`, cols: [...acc, m('opening', 'رصيد أول', 'Opening'), m('debit', 'مدين', 'Debit'), m('credit', 'دائن', 'Credit'), m('closing', 'رصيد آخر', 'Closing')], foot: ['opening', 'debit', 'credit', 'closing'] },
  'income-statement': { title: ['قائمة الدخل', 'Income statement'], params: ['from', 'to', 'cc', 'project'], url: (p) => `/reports/income-statement${query({ from: p.from, to: p.to, cost_center_id: p.cc, project_id: p.project })}`, rows: (d) => [...d.income, ...d.expenses], paper: (d) => ({ tables: [part(['الإيرادات', 'Income'], d.income, d.total_income), part(['المصروفات', 'Expenses'], d.expenses, d.total_expenses)], totals: [[['صافي الربح', 'Net profit'], money(d.net), true]] }), view: (d) => <><Lines title={['الإيرادات', 'Income']} rows={d.income} total={d.total_income} /><Lines title={['المصروفات', 'Expenses']} rows={d.expenses} total={d.total_expenses} /><p className="flex justify-between font-semibold text-base p-3 border-t-2 border-line"><span>{t(['صافي الربح', 'Net profit'])}</span><span className={`num ${Number(d.net) < 0 ? 'text-bad' : ''}`}>{money(d.net)}</span></p></> },
  'balance-sheet': { title: ['المركز المالي', 'Balance sheet'], params: ['to'], url: (p) => `/reports/balance-sheet${query({ to: p.to })}`, rows: (d) => [...d.assets, ...d.liabilities, ...d.equity], paper: (d) => ({ tables: [part(['الأصول', 'Assets'], d.assets, d.total_assets), part(['الالتزامات', 'Liabilities'], d.liabilities, d.total_liabilities), part(['حقوق الملكية', 'Equity'], d.equity, d.total_equity)] }), view: (d) => <div className="grid lg:grid-cols-2 gap-x-6"><Lines title={['الأصول', 'Assets']} rows={d.assets} total={d.total_assets} /><div><Lines title={['الالتزامات', 'Liabilities']} rows={d.liabilities} total={d.total_liabilities} /><Lines title={['حقوق الملكية', 'Equity']} rows={d.equity} total={d.total_equity} /></div></div> },
  statement: { title: ['كشف حساب', 'Account statement'], params: ['from', 'to', 'account', 'partner'], url: (p) => (p.partner || p.account ? `/reports/statement${query({ from: p.from, to: p.to, ...(p.partner ? { partner_id: p.partner } : { account_id: p.account }) })}` : null), rows: (d) => d.rows, paper: (d) => ({ tables: [{ cols: REPORTS.statement!.cols!, rows: d.rows }], totals: [[['رصيد أول', 'Opening'], money(d.opening)], [['رصيد آخر', 'Closing'], money(d.closing), true]] }), cols: [{ key: 'date', label: ['التاريخ', 'Date'] }, { key: 'number', label: ['القيد', 'Entry'], render: (r) => <Link className="text-brand underline" to={`/journal/${r.entry_id}`}>{r.number}</Link> }, { key: 'memo', label: ['البيان', 'Memo'] }, m('debit', 'مدين', 'Debit'), m('credit', 'دائن', 'Credit'), m('balance', 'الرصيد', 'Balance')] },
  aging: { title: ['أعمار الذمم', 'Aging'], params: ['side'], url: (p) => `/reports/aging?side=${p.side}`, cols: [{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'name', label: ['الطرف', 'Partner'] }, m('current', 'غير مستحق', 'Not due'), m('d30', '1–30', '1–30'), m('d60', '31–60', '31–60'), m('d90', '61–90', '61–90'), m('older', '+90', '90+'), m('total', 'الإجمالي', 'Total')], foot: ['current', 'd30', 'd60', 'd90', 'older', 'total'] },
  vat: { title: ['الإقرار الضريبي', 'VAT return'], params: ['from', 'to'], url: (p) => `/reports/vat${query({ from: p.from, to: p.to })}`, rows: (d) => d.rows, paper: (d) => ({ tables: [{ cols: VAT, rows: d.rows }], totals: [[['ضريبة المخرجات', 'Output VAT'], money(d.output)], [['ضريبة المدخلات', 'Input VAT'], money(d.input)], [['المستحق', 'Payable'], money(d.payable), true]] }), view: (d) => <><div className="grid sm:grid-cols-3 gap-3 p-3"><Stat label={['ضريبة المخرجات', 'Output VAT']} value={money(d.output)} /><Stat label={['ضريبة المدخلات', 'Input VAT']} value={money(d.input)} /><Stat label={['المستحق', 'Payable']} value={money(d.payable)} /></div><Table rows={d.rows} cols={VAT} /></> },
  'cost-centers': { title: ['ربحية مراكز التكلفة', 'Cost center results'], params: ['from', 'to'], url: (p) => `/reports/cost-centers${query({ from: p.from, to: p.to })}`, cols: [{ key: 'code', label: ['الرمز', 'Code'] }, { key: 'name', label: ['المركز', 'Center'] }, m('income', 'الإيراد', 'Income'), m('expense', 'المصروف', 'Expense'), m('net', 'الصافي', 'Net')], foot: ['income', 'expense', 'net'] },
  consolidated: { title: ['القوائم الموحدة للمجموعة', 'Consolidated statements'], params: ['from', 'to'], url: (p) => `/reports/consolidated${query({ from: p.from, to: p.to })}`, rows: (d) => [...d.income, ...d.balance].map((r: Row) => ({ code: r.code, name: r.name, ...Object.fromEntries(d.companies.map((c: Row) => [c.name, r.by[c.id] ?? '0.00'])), elimination: r.elimination, total: r.total })), paper: (d) => ({ tables: book(d) }), view: (d) => <Group d={d} /> },
  budget: { title: ['الموازنة مقابل الفعلي', 'Budget vs actual'], params: ['year'], url: (p) => `/reports/budget?year=${p.year}`, cols: [...acc, { key: 'cost_center', label: ['المركز', 'Center'] }, m('budget', 'الموازنة', 'Budget'), m('actual', 'الفعلي', 'Actual'), m('remaining', 'المتبقي', 'Remaining'), { key: 'used_pct', label: ['المستهلك', 'Used'], type: 'pct' }] },
  'cash-flow': { title: ['حركة النقدية', 'Cash movements'], params: ['from', 'to'], url: (p) => `/reports/cash-flow${query({ from: p.from, to: p.to })}`, rows: (d) => d.rows, paper: (d) => ({ tables: [{ cols: CASH, rows: d.rows }], totals: [[['رصيد أول', 'Opening'], money(d.opening)], [['رصيد آخر', 'Closing'], money(d.closing), true]] }), view: (d) => <><div className="grid grid-cols-2 gap-3 p-3"><Stat label={['رصيد أول', 'Opening']} value={money(d.opening)} /><Stat label={['رصيد آخر', 'Closing']} value={money(d.closing)} /></div><Table rows={d.rows} cols={CASH} /></> },
}

/** One column per company, then what the companies owe each other taken out, then the group. */
function Group({ d }: { d: Row }) {
  const cols: Col[] = [...acc, ...d.companies.map((c: Row): Col => ({ key: `c${c.id}`, label: [c.name, c.name], render: (r) => <span className="num">{money(r.by[c.id] ?? 0)}</span>, type: 'money' })), m('elimination', 'استبعاد البيني', 'Intercompany'), { ...m('total', 'المجموعة', 'Group'), render: (r) => <b className="num">{money(r.total)}</b> }]
  const gap = Number(d.unmatched_balance) || Number(d.unmatched_income)
  return (
    <>
      <div className="grid sm:grid-cols-3 gap-3 p-3"><Stat label={['صافي ربح المجموعة', 'Group net profit']} value={`${money(d.net)} ${d.currency}`} /><Stat label={['فرق أرصدة بين الشركات', 'Intercompany balances that differ']} value={money(d.unmatched_balance)} tone={Number(d.unmatched_balance) ? 'text-bad' : 'text-good'} /><Stat label={['فرق تعاملات بين الشركات', 'Intercompany trade that differs']} value={money(d.unmatched_income)} tone={Number(d.unmatched_income) ? 'text-bad' : 'text-good'} /></div>
      {gap ? <p className="px-3 text-warn">{t(['سجلت إحدى الشركات فاتورة لم تسجلها الأخرى؛ طابق كشف الحساب بينهما.', 'One company booked an invoice the other has not; compare their account statements.'])}</p> : null}
      {d.skipped.length > 0 && <p className="px-3 text-warn">{t(['لا تملك صلاحية على دفاتر', 'You have no access to the books of'])}: {d.skipped.join(t(['، ', ', ']))}</p>}
      <p className="px-3 pt-2 text-mute">{t(['المدين موجب والدائن سالب. تُحوّل دفاتر كل شركة بسعر الصرف المسجل اليوم.', 'Debits are positive, credits negative. Each company is translated at the stored rate.'])}</p>
      <h3 className="font-semibold px-3 pt-4 pb-1">{t(['قائمة الدخل', 'Income statement'])}</h3><Table rows={d.income} cols={cols} />
      <h3 className="font-semibold px-3 pt-4 pb-1">{t(['المركز المالي', 'Balance sheet'])}</h3><Table rows={d.balance} cols={cols} />
    </>
  )
}

export function ReportPage({ id }: { id: string }) {
  const r = REPORTS[id]!, look = useLookups()
  const [p, setP] = useState<P>({ from: yearStart(), to: today(), side: 'sale', year: today().slice(0, 4) })
  const url = r.url(p), { data, error } = useApi(url, { placeholderData: undefined })
  const rows: Row[] = data ? (r.rows ? r.rows(data) : data) : []
  const set = (k: string) => (e: { target: { value: string } }) => e.target.value !== undefined && setP({ ...p, [k]: e.target.value })
  const input = (k: string, l: Label, type: string) => <label key={k} className="flex items-center gap-2"><span className="text-mute">{t(l)}</span><input className={`field ${type === 'number' ? 'w-24' : 'w-auto'}`} type={type} value={p[k]} required onChange={(e) => e.target.value && set(k)(e)} /></label>
  const select = (k: string, l: Label, rows?: Row[]) => <select key={k} aria-label={t(l)} className="field w-auto max-w-56" value={p[k] ?? ''} onChange={(e) => setP({ ...p, ...(k === 'account' ? { partner: '' } : k === 'partner' ? { account: '' } : {}), [k]: e.target.value })}><option value="">{t(l)}…</option>{rows?.map((x) => <option key={x.id} value={x.id}>{x.code} · {nameOf(x)}</option>)}</select>
  const total = (k: string) => (rows.reduce((s, x) => s + Math.round(Number(x[k]) * 100), 0) / 100).toFixed(2)
  const sums = () => (r.foot && rows.length ? Object.fromEntries([['name', t(['المجموع', 'Total'])], ...r.foot.map((k) => [k, total(k)])]) : undefined), named = (l: Row[] | undefined, v: any) => { const x = l?.find((y) => y.id === Number(v)); return x && `${x.code} · ${nameOf(x)}` }
  const spec = (): Spec => ({ title: r.title, plain: true, ...(r.paper?.(data) ?? { tables: [{ cols: r.cols!, rows, foot: sums() }] }), meta: r.params.filter((k) => p[k]).map((k): [Label, any] => ({ from: (): [Label, any] => [['من', 'From'], p.from], to: (): [Label, any] => [['إلى', 'To'], p.to], year: (): [Label, any] => [['السنة', 'Year'], p.year], side: (): [Label, any] => [['النوع', 'Type'], p.side === 'sale' ? t(['العملاء', 'Customers']) : t(['الموردون', 'Suppliers'])], cc: (): [Label, any] => [['مركز التكلفة', 'Cost center'], named(look?.cost_centers, p.cc)], project: (): [Label, any] => [['المشروع', 'Project'], named(look?.projects, p.project)], account: (): [Label, any] => [['الحساب', 'Account'], named(look?.accounts, p.account)], partner: (): [Label, any] => [['الطرف', 'Partner'], named(look?.partners, p.partner)] })[k]()) })
  return (
    <>
      <Title actions={<div className="no-print flex flex-wrap gap-2 items-center">
        {r.params.map((k) => ({ from: () => input('from', ['من', 'From'], 'date'), to: () => input('to', ['إلى', 'To'], 'date'), year: () => input('year', ['السنة', 'Year'], 'number'), cc: () => select('cc', ['مركز التكلفة', 'Cost center'], look?.cost_centers), project: () => select('project', ['المشروع', 'Project'], look?.projects), account: () => select('account', ['الحساب', 'Account'], look?.accounts?.filter((a) => !a.is_group)), partner: () => select('partner', ['الطرف', 'Partner'], look?.partners), side: () => <select key="side" aria-label={t(['النوع', 'Type'])} className="field w-auto" value={p.side} onChange={set('side')}><option value="sale">{t(['العملاء', 'Customers'])}</option><option value="purchase">{t(['الموردون', 'Suppliers'])}</option></select> })[k]())}
        {data && <Output code={codeOf(`reports/${id}`, 'go') ?? id} title={r.title} name={id} build={spec} />}
      </div>}>{t(r.title)}</Title>
      <Alert error={error} />
      {!url ? <p className="card p-6 text-mute">{t(['اختر حساباً أو طرفاً لعرض كشفه', 'Choose an account or a partner'])}</p> : data ? <section className="card">
        {id === 'statement' && <div className="grid grid-cols-2 gap-3 p-3"><Stat label={['رصيد أول', 'Opening']} value={money(data.opening)} /><Stat label={['رصيد آخر', 'Closing']} value={money(data.closing)} /></div>}
        {r.view ? r.view(data) : <Table rows={rows} cols={r.cols!} foot={sums()} />}</section> : !error && <Loading />}
    </>
  )
}

export function Integrity() {
  const { data, error } = useApi<Row[]>('/reports/integrity')
  return (
    <>
      <Title sub={t(['كل دفتر فرعي في الإدارات يجب أن يطابق حسابه في الأستاذ العام. الفحص يُحسب لحظياً من البيانات.', 'Every departmental sub-ledger must equal its general-ledger account. Computed live from the data.'])}>{t(['مطابقة الإدارات', 'Reconciliation'])}</Title>
      <Alert error={error} />
      <section className="card">{data ? <Table rows={data} cols={[{ key: 'ok', label: ['النتيجة', 'Result'], render: (r) => r.ok ? <span className="inline-flex gap-1.5 text-good font-medium"><CircleCheck size={18} />{t(['مطابق', 'Matches'])}</span> : <span className="inline-flex gap-1.5 text-bad font-medium"><CircleAlert size={18} />{t(['فرق', 'Differs'])}</span> }, { key: 'name', label: ['الفحص', 'Check'] }, m('subledger', 'الدفتر الفرعي', 'Sub-ledger'), m('ledger', 'الأستاذ العام', 'General ledger'), m('difference', 'الفرق', 'Difference')]} /> : !error && <Loading />}</section>
    </>
  )
}

export function Periods() {
  const [year, setYear] = useState(Number(today().slice(0, 4))), can = useCan(), { data, error } = useApi<Row[]>(`/periods?year=${year}`)
  const a = can('finance:approve')
  return (
    <>
      <Title actions={<><input aria-label={t(['السنة', 'Year'])} className="field w-24 num" type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />{a && <Action bad label={['إقفال السنة', 'Close year']} path="/periods/close-year" body={{ year }} confirm={['تُنقل أرباح السنة إلى الأرباح المبقاة وتُقفل شهورها كلها.', 'Profit moves to retained earnings and all twelve months are locked.']} />}</>}>{t(['الفترات المالية', 'Fiscal periods'])}</Title>
      <Alert error={error} />
      <section className="card"><Table rows={data ?? []} cols={[{ key: 'month', label: ['الشهر', 'Month'], type: 'int' }, { key: 'entries', label: ['القيود', 'Entries'], type: 'int' }, { key: 'closed_at', label: ['الحالة', 'Status'], render: (r) => r.closed_at ? <span className="inline-flex gap-1.5"><Lock size={16} />{t(['مقفلة', 'Closed'])} · {r.closed_by}</span> : <span className="inline-flex gap-1.5 text-good"><LockOpen size={16} />{t(['مفتوحة', 'Open'])}</span> }]}
        actions={(r) => a && (r.closed_at ? can('admin:write') && <Action label={['إعادة فتح', 'Reopen']} path="/periods/reopen" body={{ year: r.year, month: r.month }} /> : <Action label={['إقفال', 'Close']} path="/periods/close" body={{ year: r.year, month: r.month }} />)} /></section>
    </>
  )
}

/** Income and expense per month: two series, one axis, with a tooltip and a table alternative. */
export function MonthBars({ data, title = ['الإيرادات والمصروفات', 'Income and expenses'], series = [['الإيرادات', 'Income'], ['المصروفات', 'Expenses']] }: { data: Row[]; title?: Label; series?: [Label, Label] }) {
  const [hi, setHi] = useState<number | null>(null)
  const peak = Math.max(1, ...data.flatMap((d) => [d.income, d.expense]))
  const step = [1, 2, 2.5, 5, 10].map((k) => k * 10 ** Math.floor(Math.log10(peak / 4))).find((s) => s * 4 >= peak) ?? peak / 4
  const top = step * 4, pct = (v: number) => `${(Math.max(0, v) / top) * 100}%`
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact' })
  return (
    <figure className="p-4">
      <figcaption className="flex flex-wrap gap-x-5 gap-y-1 items-center mb-4"><span className="font-semibold me-auto">{t(title)}{t(['، ', ', '])}{t(['آخر 6 أشهر', 'last 6 months'])}</span>{([['bg-s1', series[0]], ['bg-s2', series[1]]] as [string, Label][]).map(([c, l]) => <span key={c} className="inline-flex items-center gap-1.5 text-mute"><span className={`size-2.5 rounded-sm ${c}`} />{t(l)}</span>)}</figcaption>
      <div dir="ltr" className="flex h-52">
        <div className="relative w-12 text-xs text-mute">{[0, 1, 2, 3, 4].map((k) => <span key={k} className="absolute end-2 translate-y-1/2 num" style={{ bottom: `${k * 25}%` }}>{compact.format(step * k)}</span>)}</div>
        <div className="relative grow flex border-b border-grid">
          {[1, 2, 3, 4].map((k) => <div key={k} className="absolute inset-x-0 border-t border-grid" style={{ bottom: `${k * 25}%` }} />)}
          {data.map((d, i) => (
            <div key={d.month} tabIndex={0} aria-label={`${d.month}: ${money(d.income)} / ${money(d.expense)}`} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)} onFocus={() => setHi(i)} onBlur={() => setHi(null)} className={`relative grow basis-0 flex items-end justify-center gap-0.5 ${hi === i ? 'bg-hover/60' : ''}`}>
              <div className="w-1/4 max-w-6 rounded-t bg-s1" style={{ height: pct(d.income) }} /><div className="w-1/4 max-w-6 rounded-t bg-s2" style={{ height: pct(d.expense) }} />
              <span className="absolute top-full mt-1.5 text-xs text-mute num whitespace-nowrap">{d.month.slice(2)}</span>
              {hi === i && <div role="tooltip" dir="auto" className={`absolute z-10 top-1 ${i < data.length / 2 ? 'start-full' : 'end-full'} card shadow-lg px-3 py-2 whitespace-nowrap text-xs space-y-1`}><div className="font-semibold num">{d.month}</div><div>{t(series[0])}: <span className="num">{money(d.income)}</span></div><div>{t(series[1])}: <span className="num">{money(d.expense)}</span></div></div>}
            </div>
          ))}
        </div>
      </div>
      <details className="mt-8"><summary className="text-mute cursor-pointer">{t(['عرض كجدول', 'Show as table'])}</summary><Table rows={data} cols={[{ key: 'month', label: ['الشهر', 'Month'] }, m('income', ...series[0]), m('expense', ...series[1])]} /></details>
    </figure>
  )
}

/** Open work across the departments the user may see. */
/** What is waiting for somebody: how many, of what, and where. */
export function pending(d: Row): [number, Label, string][] {
  const todo: [any, Label, string][] = [
    [d.sales?.pending, ['أوامر بيع بانتظار الاعتماد', 'Sales orders awaiting approval'], '/sales/orders'], [d.purchase?.pending, ['أوامر شراء بانتظار الاعتماد', 'Purchase orders awaiting approval'], '/purchases/orders'],
    [d.sales?.open, ['أوامر بيع قيد التنفيذ', 'Sales orders in progress'], '/sales/orders'], [d.purchase?.open, ['أوامر شراء بانتظار الاستلام أو الفوترة', 'Purchase orders to receive or invoice'], '/purchases/orders'], [d.sales?.overdue, ['فواتير عملاء متأخرة', 'Overdue customer invoices'], '/sales/invoices'],
    [d.inventory?.supply.requisitions, ['طلبات شراء بانتظار الاعتماد', 'Requisitions awaiting approval'], '/requisitions'], [d.inventory?.supply.waves, ['موجات صرف مفتوحة', 'Open picking waves'], '/waves'], [d.inventory?.supply.ship_load, ['فواتير شحن لم تُحمّل', 'Shipping bills not loaded yet'], '/shipping'], [d.inventory?.supply.ship_settle, ['شحنات عادت ولم تُسوَّ', 'Shipments to settle'], '/shipping'], [d.inventory?.supply.reservations_due, ['حجوزات مواد حان صرفها', 'Reservations due for issue'], '/reservations'], [d.inventory?.supply.reservations - d.inventory?.supply.reservations_due, ['حجوزات مواد لموعد لاحق', 'Reservations for a later date'], '/reservations'], [d.inventory?.supply.in_transit, ['أوامر نقل بالطريق', 'Transfers on the road'], '/transfers'], [d.inventory?.supply.expired, ['تشغيلات منتهية لم تُعزل', 'Expired batches not set aside'], '/lots'], [d.inventory?.supply.near, ['تشغيلات تنتهي خلال 30 يوماً', 'Batches expiring within 30 days'], '/lots'],
    [d.manufacturing?.draft, ['أوامر إنتاج لم تبدأ', 'Production orders not started'], '/production'], [d.manufacturing?.running, ['أوامر إنتاج تحت التشغيل', 'Production in progress'], '/production'], [d.hr?.pending_leaves, ['طلبات إجازة', 'Leave requests'], '/leaves'], [d.sales?.subscriptions, ['اشتراكات حان إصدار فواتيرها', 'Subscriptions to invoice'], '/subscriptions'], [d.finance?.recurring, ['قيود متكررة حان ترحيلها', 'Recurring entries to post'], '/recurring-entries'], [d.assets?.service, ['معدات حان موعد صيانتها', 'Equipment due for service'], '/equipment'], [d.assets?.jobs, ['أوامر صيانة مفتوحة', 'Open maintenance orders'], '/work-orders'], [d.crm?.tickets, ['تذاكر خدمة مفتوحة', 'Open service tickets'], '/tickets'], [d.hr?.claims, ['مطالبات مصروفات بانتظار الاعتماد', 'Expense claims awaiting approval'], '/claims'],
    [d.crm?.open, ['فرص بيعية مفتوحة', 'Open opportunities'], '/opportunities'],
  ]
  return todo.filter(([n]) => n > 0)
}
function Worklist({ d }: { d: Row }) {
  const todo = pending(d)
  return <section className="card lg:row-span-2"><h2 className="sap-group">{t(['ينتظر الإجراء', 'Needs action'])}</h2><ul>{todo.map(([n, l, to]) => <li key={l[1]} className="border-b border-line last:border-0"><Link to={to} className="flex justify-between gap-3 px-4 py-2.5 hover:bg-hover"><span>{t(l)}</span><span className="num font-semibold">{n}</span></Link></li>)}{!todo.length && <li className="p-4 text-mute">{t(['لا شيء معلّق', 'Nothing pending'])}</li>}</ul></section>
}

export function Dashboard() {
  const { data: d, error } = useApi('/dashboard')
  if (!d) return error ? <Alert error={error} /> : <Loading />
  const peak = Math.max(1, ...(d.sales?.top ?? []).map((x: Row) => x.value))
  return (
    <>
      <Title actions={d.finance && <Link to="/integrity" className={`btn ${d.finance.integrity ? 'text-good' : 'text-bad'}`}>{d.finance.integrity ? <CircleCheck size={16} /> : <CircleAlert size={16} />}{d.finance.integrity ? t(['دفاتر الإدارات متطابقة', 'All ledgers reconcile']) : t(['يوجد فرق في المطابقة', 'Ledgers do not reconcile'])}</Link>}>{t(['لوحة المتابعة', 'Dashboard'])}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
        {d.finance && <><Stat label={['صافي ربح السنة', 'Net profit this year']} value={money(d.finance.net)} tone={Number(d.finance.net) < 0 ? 'text-bad' : ''} /><Stat label={['النقدية', 'Cash']} value={money(d.finance.cash)} /><Stat label={['لنا عند العملاء', 'Receivable']} value={money(d.finance.receivable)} /><Stat label={['علينا للموردين', 'Payable']} value={money(d.finance.payable)} /></>}
        {d.inventory && <Stat label={['قيمة المخزون', 'Stock value']} value={money(d.inventory.value)} />}
        {!d.finance && d.crm && <Stat label={['قيمة الفرص المرجحة', 'Weighted pipeline']} value={money(d.crm.weighted)} />}{!d.finance && d.hr && <Stat label={['الموظفون', 'Employees']} value={whole(d.hr.employees)} />}
      </div>
      <div className="grid lg:grid-cols-3 gap-4 items-start">
        {d.finance && <section className="card lg:col-span-2"><MonthBars data={d.finance.months} /></section>}
        <Worklist d={d} />
        {d.sales && <section className="card lg:col-span-2 p-4"><h2 className="font-semibold mb-3">{t(['الأعلى مبيعاً هذه السنة', 'Best sellers this year'])}</h2>{d.sales.top.length ? <ul className="space-y-3">{d.sales.top.map((x: Row) => <li key={x.name}><div className="flex justify-between mb-1"><span>{x.name}</span><span className="num">{money(x.value)}</span></div><div className="h-2"><div className="h-2 rounded-e bg-s1" style={{ width: `${Math.max(0, x.value / peak) * 100}%` }} /></div></li>)}</ul> : <p className="text-mute">—</p>}</section>}
        {d.inventory && <section className="card"><h2 className="sap-group">{t(['تحت حد إعادة الطلب', 'Below reorder point'])}</h2><ul>{d.inventory.low.map((x: Row) => <li key={x.id} className="flex justify-between gap-3 px-4 py-2.5 border-b border-line last:border-0"><span>{x.name}</span><span className="text-mute whitespace-nowrap">{t(['المتاح', 'Available'])} <span className="num">{qty(x.on_hand - x.reserved)}</span> · {t(['الحد', 'minimum'])} <span className="num">{qty(x.reorder_point)}</span></span></li>)}{!d.inventory.low.length && <li className="p-4 text-mute">{t(['المخزون كافٍ', 'Stock is sufficient'])}</li>}</ul></section>}
      </div>
    </>
  )
}
