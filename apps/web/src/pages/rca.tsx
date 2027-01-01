import { Check, ChevronDown, CircleCheck, CloudSun, Cog, Droplets, PencilRuler, Ruler, Search, ShieldCheck, Undo2, UserRound, Wrench, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { Link, useLocation } from 'react-router'
import { lang, t, useApi, useCan, useSend, type Label, type Row } from '../lib.tsx'
import { upright } from '../out/bidi.ts'
import { Output, type Spec } from '../output.tsx'
import { codeOf, TX } from '../tx.ts'
import { Action, Alert, Badge, Loading, Stat, Title, usePress } from '../ui.tsx'
import { Card } from './supply.tsx'

const BRANCH: [string, Label, LucideIcon][] = [['man', ['الأشخاص', 'People'], UserRound], ['method', ['الطريقة', 'Method'], PencilRuler], ['machine', ['الأجهزة والمعدات', 'Machines'], Cog], ['material', ['المواد والموردون', 'Materials'], Droplets], ['measurement', ['القياس والبيانات', 'Measurement'], Ruler], ['environment', ['البيئة المحيطة', 'Environment'], CloudSun]]
const AUTO: [string, Label, Label][] = [
  ['full', ['علاج كامل', 'Full repair'], ['يعالج النظام ما يستطيع: يعيد المحاولات، ويحرر التخصيص الزائد، ويصحح حدود إعادة الطلب ومدد التوريد والصيانة، وينشئ طلبات شراء تنتظر الاعتماد. تغيير البيانات يمكن إعادته.', 'The system repairs what it can: it retries, frees excess promises, corrects reorder points, supply times and service plans, and creates requisitions that await approval. Changed data can be put back.']],
  ['safe', ['العلاج الآمن فقط', 'Safe repairs only'], ['يعيد المحاولات ويحرر التخصيص الزائد ويذكّر المسؤولين، ولا يغيّر بيانات الأصناف والمعدات ولا ينشئ مستندات.', 'It retries, frees excess promises and reminds people, but does not change items or equipment and creates no documents.']],
  ['off', ['اكتشاف دون علاج', 'Find, do not repair'], ['يعرض الأسباب والعلاج المقترح، وينتظر أن تنفذه أنت.', 'It shows causes and proposed remedies, and waits for you to carry them out.']]]
const RESULT: Record<string, [...Label, string]> = { waiting: ['ينتظر التحقق', 'Waiting for its check', 'text-warn'], worked: ['نجح', 'Worked', 'text-good'], failed: ['لم يكفِ', 'Was not enough', 'text-bad'], undone: ['أُعيد كما كان', 'Put back', 'text-mute'] }
const when = (v?: string | null) => (v ? new Date(v).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—'), two = (r: Row) => t([r.ar, r.en]), PROVEN = 50
const LEVEL = (rpn: number): [Label, string] => (rpn >= 200 ? [['عالية', 'High'], 'text-bad'] : rpn >= 100 ? [['متوسطة', 'Medium'], 'text-warn'] : [['منخفضة', 'Low'], 'text-mute'])

/** Ishikawa: six branches meet in the problem; every cause says whether the data supports it. */
function Fishbone({ k }: { k: Row }) {
  const arm = (i: number, up: boolean) => { const [key, label, Icon] = BRANCH[i]!, own = k.causes.filter((c: Row) => c.m === key), hit = own.some((c: Row) => c.score >= PROVEN)
    return (
      <div key={key} className={`relative min-w-0 md:pe-12 ${up ? 'md:pb-5 flex flex-col md:justify-end' : 'md:pt-5'}`}>
        <svg aria-hidden className={`hidden md:block absolute inset-y-0 end-2 w-9 h-full ${(lang === 'ar') ? '-scale-x-100' : ''}`} preserveAspectRatio="none" viewBox="0 0 10 10"><line x1={0} y1={up ? 0 : 10} x2={10} y2={up ? 10 : 0} stroke={hit ? 'var(--bad)' : 'var(--edge)'} strokeWidth={hit ? 3 : 1.5} vectorEffect="non-scaling-stroke" /></svg>
        <h4 className={`flex items-center gap-1.5 font-semibold ${hit ? '' : 'text-mute'}`}><Icon size={16} />{t(label)}</h4>
        {own.length ? <ul className="mt-1 space-y-1.5">{own.map((c: Row) => <li key={c.key} className={c.score >= PROVEN ? '' : 'text-mute'}><span className="flex gap-1.5">{c.score >= PROVEN ? <Search size={15} className="text-bad shrink-0 mt-0.5" /> : <Check size={15} className="shrink-0 mt-0.5" />}<span><span className={c.score >= PROVEN ? 'font-medium' : ''}>{upright(t(c.cause))}</span><span className="block text-xs text-mute">{t(c.score >= PROVEN ? ['تؤيده البيانات: ', 'Supported: '] : ['مستبعد: ', 'Ruled out: '])}{upright(t(c.proof))}</span></span></span></li>)}</ul>
          : <p className="text-xs text-mute mt-1">{t(['لا يوجد فحص لهذا الفرع', 'Nothing to test on this branch'])}</p>}
      </div>) }
  return (
    <figure className="md:flex md:items-stretch" role="group" aria-label={t(['مخطط السمكة', 'Fishbone diagram'])}>
      <div className="grow min-w-0"><div className="grid gap-4 md:gap-3 md:grid-cols-3">{[0, 1, 2].map((i) => arm(i, true))}</div><div aria-hidden className="hidden md:block h-1 rounded-full" style={{ background: 'var(--ink)' }} /><div className="grid gap-4 md:gap-3 md:grid-cols-3 mt-4 md:mt-0">{[3, 4, 5].map((i) => arm(i, false))}</div></div>
      <figcaption className="hidden md:grid place-items-center w-36 shrink-0 self-center rounded-xl p-3 text-center font-semibold" style={{ background: 'var(--ink)', color: 'var(--card)' }}>{two(k)}</figcaption>
    </figure>
  )
}

function Whys({ c }: { c: Row }) {
  return <ol className="space-y-2">{c.whys.map(([q, a]: [Label, Label], i: number) => <li key={i} className="flex gap-3" style={{ marginInlineStart: `${Math.min(i, 5) * 0.75}rem` }}><span className="num grid place-items-center size-6 shrink-0 rounded-full text-xs font-semibold" style={{ background: 'var(--pick)', color: 'var(--brand)' }}>{i + 1}</span><span><b className="font-medium">{t(q)}</b><span className="block">{upright(t(a))}</span></span></li>)}
    <li className="flex gap-2 font-semibold" style={{ marginInlineStart: `${Math.min(c.whys.length, 5) * 0.75}rem` }}><Search size={18} className="text-bad shrink-0 mt-0.5" /><span>{t(['السبب الجذري: ', 'Root cause: '])}{upright(t(c.cause))}</span></li></ol>
}

function Case({ k, open, toggle }: { k: Row; open: boolean; toggle: () => void }) {
  const send = useSend(), real = k.causes.filter((c: Row) => c.score >= PROVEN), [at, setAt] = useState(0), c = real[at] ?? real[0], [word, tone] = LEVEL(k.rpn), live = !['resolved', 'dismissed'].includes(k.status)
  const waiting = new Set(k.actions.filter((a: Row) => a.result === 'waiting').map((a: Row) => a.fix)), fixes = live && k.may ? real.filter((x: Row, i: number) => x.fix && !waiting.has(x.fix.key) && real.findIndex((y: Row) => y.fix?.key === x.fix.key) === i) : []
  return (
    <section className="card" data-case={k.rule}>
      <button className="w-full text-start p-4 flex flex-wrap items-center gap-x-3 gap-y-1" aria-expanded={open} onClick={toggle}>
        <ChevronDown size={18} className={`text-mute shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} /><span className="grow basis-64 min-w-0"><b className="font-semibold text-base">{upright(two(k))}</b><span className="block text-mute">{real[0] ? <>{t(['السبب: ', 'Cause: '])}{upright(t(real[0].cause))}</> : t(['لم تؤيد البيانات أياً من الأسباب المعروفة', 'The data supports none of the known causes'])}</span></span>
        {k.recurrences > 0 && <span className="badge text-bad">{t([`عادت ${k.recurrences} مرة`, `Came back ${k.recurrences}×`])}</span>}<span className={tone}>{t(['الأولوية: ', 'Priority: '])}{t(word)} <span className="num">{k.rpn}</span></span><Badge s={k.status} />
      </button>
      {open && <div className="border-t border-line p-4 space-y-6">
        <div><h3 className="font-semibold mb-3">{t(['مخطط السمكة: الأسباب الممكنة واختبارها', 'Fishbone: possible causes, and how they tested'])}</h3><Fishbone k={k} /></div>
        {c && <div><div className="flex flex-wrap items-center gap-2 mb-3"><h3 className="font-semibold me-2">{t(['لماذا؟ خطوة خطوة', 'Why? Step by step'])}</h3>{real.length > 1 && real.map((x: Row, i: number) => <button key={x.key} className="pill" aria-pressed={x === c} onClick={() => setAt(i)}>{t([`السبب ${i + 1}`, `Cause ${i + 1}`])}</button>)}</div><Whys key={c.key} c={c} />
          {c.advice && <p className="mt-3 flex gap-2"><UserRound size={18} className="text-brand shrink-0 mt-0.5" /><span><b className="font-medium">{t(['المطلوب منك: ', 'What you can do: '])}</b>{upright(t(c.advice))}</span></p>}{c.link && <Link className="btn mt-3" to={c.link}>{t(['فتح الشاشة المعنية', 'Open the screen concerned'])}</Link>}</div>}
        {k.actions.length > 0 && <div><h3 className="font-semibold mb-2">{t(['ما نُفّذ', 'What was done'])}</h3><ul className="space-y-2">{[...k.actions].reverse().map((a: Row) => <li key={a.at + a.fix} className="flex flex-wrap items-center gap-x-3 gap-y-1"><Wrench size={16} className="text-mute shrink-0" /><span className="grow basis-64">{upright(two(a))}<span className="block text-xs text-mute"><span className="num">{when(a.at)}</span> · {a.by ?? t(['تلقائياً', 'Automatic'])}</span></span><span className={`font-medium ${RESULT[a.result]![2]}`}>{t([RESULT[a.result]![0], RESULT[a.result]![1]])}</span>
          {a.undo && k.may && <button className="btn" disabled={send.isPending} onClick={() => send.mutate({ path: `/rca/${k.id}/undo`, body: { at: a.at } })}><Undo2 size={16} />{t(['إعادته كما كان', 'Put back'])}</button>}</li>)}</ul></div>}
        {live && k.check_at && k.status === 'fixing' && <p className="text-mute flex gap-2"><ShieldCheck size={18} className="shrink-0" /><span>{t(['يتحقق النظام من النتيجة في ', 'The system checks the result on '])}<span className="num">{when(k.check_at)}</span>{t(['. إن بقيت المشكلة انتقل إلى السبب التالي أو طلب قرارك.', '. If the problem is still there it tries the next cause or asks you.'])}</span></p>}
        {k.note && <p>{t(['ملاحظة: ', 'Note: '])}{k.note}</p>}<Alert error={send.error} />
        <div className="flex flex-wrap gap-2 items-center">
          {fixes.map((x: Row) => <button key={x.fix.key} className="btn btn-main" disabled={send.isPending} onClick={() => send.mutate({ path: `/rca/${k.id}/fix`, body: { fix: x.fix.key } })}><Wrench size={16} />{t(x.fix.label)}</button>)}
          {k.link && <Link className="btn" to={k.link}>{t(['فتح المشكلة', 'Open the problem'])}</Link>}<Output code={codeOf('rca', 'go') ?? 'RCA'} title={['تقرير السبب الجذري', 'Root cause report']} name={`root-cause-${k.id}`} build={() => report(k)} />
          {live && k.may && <Action label={['ليست مشكلة', 'Not a problem']} path={`/rca/${k.id}/dismiss`} fields={[{ key: 'note', label: ['السبب', 'Reason'], required: true }]} />}
          <span className="text-xs text-mute ms-auto">{t([`الخطورة ${k.severity} × التكرار ${k.occurrence} × صعوبة الملاحظة ${k.detection}`, `Severity ${k.severity} × occurrence ${k.occurrence} × hard to notice ${k.detection}`])}</span>
        </div>
      </div>}
    </section>
  )
}

const word = (s: string): Label => ({ person: ['تحتاج قرارك', 'Needs your decision'], fixing: ['عولجت وتحت التحقق', 'Repaired, being checked'], resolved: ['حُلّت', 'Solved'], dismissed: ['ليست مشكلة', 'Not a problem'] } as Record<string, Label>)[s] ?? ['مفتوحة', 'Open']
const report = (k: Row): Spec => ({
  title: ['تقرير السبب الجذري', 'Root cause report'], number: `RCA-${k.id}`, meta: [[['المشكلة', 'Problem'], two(k)], [['الحالة', 'Status'], t(word(k.status))], [['أول ظهور', 'First seen'], when(k.first_at)], [['آخر ظهور', 'Last seen'], when(k.last_at)], [['رقم الأولوية', 'Priority number'], `${k.severity} × ${k.occurrence} × ${k.detection} = ${k.rpn}`], [['مرات العودة', 'Came back'], String(k.recurrences)]],
  tables: [
    { title: ['الأسباب الممكنة (مخطط السمكة)', 'Possible causes (fishbone)'], cols: [{ key: 'm', label: ['الفرع', 'Branch'], text: (c) => t(BRANCH.find(([b]) => b === c.m)![1]) }, { key: 'cause', label: ['السبب', 'Cause'], text: (c) => t(c.cause) }, { key: 'proof', label: ['الدليل', 'Evidence'], text: (c) => t(c.proof) }, { key: 'score', label: ['النتيجة', 'Result'], text: (c) => t(c.score >= PROVEN ? ['تؤيده البيانات', 'Supported'] : ['مستبعد', 'Ruled out']) }], rows: k.causes },
    ...k.causes.filter((c: Row) => c.score >= PROVEN).slice(0, 2).map((c: Row) => ({ title: [`لماذا؟ — ${c.cause[0]}`, `Why? — ${c.cause[1]}`] as unknown as Label, cols: [{ key: 'n', label: ['م', '#'] as Label, type: 'int' as const }, { key: 'q', label: ['السؤال', 'Question'] as Label, text: (r: Row) => t(r.q) }, { key: 'a', label: ['الجواب من البيانات', 'Answer from the data'] as Label, text: (r: Row) => t(r.a) }], rows: c.whys.map(([q, a]: [Label, Label], i: number) => ({ n: i + 1, q, a })) })),
    ...(k.actions.length ? [{ title: ['ما نُفّذ', 'What was done'] as Label, cols: [{ key: 'at', label: ['الوقت', 'Time'] as Label, text: (a: Row) => when(a.at) }, { key: 'ar', label: ['العلاج', 'Remedy'] as Label, text: two }, { key: 'by', label: ['نفّذه', 'By'] as Label, text: (a: Row) => a.by ?? t(['تلقائياً', 'Automatic']) }, { key: 'result', label: ['النتيجة', 'Result'] as Label, text: (a: Row) => t([RESULT[a.result]![0], RESULT[a.result]![1]]) }], rows: k.actions }] : [])],
  notes: k.note ? [[['ملاحظة', 'Note'], k.note]] : [], signs: [['أعدّه', 'Prepared by'], ['اعتمده', 'Approved by']],
})
const register = (d: Row, rows: Row[]): Spec => ({ title: ['سجل الأسباب الجذرية', 'Root cause register'], plain: true, meta: [[['آخر فحص', 'Last check'], when(d.last_at)]], tables: [
  { cols: [{ key: 'ar', label: ['المشكلة', 'Problem'], text: two }, { key: 'cause', label: ['السبب الجذري', 'Root cause'], text: (k) => (k.causes[0]?.score >= PROVEN ? t(k.causes[0].cause) : '—') }, { key: 'status', label: ['الحالة', 'Status'], text: (k) => t(word(k.status)) }, { key: 'rpn', label: ['الأولوية', 'Priority'], type: 'int' }, { key: 'recurrences', label: ['عادت', 'Came back'], type: 'int' }, { key: 'done', label: ['آخر علاج', 'Last remedy'], text: (k) => (k.actions.length ? two(k.actions.at(-1)) : '—') }], rows },
  { title: ['الأسباب الأكثر أثراً', 'Causes with the most effect'], cols: [{ key: 'cause', label: ['السبب', 'Cause'], text: (p) => t(p.cause) }, { key: 'rule', label: ['المجال', 'Area'], text: (p) => t(p.rule) }, { key: 'count', label: ['المشكلات', 'Problems'], type: 'int' }, { key: 'rpn', label: ['الأثر', 'Effect'], type: 'int' }, { key: 'share', label: ['التراكمي', 'Cumulative'], type: 'pct' }], rows: d.pareto }] })

/** ZRCA: what goes wrong, why, and what was done about it. */
export function RootCause() {
  const { data: d, error } = useApi<Row>('/rca', { refetchInterval: 60_000 }), can = useCan(), loc = useLocation(), asked = TX[new URLSearchParams(loc.search).get('t') ?? '']?.init?.view as string | undefined
  const [pick, setPick] = useState<{ key: string; view: string } | null>(null), view = pick?.key === loc.key ? pick.view : asked ?? 'live', setView = (v: string) => setPick({ key: loc.key, view: v }), [shown, setShown] = useState<number | null>(null)
  const run = useSend(), save = useSend(); usePress('Check now', () => run.mutate({ path: '/rca/run' }))
  if (!d) return error ? <Alert error={error} /> : <Loading />
  const of = (...s: string[]) => d.cases.filter((k: Row) => s.includes(k.status)), live = of('open', 'person', 'fixing'), past = of('resolved', 'dismissed'), rows = view === 'past' ? past : live, top = Math.max(1, ...d.pareto.map((p: Row) => p.rpn)), mode = AUTO.find(([k]) => k === d.auto)!
  return (
    <>
      <Title sub={t(['يفحص النظام نفسه وأعمال الشركة كل ربع ساعة: يسأل لماذا حتى يصل إلى السبب، ويعالجه، ثم يتحقق أنه لم يعد.', 'Every quarter of an hour the system checks itself and the work of the company: it asks why until it reaches the cause, repairs it, then makes sure it stays away.'])}
        actions={<><button className="btn btn-main" disabled={run.isPending} onClick={() => run.mutate({ path: '/rca/run' })}><Search size={16} />{t(['افحص الآن', 'Check now'])}</button><Output code={codeOf('rca', 'go') ?? 'RCA'} title={['سجل الأسباب الجذرية', 'Root cause register']} name="root-causes" build={() => register(d, rows)} /></>}>{t(['كاشف الأسباب الجذرية', 'Root cause finder'])}</Title>
      <Alert error={run.error ?? save.error} />{run.data && <p role="status" className="mb-3">{t([`وُجد ${run.data.found}، ونُفّذ ${run.data.fixed} علاجاً، وتأكد حل ${run.data.resolved}.`, `${run.data.found} found, ${run.data.fixed} remedies carried out, ${run.data.resolved} confirmed solved.`])}</p>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Stat label={['تحتاج قرارك', 'Need your decision']} value={String(of('person', 'open').length)} tone={of('person', 'open').length ? 'text-warn' : ''} /><Stat label={['عولجت وتحت التحقق', 'Repaired, being checked']} value={String(of('fixing').length)} /><Stat label={['حُلّت خلال 60 يوماً', 'Solved in 60 days']} value={String(of('resolved').length)} tone="text-good" /><Stat label={['آخر فحص', 'Last check']} value={d.last_at ? when(d.last_at) : t(['لم يبدأ بعد', 'Not yet'])} /></div>
      <div className="pills">{([['live', ['المشكلات القائمة', 'Current problems'], live.length], ['causes', ['الأسباب الأكثر أثراً', 'Causes with the most effect'], d.pareto.length], ['past', ['ما انتهى', 'Finished'], past.length], ['how', ['الإعداد وما يُفحص', 'Settings and checks'], null]] as [string, Label, number | null][]).map(([k, l, n]) => <button key={k} className="pill" aria-pressed={view === k} onClick={() => setView(k)}>{t(l)}{n !== null && <span className="num">{n}</span>}</button>)}</div>
      {(view === 'live' || view === 'past') && <div className="space-y-3 mt-3">{!rows.length && <p className="card p-6 flex items-center gap-2"><CircleCheck className="text-good shrink-0" />{t(view === 'live' ? ['لا توجد مشكلات قائمة.', 'There are no current problems.'] : ['لم ينتهِ شيء بعد.', 'Nothing has finished yet.'])}</p>}{rows.map((k: Row, i: number) => { const open = shown === null ? i === 0 && view === 'live' : shown === k.id; return <Case key={k.id} k={k} open={open} toggle={() => setShown(open ? -1 : k.id)} /> })}</div>}
      {view === 'causes' && <Card title={['الأسباب الأكثر أثراً', 'Causes with the most effect']}><p className="text-mute px-4 pt-4">{t(['عالج الأعلى أولاً. الأثر مجموع أرقام الأولوية للمشكلات التي يسببها، والتراكمي نصيب هذا السبب وما فوقه من الأثر كله.', 'Deal with the top ones first. The effect adds up the priority numbers of the problems a cause makes; the cumulative share is that cause and all above it.'])}</p>
        {!d.pareto.length ? <p className="p-4">{t(['لا توجد أسباب مؤكدة بعد.', 'No confirmed causes yet.'])}</p> : <ol className="p-4 space-y-3">{d.pareto.map((p: Row, i: number) => <li key={i}><div className="flex flex-wrap items-baseline gap-x-3"><b className="font-medium">{upright(t(p.cause))}</b><span className="text-mute">{t(p.rule)} · {t([`${p.count} مشكلة`, `${p.count} problems`])}</span><span className="ms-auto"><b className="num">{p.rpn}</b> <span className="text-mute">{t(['التراكمي', 'Cumulative'])} <span className="num">{p.share}%</span></span></span></div><div className="h-3 mt-1"><div className="h-full rounded-e bg-s1" style={{ width: `${(p.rpn / top) * 100}%` }} /></div></li>)}</ol>}</Card>}
      {view === 'how' && <><Card title={['العلاج التلقائي', 'Automatic repair']}><div className="p-4"><div className="flex flex-wrap gap-2">{AUTO.map(([k, l]) => <button key={k} className="pill" aria-pressed={d.auto === k} disabled={!can('admin:write') || save.isPending} onClick={() => save.mutate({ path: '/rca/settings', method: 'PUT', body: { auto: k } })}>{t(l)}</button>)}</div><p className="mt-3">{t(mode[2])}</p>
        <p className="mt-2 text-mute">{t(['لا يرحّل النظام قيوداً ولا يحرك مخزوناً ولا يشتري ولا يحذف مستندات من نفسه في أي وضع. وإذا كان الخلل في البرنامج نفسه فإنه يحدد مكانه ويبلغك به، وإصلاحه يحتاج إصداراً جديداً.', 'In no setting does the system post entries, move stock, buy, or delete documents on its own. When the fault is in the program itself it names the place and tells you; repairing it needs a new version.'])}</p></div></Card>
        <Card title={['ما يُفحص', 'What is checked']}><ul className="p-4 grid sm:grid-cols-2 gap-2">{d.rules.map((r: Row) => { const n = live.filter((k: Row) => k.rule === r.key).length; return <li key={r.key} className="flex gap-2">{n ? <Search size={18} className="text-bad shrink-0" /> : <CircleCheck size={18} className="text-good shrink-0" />}<span>{t(r.name)}{n > 0 && <span className="text-mute"> · {t([`${n} قائمة`, `${n} current`])}</span>}</span></li> })}</ul></Card></>}
    </>
  )
}
