import { CircleAlert, CircleCheck, CircleHelp, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { t, today, useApi, useCan, type Label, type Row } from '../lib.tsx'
import { upright } from '../out/bidi.ts'
import { Output, type Spec } from '../output.tsx'
import { codeOf } from '../tx.ts'
import { Action, Alert, Badge, Loading, Stat, Title } from '../ui.tsx'
import { Attachments } from './platform.tsx'
import { Card } from './supply.tsx'

const LEVEL = { good: [CircleCheck, 'text-good', ['سليم', 'In order']], warn: [TriangleAlert, 'text-warn', ['انتبه', 'Attention']], bad: [CircleAlert, 'text-bad', ['مرفوض', 'Fails']] } as const
const RESULT: [string, Label][] = [['found', ['موجودة ومطابقة', 'Found, and it matches']], ['mismatch', ['موجودة لكن البيانات مختلفة', 'Found, but the details differ']], ['not_found', ['غير موجودة', 'Not found']]]

/** One certificate: what can be tested from its own details, and what its issuer says. */
export function Certificate() {
  const { id } = useParams(), { data: c, error } = useApi<Row>(`/certificates/${id}`), can = useCan()
  if (!c) return error ? <Alert error={error} /> : <Loading />
  const name = `${c.standard}${c.edition ? `:${c.edition}` : ''}`, rows: [Label, any][] = [[['صاحب الشهادة', 'Holder'], c.holder], [['المعيار', 'Standard'], name], [['رقم الشهادة', 'Certificate number'], c.number], [['الجهة المانحة', 'Certification body'], c.issuer], [['جهة الاعتماد', 'Accreditation body'], c.accreditor ?? '—'], [['الإصدار', 'Issued'], c.issued_on], [['الانتهاء', 'Expires'], c.expires_on], [['آخر تدقيق', 'Last audit'], c.last_audit_on ?? '—'], [['النطاق', 'Scope'], c.scope ?? '—'], ...(c.verified_on ? [[['تحقق منها', 'Checked by'], `${c.verifier ?? '—'} · ${c.verified_on} · ${c.verified_source}`] as [Label, any]] : [])]
  const spec = (): Spec => ({ title: ['تقرير فحص شهادة', 'Certificate check report'], number: c.number, meta: rows, signs: [['فحصها', 'Checked by'], ['اعتمدها', 'Approved by']], tables: [{ cols: [{ key: 'text', label: ['الفحص', 'Check'], text: (x) => t(x.text) }, { key: 'level', label: ['النتيجة', 'Result'], text: (x) => t(LEVEL[x.level as 'good'][2] as unknown as Label) }], rows: c.checks }], notes: [[['تنبيه', 'Note'], t(NOTE)]] })
  return (
    <>
      <Title sub={c.holder} actions={<><Badge s={c.verdict} />{can('purchase:write') && <><Action main label={['تسجيل التحقق', 'Record check']} path={`/certificates/${c.id}/verify`} fields={[{ key: 'result', label: ['نتيجة البحث في سجل الجهة', "What the issuer's register says"], type: 'select', required: true, options: () => RESULT.map(([k, l]) => ({ id: k, name: t(l) })) }, { key: 'source', label: ['أين تحققت؟', 'Where did you check?'], required: true, hint: ['موقع الجهة المانحة، أو سجل الشهادات الدولي، أو رسالة منها', "The issuer's website, the international certificate register, or a letter"] }, { key: 'date', label: ['التاريخ', 'Date'], type: 'date', required: true, def: today() }]} /><Link className="btn" to={`/tx?t=${encodeURIComponent(codeOf('certificates', 'edit')!)}&n=${encodeURIComponent(c.number)}`}>{t(['تعديل', 'Edit'])}</Link></>}<Output code={codeOf('certificates', 'go') ?? 'ISO'} title={['تقرير فحص شهادة', 'Certificate check report']} name={`certificate-${c.id}`} build={spec} /></>}>{name} · <span className="num">{c.number}</span></Title>
      <Card title={['نتيجة الفحص', 'Result of the checks']}><ul className="p-4 space-y-2">{c.checks.map((x: Row) => { const [Icon, tone] = LEVEL[x.level as 'good']; return <li key={x.key} className="flex gap-2"><Icon size={18} className={`${tone} shrink-0 mt-0.5`} /><span>{upright(t(x.text))}</span></li> })}</ul><p className="px-4 pb-4 text-mute">{t(NOTE)} <a className="text-brand underline" href="https://www.iafcertsearch.org" target="_blank" rel="noreferrer">{t(['فتح سجل الشهادات الدولي', 'Open the international certificate register'])}</a></p></Card>
      <Card title={['بيانات الشهادة', 'Details of the certificate']}><dl className="p-4 grid sm:grid-cols-2 gap-x-6 gap-y-2">{rows.map(([l, v]) => <div key={l[1]}><dt className="text-mute">{t(l)}</dt><dd className="font-medium break-words">{v}</dd></div>)}</dl></Card>
      <Attachments type="certificate" id={c.id} />
    </>
  )
}
const NOTE: Label = ['يفحص النظام اتساق بيانات الشهادة وتواريخها. أما صحتها فلا تثبت إلا من سجل الجهة المانحة أو سجل الشهادات الدولي، فابحث برقمها ثم سجّل النتيجة هنا.', "The system tests whether the details and dates hold together. Only the issuer's register, or the international certificate register, proves a certificate genuine: look up its number, then record the result here."]

const STATE: Record<string, [Label, string, typeof CircleCheck]> = { met: [['مستوفى', 'Met'], 'text-good', CircleCheck], partial: [['مستوفى جزئياً', 'Partly met'], 'text-warn', TriangleAlert], gap: [['غير مستوفى', 'Not met'], 'text-bad', CircleAlert], unknown: [['لم يُقيَّم', 'Not assessed'], 'text-mute', CircleHelp], na: [['لا ينطبق', 'Not applicable'], 'text-mute', CircleCheck] }
/** ZISO_CHK: the company against the clauses of a standard, from data where there is any. */
export function Readiness() {
  const [standard, setStandard] = useState('ISO 9001'), { data: d, error } = useApi<Row>(`/iso/readiness?standard=${encodeURIComponent(standard)}`), can = useCan(), [only, setOnly] = useState('')
  if (!d) return error ? <Alert error={error} /> : <Loading />
  const count = (s: string) => d.rows.filter((r: Row) => r.status === s).length, rows = d.rows.filter((r: Row) => !only || r.status === only)
  const spec = (): Spec => ({ title: [`تقرير الجاهزية: ${standard}`, `Readiness report: ${standard}`], meta: [[['التاريخ', 'Date'], today()], [['الجاهزية', 'Readiness'], `${d.score}%`], [['ما قُيّم', 'Assessed'], `${d.known} / ${d.total}`]], signs: [['ممثل الإدارة', 'Management representative'], ['المدير العام', 'General manager']], tables: [{ cols: [{ key: 'clause', label: ['البند', 'Clause'] }, { key: 'text', label: ['المطلوب', 'Requirement'], text: (r) => t(r.text) }, { key: 'status', label: ['الحالة', 'Status'], text: (r) => t(STATE[r.status]![0]) }, { key: 'proof', label: ['الدليل', 'Evidence'], text: (r) => [r.proof && t(r.proof.text), r.review && `${r.review.note} (${r.review.on})`].filter(Boolean).join(' · ') || '—' }], rows: d.rows }], notes: [[['تنبيه', 'Note'], t(WARN)]] })
  return (
    <>
      <Title sub={t(WARN)} actions={<Output code={codeOf('iso', 'go') ?? 'ISO'} title={['تقرير الجاهزية', 'Readiness report']} name={`readiness-${standard.replace(/\W+/g, '-')}`} build={spec} />}>{t(['فحص الجاهزية لشهادات ISO', 'ISO readiness check'])}</Title>
      <div className="pills">{d.standards.map((s: Row) => <button key={s.key} className="pill" aria-pressed={s.key === standard} onClick={() => setStandard(s.key)}>{s.key} · {t(s.name)}</button>)}</div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-3"><Stat label={['الجاهزية', 'Readiness']} value={`${d.score}%`} tone={d.score >= 80 ? 'text-good' : d.score >= 50 ? 'text-warn' : 'text-bad'} /><Stat label={['بنود قُيّمت', 'Clauses assessed']} value={`${d.known} / ${d.total}`} /><Stat label={['غير مستوفاة', 'Not met']} value={String(count('gap'))} tone={count('gap') ? 'text-bad' : ''} />
        <Stat label={['شهادة الشركة', 'The company certificate']} value={d.certificates[0] ? <Link className="text-brand underline" to={`/certificates/${d.certificates[0].id}`}><Badge s={d.certificates[0].verdict} /></Link> : t(['غير مسجلة', 'Not recorded'])} /></div>
      <div className="pills">{([['', ['الكل', 'All']], ...Object.entries(STATE).map(([k, [l]]) => [k, l])] as [string, Label][]).map(([k, l]) => <button key={k} className="pill" aria-pressed={only === k} onClick={() => setOnly(k)}>{t(l)}<span className="num">{k ? count(k) : d.rows.length}</span></button>)}</div>
      <section className="card mt-3"><ul className="divide-y divide-line">{rows.map((r: Row) => { const [word, tone, Icon] = STATE[r.status]!; return <li key={r.clause} className="p-4 flex flex-wrap gap-x-4 gap-y-2 items-start"><span className="num font-semibold w-16 shrink-0">{r.clause}</span><div className="grow basis-64 min-w-0"><p className="font-medium">{t(r.text)}</p>{r.proof && <p className="text-mute mt-0.5">{t(['من البيانات: ', 'From the data: '])}{upright(t(r.proof.text))}</p>}{r.review && <p className="text-mute mt-0.5">{t(['تقييمكم: ', 'Your finding: '])}{t(STATE[r.review.status]![0])}، {r.review.note} <span className="num">({r.review.on})</span>{r.review.old && <span className="text-warn"> · {t(['مضى عليه أكثر من سنة', 'Over a year old'])}</span>}</p>}</div>
        <span className={`inline-flex items-center gap-1.5 font-medium ${tone}`}><Icon size={18} />{t(word)}</span><span className="flex gap-2">{r.link && <Link className="btn" to={r.link}>{t(['فتح', 'Open'])}</Link>}{can('admin:write') && <Action label={['تقييم', 'Assess']} path="/iso/review" method="PUT" body={{ standard, clause: r.clause }} fields={[{ key: 'status', label: ['الحالة', 'Status'], type: 'select', required: true, options: () => ['met', 'partial', 'gap', 'na'].map((k) => ({ id: k, name: t(STATE[k]![0]) })) }, { key: 'note', label: ['الدليل أو النقص', 'Evidence, or what is missing'], type: 'textarea', required: true, full: true }]} />}</span></li> })}</ul></section>
    </>
  )
}
const WARN: Label = ['تقدير داخلي يساعد على الاستعداد، ولا يمنح شهادة؛ الشهادة تصدرها جهة منح معتمدة بعد تدقيقها. البنود مصوغة بكلماتنا، والمرجع هو النص الرسمي للمعيار.', 'An internal estimate to help you prepare; it grants no certificate. Only an accredited certification body does, after its audit. The clauses are in our own words; the official text of the standard decides.']
