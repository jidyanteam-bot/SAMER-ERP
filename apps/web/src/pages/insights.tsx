import { upright } from '../out/bidi.ts'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'
import { money, qty, t, useApi, type Label, type Row } from '../lib.tsx'
import { Alert, Loading, Stat, Table, Title } from '../ui.tsx'
import { Bars } from './parts.tsx'
import { Card } from './supply.tsx'

const LEVEL = { bad: [CircleAlert, 'text-bad', ['مهم', 'Important']], warn: [TriangleAlert, 'text-warn', ['انتبه', 'Watch']], info: [Info, 'text-brand', ['للعلم', 'For information']] } as const
const HEAD: Record<string, Label> = { code: ['الرمز', 'Code'], name: ['الاسم', 'Name'], partner: ['العميل', 'Customer'], date: ['التاريخ', 'Date'], last: ['آخر مرة', 'Last time'], other: ['تشبه', 'Similar to'], amount: ['المبلغ', 'Amount'], usual: ['المعتاد شهرياً', 'Usual per month'], days: ['الأيام', 'Days'], every: ['كان كل (يوم)', 'Used to be every (days)'], orders: ['الأوامر', 'Orders'], free: ['المتاح', 'Available'], daily: ['البيع اليومي', 'Sold per day'], qty: ['الكمية', 'Quantity'], price: ['سعر البيع', 'Price'], cost: ['التكلفة', 'Cost'], margin: ['الهامش %', 'Margin %'], before: ['الهامش السابق %', 'Margin before %'] }
const cash = ['amount', 'usual', 'price', 'cost'], plain = ['code', 'name', 'partner', 'date', 'last', 'other']

export function Advisor() {
  const { data, error } = useApi<Row[]>('/insights')
  if (!data) return error ? <Alert error={error} /> : <Loading />
  return (
    <>
      <Title sub={t(['قواعد واضحة تُطبّق على بياناتك هنا. لا يخرج شيء من النظام، والقرار لك.', 'Plain rules applied to your own data. Nothing leaves the system, and the decision is yours.'])}>{t(['المستشار الذكي', 'Smart adviser'])}</Title>
      {!data.length && <p className="card p-6 flex items-center gap-2"><CircleCheck className="text-good shrink-0" />{t(['لا شيء يحتاج انتباهك الآن.', 'Nothing needs your attention right now.'])}</p>}
      <div className="space-y-3 max-w-5xl">{data.map((x) => { const [Icon, tone, word] = LEVEL[x.level as keyof typeof LEVEL], keys = Object.keys(HEAD).filter((k) => x.rows?.some((r: Row) => r[k] != null)); return (
        <section key={x.key} className="card p-4" data-insight={x.key}>
          <div className="flex gap-3"><Icon className={`${tone} shrink-0 mt-0.5`} size={22} /><div className="grow min-w-0"><div className="flex flex-wrap items-baseline gap-x-3"><h2 className="font-semibold text-base">{t(x.title)}</h2><span className="text-mute">{t(word as unknown as Label)}</span>{x.amount && <span className="num font-medium ms-auto">{money(x.amount)}</span>}</div><p className="mt-1">{upright(t(x.detail))}</p></div></div>
          <div className="flex flex-wrap items-start gap-3 mt-3 ps-9"><Link className="btn" to={x.link}>{t(['فتح', 'Open'])}</Link>
            {x.rows && <details className="grow min-w-0"><summary className="btn">{t(['التفاصيل', 'Details'])}</summary><div className="mt-2 overflow-x-auto"><Table rows={x.rows} cols={keys.map((k) => ({ key: k, label: HEAD[k]!, ...(cash.includes(k) ? { type: 'money' as const } : plain.includes(k) ? {} : { type: 'qty' as const }) }))} /></div></details>}</div>
        </section>) })}</div>
    </>
  )
}

export function CashForecast() {
  const { data: d, error } = useApi('/insights/cash')
  if (!d) return error ? <Alert error={error} /> : <Loading />
  const low = d.weeks.reduce((a: Row, b: Row) => (Number(b.closing) < Number(a.closing) ? b : a)), sum = (k: string) => d.weeks.reduce((s: number, w: Row) => s + Number(w[k]), 0)
  return (
    <>
      <Title sub={t(['الرصيد الحالي، زائد فواتير العملاء والاشتراكات في مواعيدها، ناقص فواتير الموردين والرواتب. المتأخر يُحسب هذا الأسبوع.', 'Today’s balance, plus customer invoices and subscriptions on their dates, less supplier invoices and payroll. Overdue amounts count in this week.'])}>{t(['توقع السيولة 13 أسبوعاً', 'Cash forecast, 13 weeks'])}</Title>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4"><Stat label={['النقد الآن', 'Cash now']} value={money(d.opening)} /><Stat label={['متوقع دخوله', 'Expected in']} value={money(sum('cash_in'))} /><Stat label={['متوقع خروجه', 'Expected out']} value={money(sum('cash_out'))} /><Stat label={['أدنى رصيد', 'Lowest balance']} value={money(low.closing)} tone={Number(low.closing) < 0 ? 'text-bad' : ''} /></div>
      <section className="card"><Bars title={t(['الرصيد المتوقع في نهاية كل أسبوع', 'Expected balance at the end of each week'])} data={d.weeks.map((w: Row) => ({ label: w.from.slice(5), value: Number(w.closing), note: `${t(['داخل', 'In'])} ${qty(w.cash_in)} · ${t(['خارج', 'Out'])} ${qty(w.cash_out)}` }))} /></section>
      <Card title={['الأسابيع', 'Weeks']}><Table rows={d.weeks} cols={[{ key: 'from', label: ['من', 'From'] }, { key: 'to', label: ['إلى', 'To'] }, { key: 'cash_in', label: ['داخل', 'In'], type: 'money' }, { key: 'cash_out', label: ['خارج', 'Out'], type: 'money' }, { key: 'closing', label: ['الرصيد', 'Balance'], type: 'money' }]} /></Card>
    </>
  )
}
