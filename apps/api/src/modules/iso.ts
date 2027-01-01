import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { addDays, fail, list, one, route, setting, today, zDate, zId, zList, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { measure } from '../processes.ts'
import { clean } from './master.ts'

type L = [ar: string, en: string]
/**
 * Standards a company can be certified to, with the editions and the last day a certificate of an older edition counts.
 * Sources for 9001 and 14001: public notices of certification bodies, 2026. For ISO 14001 they differ by some weeks; the earlier day is used.
 */
type Edition = { year: number; from?: string; until?: string }
export const STANDARDS: Record<string, { name: L; editions?: Edition[]; guide?: true; system?: false }> = {
  'ISO 9001': { name: ['إدارة الجودة', 'Quality management'], editions: [{ year: 2008, until: '2018-09-15' }, { year: 2015, until: '2029-09-30' }, { year: 2026, from: '2026-09-16' }] },
  'ISO 14001': { name: ['الإدارة البيئية', 'Environmental management'], editions: [{ year: 2004, until: '2018-09-15' }, { year: 2015, until: '2029-04-14' }, { year: 2026, from: '2026-04-15' }] },
  'ISO 45001': { name: ['السلامة والصحة المهنية', 'Occupational health and safety'], editions: [{ year: 2018, from: '2018-03-12' }] },
  'ISO 22000': { name: ['سلامة الغذاء', 'Food safety'], editions: [{ year: 2005, until: '2021-06-29' }, { year: 2018, from: '2018-06-19' }] },
  'ISO/IEC 27001': { name: ['أمن المعلومات', 'Information security'], editions: [{ year: 2013, until: '2025-10-31' }, { year: 2022, from: '2022-10-25' }] },
  'ISO 50001': { name: ['إدارة الطاقة', 'Energy management'] }, 'ISO 13485': { name: ['الأجهزة الطبية', 'Medical devices'] }, 'ISO 22301': { name: ['استمرارية الأعمال', 'Business continuity'] }, 'ISO 37001': { name: ['مكافحة الرشوة', 'Anti-bribery'] },
  'FSSC 22000': { name: ['سلامة الغذاء', 'Food safety'], system: false }, HACCP: { name: ['تحليل المخاطر في الغذاء', 'Food hazard analysis'], system: false }, GMP: { name: ['ممارسات التصنيع الجيد', 'Good manufacturing practice'], system: false }, Halal: { name: ['الحلال', 'Halal'], system: false },
  'OHSAS 18001': { name: ['ملغى، حل محله ISO 45001', 'Withdrawn, replaced by ISO 45001'], editions: [{ year: 2007, until: '2021-09-30' }] },
  'ISO 9000': { name: ['مفردات فقط', 'Vocabulary only'], guide: true }, 'ISO 9004': { name: ['إرشادات', 'Guidance'], guide: true }, 'ISO 19011': { name: ['إرشادات التدقيق', 'Auditing guidance'], guide: true }, 'ISO 26000': { name: ['إرشادات المسؤولية الاجتماعية', 'Social responsibility guidance'], guide: true }, 'ISO 31000': { name: ['إرشادات إدارة المخاطر', 'Risk management guidance'], guide: true },
}
type Check = { key: string; level: 'good' | 'warn' | 'bad'; text: L }
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5), letters = (s?: string | null) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/** Everything about a certificate that can be tested from what is written on it. Only the body that issued it can say that it is genuine. */
export function judge(c: Row, on = today()): Check[] {
  const out: Check[] = [], add = (key: string, level: Check['level'], ar: string, en: string) => out.push({ key, level, text: [ar, en] }), s = STANDARDS[c.standard], left = days(on, c.expires_on), e = s?.editions?.find((x) => x.year === c.edition), latest = s?.editions?.at(-1)
  if (s?.guide) add('guide', 'bad', `${c.standard} دليل إرشادي لا تُمنح به شهادات`, `${c.standard} is guidance; nobody can be certified to it`)
  if (c.state !== 'active') add('state', 'bad', c.state === 'suspended' ? 'الشهادة موقوفة' : 'الشهادة مسحوبة', c.state === 'suspended' ? 'The certificate is suspended' : 'The certificate was withdrawn')
  if (left < 0) add('expiry', 'bad', `انتهت منذ ${-left} يوماً`, `Expired ${-left} days ago`)
  else if (left <= 180) add('expiry', 'warn', `تنتهي بعد ${left} يوماً، وتدقيق التجديد يحتاج أشهراً`, `Expires in ${left} days; a renewal audit takes months`)
  else add('expiry', 'good', `سارية ${left} يوماً أخرى`, `Valid for another ${left} days`)
  if (c.issued_on > on) add('issued', 'bad', 'تاريخ الإصدار في المستقبل', 'The issue date is in the future')
  if (s?.editions) {
    if (!c.edition) add('edition', 'warn', 'سنة نسخة المعيار غير مسجلة', 'The edition year of the standard is not recorded')
    else if (!e) add('edition', 'bad', `لا توجد نسخة ${c.edition} من ${c.standard}`, `There is no ${c.edition} edition of ${c.standard}`)
    else if (e.from && c.issued_on < e.from) add('edition', 'bad', `صدرت الشهادة قبل نشر نسخة ${e.year} من المعيار`, `The certificate was issued before the ${e.year} edition was published`)
    else if (e.until && e.until < on) add('edition', 'bad', `شهادات نسخة ${e.year} لم تعد سارية منذ ${e.until}`, `Certificates to the ${e.year} edition stopped counting on ${e.until}`)
    else if (e.until) add('edition', e.until < c.expires_on || days(on, e.until) < 365 ? 'warn' : 'good', `نسخة ${e.year} تُقبل حتى ${e.until} تقريباً، والنسخة الجديدة ${latest!.year}. أكّد الموعد مع الجهة المانحة`, `The ${e.year} edition counts until about ${e.until}; the new edition is ${latest!.year}. Confirm the date with your certification body`)
    else add('edition', 'good', `نسخة ${e.year} هي الحالية`, `The ${e.year} edition is current`)
  }
  if (/^(iso|internationalorganizationforstandardization|الأيزو|الايزو|المنظمةالدوليةللتقييس)$/.test(letters(c.issuer))) add('issuer', 'bad', 'منظمة ISO لا تصدر شهادات؛ الشهادة تصدرها جهة منح مستقلة', 'ISO issues no certificates; an independent certification body does')
  else if (letters(c.issuer) && letters(c.issuer) === letters(c.holder)) add('issuer', 'bad', 'أصدرها صاحبها لنفسه', 'The holder issued it to itself')
  if (s?.system !== false && !s?.guide) {
    if (!letters(c.accreditor)) add('accredited', 'warn', 'لا توجد جهة اعتماد مسجلة للجهة المانحة؛ قد لا يقبلها العملاء', 'No accreditation body is recorded for the issuer; customers may not accept it')
    else add('accredited', 'good', `الجهة المانحة معتمدة لدى ${c.accreditor} بحسب المسجل`, `The issuer is accredited by ${c.accreditor}, as recorded`)
    if (days(c.issued_on, c.expires_on) > 1280) add('cycle', 'bad', 'مدة الشهادة أطول من دورة الثلاث سنوات المعمول بها', 'It runs longer than the usual three-year cycle')
    const seen = c.last_audit_on && c.last_audit_on > c.issued_on ? c.last_audit_on : c.issued_on
    if (left >= 0 && days(seen, on) > 395) add('audit', 'warn', `لا يوجد تدقيق مراقبة سنوي مسجل منذ ${seen}`, `No yearly surveillance audit is recorded since ${seen}`)
    else if (left >= 0) add('audit', 'good', 'التدقيق السنوي في موعده', 'The yearly audit is on time')
  }
  if (c.same_number > 1) add('number', 'bad', 'الرقم نفسه مسجل لأكثر من جهة', 'The same number is recorded for more than one holder')
  if (c.verified_result === 'not_found') add('verified', 'bad', `لم يُعثر عليها عند التحقق في ${c.verified_on}`, `It was not found when checked on ${c.verified_on}`)
  else if (c.verified_result === 'mismatch') add('verified', 'bad', `بياناتها لا تطابق سجل الجهة المانحة في ${c.verified_on}`, `Its details did not match the issuer's record on ${c.verified_on}`)
  else if (!c.verified_on) add('verified', 'warn', 'لم يتحقق منها أحد لدى الجهة المانحة', 'Nobody has checked it with the body that issued it')
  else if (days(c.verified_on, on) > 365) add('verified', 'warn', `آخر تحقق في ${c.verified_on}؛ أعده كل سنة`, `Last checked on ${c.verified_on}; repeat it every year`)
  else add('verified', 'good', `طابقت سجل الجهة المانحة في ${c.verified_on}`, `It matched the issuer's record on ${c.verified_on}`)
  const order = { bad: 0, warn: 1, good: 2 }
  return out.sort((a, b) => order[a.level] - order[b.level])
}
export const verdict = (cs: Check[]) => (cs.some((c) => c.level === 'bad') ? 'invalid' : cs.some((c) => c.level === 'warn') ? 'attention' : 'sound')
const view = (sql: Tx) => sql`select c.*, p.name as partner, p.code as partner_code, u.name as verifier, coalesce(p.name, (select value->>'name' from settings where key = 'company')) as holder,
  (select count(distinct coalesce(x.partner_id, 0))::int from certificates x where lower(x.number) = lower(c.number) and x.active) as same_number from certificates c left join partners p on p.id = c.partner_id left join users u on u.id = c.verified_by`
