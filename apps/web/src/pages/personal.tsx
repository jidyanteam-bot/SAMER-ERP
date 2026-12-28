import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { money, query, t, useApi, type Label, type Row, nameOf } from '../lib.tsx'
import { entry } from '../resources.tsx'
import { Action, Alert, Loading, Stat, Title } from '../ui.tsx'
import { Meter } from './parts.tsx'
import { MonthBars } from './reports.tsx'
import { Card } from './supply.tsx'

const Private = () => <>{t(['خاص بك وحدك: لا يراه مدير النظام ولا يدخل في حسابات الشركة.', 'Yours alone: no administrator sees it in the system and it never enters the company’s books.'])}</>
const Rows = ({ list, empty, children }: { list: Row[]; empty: Label; children: (r: Row) => ReactNode }) => list.length ? <ul>{list.map((r) => <li key={r.id ?? r.category} className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-line last:border-0">{children(r)}</li>)}</ul> : <p className="text-mute px-4 py-3">{t(empty)}</p>

/** What a person has, owes, spends and must not forget. */
export function Me() {
  const { data: d, error } = useApi('/me/summary')
  if (!d) return error ? <Alert error={error} /> : <Loading />
  const top = d.categories.slice(0, 6), all = Number(d.expense) || 1
  return (
    <>
      <Title sub={<Private />} actions={d.wallets.length > 0 && <><Action main label={['حركة جديدة', 'New entry']} path="/me/entries" fields={entry} /><Link className="btn" to="/me/entries">{t(['كل الحركات', 'All entries'])}</Link><Link className="btn" to="/me/zakat">{t(['الزكاة', 'Zakat'])}</Link></>}>{t(['مالي الشخصي', 'My money'])}</Title>
      {!d.wallets.length && <section className="card p-6 max-w-2xl"><h2 className="font-semibold mb-1">{t(['ابدأ بمحفظة', 'Start with a wallet'])}</h2><p className="text-mute mb-4">{t(['أضف نقدك أو حسابك البنكي برصيده الحالي، ثم سجّل دخلك ومصروفك.', 'Add your cash or bank account with its balance now, then note what comes in and goes out.'])}</p><Action main label={['إضافة محفظة', 'Add wallet']} path="/me/wallets" fields={[{ key: 'name', label: ['الاسم', 'Name'], required: true, def: t(['النقد', 'Cash']) }, { key: 'kind', label: ['النوع', 'Type'], type: 'select', required: true, options: ['cash', 'bank', 'card', 'savings'] }, { key: 'opening', label: ['الرصيد الحالي', 'Balance now'], type: 'number', def: 0, min: -1e12 }]} /></section>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <Stat label={['صافي ما تملك', 'Net worth']} value={money(d.worth)} tone={Number(d.worth) < 0 ? 'text-bad' : ''} /><Stat label={['دخل هذا الشهر', 'Income this month']} value={money(d.income)} /><Stat label={['مصروف هذا الشهر', 'Spent this month']} value={money(d.expense)} tone={Number(d.expense) > Number(d.income) ? 'text-warn' : ''} /><Stat label={['المدخر للأهداف', 'Saved for goals']} value={money(d.saved)} />
      </div>
      {d.over.length > 0 && <p role="status" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 mb-4">{t(['اقتربت من حد الميزانية أو تجاوزته:', 'Close to or over budget:'])} {d.over.map((o: Row) => `${o.category} (${money(o.spent)} / ${money(o.amount)})`).join(t(['، ', ', ']))}</p>}
      <div className="grid lg:grid-cols-3 gap-4 items-start">
        <section className="card lg:col-span-2"><MonthBars data={d.months} title={['دخلي ومصروفي', 'Income and spending']} series={[['الدخل', 'Income'], ['المصروف', 'Spending']]} /></section>
        <section className="card"><h2 className="sap-group">{t(['المحافظ والحسابات', 'Wallets'])}</h2><Rows list={d.wallets} empty={['لا توجد', 'None']}>{(w) => <><span>{nameOf(w)}</span><b className={`num font-medium ${Number(w.balance) < 0 ? 'text-bad' : ''}`}>{money(w.balance)}</b></>}</Rows>
          {(Number(d.lent) > 0 || Number(d.borrowed) > 0) && <Link to="/me/debts" className="flex justify-between px-4 py-2.5 border-t border-line hover:bg-hover"><span>{t(['لي عند الناس', 'Owed to me'])} <b className="num font-medium">{money(d.lent)}</b></span><span>{t(['عليّ', 'I owe'])} <b className="num font-medium">{money(d.borrowed)}</b></span></Link>}</section>
        <section className="card"><h2 className="sap-group">{t(['أين ذهب المال هذا الشهر', 'Where it went this month'])}</h2><Rows list={top} empty={['لا مصروفات هذا الشهر', 'Nothing spent this month']}>{(c) => <><span className="w-24 truncate">{c.category}</span><span className="grow"><Meter pct={(Number(c.amount) / all) * 100} /></span><span className="num w-24 text-end">{money(c.amount)}</span></>}</Rows></section>
        <section className="card"><h2 className="sap-group">{t(['فواتير قريبة', 'Bills coming up'])}</h2><Rows list={d.bills} empty={['لا فواتير خلال أسبوعين', 'No bills in the next two weeks']}>{(b) => <><span className="min-w-0"><span className="block">{b.name}</span><span className={b.days < 0 ? 'text-bad' : 'text-mute'}><span className="num">{b.next_date}</span> · <span className="num">{money(b.amount)}</span></span></span><Action label={['سداد', 'Pay bill']} path={`/me/bills/${b.id}/pay`} fields={[{ key: 'date', label: ['التاريخ', 'Date'], type: 'date', required: true }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'number', required: true }]} initial={{ amount: b.amount }} /></>}</Rows></section>
        <section className="card"><h2 className="sap-group">{t(['مهامي', 'My tasks'])}</h2><Rows list={d.tasks} empty={['لا مهام مفتوحة', 'No open tasks']}>{(x) => <><span className="min-w-0"><span className="block">{x.title}</span>{x.due_date && <span className="num text-mute">{x.due_date}</span>}</span><Action label={['تمت', 'Mark done']} method="PUT" path={`/me/tasks/${x.id}`} body={{ title: x.title, body: x.body, due_date: x.due_date, done: true }} /></>}</Rows></section>
        {d.goals.length > 0 && <section className="card lg:col-span-3"><h2 className="sap-group">{t(['أهداف الادخار', 'Savings goals'])}</h2><Rows list={d.goals} empty={['', '']}>{(g) => <><span className="w-40 truncate">{g.name}</span><span className="grow"><Meter pct={Number(g.pct)} /></span><span className="num text-mute">{money(g.saved)} / {money(g.target)}</span></>}</Rows></section>}
      </div>
    </>
  )
}

export function Zakat() {
  const [f, set] = useState<Row>({ gold_price: '', extra: '', deduct: '' }), ready = Number(f.gold_price) > 0, { data: r, error } = useApi(ready ? `/me/zakat${query(f)}` : null)
  const box = (key: string, label: Label, hint: Label) => <label className="block"><span>{t(label)}</span><input className="field num mt-1" type="number" min={0} step="any" value={f[key]} onChange={(e) => set({ ...f, [key]: e.target.value })} /><span className="text-mute text-xs">{t(hint)}</span></label>
  const line = (label: Label, v: any, strong = false) => <div className={`flex justify-between py-2 border-b border-line last:border-0 ${strong ? 'font-semibold text-base' : ''}`}><dt>{t(label)}</dt><dd className="num">{money(v)}</dd></div>
  return (
    <>
      <Title sub={<Private />}>{t(['حاسبة الزكاة', 'Zakat calculator'])}</Title>
      <div className="grid lg:grid-cols-2 gap-4 max-w-5xl items-start">
        <section className="card p-5 space-y-4">{box('gold_price', ['سعر جرام الذهب عيار 24 اليوم', 'Price of a gram of 24K gold today'], ['النصاب قيمة 85 جراماً', 'The threshold is the value of 85 grams'])}{box('extra', ['أموال أخرى تجب فيها الزكاة', 'Other money subject to zakat'], ['مثل بضاعة للتجارة أو أسهم، خارج محافظك هنا', 'Such as goods for trade or shares, outside your wallets here'])}{box('deduct', ['ما تخصمه', 'To deduct'], ['مثل دين حالّ عليك، أو مال لم يمض عليه حول', 'Such as a debt due now, or money not yet held for a year'])}</section>
        <Card title={['النتيجة', 'Result']}><div className="p-4"><Alert error={error} />{r ? <><dl>{line(['محافظك ومدخراتك', 'Wallets and savings'], r.own)}{line(['ديون لك عند الناس', 'Debts owed to you'], r.lent)}{line(['الوعاء بعد الإضافة والخصم', 'Amount after additions and deductions'], r.base)}{line(['النصاب', 'Threshold'], r.nisab)}{line(['الزكاة الواجبة (2.5%)', 'Zakat due (2.5%)'], r.zakat, true)}</dl>{!r.due && <p className="text-mute mt-2">{t(['لم يبلغ المال النصاب، فلا زكاة عليه.', 'The amount is below the threshold, so no zakat is due.'])}</p>}</> : <p className="text-mute">{t(['اكتب سعر الذهب ليظهر الحساب.', 'Enter the gold price to see the result.'])}</p>}
          <p className="text-mute text-xs mt-4">{t(['الحساب للنقد وما في حكمه إذا مضى عليه حول قمري. اسأل أهل العلم في الحالات الخاصة.', 'This covers money held for a lunar year. Ask a scholar about special cases.'])}</p></div></Card>
      </div>
    </>
  )
}