const full = (r: Row, on?: string): Row => { const checks = judge(r, on); return { ...r, checks, verdict: verdict(checks), days_left: days(on ?? today(), r.expires_on) } }
export const certificates = async (sql: Tx) => (await sql`${view(sql)} where c.active`).map((r) => full(r))

// ───────────── How ready the company is for an audit ─────────────
type Status = 'met' | 'partial' | 'gap'
type Proof = { status: Status; text: L } | null
type Clause = { no: string; text: L; proof?: (c: Ctx, m: Awaited<ReturnType<typeof measure>>) => Promise<Proof>; link?: string }
const pct = (a: number, b: number) => Math.round((a / b) * 100), grade = (v: number, good: number, fair: number): Status => (v >= good ? 'met' : v >= fair ? 'partial' : 'gap')
const P = {
  roles: async ({ sql }) => { const [r] = await sql`select count(*) filter (where r.permissions @> array['*'])::int as admins, count(*)::int as n from users u join roles r on r.id = u.role_id where u.active`, four = await setting(sql, 'four_eyes'); return { status: four && r!.admins <= Math.max(2, r!.n * 0.2) ? 'met' : four ? 'partial' : 'gap', text: [`${r!.n} مستخدماً بأدوار محددة، منهم ${r!.admins} بكل الصلاحيات، والفصل بين المهام ${four ? 'مفعّل' : 'معطّل'}`, `${r!.n} users with defined roles, ${r!.admins} with every permission; segregation of duties is ${four ? 'on' : 'off'}`] } },
  risk: async ({ sql }) => { const [s] = await sql`select last_at > now() - interval '1 day' as fresh, (select count(*)::int from rca_cases where rpn is not null and status not in ('resolved','dismissed')) as open from rca_state`; return { status: s!.fresh ? 'met' : 'gap', text: s!.fresh ? [`كاشف الأسباب الجذرية يقيّم المخاطر باستمرار، وعنده الآن ${s!.open} مشكلة مرتبة بالأولوية`, `The root cause finder rates risks continuously; it now holds ${s!.open} problems in order of priority`] : ['كاشف الأسباب الجذرية لم يعمل منذ يوم', 'The root cause finder has not run for a day'] } },
  machines: async ({ sql }) => { const [r] = await sql`select count(*)::int as n, count(*) filter (where every_days is not null)::int as planned, count(*) filter (where next_service < ${today()})::int as late from equipment where active`; return r!.n ? { status: r!.late ? (r!.late * 4 > r!.n ? 'gap' : 'partial') : grade(pct(r!.planned, r!.n), 90, 50), text: [`لـ ${r!.planned} من ${r!.n} معدة خطة صيانة، وفات موعد ${r!.late}`, `${r!.planned} of ${r!.n} machines have a service plan; ${r!.late} are overdue`] } : null },
  log: async ({ sql }) => { const [r] = await sql`select count(*)::int as n from audit_log where at > now() - interval '30 days'`; return { status: r!.n ? 'met' : 'partial', text: [`سُجّل ${r!.n} تغييراً في 30 يوماً بالمستخدم والوقت، ولا يُعدّل السجل`, `${r!.n} changes in 30 days were logged with user and time; the log cannot be altered`] } },
  suppliers: async ({ sql }) => { const [r] = await sql`select count(*)::int as n, count(*) filter (where p.needs_certificate is not null)::int as must from partners p where p.is_supplier and p.active and exists (select 1 from orders o where o.partner_id = p.id and o.side = 'purchase' and o.status in ('confirmed','done') and o.date > ${today()}::date - 365)`, missing = (await uncovered(sql)).length; return r!.n ? { status: missing ? 'gap' : r!.must ? 'met' : 'partial', text: [`${r!.n} مورداً نشطاً، تُطلب شهادة من ${r!.must}، وتنقص عند ${missing}`, `${r!.n} active suppliers; a certificate is required of ${r!.must} and missing for ${missing}`] } : null },
  trace: async ({ sql }) => { const [r] = await sql`select count(*) filter (where shelf_life_days is not null or type = 'raw')::int as n, count(*) filter (where (shelf_life_days is not null or type = 'raw') and (track_lots or track_serials))::int as ok from products where active and type <> 'service'`; return r!.n ? { status: grade(pct(r!.ok, r!.n), 95, 50), text: [`${r!.ok} من ${r!.n} صنفاً له صلاحية أو مادة خام يُتتبع بالتشغيلة`, `${r!.ok} of ${r!.n} perishable or raw items are tracked by batch`] } : null },
  expired: async ({ sql }) => { const [r] = await sql`select count(*)::int as n from lot_balances b join lots l on l.id = b.lot_id join warehouses w on w.id = b.warehouse_id where b.qty > 0 and l.expiry_date < ${today()} and w.kind in ('depot','warehouse','store')`; return { status: r!.n ? 'gap' : 'met', text: [`${r!.n} تشغيلة منتهية ما زالت في مواقع البيع`, `${r!.n} expired batches are still in saleable sites`] } },
  release: async ({ sql }) => { const [r] = await sql`select (select count(*)::int from quality_plans where active) as plans, count(*) filter (where status = 'open' and date < ${today()}::date - 7)::int as old from inspections`; return { status: !r!.plans ? 'gap' : r!.old ? 'partial' : 'met', text: [`${r!.plans} خطة فحص، و${r!.old} فحصاً معلقاً منذ أكثر من أسبوع`, `${r!.plans} inspection plans; ${r!.old} inspections waiting for over a week`] } },
  blocked: async ({ sql }) => { const [r] = await sql`select count(*)::int as n from stock_balances b join warehouses w on w.id = b.warehouse_id where w.kind = 'blocked' and b.qty > 0 and not exists (select 1 from stock_moves m where m.product_id = b.product_id and m.warehouse_id = b.warehouse_id and m.date > ${today()}::date - 30)`; return { status: r!.n ? 'partial' : 'met', text: [`غير المطابق معزول في موقع محجوز، و${r!.n} صنفاً بلا قرار منذ شهر`, `Nonconforming goods are held apart; ${r!.n} items have had no decision for a month`] } },
  customers: async ({ sql }) => { const [r] = await sql`select count(*)::int as n, count(rating)::int as rated, round(avg(rating), 1) as avg from tickets where created_at > now() - interval '365 days'`; return { status: r!.rated >= 10 ? 'met' : r!.n ? 'partial' : 'gap', text: [`${r!.rated} تقييماً من العملاء في سنة، بمتوسط ${r!.avg ?? '—'}`, `${r!.rated} customer ratings in a year, ${r!.avg ?? '—'} on average`] } },
  measured: async (_c, m) => { const n = m.filter((x) => x.enough).length, bad = m.filter((x) => x.drift).length; return { status: grade(n, 4, 1), text: [`${n} من ${m.length} عمليات تُقاس ببيانات كافية، و${bad} منها تتراجع`, `${n} of ${m.length} processes are measured with enough data; ${bad} are getting worse`] } },
  actions: async ({ sql }) => { const [r] = await sql`select count(*)::int as n, count(*) filter (where status = 'open' and due_on < ${today()})::int as late, count(*) filter (where status = 'effective')::int as held, (select count(*)::int from rca_cases where status = 'person' and first_at < now() - interval '30 days') as old from rca_preventions where status <> 'cancelled'`; return { status: r!.late || r!.old ? 'partial' : r!.n ? 'met' : 'partial', text: [`${r!.n} إجراءً وقائياً، ثبتت فعالية ${r!.held}، وتأخر ${r!.late}، و${r!.old} مشكلة تنتظر قراراً منذ شهر`, `${r!.n} preventive actions, ${r!.held} proved effective, ${r!.late} late; ${r!.old} problems have waited a month for a decision`] } },
  better: async ({ sql }) => { const [r] = await sql`select count(*) filter (where status = 'resolved')::int as done, count(*) filter (where recurrences > 0)::int as again from rca_cases`; return { status: r!.done && r!.again * 5 <= r!.done ? 'met' : 'partial', text: [`حُلت ${r!.done} مشكلة، وعادت ${r!.again}`, `${r!.done} problems were solved; ${r!.again} came back`] } },
  second: async ({ sql }) => { const [r] = await sql`select count(*)::int as n, count(t.user_id)::int as on_ from users u left join public.totp t on t.user_id = u.id and t.enabled where u.active`; return { status: grade(pct(r!.on_, r!.n || 1), 90, 30), text: [`${r!.on_} من ${r!.n} مستخدماً يدخل بخطوتين`, `${r!.on_} of ${r!.n} users sign in with two steps`] } },
} satisfies Record<string, NonNullable<Clause['proof']>>
const k = (no: string, ar: string, en: string, proof?: Clause['proof'], link?: string): Clause => ({ no, text: [ar, en], proof, link })
const COMMON = [k('4.1–4.3', 'حُددت ظروف الشركة والأطراف المهتمة ونطاق النظام', 'The setting of the company, its interested parties and the scope are defined'), k('5.2', 'سياسة معتمدة ومعلنة للموظفين', 'A policy is approved and known to staff'), k('5.3', 'المسؤوليات والصلاحيات محددة', 'Responsibilities and authorities are assigned', P.roles, '/users'), k('6.1', 'المخاطر والفرص مقيّمة ولها إجراءات', 'Risks and opportunities are assessed and acted on', P.risk, '/rca'), k('6.2', 'أهداف قابلة للقياس ولها خطط', 'Objectives can be measured and have plans'), k('7.2', 'كفاءة الموظفين مثبتة بسجلات تدريب', 'Competence is shown by training records', undefined, '/employees'), k('7.5', 'المعلومات الموثقة مضبوطة وتغييراتها مسجلة', 'Documented information is controlled and its changes recorded', P.log, '/audit')]
const CLOSE = [k('9.2', 'تدقيق داخلي خلال آخر 12 شهراً', 'An internal audit in the last 12 months'), k('9.3', 'مراجعة الإدارة خلال آخر 12 شهراً', 'A management review in the last 12 months'), k('10.2', 'عدم المطابقة يُحلل ويُصحح وتُتابع فعالية التصحيح', 'Nonconformities are analysed and corrected, and the result is checked', P.actions, '/rca'), k('10.3', 'تحسين مستمر مثبت بالنتائج', 'Continual improvement shown by results', P.better, '/rca')]
const both = (...own: Clause[]) => [...COMMON, ...own, ...CLOSE].sort((a, b) => { const x = a.no.match(/\d+/g)!.map(Number), y = b.no.match(/\d+/g)!.map(Number), A = /^A/.test(a.no), B = /^A/.test(b.no); return A !== B ? (A ? 1 : -1) : x[0]! - y[0]! || (x[1] ?? 0) - (y[1] ?? 0) || (x[2] ?? 0) - (y[2] ?? 0) })
export const CLAUSES: Record<string, Clause[]> = {
  'ISO 9001': both(k('7.1.3', 'البنية التحتية والمعدات تُصان', 'Infrastructure and equipment are maintained', P.machines, '/equipment'), k('7.1.5', 'أجهزة القياس معايرة', 'Measuring devices are calibrated'), k('8.2', 'متطلبات العميل تُراجع قبل قبول الطلب', 'Customer requirements are reviewed before an order is accepted'), k('8.4', 'الموردون يُختارون ويُقيَّمون', 'Suppliers are selected and evaluated', P.suppliers, '/certificates'), k('8.5.2', 'المنتج يمكن تتبعه', 'Products can be traced', P.trace, '/products'), k('8.5.4', 'المنتج محفوظ صالحاً', 'Products are kept fit for use', P.expired, '/lots'), k('8.6', 'لا يُفرج عن المنتج قبل فحصه', 'Products are released only after checks', P.release, '/quality/inspections'), k('8.7', 'غير المطابق معزول ويُقرر فيه', 'Nonconforming output is held apart and decided on', P.blocked, '/blocked'), k('9.1.2', 'رضا العميل يُقاس', 'Customer satisfaction is measured', P.customers, '/tickets'), k('9.1.3', 'البيانات تُحلل وتُقيّم', 'Data is analysed and evaluated', P.measured, '/rca')),
  'ISO 14001': both(k('6.1.2', 'الجوانب البيئية ذات الأثر محددة', 'Environmental aspects with an effect are identified'), k('6.1.3', 'الالتزامات القانونية البيئية معروفة', 'Legal and other duties are known'), k('8.2', 'الاستعداد للطوارئ البيئية مجرَّب', 'Readiness for emergencies has been rehearsed'), k('9.1.1', 'الأداء البيئي يُقاس', 'Environmental performance is measured')),
  'ISO 45001': both(k('5.4', 'العمال يشاركون في قرارات السلامة', 'Workers take part in safety decisions'), k('6.1.2', 'مخاطر العمل محددة ومقيّمة', 'Hazards at work are identified and rated'), k('7.1', 'المعدات تُصان حتى تبقى آمنة', 'Equipment is serviced so that it stays safe', P.machines, '/equipment'), k('8.1.2', 'تُزال المخاطر من أصلها قبل الاعتماد على وسائل الحماية', 'Hazards are removed before relying on protective gear'), k('8.2', 'خطط الطوارئ مجرَّبة', 'Emergency plans have been rehearsed')),
  'ISO 22000': both(k('7.1.6', 'موردو الغذاء مضبوطون', 'Food suppliers are controlled', P.suppliers, '/certificates'), k('8.2', 'برامج المتطلبات الأولية مطبقة', 'Prerequisite programmes are in place'), k('8.3', 'كل تشغيلة يمكن تتبعها من المورد إلى العميل', 'Each batch can be traced from supplier to customer', P.trace, '/lots'), k('8.4', 'الاستعداد لطوارئ سلامة الغذاء', 'Readiness for food emergencies'), k('8.5.2', 'تحليل المخاطر منجز', 'The hazard analysis is done'), k('8.5.4', 'نقاط التحكم الحرجة مراقبة', 'Critical control points are monitored'), k('8.9.4', 'المنتج غير الآمن لا يصل إلى السوق', 'Unsafe products cannot reach the market', P.expired, '/lots'), k('8.9.5', 'سحب المنتج واسترجاعه مجرَّب', 'Withdrawal and recall have been rehearsed')),
  'ISO/IEC 27001': both(k('6.1.2', 'مخاطر أمن المعلومات مقيّمة', 'Information security risks are assessed'), k('6.1.3', 'بيان التطبيق مكتوب', 'The statement of applicability is written'), k('A.5.15', 'الوصول محدود بحسب الدور', 'Access is limited by role', P.roles, '/users'), k('A.5.24', 'خطة للتعامل مع الحوادث', 'A plan for handling incidents'), k('A.8.5', 'الدخول محمي بخطوتين', 'Sign-in is protected by two steps', P.second, '/users'), k('A.8.13', 'النسخ الاحتياطي يُؤخذ وتُجرَّب استعادته', 'Backups are taken and restoring is rehearsed'), k('A.8.15', 'الأحداث مسجلة', 'Events are logged', P.log, '/audit')),
}
/** Suppliers bought from in the last year who must hold a certificate and have no usable one. */
export async function uncovered(sql: Tx) {
  const must = await sql`select p.id, p.code, p.name, p.needs_certificate as standard, max(o.date) as last from partners p join orders o on o.partner_id = p.id and o.side = 'purchase' and o.status in ('confirmed','done') and o.date > ${today()}::date - 365 where p.is_supplier and p.active and p.needs_certificate is not null group by p.id`
  if (!must.length) return []
  const have = await certificates(sql)
  return must.filter((m) => !have.some((c) => c.partner_id === m.id && c.standard === m.standard && c.verdict !== 'invalid'))
}

export function isoRoutes(app: FastifyInstance) {
  const tag = 'ISO', text = z.string().trim().max(1000).nullish()
  const schema = z.object({ partner_id: zId.nullish(), standard: z.enum(Object.keys(STANDARDS) as [string, ...string[]]), edition: z.coerce.number().int().min(1987).max(2100).nullish(), number: z.string().trim().min(1).max(100), scope: text, issuer: z.string().trim().min(2).max(200), accreditor: text, issued_on: zDate, expires_on: zDate, last_audit_on: zDate.nullish(), state: z.enum(['active', 'suspended', 'withdrawn']).default('active'), notes: text, active: z.boolean().default(true) })
    .refine((b) => b.expires_on > b.issued_on, 'تاريخ الانتهاء بعد الإصدار | expires_on after issued_on')
  route(app, { method: 'GET', url: '/certificates', perm: 'purchase:read', tag, summary: 'ISO and other certificates, each tested', query: zList }, async ({ sql, query }) => { const r = await list(sql, view(sql), query, { search: ['number', 'standard', 'holder', 'issuer'], filters: ['standard', 'state'], order: 'active desc, expires_on, id' }); return { ...r, rows: r.rows.map((x: Row) => full(x)) } })
  route(app, { method: 'GET', url: '/certificates/:id', perm: 'purchase:read', tag, summary: 'One certificate with its checks' }, async (c) => full(await one(c.sql, c.sql`${view(c.sql)} where c.id = ${c.id}`)))
  route(app, { method: 'POST', url: '/certificates', perm: 'purchase:write', tag, summary: 'Record a certificate', body: schema }, async ({ sql, body, user }) => (await sql`insert into certificates ${sql({ ...clean(body), created_by: user.id })} returning *`)[0])
  route(app, { method: 'PUT', url: '/certificates/:id', perm: 'purchase:write', tag, summary: 'Change a certificate', body: schema }, async ({ sql, body, id }) => {
    const old = await one(sql, sql`select * from certificates where id = ${id} for no key update`), b = clean(body), same = ['standard', 'edition', 'number', 'issuer', 'expires_on', 'partner_id'].every((x) => String(old[x] ?? '') === String(b[x] ?? ''))
    return (await sql`update certificates set ${sql({ ...b, ...(!same && { verified_on: null, verified_by: null, verified_result: null, verified_source: null }) })} where id = ${id} returning *`)[0] // other details: what was checked no longer holds
  })
  route(app, { method: 'POST', url: '/certificates/:id/verify', perm: 'purchase:write', tag, summary: "Record what the issuer's register says", body: z.object({ result: z.enum(['found', 'mismatch', 'not_found']), source: z.string().trim().min(3).max(300), date: zDate.default(today) }) }, async ({ sql, body, id, user }) => {
    if (body.date > today()) fail('التاريخ في المستقبل', 'The date is in the future')
    await one(sql, sql`update certificates set verified_result = ${body.result}, verified_source = ${body.source}, verified_on = ${body.date}, verified_by = ${user.id} where id = ${id} returning id`)
  })
  route(app, { method: 'GET', url: '/iso/readiness', perm: 'admin:read', tag, summary: 'How ready the company is for an audit, clause by clause', query: z.object({ standard: z.string().default('ISO 9001') }) }, async (c) => {
    const clauses = CLAUSES[c.query.standard]; if (!clauses) fail('لا توجد قائمة لهذا المعيار', 'There is no checklist for this standard', 404)
    const said = new Map((await c.sql`select r.*, u.name as reviewer from iso_reviews r left join users u on u.id = r.reviewed_by where standard = ${c.query.standard}`).map((r) => [r.clause, r])), m = await measure(c.sql), old = addDays(today(), -365), rows = []
    for (const x of clauses!) {
      const proof = x.proof ? await x.proof(c, m) : null, own = said.get(x.no), fresh = own && own.reviewed_on >= old, rank = { gap: 0, partial: 1, met: 2 } as Record<string, number>
      const status = fresh && own.status === 'na' ? 'na' : proof && fresh ? (rank[proof.status]! < rank[own.status]! ? proof.status : own.status) : proof?.status ?? (fresh ? own.status : 'unknown') // the weaker of data and opinion
      rows.push({ clause: x.no, text: x.text, link: x.link ?? null, status, proof, review: own ? { status: own.status, note: own.note, on: own.reviewed_on, by: own.reviewer, old: !fresh } : null })
    }
    const counted = rows.filter((r) => r.status !== 'na'), points = counted.reduce((s, r) => s + (r.status === 'met' ? 1 : r.status === 'partial' ? 0.5 : 0), 0)
    return { standard: c.query.standard, standards: Object.keys(CLAUSES).map((s) => ({ key: s, name: STANDARDS[s]!.name })), rows, score: counted.length ? Math.round((points / counted.length) * 100) : 0, known: counted.filter((r) => r.status !== 'unknown').length, total: counted.length, certificates: (await certificates(c.sql)).filter((x) => !x.partner_id && x.standard === c.query.standard).map((x) => ({ id: x.id, number: x.number, expires_on: x.expires_on, verdict: x.verdict })) }
  })
  route(app, { method: 'PUT', url: '/iso/review', perm: 'admin:write', tag, summary: 'Record your own finding on a clause', body: z.object({ standard: z.string().max(40), clause: z.string().max(20), status: z.enum(['met', 'partial', 'gap', 'na']), note: z.string().trim().min(3, 'note').max(1000) }) }, async ({ sql, body: b, user }) => {
    if (!CLAUSES[b.standard]?.some((x) => x.no === b.clause)) fail('البند غير موجود', 'No such clause', 404)
    await sql`insert into iso_reviews ${sql({ ...b, reviewed_on: today(), reviewed_by: user.id })} on conflict (standard, clause) do update set status = excluded.status, note = excluded.note, reviewed_on = excluded.reviewed_on, reviewed_by = excluded.reviewed_by`
  })
}
