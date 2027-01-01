import { availableParallelism, loadavg } from 'node:os'
import type { FastifyInstance } from 'fastify'
import { changedAll } from '../live.ts'
import { z } from 'zod'
import { D, addDays, can, fail, need, one, route, setting, today, zDate, zId, type Ctx } from '../core.ts'
import { companySchemas, db, useSchema, type Row, type Tx } from '../db.ts'
import { observe, placeOf, writeEvents, writeEventsOf } from '../watch.ts'
import { notify } from './comms.ts'
import { config as rateConfig } from './rates.ts'
import { integrity } from './reports.ts'
import { certificates, uncovered } from './iso.ts'
import { preventions } from './prevention.ts'
import { savePr } from './supply.ts'
import { measure } from '../processes.ts'

/**
 * Finds why things go wrong, and removes the reason.
 *  - Fishbone: every problem has possible causes on six branches, and each one is tested against the company's own data.
 *  - Five whys: the strongest cause carries the chain of questions that leads to it, each answered with a figure.
 *  - FMEA: severity × occurrence × how hard it is to notice decides what comes first. Pareto: which few causes make most of the trouble.
 *  - PDCA: a remedy is checked after a while. If the problem is still there the next cause is tried, and then a person is asked.
 * Remedies never post to the ledger, never move stock, never buy and never delete documents. Changed master data can be put back.
 */
type L = [ar: string, en: string]
type Branch = 'man' | 'machine' | 'method' | 'material' | 'measurement' | 'environment'
type Change = { table: 'products' | 'equipment' | 'requisitions'; id: number; column: string; old: any; new: any }
type Fix = { key: string; label: L; level: 'safe' | 'full'; hours: number; run: (c: Ctx) => Promise<{ done: L; changes?: Change[] }> }
type Cause = { key: string; m: Branch; cause: L; proof: L; score: number; whys: [L, L][]; advice?: L; link?: string; fix?: Fix }
type Found = { subject: string; title: L; link?: string; severity: number; occurrence: number; detection: number; at?: Date; perm?: string; write?: string; causes: Cause[] }
type Rule = { key: string; name: L; perm: string; write: string; find: (c: Ctx) => Promise<Found[]> }

const WEEK: L[] = [['الأحد', 'Sunday'], ['الاثنين', 'Monday'], ['الثلاثاء', 'Tuesday'], ['الأربعاء', 'Wednesday'], ['الخميس', 'Thursday'], ['الجمعة', 'Friday'], ['السبت', 'Saturday']]
const CONFIRMED = 50 // a cause that scores less is shown as ruled out or unproven
const n = (v: any) => D(v ?? 0).toDecimalPlaces(2).toString()
const often = (count: number) => Math.min(10, Math.max(1, Math.ceil(Math.log2(count + 1)) + 1))
const remind = (key: string, perm: string, ar: string, en: string, link: string, hours = 48): Fix => ({
  key, level: 'safe', hours, label: ['تنبيه المسؤول', 'Remind whoever is responsible'],
  run: async (c) => { await notify(c, { perm, ar, en, link }); return { done: ['أُرسل تنبيه لمن يملك الصلاحية', 'Those with the permission were reminded'] } },
})
/** Changes master data and remembers what it was. */
async function put(sql: Tx, table: Change['table'], id: number, values: Row): Promise<Change[]> {
  const old = await one(sql, sql`select * from ${sql(table)} where id = ${id} for no key update`)
  await sql`update ${sql(table)} set ${sql(values)} where id = ${id}`
  return Object.entries(values).map(([column, v]) => ({ table, id, column, old: old[column], new: v }))
}

// ───────────── Technical faults ─────────────
const errors: Rule = { key: 'errors', name: ['أخطاء غير متوقعة في البرنامج', 'Unexpected program errors'], perm: 'admin:read', write: 'admin:write', find: async ({ sql }) => {
  const rows = await sql`select route, code, max(en) as en, max(place) as place, sum(count)::int as count, max(last_at) as at, count(distinct day)::int as days from rca_events where kind = 'error' and last_at > now() - interval '1 day' group by route, code order by sum(count) desc limit 20`
  return rows.map((r) => {
    const is = (...c: string[]) => c.some((x) => r.code.startsWith(x)), first: [L, L] = [['لماذا توقفت العملية؟', 'Why did the operation stop?'], [`ظهر خطأ غير متوقع ${r.count} مرة في ${r.route}.`, `An unexpected error appeared ${r.count} times in ${r.route}.`]]
    const second: [L, L] = [['لماذا ظهر الخطأ؟', 'Why did the error appear?'], [`رمز الخطأ ${r.code || 'بلا رمز'}: ${r.en}`, `Error code ${r.code || 'none'}: ${r.en}`]]
    const kinds: [string, boolean, Branch, L, L, Fix?][] = [
      ['disk', is('53100', 'ENOSPC'), 'machine', ['القرص ممتلئ', 'The disk is full'], ['أخل مساحة على جهاز الخادم ثم أعد المحاولة.', 'Free some space on the server computer, then try again.']],
      ['connection', is('53300', '57P', '08', 'ECONN', 'CONNECT', 'CONNECTION'), 'machine', ['انقطع الاتصال بقاعدة البيانات', 'The connection to the database was lost'], ['يعيد النظام الاتصال من نفسه. إن تكرر فراجع ذاكرة الجهاز وإيقافه المفاجئ.', 'The system reconnects on its own. If it repeats, check the memory of the computer and sudden shutdowns.']],
      ['locks', is('40P01', '40001', '55P03'), 'method', ['عمليتان تنتظر إحداهما الأخرى', 'Two operations waited for each other'], ['يعيد النظام المحاولة حتى أربع مرات قبل إظهار الخطأ. وزّع العمليات الكبيرة على أوقات مختلفة.', 'The system tries up to four times before showing the error. Run large jobs at different times.']],
      ['timeout', is('57014'), 'measurement', ['إحصاءات قاعدة البيانات قديمة فاختارت طريقاً بطيئاً', 'Old database statistics made it choose a slow path'], ['تحديث الإحصاءات يعيد السرعة عادةً.', 'Refreshing the statistics usually restores the speed.'], analyze],
      ['version', is('42P01', '42703', '42883'), 'method', ['قاعدة البيانات أقدم من البرنامج', 'The database is older than the program'], ['أغلق البرنامج وشغّله من جديد ليكتمل التحديث. إن بقي الخطأ فأعد تثبيت الإصدار نفسه.', 'Close the program and start it again so that the update completes. If the error stays, install the same version again.']],
    ]
    const known = kinds.some(([, hit]) => hit)
    return { subject: `${r.route}|${r.code}`, title: [`خطأ في ${r.route}`, `Error in ${r.route}`], severity: 8, occurrence: often(r.count), detection: 7, at: r.at, causes: [
      ...kinds.map(([key, hit, m, cause, advice, fix]): Cause => ({ key, m, cause, score: hit ? 90 : 0, proof: hit ? [`رمز الخطأ ${r.code}`, `Error code ${r.code}`] : [`رمز الخطأ ${r.code || 'بلا رمز'} لا يدل عليه`, `Error code ${r.code || 'none'} does not point to it`], whys: [first, second, [['لماذا حدث ذلك؟', 'Why did that happen?'], cause]], advice, fix })),
      { key: 'defect', m: 'method', cause: ['خلل في البرنامج نفسه', 'A defect in the program itself'], score: known ? 0 : 85, proof: known ? ['الرمز يفسّره سبب آخر', 'Another cause explains the code'] : [`المكان: ${r.place || 'غير معروف'}`, `Place: ${r.place || 'unknown'}`],
        whys: [first, second, [['لماذا لم تُمنع الحالة؟', 'Why was the case not prevented?'], [`لم يتوقعها البرنامج في ${r.place || r.route}.`, `The program did not expect it in ${r.place || r.route}.`]], [['لماذا لا يعالجها النظام وحده؟', 'Why does the system not repair it alone?'], ['لأن إصلاح البرنامج يحتاج إصداراً جديداً. لم تُحفظ العملية، فبياناتك سليمة.', 'Repairing the program needs a new version. The operation was not saved, so your data is intact.']]],
        advice: ['أرسل اسم العملية والرمز والمكان الظاهرة هنا إلى من يطوّر النظام.', 'Send the operation, code and place shown here to whoever develops the system.'] }] }
  })
} }

const analyze: Fix = { key: 'analyze', level: 'safe', hours: 24, label: ['تحديث إحصاءات قاعدة البيانات', 'Refresh the database statistics'], run: async ({ sql }) => {
  const t = await sql`select relname from pg_stat_user_tables where schemaname = current_schema() and (last_analyze is null or n_mod_since_analyze > 0) order by n_mod_since_analyze desc limit 40`
  for (const x of t) await sql`analyze ${sql(x.relname)}`
  return { done: [`حُدّثت إحصاءات ${t.length} جدولاً`, `Statistics of ${t.length} tables were refreshed`] }
} }
const slow: Rule = { key: 'slow', name: ['شاشات بطيئة', 'Slow screens'], perm: 'admin:read', write: 'admin:write', find: async ({ sql }) => {
  const rows = await sql`select route, sum(count)::int as count, max(worst_ms) as ms, max(last_at) as at from rca_events where kind = 'slow' and last_at > now() - interval '1 day' group by route having sum(count) >= 3 order by sum(count) desc limit 10`
  if (!rows.length) return []
  const [s] = await sql`select count(*) filter (where n_mod_since_analyze > greatest(500, n_live_tup * 0.1))::int as stale, coalesce(max(n_live_tup), 0)::bigint as most from pg_stat_user_tables where schemaname = current_schema()`, load = loadavg()[0]! / availableParallelism()
  return rows.map((r) => { const first: [L, L] = [['لماذا ينتظر المستخدم؟', 'Why does the user wait?'], [`استغرق ${r.route} أكثر من 3 ثوانٍ ${r.count} مرة، وأطولها ${n(r.ms / 1000)} ثانية.`, `${r.route} took more than 3 seconds ${r.count} times; the longest was ${n(r.ms / 1000)} seconds.`]]
    return { subject: r.route, title: [`بطء في ${r.route}`, `Slow answers from ${r.route}`], severity: 4, occurrence: often(r.count), detection: 5, at: r.at, causes: [
      { key: 'stale', m: 'measurement', cause: ['إحصاءات قاعدة البيانات لا تواكب البيانات الجديدة', 'The database statistics lag behind the new data'], score: s!.stale ? 80 : 0, proof: [`${s!.stale} جدولاً تغيّر كثيراً منذ آخر إحصاء`, `${s!.stale} tables changed a lot since the last count`], fix: analyze,
        whys: [first, [['لماذا طال البحث؟', 'Why did the search take long?'], ['تختار قاعدة البيانات طريق البحث بحسب إحصاءاتها.', 'The database chooses how to search by its statistics.']], [['لماذا كان الطريق خاطئاً؟', 'Why was the path wrong?'], [`إحصاءات ${s!.stale} جدولاً قديمة.`, `The statistics of ${s!.stale} tables are old.`]]] },
      { key: 'load', m: 'machine', cause: ['الجهاز مشغول فوق طاقته', 'The computer is overloaded'], score: load > 1 ? 75 : 0, proof: [`حمل المعالج ${n(load * 100)}%`, `Processor load ${n(load * 100)}%`], whys: [first, [['لماذا تأخر الجهاز؟', 'Why was the computer late?'], [`حمل المعالج ${n(load * 100)}% من طاقته.`, `The processor load is ${n(load * 100)}% of its capacity.`]]], advice: ['أغلق البرامج الأخرى على جهاز الخادم أو انقل النظام إلى جهاز أقوى.', 'Close other programs on the server computer, or move the system to a stronger one.'] },
      { key: 'volume', m: 'method', cause: ['فترة البحث أو حجم البيانات كبير', 'The period searched or the amount of data is large'], score: Number(s!.most) > 200_000 ? 60 : 20, proof: [`أكبر جدول فيه ${s!.most} سطراً`, `The largest table has ${s!.most} rows`], whys: [first, [['لماذا طال البحث؟', 'Why did the search take long?'], [`أكبر جدول فيه ${s!.most} سطراً.`, `The largest table has ${s!.most} rows.`]]], advice: ['ضيّق الفترة في التقرير.', 'Choose a shorter period in the report.'] }] } })
} }

const refusals: Rule = { key: 'refusals', name: ['محاولات يرفضها النظام مراراً', 'Attempts refused again and again'], perm: 'admin:read', write: 'admin:write', find: async ({ sql }) => {
  const rows = await sql`select route, code, max(ar) as ar, en, sum(count)::int as count, max(last_at) as at, (select count(distinct u)::int from rca_events e, unnest(e.users) u where e.kind = 'refused' and e.route = x.route and e.code = x.code and e.en = x.en and e.last_at > now() - interval '7 days') as people
    from rca_events x where kind = 'refused' and last_at > now() - interval '7 days' group by route, code, en having sum(count) >= 10 order by sum(count) desc limit 15`
  return rows.map((r) => { const first: [L, L] = [['لماذا لا تكتمل العملية؟', 'Why is the operation not completed?'], [`رفضها النظام ${r.count} مرة في أسبوع: ${r.ar}`, `The system refused it ${r.count} times in a week: ${r.en}`]], rights = r.code === '403', many = r.people >= 3
    const second: [L, L] = [['من يقع فيها؟', 'Who runs into it?'], [`${r.people} مستخدماً.`, `${r.people} users.`]]
    return { subject: `${r.route}|${r.code}|${r.en}`.slice(0, 400), title: [`رفض متكرر: ${r.ar}`, `Refused repeatedly: ${r.en}`], severity: rights ? 4 : 3, occurrence: often(r.count), detection: 6, at: r.at, causes: [
      { key: 'rights', m: 'method', cause: ['الصلاحيات لا تطابق العمل المطلوب من الموظف', 'The permissions do not match the work people are asked to do'], score: rights ? 90 : 0, proof: [`رمز الرفض ${r.code}`, `Refusal code ${r.code}`], whys: [first, second, [['لماذا رُفضت؟', 'Why was it refused?'], ['لا يملك المستخدم الصلاحية، ومع ذلك يحتاجها في عمله.', 'The user lacks the permission and yet needs it at work.']]], advice: ['راجع دور المستخدم: امنحه الصلاحية، أو انقل العمل إلى صاحبها.', "Review the user's role: give the permission, or move the task to whoever holds it."], link: '/users' },
      { key: 'training', m: 'man', cause: ['يحتاج شخص بعينه إلى تدريب على هذه الشاشة', 'One person needs training on this screen'], score: !rights && !many ? 75 : 0, proof: second[1], whys: [first, second, [['لماذا لا يقع فيها غيرهم؟', 'Why does nobody else?'], ['ينجزها الباقون دون رفض، فالخطوات واضحة لهم.', 'The others complete it, so the steps are clear to them.']]], advice: ['اشرح الخطوة للمستخدم مع نص الرسالة.', 'Explain the step to the user together with the message.'] },
      { key: 'process', m: 'method', cause: ['طريقة العمل نفسها تؤدي إلى الرفض', 'The way of working itself leads to the refusal'], score: !rights && many ? 80 : 0, proof: second[1], whys: [first, second, [['لماذا يقع فيها كثيرون؟', 'Why do so many?'], ['تكرارها عند أشخاص مختلفين يعني أن السبب في ترتيب العمل لا في الأشخاص.', 'The same refusal for different people points to the order of work, not to the people.']]], advice: ['راجع البيانات التي يجب أن تجهز قبل هذه الخطوة ومن يجهزها.', 'Review which data must be ready before this step, and who prepares it.'] }] } })
} }

const mail: Rule = { key: 'mail', name: ['بريد لم يصل', 'E-mail that did not arrive'], perm: 'admin:read', write: 'admin:write', find: async ({ sql }) => {
  const rows = await sql`select id, error, recipient, next_at from emails where status = 'failed' and created_at > now() - interval '30 days' order by id desc limit 500`
  if (!rows.length) return []
  const kind = (e: string) => (/set up the mail|إعدادات خادم/i.test(e) ? 'setup' : /auth|535|credential|password|username/i.test(e) ? 'login' : /recipient|mailbox|55[0-4]|no such user|address/i.test(e) && !/getaddr/i.test(e) ? 'address' : 'network')
  const [ok] = await sql`select count(*)::int as v from emails where status = 'sent' and sent_at > now() - interval '1 day'`
  return [...Map.groupBy(rows, (r) => kind(String(r.error ?? '')))].map(([k, xs]) => { const e = String(xs[0]!.error ?? '').slice(0, 160), first: [L, L] = [['لماذا لم تصل الرسائل؟', 'Why did the messages not arrive?'], [`فشلت ${xs.length} رسالة بعد خمس محاولات لكل منها.`, `${xs.length} messages failed after five attempts each.`]], second: [L, L] = [['ماذا قال خادم البريد؟', 'What did the mail server say?'], [e, e]]
    const c = (key: string, m: Branch, cause: L, advice: L, link: string, fix?: Fix): Cause => ({ key, m, cause, score: k === key ? 85 : 0, proof: k === key ? [e, e] : ['رد الخادم لا يدل عليه', "The server's answer does not point to it"], whys: [first, second, [['لماذا رُفضت؟', 'Why were they refused?'], cause]], advice, link, fix })
    return { subject: k, title: [`${xs.length} رسالة بريد لم تصل`, `${xs.length} e-mails did not arrive`], link: '/emails', severity: 5, occurrence: often(xs.length), detection: 8, causes: [
      c('setup', 'method', ['خادم البريد غير معرّف', 'No mail server is set up'], ['أدخل بيانات خادم البريد في الإعدادات.', 'Enter the mail server in Settings.'], '/settings'),
      c('login', 'method', ['اسم المستخدم أو كلمة المرور لخادم البريد لم تعد صحيحة', 'The user name or password of the mail server is no longer right'], ['حدّث كلمة مرور البريد في الإعدادات ثم أعد الإرسال.', 'Update the mail password in Settings, then send again.'], '/settings'),
      c('address', 'measurement', ['عنوان المستلم غير صحيح', "The recipient's address is wrong"], [`صحّح العنوان في بيانات العميل: ${xs[0]!.recipient}`, `Correct the address in the customer's record: ${xs[0]!.recipient}`], '/emails'),
      c('network', 'environment', ['انقطع الاتصال بخادم البريد مدة', 'The mail server could not be reached for a while'], ['تحقق من الإنترنت وعنوان الخادم.', 'Check the internet connection and the server address.'], '/settings', { key: 'resend', level: 'safe', hours: 2, label: ['إعادة إرسال الرسائل', 'Send the messages again'], run: async (x) => {
        const r = await x.sql`update emails set status = 'queued', attempts = 0, next_at = now() where id = any(${xs.map((m) => m.id)}) and status = 'failed' returning id`; return { done: [`أُعيدت ${r.length} رسالة إلى الإرسال، ووصلت ${ok!.v} رسالة أخرى خلال يوم`, `${r.length} messages were queued again; ${ok!.v} others arrived within a day`] } } })] } })
} }

const rates: Rule = { key: 'rates', name: ['أسعار صرف لا تتحدث', 'Exchange rates that do not update'], perm: 'finance:read', write: 'finance:write', find: async ({ sql }) => {
  const c = await rateConfig(sql), [s] = await sql`select checked_at, errors from fx_state`, [last] = await sql`select max(at) as at, (now()::date - max(at)::date) as days from fx_changes`
  const [use] = await sql`select count(*)::int as v from invoices i where i.currency <> (select value #>> '{}' from settings where key = 'base_currency') and i.date > ${today()}::date - 30`
  const failed = Object.values((s?.errors ?? {}) as Row).map((x: any) => (typeof x === 'string' ? x : x?.en ?? JSON.stringify(x))), manual = c.source === 'manual'
  if (!use!.v || (manual ? last?.days === null || last!.days <= 14 : !failed.length || (last?.days ?? 99) <= 1)) return []
  const first: [L, L] = [['لماذا قد تكون المبالغ بالعملات غير دقيقة؟', 'Why may foreign amounts be wrong?'], [`لم يتغير السعر منذ ${last?.days ?? '؟'} يوماً، وصدرت ${use!.v} فاتورة بعملة أخرى هذا الشهر.`, `The rate has not changed for ${last?.days ?? '?'} days, and ${use!.v} invoices in another currency were issued this month.`]]
  return [{ subject: 'rates', title: ['أسعار الصرف قديمة', 'Exchange rates are out of date'], link: '/rates', severity: 7, occurrence: Math.min(10, 2 + use!.v), detection: 7, causes: [
    { key: 'source', m: 'environment', cause: ['المصدر المختار لا يجيب', 'The chosen source does not answer'], score: !manual && failed.length ? 85 : 0, proof: failed.length ? [failed[0]!.slice(0, 160), failed[0]!.slice(0, 160)] : ['لا أخطاء من المصادر', 'No errors from the sources'], link: '/rates', advice: ['اختر مصدراً آخر أو أدخل السعر يدوياً.', 'Choose another source, or enter the rate by hand.'],
      whys: [first, [['لماذا لم يتحدث السعر؟', 'Why was the rate not updated?'], ['المصدر المختار لم يُقرأ في آخر محاولة.', 'The chosen source could not be read at the last attempt.']], [['لماذا لم يُقرأ؟', 'Why could it not be read?'], failed.length ? [failed[0]!.slice(0, 160), failed[0]!.slice(0, 160)] : ['—', '—']]],
      fix: { key: 'ask-again', level: 'safe', hours: 3, label: ['قراءة المصدر من جديد', 'Read the source again'], run: async (x) => { await x.sql`update fx_state set checked_at = null`; return { done: ['ستُقرأ الأسعار من جديد خلال خمس دقائق', 'The rates will be read again within five minutes'] } } } },
    { key: 'hand', m: 'man', cause: ['السعر يُدخل يدوياً ولم يُدخله أحد', 'The rate is entered by hand and nobody did'], score: manual ? 85 : 0, proof: manual ? ['طريقة التحديث: يدوي', 'Updating: by hand'] : ['التحديث تلقائي', 'Updating is automatic'], link: '/rates', advice: ['فعّل التحديث التلقائي من نشرات البنوك.', 'Turn on automatic updating from the bank bulletins.'],
      whys: [first, [['لماذا لم يتحدث السعر؟', 'Why was the rate not updated?'], ['التحديث يدوي، ولا يوجد من يُذكّر به.', 'It is updated by hand, and nobody is reminded.']]], fix: remind('remind-rates', 'finance:write', 'أسعار الصرف لم تتحدث منذ أكثر من أسبوعين', 'Exchange rates have not been updated for more than two weeks', '/rates') }] }]
} }

const ledger: Rule = { key: 'ledger', name: ['دفاتر لا تتطابق', 'Books that do not agree'], perm: 'finance:read', write: 'finance:approve', find: async ({ sql }) => {
  const bad = (await integrity(sql)).filter((r) => !r.ok), [s] = await sql`select last_at from rca_state`
  return bad.map((r) => { const promised = r.key === 'allocated', since = s?.last_at ? new Date(s.last_at).toISOString().slice(0, 16).replace('T', ' ') : null
    const first: [L, L] = [['لماذا لا يمكن الاعتماد على هذا الرقم؟', 'Why can this figure not be relied on?'], [`${r.name}: الفرق ${r.difference}.`, `${r.name_en}: the difference is ${r.difference}.`]], when: [L, L] = [['متى بدأ الفرق؟', 'When did the difference begin?'], since ? [`كان الفحص السابق في ${since}؛ راجع ما سُجل بعده.`, `The previous check was at ${since}; look at what was recorded after it.`] : ['ظهر في أول فحص.', 'It was there at the first check.']]
    return { subject: r.key, title: [`فرق في: ${r.name}`, `Difference in: ${r.name_en}`], link: '/integrity', severity: promised ? 6 : 10, occurrence: 3, detection: 9, causes: [
      { key: 'promised', m: 'method', cause: ['وُعد بالبضاعة لأكثر من طلب بعد نقص الرصيد', 'Stock was promised to more demand than is left'], score: promised ? 90 : 0, proof: [r.name, r.name_en], whys: [first, when, [['لماذا زاد المخصص على الموجود؟', 'Why is more promised than there is?'], ['نقص الرصيد بعد التخصيص ولم يُحرَّر ما زاد.', 'The stock fell after it was promised, and the excess was not freed.']]],
        fix: { key: 'free', level: 'safe', hours: 1, label: ['تحرير التخصيص الزائد، الأحدث أولاً', 'Free the excess, newest first'], run: async ({ sql: q }) => {
          const r = await q`with a as (select a.id, a.qty, sum(a.qty) over (partition by a.product_id, a.warehouse_id order by (a.wave_id is null), a.id) as upto, coalesce(b.qty, 0) as there from allocations a left join stock_balances b using (product_id, warehouse_id)), o as (select id, qty, least(qty, upto - there) as less from a where upto > there),
            d as (delete from allocations where id in (select id from o where less >= qty) returning id), u as (update allocations x set qty = x.qty - o.less from o where x.id = o.id and o.less < o.qty returning x.id) select (select count(*) from d)::int + (select count(*) from u)::int as v`
          return { done: [`صُحح ${r[0]!.v} تخصيصاً`, `${r[0]!.v} promises were corrected`] } } } },
      { key: 'outside', m: 'method', cause: ['تغيير في البيانات من خارج شاشات النظام، أو خلل في البرنامج', 'Data changed outside the screens of the system, or a defect in the program'], score: promised ? 10 : 80, proof: ['شاشات النظام ترحّل الطرفين معاً في عملية واحدة', 'The screens of the system post both sides in one step'], link: '/integrity',
        whys: [first, when, [['لماذا لم يُصحَّح تلقائياً؟', 'Why was it not corrected automatically?'], ['لا يغيّر النظام الدفاتر من نفسه: التصحيح الخاطئ أخطر من الفرق.', 'The system never changes the books on its own: a wrong correction is worse than the difference.']]], advice: ['راجع سجل التغييرات منذ آخر فحص سليم، ثم صحّح بقيد معتمد.', 'Review the change log since the last good check, then correct with an approved entry.'] }] } })
} }

// ───────────── Operational faults ─────────────
const stockout: Rule = { key: 'stockout', name: ['نقص في المخزون', 'Stock shortages'], perm: 'inventory:read', write: 'inventory:write', find: async ({ sql }) => {
  const on = today(), rows = await sql`with use as (select product_id, round(-sum(m.qty) / 30, 4) as daily from stock_moves m where m.source_type in ('shipment','production') and m.date > ${on}::date - 30 and m.qty < 0 group by 1),
      p as (select p.*, s.on_hand, s.reserved, s.incoming, s.on_hand - s.reserved as free, coalesce(u.daily, 0) as daily, greatest(p.reorder_point, coalesce(u.daily, 0) * p.lead_time_days) as need from products p join stock_position s on s.product_id = p.id left join use u on u.product_id = p.id where p.active)
    select p.id, p.sku, p.name, p.name_en, p.uom, p.supplier_id, p.reorder_point, p.reorder_qty, p.lead_time_days, p.pack_qty, p.on_hand, p.reserved, p.incoming, p.free, p.daily, p.need, exists (select 1 from boms b where b.product_id = p.id and b.active and b.kind = 'make') as made,
      (select json_build_object('number', o.number, 'id', o.id, 'days', ${on}::date - o.expected_date, 'supplier', v.name) from orders o join order_lines l on l.order_id = o.id join partners v on v.id = o.partner_id where l.product_id = p.id and o.side = 'purchase' and o.status = 'confirmed' and l.moved_qty < l.qty and o.expected_date < ${on} order by o.expected_date limit 1) as late,
      (select json_build_object('number', r.number, 'id', r.id, 'days', ${on}::date - r.date) from requisitions r join requisition_lines l on l.requisition_id = r.id where l.product_id = p.id and r.status = 'pending' and r.date < ${on}::date - 1 order by r.date limit 1) as waiting,
      (select json_build_object('number', x.number, 'qty', x.q) from (select o.number, l.qty - l.moved_qty as q from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'sale' and o.status = 'confirmed' union all select r.number, l.qty - l.issued_qty from reservation_lines l join reservations r on r.id = l.reservation_id where l.product_id = p.id and r.status = 'open' and not l.closed) x order by x.q desc limit 1) as biggest
    from p where p.free < p.need order by p.free / nullif(p.need, 0) nulls first limit 300`
  const [site] = await sql`select id from warehouses where active and kind in ('depot','warehouse') order by kind = 'depot' desc, id limit 1`
  return rows.filter((r) => D(r.free).plus(r.incoming).lt(r.need) || r.late || r.waiting).map((r) => {
    const gap = D(r.need).minus(r.free).minus(r.incoming), target = D(r.daily).times(r.lead_time_days + 3).ceil(), low = target.gt(0) && D(r.reorder_point).lt(target.times(0.8)), uncovered = gap.gt(0), order = D(r.reorder_qty).gt(0) ? r.reorder_qty : D(r.daily).times(14).ceil(), pack = D(r.pack_qty ?? 1).gt(0) ? D(r.pack_qty) : D(1)
    const qty = (gap.gt(order) ? gap : D(order)).div(pack).ceil().times(pack), huge = r.biggest && D(r.reserved).gt(0) && D(r.biggest.qty).gt(D(r.reserved).times(0.6)) && D(r.biggest.qty).gt(D(r.daily).times(30)) && D(r.biggest.qty).gt(r.on_hand)
    const one_: [L, L] = [['لماذا قد لا نلبي الطلب؟', 'Why may demand not be met?'], [`المتاح من ${r.sku} ${n(r.free)} ${r.uom}، والمطلوب ألا يقل عن ${n(r.need)}.`, `${n(r.free)} of ${r.sku} are free; there should be at least ${n(r.need)}.`]], two: [L, L] = [['لماذا لا يغطيه الوارد؟', 'Why does incoming stock not cover it?'], [`في الطريق ${n(r.incoming)}.`, `${n(r.incoming)} are on the way.`]]
    return { subject: String(r.id), title: [`نقص في ${r.sku} ${r.name}`, `Shortage of ${r.sku} ${r.name_en ?? r.name}`], link: '/planning', severity: D(r.free).lt(0) ? 8 : 6, occurrence: Math.min(10, 3 + Math.ceil(Number(r.daily) ? Math.max(0, Number(gap.div(r.daily))) / 7 : 1)), detection: 5, causes: [
      { key: 'late', m: 'material', cause: ['تأخر المورد عن موعده', 'The supplier is late'], score: r.late ? 90 : 0, proof: r.late ? [`${r.late.number} من ${r.late.supplier} متأخر ${r.late.days} يوماً`, `${r.late.number} from ${r.late.supplier} is ${r.late.days} days late`] : ['لا أوامر متأخرة لهذا الصنف', 'No late orders for this item'], link: r.late ? `/purchases/orders/${r.late.id}` : undefined,
        whys: [one_, two, [['لماذا لم يصل الوارد؟', 'Why has it not arrived?'], r.late ? [`أمر الشراء ${r.late.number} تجاوز موعده بـ ${r.late.days} يوماً.`, `Purchase order ${r.late.number} is ${r.late.days} days past its date.`] : ['—', '—']], [['لماذا لم نعرف مبكراً؟', 'Why did we not know earlier?'], ['لم يُتابع المورد عند حلول الموعد.', 'Nobody followed up with the supplier on the due date.']]], fix: remind(`chase-${r.late?.id ?? 0}`, 'purchase:write', `تابع المورد: ${r.late?.number ?? ''} متأخر و${r.sku} ينفد`, `Chase the supplier: ${r.late?.number ?? ''} is late and ${r.sku} is running out`, r.late ? `/purchases/orders/${r.late.id}` : '/purchases/orders') },
      { key: 'waiting', m: 'man', cause: ['طلب الشراء ينتظر الاعتماد', 'The requisition is waiting for approval'], score: r.waiting ? 85 : 0, proof: r.waiting ? [`${r.waiting.number} ينتظر منذ ${r.waiting.days} يوماً`, `${r.waiting.number} has waited ${r.waiting.days} days`] : ['لا طلبات معلقة لهذا الصنف', 'No requisitions waiting for this item'], link: r.waiting ? `/requisitions/${r.waiting.id}` : undefined,
        whys: [one_, two, [['لماذا لم يُشترَ؟', 'Why was it not bought?'], r.waiting ? [`الطلب ${r.waiting.number} ينتظر الاعتماد منذ ${r.waiting.days} يوماً.`, `Requisition ${r.waiting.number} has waited ${r.waiting.days} days for approval.`] : ['—', '—']]], fix: remind(`approve-${r.waiting?.id ?? 0}`, 'purchase:approve', `${r.waiting?.number ?? ''} ينتظر اعتمادك و${r.sku} ينفد`, `${r.waiting?.number ?? ''} needs your approval and ${r.sku} is running out`, r.waiting ? `/requisitions/${r.waiting.id}` : '/requisitions') },
      { key: 'point', m: 'measurement', cause: ['حد إعادة الطلب أقل من الاستهلاك الفعلي', 'The reorder point is below real use'], score: low ? 80 : 0, proof: [`الحد ${n(r.reorder_point)}، والاستهلاك ${n(r.daily)} يومياً خلال ${r.lead_time_days} يوم توريد يحتاج ${target}`, `The point is ${n(r.reorder_point)}; using ${n(r.daily)} a day over ${r.lead_time_days} days of supply needs ${target}`],
        whys: [one_, two, [['لماذا لم يُطلب في الوقت المناسب؟', 'Why was it not ordered in time?'], [`التنبيه يبدأ عند ${n(r.reorder_point)} فقط.`, `The warning starts only at ${n(r.reorder_point)}.`]], [['لماذا هذا الحد غير كافٍ؟', 'Why is that not enough?'], [`الاستهلاك ${n(r.daily)} يومياً، والتوريد يستغرق ${r.lead_time_days} يوماً.`, `${n(r.daily)} are used a day and supply takes ${r.lead_time_days} days.`]], [['لماذا بقي الحد كما هو؟', 'Why was the point left as it is?'], ['لم يُراجع بعد تغيّر الاستهلاك.', 'It was not reviewed when use changed.']]],
        fix: { key: 'set-point', level: 'full', hours: 24, label: [`رفع حد إعادة الطلب إلى ${target}`, `Raise the reorder point to ${target}`], run: async ({ sql: q }) => ({ changes: await put(q, 'products', r.id, { reorder_point: target.toString(), ...(D(r.reorder_qty).isZero() && { reorder_qty: D(r.daily).times(14).ceil().toString() }) }), done: [`حد إعادة الطلب لـ ${r.sku}: من ${n(r.reorder_point)} إلى ${target}`, `Reorder point of ${r.sku}: from ${n(r.reorder_point)} to ${target}`] }) } },
      { key: 'unordered', m: 'method', cause: r.made ? ['لم يصدر أمر إنتاج يكفي', 'No sufficient production order was made'] : ['لم يطلب أحد الكمية الناقصة', 'Nobody ordered what is missing'], score: uncovered ? (huge ? 55 : 70) : 0, proof: uncovered ? [`ينقص ${n(gap)} بعد حساب الوارد`, `${n(gap)} are missing after what is on the way`] : ['الوارد يكفي', 'What is on the way is enough'], link: r.made ? '/mrp' : '/planning', advice: r.made ? ['شغّل تخطيط الاحتياجات لإنشاء أمر الإنتاج.', 'Run requirements planning to create the production order.'] : undefined,
        whys: [one_, two, [['لماذا لا يكفي الوارد؟', 'Why is that not enough?'], [`لم تُطلب الكمية الناقصة: ${n(gap)}.`, `The missing ${n(gap)} were never ordered.`]], [['لماذا لم تُطلب؟', 'Why not?'], ['لم يُشغَّل التخطيط بعد أن نزل الرصيد تحت الحد.', 'Planning was not run after the stock fell below the limit.']]],
        fix: r.made || huge || !site ? undefined : { key: 'request', level: 'full', hours: 72, label: [`إنشاء طلب شراء بكمية ${n(qty)} بانتظار الاعتماد`, `Create a requisition for ${n(qty)}, awaiting approval`], run: async (c) => {
          const pr = await savePr(c, { date: today(), required_date: addDays(today(), r.lead_time_days), warehouse_id: site!.id, department_id: null, reason: 'كاشف الأسباب الجذرية: نقص في المخزون', lines: [{ product_id: r.id, qty: qty.toString(), supplier_id: r.supplier_id, price: null }] }, undefined, { origin: 'planning', status: 'pending' })
          await notify(c, { perm: 'purchase:approve', ar: `طلب الشراء ${pr.number} ينتظر اعتمادك: نقص في ${r.sku}`, en: `Requisition ${pr.number} needs your approval: shortage of ${r.sku}`, link: `/requisitions/${pr.id}` })
          return { done: [`أُنشئ طلب الشراء ${pr.number} بكمية ${n(qty)}، ولا يُشترى شيء قبل اعتماده`, `Requisition ${pr.number} for ${n(qty)} was created; nothing is bought before it is approved`], changes: [{ table: 'requisitions', id: pr.id, column: 'status', old: 'cancelled', new: 'pending' }] } } } },
      { key: 'supplier', m: 'material', cause: ['الصنف بلا مورد معرّف', 'The item has no supplier'], score: !r.made && !r.supplier_id ? 60 : 0, proof: r.supplier_id ? ['له مورد معرّف', 'It has a supplier'] : ['خانة المورد فارغة في بطاقة الصنف', "The supplier is empty in the item's record"], link: '/products', advice: ['اختر مورداً في بطاقة الصنف حتى يكتمل الطلب الآلي.', "Choose a supplier in the item's record so that automatic ordering is complete."], whys: [one_, two, [['لماذا لا يكتمل الطلب الآلي؟', 'Why is automatic ordering incomplete?'], ['لا يعرف النظام ممن يُشترى الصنف.', 'The system does not know who sells the item.']]] },
      { key: 'huge', m: 'environment', cause: ['طلب واحد غير معتاد استهلك المتاح', 'One unusual order took what was free'], score: huge ? 75 : 0, proof: r.biggest ? [`${r.biggest.number} وحده ${n(r.biggest.qty)}`, `${r.biggest.number} alone is for ${n(r.biggest.qty)}`] : ['لا طلبات مفتوحة', 'No open demand'], advice: ['تأكد من الكمية مع صاحب الطلب، ثم اتفق على تسليمها على دفعات.', 'Confirm the quantity with whoever ordered it, then agree on deliveries in parts.'], whys: [one_, [['لماذا انخفض المتاح فجأة؟', 'Why did free stock drop suddenly?'], r.biggest ? [`${r.biggest.number} يطلب ${n(r.biggest.qty)} من أصل ${n(r.reserved)} محجوزة.`, `${r.biggest.number} asks for ${n(r.biggest.qty)} of the ${n(r.reserved)} reserved.`] : ['—', '—']]] }] }
  })
} }

const suppliers: Rule = { key: 'suppliers', name: ['موردون يتأخرون', 'Suppliers who are late'], perm: 'purchase:read', write: 'purchase:write', find: async ({ sql }) => {
  const on = today(), rows = await sql`with r as (select o.partner_id, s.date - o.date as took, o.expected_date is not null as promised, s.date > o.expected_date as late from shipments s join orders o on o.id = s.order_id where s.kind = 'receipt' and o.side = 'purchase' and s.date > ${on}::date - 180),
      g as (select partner_id, count(*)::int as n, count(*) filter (where promised)::int as promised, count(*) filter (where late)::int as late, ceil(percentile_cont(0.5) within group (order by took))::int as took from r group by 1),
      w as (select partner_id, count(*)::int as open, max(${on}::date - expected_date) as days, min(number) as number from orders o where side = 'purchase' and status = 'confirmed' and expected_date < ${on} and exists (select 1 from order_lines where order_id = o.id and moved_qty < qty) group by 1)
    select p.id, p.name, coalesce(g.n, 0) as n, coalesce(g.promised, 0) as promised, coalesce(g.late, 0) as late, g.took, coalesce(w.open, 0) as open, w.days, w.number, (select coalesce(json_agg(json_build_object('id', x.id, 'sku', x.sku, 'days', x.lead_time_days)), '[]') from products x where x.supplier_id = p.id and x.active and x.lead_time_days < g.took) as short
    from partners p left join g on g.partner_id = p.id left join w on w.partner_id = p.id where w.open > 0 or (g.promised >= 3 and g.late * 2 >= g.promised)`
  return rows.map((r) => { const chronic = r.promised >= 3 && r.late * 2 >= r.promised, short = r.n >= 3 ? (r.short as Row[]) : [], first: [L, L] = [['لماذا نتوقع نقصاً أو توقفاً؟', 'Why should we expect shortages?'], [`${r.open} أمراً متأخراً الآن عند ${r.name}، وأطول تأخير ${r.days ?? 0} يوماً.`, `${r.open} orders are late now at ${r.name}; the longest delay is ${r.days ?? 0} days.`]]
    const history: L = [`${r.late} من ${r.promised} استلاماً تجاوز موعده في 6 أشهر`, `${r.late} of ${r.promised} receipts were late in 6 months`]
    return { subject: String(r.id), title: [`تأخر المورد ${r.name}`, `Late supplier ${r.name}`], link: '/analysis/suppliers', severity: 6, occurrence: Math.min(10, 2 + r.late + r.open), detection: 5, causes: [
      { key: 'leadtime', m: 'measurement', cause: ['مدة التوريد المسجلة أقصر من الواقع', 'The supply time on record is shorter than reality'], score: short.length ? 85 : 0, proof: r.took === null ? ['لا استلامات كافية للمقارنة', 'Not enough receipts to compare'] : [`الوسيط الفعلي ${r.took} يوماً من ${r.n} استلاماً، و${short.length} صنفاً مسجلاً بأقل منه`, `The real median is ${r.took} days over ${r.n} receipts; ${short.length} items are recorded with less`],
        whys: [first, [['لماذا طُلبت متأخرة؟', 'Why were they ordered too late?'], ['يحسب النظام موعد الطلب من مدة التوريد المسجلة.', 'The system works out when to order from the supply time on record.']], [['لماذا كانت المدة خاطئة؟', 'Why was that time wrong?'], [`المسجل أقل من ${r.took} يوماً، وهو ما يستغرقه المورد فعلاً.`, `It is below the ${r.took} days the supplier really takes.`]]],
        fix: { key: 'set-lead', level: 'full', hours: 24 * 14, label: [`تعديل مدة التوريد إلى ${r.took} يوماً`, `Set the supply time to ${r.took} days`], run: async ({ sql: q }) => { const changes: Change[] = []; for (const x of short) changes.push(...await put(q, 'products', x.id, { lead_time_days: r.took })); return { changes, done: [`مدة توريد ${short.length} صنفاً أصبحت ${r.took} يوماً`, `The supply time of ${short.length} items is now ${r.took} days`] } } } },
      { key: 'chronic', m: 'material', cause: ['التأخر عادة عند هذا المورد', 'Being late is usual for this supplier'], score: chronic ? 75 : 0, proof: history, link: '/analysis/suppliers', advice: ['اتفق معه على موعد واقعي أو غرامة، أو وزّع الطلب على مورد ثانٍ.', 'Agree on a realistic date or a penalty, or give part of the orders to a second supplier.'], whys: [first, [['هل هي مرة واحدة؟', 'Is it a single case?'], [`لا: ${history[0]}.`, `No: ${history[1]}.`]], [['لماذا يستمر؟', 'Why does it go on?'], ['تستمر الطلبات إليه دون بديل أو اتفاق على الموعد.', 'Orders keep going to this supplier with no alternative and no agreement on dates.']]] },
      { key: 'once', m: 'environment', cause: ['تأخر عارض يحتاج متابعة', 'A single delay that needs following up'], score: r.open && !chronic ? 65 : 0, proof: history, link: '/purchases/orders', whys: [first, [['هل هي عادة؟', 'Is it a habit?'], [`لا: ${history[0]}.`, `No: ${history[1]}.`]], [['لماذا لم يُحلّ بعد؟', 'Why is it not settled yet?'], ['لم يُسأل المورد عن موعد جديد.', 'The supplier was not asked for a new date.']]], fix: remind('chase', 'purchase:write', `تابع ${r.name}: ${r.open} أمراً تجاوز موعده`, `Follow up with ${r.name}: ${r.open} orders are past their date`, '/purchases/orders') }] } })
} }

const approvals: Rule = { key: 'approvals', name: ['مستندات عالقة في الاعتماد', 'Documents stuck in approval'], perm: 'purchase:read|sales:read', write: 'admin:write', find: async ({ sql }) => {
  const out: Found[] = [], on = today(), eyes = await setting(sql, 'four_eyes')
  for (const [key, ar, en, side, link, q] of [['requisitions', 'طلبات شراء', 'requisitions', 'purchase', '/requisitions', sql`select created_by, ${on}::date - date as days from requisitions where status = 'pending' and date < ${on}::date - 3`], ['purchase', 'أوامر شراء', 'purchase orders', 'purchase', '/purchases/orders', sql`select created_by, ${on}::date - date as days from orders where side = 'purchase' and status = 'pending' and date < ${on}::date - 3`], ['sale', 'أوامر بيع', 'sales orders', 'sales', '/sales/orders', sql`select created_by, ${on}::date - date as days from orders where side = 'sale' and status = 'pending' and date < ${on}::date - 3`]] as const) {
    const rows = (await q) as Row[]; if (!rows.length) continue
    const perm = `${side}:approve`, who = await sql`select u.id from users u join roles r on r.id = u.role_id where u.active and r.permissions && ${['*', perm]}`, stuck = rows.filter((r) => !who.some((u) => !eyes || u.id !== r.created_by)).length, days = Math.max(...rows.map((r) => r.days))
    const first: [L, L] = [['لماذا توقف العمل؟', 'Why has work stopped?'], [`${rows.length} من ${ar} تنتظر، وأقدمها منذ ${days} يوماً.`, `${rows.length} ${en} are waiting, the oldest for ${days} days.`]], second: [L, L] = [['من يستطيع اعتمادها؟', 'Who can approve them?'], [`${who.length} مستخدماً يملكون الصلاحية.`, `${who.length} users hold the permission.`]]
    out.push({ subject: key, title: [`${rows.length} من ${ar} عالقة في الاعتماد`, `${rows.length} ${en} stuck in approval`], link, perm: `${side}:read`, severity: 5, occurrence: often(rows.length), detection: 4, causes: [
      { key: 'nobody', m: 'method', cause: ['لا أحد غير من أنشأها يملك حق اعتمادها', 'Nobody but the one who created them may approve them'], score: stuck ? 90 : 0, proof: [`${stuck} من ${rows.length} بلا معتمد آخر`, `${stuck} of ${rows.length} have no other approver`], link: '/users', advice: ['امنح شخصاً ثانياً صلاحية الاعتماد.', 'Give a second person the right to approve.'], whys: [first, second, [['لماذا لا يكفي ذلك؟', 'Why is that not enough?'], ['الفصل بين المهام يمنع من أنشأ المستند من اعتماده.', 'Segregation of duties stops whoever created a document from approving it.']]] },
      { key: 'unseen', m: 'man', cause: ['لم ينتبه إليها أصحاب الصلاحية', 'Those who can approve have not noticed them'], score: stuck < rows.length ? 80 : 0, proof: second[1], link, whys: [first, second, [['لماذا لم يعتمدوها؟', 'Why did they not?'], ['مر التنبيه الأول ولم يتكرر.', 'The first notice passed and was not repeated.']]], fix: remind(`approvals-${key}`, perm, `${rows.length} من ${ar} تنتظر اعتمادك منذ ${days} يوماً`, `${rows.length} ${en} have been waiting for your approval for up to ${days} days`, link) },
      { key: 'single', m: 'method', cause: ['الاعتماد متوقف على شخص واحد', 'Approval depends on a single person'], score: who.length === 1 && !stuck ? 55 : 0, proof: second[1], link: '/users', advice: ['عيّن بديلاً لأوقات الغياب.', 'Name a deputy for absences.'], whys: [first, second, [['لماذا يتراكم العمل؟', 'Why does work pile up?'], ['يتوقف كل شيء عند غياب هذا الشخص.', 'Everything stops when that person is away.']]] }] })
  }
  return out
} }

const trucks: Rule = { key: 'trucks', name: ['مرتجع وتالف مرتفع في الشاحنات', 'High returns and damage on trucks'], perm: 'inventory:read', write: 'inventory:write', find: async ({ sql }) => {
  const rows = await sql`select b.route_id, r.code, r.name, r.name_en, b.id as bill, extract(dow from b.date)::int as dow, p.sku, l.load_qty + l.carry_qty as load, l.return_qty as back, l.damage_qty as damage, l.perished_qty as perished from ship_bill_lines l join ship_bills b on b.id = l.bill_id join ship_routes r on r.id = b.route_id join products p on p.id = l.product_id where b.status in ('loaded','closed') and b.date > ${today()}::date - 30 and l.load_qty + l.carry_qty > 0 and exists (select 1 from ship_docs d where d.bill_id = b.id and d.kind <> 'load')`
  const add = (xs: Row[], k: string) => xs.reduce((s, x) => s + Number(x[k]), 0), lost = (xs: Row[]) => add(xs, 'back') + add(xs, 'damage') + add(xs, 'perished'), rate = (xs: Row[]) => lost(xs) / (add(xs, 'load') || 1), pct = (v: number) => `${Math.round(v * 1000) / 10}%`
  const all = rate(rows), broken = (add(rows, 'damage') + add(rows, 'perished')) / (add(rows, 'load') || 1)
  return [...Map.groupBy(rows, (r) => r.route_id)].filter(([, xs]) => new Set(xs.map((x) => x.bill)).size >= 2 && add(xs, 'load') >= 50 && (rate(xs) > 0.12 || (rate(xs) > 0.05 && rate(xs) > all * 1.5))).map(([id, xs]) => {
    const r = xs[0]!, total = lost(xs), group = (k: string) => [...Map.groupBy(xs, (x) => x[k])].map(([v, g]) => ({ v, lost: lost(g), rate: rate(g), bills: new Set(g.map((x) => x.bill)).size })).sort((a, b) => b.lost - a.lost), item = group('sku')[0]!, items = group('sku').length, back = add(xs, 'back') / total, bad = add(xs, 'damage') / total, old = add(xs, 'perished') / total, own = (add(xs, 'damage') + add(xs, 'perished')) / add(xs, 'load')
    const days = group('dow').filter((d) => d.bills >= 2).sort((a, b) => b.rate - a.rate), day = days[0], sold = 1 - rate(xs), [AR, EN] = [0, 1].map((i) => WEEK.map((d) => d[i]!)) as [string[], string[]]
    const first: [L, L] = [['لماذا تقل مبيعات الخط عن حمولته؟', 'Why does the route sell less than it carries?'], [`عاد أو تلف ${pct(rate(xs))} من حمولة ${r.code} في 30 يوماً، والمعدل العام ${pct(all)}.`, `${pct(rate(xs))} of the load of ${r.code} came back or spoiled in 30 days; the average is ${pct(all)}.`]], mix: [L, L] = [['ممَّ يتكوّن الفاقد؟', 'What is it made of?'], [`مرتجع ${pct(back)}، وتالف ${pct(bad)}، ومنتهٍ ${pct(old)}.`, `Returned ${pct(back)}, damaged ${pct(bad)}, perished ${pct(old)}.`]]
    return { subject: String(id), title: [`فاقد مرتفع في الخط ${r.code} ${r.name}`, `High losses on route ${r.code} ${r.name_en ?? r.name}`], link: '/shipping/performance', severity: 6, occurrence: Math.min(10, Math.ceil(rate(xs) * 30)), detection: 6, causes: [
      { key: 'overload', m: 'method', cause: ['يُحمَّل الخط بأكثر مما يبيع', 'The route is loaded with more than it sells'], score: back >= 0.6 ? 80 : 0, proof: [`المرتجع السليم ${pct(back)} من الفاقد`, `Good returns are ${pct(back)} of the loss`], link: '/shipping/plan', advice: [`خفّض التحميل نحو ${pct(Math.max(0, 1 - sold * 1.05))}، فيبقى احتياط 5% فوق المبيعات.`, `Load about ${pct(Math.max(0, 1 - sold * 1.05))} less, which keeps 5% above sales.`], whys: [first, mix, [['لماذا ترجع بضاعة سليمة؟', 'Why does good stock come back?'], [`يبيع الخط ${pct(sold)} مما يحمل.`, `The route sells ${pct(sold)} of its load.`]], [['لماذا يُحمَّل بأكثر من ذلك؟', 'Why is it loaded with more?'], ['تُكرَّر كميات الطلب نفسها دون الرجوع إلى مبيعات الخط.', 'The same quantities are requested again without looking at what the route sold.']]] },
      { key: 'item', m: 'material', cause: [`صنف واحد وراء معظم الفاقد: ${item.v}`, `One item makes most of the loss: ${item.v}`], score: items > 1 && item.lost / total >= 0.5 ? 75 : 0, proof: [`${item.v}: ${pct(item.lost / total)} من الفاقد`, `${item.v}: ${pct(item.lost / total)} of the loss`], link: '/shipping/report', advice: [`راجع كمية ${item.v} وتغليفه وصلاحيته على هذا الخط.`, `Review the quantity, packing and expiry of ${item.v} on this route.`], whys: [first, mix, [['أي صنف؟', 'Which item?'], [`${item.v} وحده ${pct(item.lost / total)} من الفاقد.`, `${item.v} alone is ${pct(item.lost / total)} of the loss.`]]] },
      { key: 'handling', m: 'machine', cause: ['مناولة البضاعة أو حالة الشاحنة', 'Handling of the goods, or the state of the truck'], score: bad >= 0.25 && own > broken * 1.3 ? 70 : 0, proof: [`التالف والمنتهي ${pct(own)} من الحمولة، والمعدل العام ${pct(broken)}`, `Damaged and perished are ${pct(own)} of the load; the average is ${pct(broken)}`], link: '/equipment', advice: ['افحص الشاحنة والتبريد وطريقة الرص مع المراجع والسائق.', 'Check the truck, its cooling and the stacking with the checker and the driver.'], whys: [first, mix, [['لماذا يتلف هنا أكثر من غيره؟', 'Why more here than elsewhere?'], ['البضاعة نفسها على الخطوط الأخرى تتلف أقل، فالفرق في الشاحنة أو المناولة.', 'The same goods spoil less on other routes, so the difference is the truck or the handling.']]] },
      { key: 'expiry', m: 'measurement', cause: ['تُحمَّل بضاعة قريبة الانتهاء', 'Goods close to expiry are loaded'], score: old >= 0.25 ? 70 : 0, proof: [`المنتهي ${pct(old)} من الفاقد`, `Perished is ${pct(old)} of the loss`], link: '/lots', advice: ['حمّل الأقرب انتهاءً على الخطوط القصيرة، واستبعد ما بقي له أقل من مدة الرحلة والبيع.', 'Load what expires first on short routes, and leave out what will not last the trip and the sale.'], whys: [first, mix, [['لماذا تنتهي صلاحيتها في الطريق؟', 'Why does it expire on the way?'], ['كان ما بقي من صلاحيتها عند التحميل أقصر من مدة بيعها.', 'What was left of its life at loading was shorter than the time it takes to sell.']]] },
      { key: 'day', m: 'environment', cause: day ? [`يوم بعينه أسوأ من غيره: ${AR[day.v]}`, `One day is worse than the rest: ${EN[day.v]}`] : ['يوم بعينه أسوأ من غيره', 'One day is worse than the rest'], score: days.length >= 2 && day!.rate > days.at(-1)!.rate * 1.8 ? 60 : 0, proof: days.length >= 2 ? [`${AR[day!.v]} ${pct(day!.rate)}، وأفضل يوم ${pct(days.at(-1)!.rate)}`, `${EN[day!.v]} ${pct(day!.rate)}; the best day ${pct(days.at(-1)!.rate)}`] : ['لا أيام كافية للمقارنة', 'Not enough days to compare'], advice: ['خفّض حمولة هذا اليوم.', 'Load less on that day.'], whys: [first, mix, [['متى يحدث؟', 'When does it happen?'], day ? [`في ${AR[day.v]} أكثر من غيره.`, `Mostly on ${EN[day.v]}.`] : ['—', '—']]] }] }
  })
} }

const machines: Rule = { key: 'machines', name: ['أعطال متكررة في المعدات', 'Equipment that keeps failing'], perm: 'assets:read', write: 'assets:write', find: async ({ sql }) => {
  const on = today(), rows = await sql`select e.id, e.code, e.name, e.every_days, e.next_service, count(w.id)::int as n, sum(w.downtime) as down, (max(w.date) - min(w.date))::int as span, max(w.date) as last, (select json_build_object('sku', p.sku, 'n', count(distinct x.work_order_id)) from work_order_parts x join work_orders z on z.id = x.work_order_id join products p on p.id = x.product_id where z.equipment_id = e.id and z.kind = 'repair' and z.date > ${on}::date - 180 group by p.sku order by count(distinct x.work_order_id) desc limit 1) as part
    from equipment e join work_orders w on w.equipment_id = e.id and w.kind = 'repair' and w.status <> 'cancelled' and w.date > ${on}::date - 180 where e.active group by e.id having count(w.id) >= 2`
  return rows.map((r) => { const gap = Math.max(1, Math.round(r.span / (r.n - 1))), better = Math.max(7, Math.floor(gap * 0.7)), first: [L, L] = [['لماذا تتوقف المعدة؟', 'Why does it stop?'], [`تعطلت ${r.code} ${r.n} مرات في 6 أشهر، وتوقفت ${n(r.down)} ساعة.`, `${r.code} failed ${r.n} times in 6 months and stood still for ${n(r.down)} hours.`]], overdue = r.next_service && r.next_service < on, rare = !r.every_days || r.every_days > gap, part = r.part && r.part.n >= 2
    const plan: Fix = { key: 'set-service', level: 'full', hours: 24 * 30, label: [`صيانة وقائية كل ${better} يوماً`, `Service every ${better} days`], run: async ({ sql: q }) => { const next = addDays(today(), better), changes = await put(q, 'equipment', r.id, { every_days: better, ...((!r.next_service || r.next_service > next) && { next_service: next }) }); return { changes, done: [`صيانة ${r.code} الوقائية أصبحت كل ${better} يوماً`, `${r.code} is now serviced every ${better} days`] } } }
    return { subject: String(r.id), title: [`أعطال متكررة في ${r.code} ${r.name}`, `Repeated failures of ${r.code} ${r.name}`], link: '/equipment', severity: 7, occurrence: Math.min(10, 2 + r.n), detection: 5, causes: [
      { key: 'interval', m: 'method', cause: r.every_days ? ['الصيانة الوقائية أبعد من الفترة بين الأعطال', 'Service is less frequent than the failures'] : ['لا توجد خطة صيانة وقائية', 'There is no preventive service plan'], score: rare ? 85 : 0, proof: [`بين العطلين ${gap} يوماً، والصيانة ${r.every_days ? `كل ${r.every_days} يوماً` : 'غير محددة'}`, `${gap} days between failures; service ${r.every_days ? `every ${r.every_days} days` : 'not planned'}`], fix: plan, whys: [first, [['لماذا لم يُكتشف العطل قبل وقوعه؟', 'Why was it not caught before it happened?'], ['لم تُفحص المعدة بين العطلين.', 'It was not inspected between the failures.']], [['لماذا لم تُفحص؟', 'Why not?'], r.every_days ? [`الصيانة كل ${r.every_days} يوماً، والأعطال كل ${gap} يوماً.`, `Service is every ${r.every_days} days and failures every ${gap} days.`] : ['لا توجد لها خطة صيانة.', 'It has no service plan.']]] },
      { key: 'overdue', m: 'man', cause: ['فات موعد الصيانة ولم تُنفَّذ', 'Service was due and was not done'], score: overdue ? 80 : 0, proof: [`موعد الصيانة ${r.next_service ?? '—'}`, `Service date ${r.next_service ?? '—'}`], link: '/work-orders', fix: remind('service', 'assets:write', `صيانة ${r.code} فات موعدها وأعطالها تتكرر`, `Service of ${r.code} is overdue and it keeps failing`, '/work-orders'), whys: [first, [['لماذا لم تمنعه الصيانة؟', 'Why did service not prevent it?'], ['لم تُنفَّذ في موعدها.', 'It was not done on time.']]] },
      { key: 'part', m: 'material', cause: part ? [`قطعة تتكرر في الإصلاح: ${r.part.sku}`, `The same part is replaced again: ${r.part.sku}`] : ['قطعة غيار تتكرر في الإصلاح', 'The same part is replaced again'], score: part ? 75 : 0, proof: part ? [`استُبدلت في ${r.part.n} إصلاحات`, `Replaced in ${r.part.n} repairs`] : ['لا قطعة مشتركة بين الإصلاحات', 'The repairs share no part'], link: '/work-orders', advice: ['جرّب قطعة أصلية أو مورداً آخر، وافحص ما يتلفها.', 'Try an original part or another supplier, and look for what wears it out.'], whys: [first, [['ماذا يتعطل كل مرة؟', 'What fails each time?'], part ? [r.part.sku, r.part.sku] : ['—', '—']]] }] } })
} }

const counts: Rule = { key: 'counts', name: ['فروقات جرد متكررة', 'Repeated count differences'], perm: 'inventory:read', write: 'inventory:write', find: async ({ sql }) => {
  const rows = await sql`select p.id, p.sku, p.name, p.name_en, p.barcode, p.track_lots, count(distinct d.id)::int as n, sum(m.qty) as net, sum(abs(m.qty)) as moved, sum(m.value) as value, count(distinct m.warehouse_id)::int as sites, min(w.name) as site, bool_or(sp.bin is not null) as bin from stock_moves m join inventory_docs d on m.source_type = 'inventory' and d.id = m.source_id and d.kind in ('count','adjustment') join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id left join site_products sp on sp.product_id = p.id and sp.warehouse_id = w.id
    where m.date > ${today()}::date - 120 and m.qty <> 0 group by p.id having count(distinct d.id) >= 2 order by sum(abs(m.value)) desc limit 15`
  return rows.map((r) => { const one_: [L, L] = [['لماذا لا يطابق الرصيد الواقع؟', 'Why does the balance not match reality?'], [`صُحح رصيد ${r.sku} ${r.n} مرات في 4 أشهر، والصافي ${n(r.net)}.`, `The balance of ${r.sku} was corrected ${r.n} times in 4 months, ${n(r.net)} net.`]], loss = D(r.net).neg().gte(D(r.moved).times(0.8))
    return { subject: String(r.id), title: [`فروقات جرد متكررة في ${r.sku} ${r.name}`, `Repeated count differences in ${r.sku} ${r.name_en ?? r.name}`], link: '/stock-docs', severity: loss ? 7 : 5, occurrence: Math.min(10, 2 + r.n), detection: 7, causes: [
      { key: 'loss', m: 'man', cause: ['نقص في اتجاه واحد: صرف بلا تسجيل أو فقد', 'Losses in one direction: unrecorded issues, or theft'], score: loss ? 80 : 0, proof: [`صافي الفروق ${n(r.net)} من ${n(r.moved)}`, `Net ${n(r.net)} of ${n(r.moved)} corrected`], link: '/stock-docs', advice: [`راقب الصرف من ${r.site}، واجعل كل خروج بمستند موقّع.`, `Watch what leaves ${r.site}, and let nothing out without a signed document.`], whys: [one_, [['هل الخطأ في العدّ؟', 'Is it a counting error?'], ['لا، فأخطاء العدّ تزيد وتنقص، وهذه تنقص دائماً.', 'No: counting errors go both ways, and these always go down.']], [['أين يحدث؟', 'Where does it happen?'], [`${r.site}، من أصل ${r.sites} مواقع صُحح فيها.`, `${r.site}, out of ${r.sites} sites corrected.`]]] },
      { key: 'barcode', m: 'measurement', cause: ['الصنف بلا باركود فيُخلط بغيره', 'The item has no barcode and is mixed up with others'], score: !r.barcode ? 70 : 0, proof: r.barcode ? ['له باركود', 'It has a barcode'] : ['خانة الباركود فارغة', 'The barcode is empty'], link: '/labels', advice: ['أضف باركوداً واطبع ملصقه من شاشة الملصقات.', 'Add a barcode and print its label on the labels screen.'], whys: [one_, [['لماذا يخطئ العدّ أو الصرف؟', 'Why do counts or issues go wrong?'], ['يُختار الصنف بالاسم لا بالمسح.', 'The item is chosen by name, not scanned.']]] },
      { key: 'place', m: 'method', cause: ['لا مكان ثابتاً له في المستودع', 'It has no fixed place in the warehouse'], score: r.bin ? 0 : 55, proof: r.bin ? ['له رف محدد', 'It has a bin'] : ['لا رف محدداً له', 'No bin is set for it'], link: '/bins', advice: ['حدّد له رفاً ثابتاً.', 'Give it a fixed bin.'], whys: [one_, [['لماذا لا يُعدّ كله؟', 'Why is not all of it counted?'], ['قد يوجد في أكثر من مكان.', 'It may lie in more than one place.']]] }] } })
} }

// ───────────── Early signs ─────────────
const drifts: Rule = { key: 'drift', name: ['عمليات تتراجع عن معتادها', 'Processes getting worse than usual'], perm: 'admin:read', write: 'admin:write', find: async ({ sql }) => (await measure(sql)).filter((m) => m.drift && m.drift.now > m.drift.usual).map((m) => {
  const d = m.drift!, pc = (v: number) => `${Math.round(v * 1000) / 10}%`, odds = d.chance < 1e-6 ? 1_000_000 : Math.round(1 / d.chance), write = m.perm.replace('read', 'write')
  const first: [L, L] = [['لماذا ننتبه الآن؟', 'Why look at it now?'], [`${m.bad_name[0]}: المعتاد ${pc(d.usual)}، والآن ${pc(d.now)}.`, `${m.bad_name[1]}: usually ${pc(d.usual)}, now ${pc(d.now)}.`]], real: [L, L] = [['هل هي مصادفة؟', 'Could it be chance?'], [`احتمال المصادفة أقل من 1 في ${odds}.`, `The odds of chance are below 1 in ${odds}.`]], when: [L, L] = [['متى بدأ؟', 'When did it begin?'], [`في ${d.since}.`, `On ${d.since}.`]]
  const c = (key: 'jump' | 'shift' | 'trend', branch: Branch, cause: L, advice: L): Cause => ({ key, m: branch, cause, score: d.kind === key ? 75 : 0, proof: d.kind === key ? [`منذ ${d.since}: ${pc(d.now)} مقابل ${pc(d.usual)}`, `Since ${d.since}: ${pc(d.now)} against ${pc(d.usual)}`] : ['شكل التغير لا يدل عليه', 'The pattern does not point to it'], whys: [first, real, when, [['ما الذي يسبب هذا الشكل عادةً؟', 'What usually causes this pattern?'], cause]], advice, link: m.link })
  return { subject: m.key, title: [`تراجع: ${m.name[0]}`, `Getting worse: ${m.name[1]}`] as L, link: m.link, perm: m.perm, write, severity: 6, occurrence: Math.min(10, 2 + Math.ceil(d.now * 20)), detection: 8, causes: [
    c('jump', 'environment', ['حدث واحد غير معتاد في ذلك اليوم', 'A single unusual event on that day'], [`ابحث عما اختلف في ${d.since}: شخص أو مورد أو عطل.`, `Look for what differed on ${d.since}: a person, a supplier, a breakdown.`]),
    c('shift', 'method', ['تغيّر ثابت في الطريقة أو المورد أو الجهاز', 'A lasting change of method, supplier or machine'], [`راجع ما تغيّر قرب ${d.since}، فالمستوى كله انتقل.`, `Review what was changed around ${d.since}; the whole level has moved.`]),
    c('trend', 'machine', ['تآكل أو تراكم تدريجي', 'Gradual wear or build-up'], ['تدخل الآن قبل أن يبلغ الحد؛ التغير يزداد كل مرة.', 'Act now, before it reaches the limit: it grows each time.'])] }
}) }
const papers: Rule = { key: 'certificates', name: ['شهادات ISO والمطابقة', 'ISO and compliance certificates'], perm: 'purchase:read', write: 'purchase:write', find: async ({ sql }) => {
  const out: Found[] = []
  for (const c of await certificates(sql)) { const has = (k: string, ...l: string[]) => c.checks.find((x: Row) => x.key === k && l.includes(x.level)), soon = has('expiry', 'bad', 'warn'), edition = has('edition', 'bad', 'warn'), doubt = ['guide', 'issuer', 'issued', 'cycle', 'number', 'verified', 'state'].map((k) => has(k, 'bad')).find(Boolean)
    if (!soon && !doubt && !(edition && edition.level === 'bad')) continue
    const first: [L, L] = [['لماذا لا يُعتمد عليها؟', 'Why can it not be relied on?'], (doubt ?? soon ?? edition)!.text], who: L = [`${c.standard} رقم ${c.number} باسم ${c.holder}`, `${c.standard} no. ${c.number} held by ${c.holder}`]
    out.push({ subject: `c${c.id}`, title: [`شهادة تحتاج انتباهاً: ${who[0]}`, `Certificate needs attention: ${who[1]}`], link: `/certificates/${c.id}`, severity: doubt ? 8 : c.days_left < 0 ? 8 : c.days_left <= 90 ? 6 : 4, occurrence: c.days_left < 0 || doubt ? 7 : 4, detection: 6, causes: [
      { key: 'doubt', m: 'material', cause: ['بيانات الشهادة لا تستقيم', 'The details of the certificate do not hold together'], score: doubt ? 90 : 0, proof: doubt?.text ?? ['لا تناقض في البيانات', 'Nothing contradictory in the details'], whys: [first, [['لماذا قُبلت؟', 'Why was it accepted?'], ['سُجلت دون مقارنتها بسجل الجهة المانحة.', "It was recorded without comparing it with the issuer's register."]]], advice: ['اطلب من صاحبها الأصل، وتحقق لدى الجهة المانحة قبل الاعتماد عليها.', 'Ask the holder for the original, and check with the issuer before relying on it.'], link: `/certificates/${c.id}` },
      { key: 'renewal', m: 'method', cause: ['لم يبدأ التجديد في وقته', 'Renewal was not started in time'], score: soon ? 85 : 0, proof: soon?.text ?? c.checks.find((x: Row) => x.key === 'expiry').text, whys: [first, [['لماذا لم تُجدَّد؟', 'Why was it not renewed?'], ['لا موعد تدقيق تجديد مسجلاً قبل تاريخ الانتهاء.', 'No renewal audit is recorded before the expiry date.']]], link: `/certificates/${c.id}`, fix: remind(`remind-${c.expires_on}`, 'purchase:write', `${who[0]}: ${soon?.text[0] ?? ''}`, `${who[1]}: ${soon?.text[1] ?? ''}`, `/certificates/${c.id}`, 24 * 14) },
      { key: 'edition', m: 'environment', cause: ['تغيّرت نسخة المعيار', 'The standard has a new edition'], score: edition ? (edition.level === 'bad' ? 85 : 55) : 0, proof: edition?.text ?? ['النسخة حالية', 'The edition is current'], whys: [first, [['ما الذي تغيّر؟', 'What changed?'], edition?.text ?? ['—', '—']]], advice: ['اتفق مع الجهة المانحة على موعد الانتقال إلى النسخة الجديدة.', 'Agree with your certification body on a date for moving to the new edition.'], link: `/certificates/${c.id}` }] })
  }
  for (const m of await uncovered(sql)) out.push({ subject: `s${m.id}`, title: [`مورد بلا شهادة ${m.standard}: ${m.name}`, `Supplier without ${m.standard}: ${m.name}`], link: '/certificates', severity: 7, occurrence: 6, detection: 7, causes: [{ key: 'missing', m: 'material', cause: ['الشهادة المطلوبة غير مسجلة أو غير صالحة', 'The required certificate is not recorded, or not usable'], score: 85, proof: [`آخر أمر شراء ${m.last}`, `Last purchase order ${m.last}`], whys: [[['لماذا هذا خطر؟', 'Why is this a risk?'], [`نشتري من ${m.name} وشهادة ${m.standard} شرط عليه.`, `We buy from ${m.name}, who must hold ${m.standard}.`]], [['لماذا لا توجد؟', 'Why is there none?'], ['لا توجد له شهادة صالحة في السجل.', 'The register has no usable certificate for them.']]], fix: remind('ask-certificate', 'purchase:write', `اطلب شهادة ${m.standard} من ${m.name}`, `Ask ${m.name} for the ${m.standard} certificate`, '/certificates', 24 * 7) }] })
  return out
} }

export const RULES: Rule[] = [errors, slow, refusals, mail, rates, ledger, stockout, suppliers, approvals, trucks, machines, counts, drifts, papers]
const ruleOf = (key: string) => RULES.find((r) => r.key === key)!

// ───────────── Plan, do, check, act ─────────────
const REMINDER = /^(remind|chase|approve|approvals|service|ask-certificate)/
type Action = { at: string; fix: string; ar: string; en: string; by: number | null; changes: Change[]; result: 'waiting' | 'worked' | 'failed' | 'undone' }
const words = (c: Cause) => ({ key: c.key, m: c.m, cause: c.cause, proof: c.proof, score: c.score, whys: c.whys, advice: c.advice ?? null, link: c.link ?? null, fix: c.fix ? { key: c.fix.key, label: c.fix.label, level: c.fix.level } : null })

async function remedy(c: Ctx, k: Row, f: Fix) {
  const r = await f.run(c), a: Action = { at: new Date().toISOString(), fix: f.key, ar: r.done[0], en: r.done[1], by: c.user.id, changes: r.changes ?? [], result: 'waiting' }
  k.actions = [...k.actions, a]
  await c.sql`update rca_cases set status = 'fixing', actions = ${c.sql.json(k.actions)}, fixed_at = now(), check_at = greatest(check_at, now() + ${f.hours} * interval '1 hour') where id = ${k.id}`
}
/** What experience says about each remedy and each finding in this company. */
type Learned = Map<string, { worked: number; failed: number; undone: number }>
async function learned(sql: Tx): Promise<{ fixes: Learned; quiet: Set<string> }> {
  const fixes: Learned = new Map()
  for (const r of await sql`select k.rule, a->>'fix' as fix, a->>'result' as result, count(*)::int as n from rca_cases k cross join lateral jsonb_array_elements(k.actions) a where a->>'result' <> 'waiting' group by 1, 2, 3`) {
    const key = `${r.rule}.${String(r.fix).replace(/-[\d-]+$/, '')}`, x = fixes.get(key) ?? { worked: 0, failed: 0, undone: 0 }
    x[r.result as 'worked'] += r.n; fixes.set(key, x)
  }
  const no = await sql`select rule || '.' || (causes->0->>'key') as key from rca_cases where last_at > now() - interval '180 days' group by 1 having count(*) filter (where status = 'dismissed') >= 3 and count(*) filter (where status = 'dismissed') * 2 > count(*)`
  return { fixes, quiet: new Set(no.map((r) => r.key)) }
}
const record = (l: Learned, rule: string, fix: string) => l.get(`${rule}.${fix.replace(/-[\d-]+$/, '')}`) ?? { worked: 0, failed: 0, undone: 0 }
/** A remedy that fails more often than it works here is offered to a person, no longer applied alone. */
const trusted = (x: { worked: number; failed: number; undone: number }) => { const n = x.worked + x.failed + x.undone; return n < 3 || (x.worked + 1) / (n + 2) >= 0.5 }
const SURE = new Set(['errors', 'slow', 'refusals', 'mail', 'rates']) // counted events: seen once is seen

/** One round: look, explain, act, and judge what was done before. */
export async function sweep(c: Ctx): Promise<{ found: number; fixed: number; resolved: number; failed: string[] }> {
  const { sql } = c, mode = ((await setting(sql, 'root_cause'))?.auto ?? 'full') as 'off' | 'safe' | 'full', out = { found: 0, fixed: 0, resolved: 0, failed: [] as string[] }, told = new Map<string, number>()
  await sql`select pg_advisory_xact_lock(4716)`
  const { fixes, quiet } = await learned(sql)
  for (const rule of RULES) {
    try {
      await sql.savepoint(async (s) => {
        const at = { ...c, sql: s as unknown as Tx }, q = at.sql, found = await rule.find(at), known = new Map((await q`select * from rca_cases where rule = ${rule.key} for update`).map((k) => [k.subject, k as Row])), live = new Set<string>()
        for (const f of found) {
          let k = known.get(f.subject)
          if (k?.status === 'dismissed' && Date.now() - new Date(k.resolved_at).getTime() < 30 * 864e5) continue
          if (f.at && k?.fixed_at && new Date(f.at) <= new Date(k.fixed_at)) { if (new Date(k.check_at) > new Date() && k.status === 'fixing') live.add(f.subject); continue } // nothing new since the remedy
          if (f.at && k?.status === 'resolved' && new Date(f.at) <= new Date(k.resolved_at)) continue
          live.add(f.subject); out.found++
          const causes = f.causes.sort((a, b) => b.score - a.score), again = k && ['resolved', 'dismissed'].includes(k.status)
          const head = { perm: f.perm ?? rule.perm, write_perm: f.write ?? rule.write, ar: f.title[0].slice(0, 300), en: f.title[1].slice(0, 300), link: f.link ?? null, severity: f.severity, occurrence: Math.min(10, f.occurrence + (k?.recurrences ?? 0) + (again ? 1 : 0)), detection: f.detection, causes: q.json(causes.map(words) as any) }
          k = (k ? await q`update rca_cases set ${q(head)}, last_at = now(), seen = case when ${!!again} then 1 when seen_at < now() - interval '5 minutes' then seen + 1 else seen end, seen_at = case when ${!!again} or seen_at < now() - interval '5 minutes' then now() else seen_at end ${again ? q`, status = 'open', recurrences = recurrences + 1, first_at = now(), resolved_at = null, check_at = null, told_at = null, tried = ${recent(k)}` : q``} where id = ${k.id} returning *` : await q`insert into rca_cases ${q({ rule: rule.key, subject: f.subject, ...head })} returning *`)[0]! as Row
          if (k.status === 'fixing' && new Date(k.check_at) <= new Date()) { // the remedy had its time and the problem is still here
            k.tried = [...new Set([...k.tried, ...k.actions.filter((a: Action) => a.result === 'waiting').map((a: Action) => a.fix)])]
            k.actions = k.actions.map((a: Action) => (a.result === 'waiting' ? { ...a, result: 'failed' } : a)); k.status = 'open'
            await q`update rca_cases set tried = ${k.tried}, actions = ${q.json(k.actions)}, status = 'open', check_at = null where id = ${k.id}`
          }
          const sure = SURE.has(rule.key) || k.seen >= 2, hush = causes[0]!.score >= CONFIRMED && quiet.has(`${rule.key}.${causes[0]!.key}`)
          const busy = k.actions.filter((a: Action) => a.result === 'waiting').map((a: Action) => a.fix), todo = causes.filter((x) => x.score >= CONFIRMED && x.fix && !k!.tried.includes(x.fix.key) && !busy.includes(x.fix.key) && !k!.actions.some((a: Action) => a.fix === x.fix!.key && a.result === 'undone')).map((x) => x.fix!).filter((x, i, all) => all.findIndex((y) => y.key === x.key) === i && (mode === 'full' || (mode === 'safe' && x.level === 'safe')) && !hush && trusted(record(fixes, rule.key, x.key)) && (sure || x.level === 'safe'))
          for (const x of todo) { await remedy(at, k, x); k.status = 'fixing'; out.fixed++ }
          if (sure) await prevent(at, k, causes, false)
          if (k.status === 'open' && sure) { await q`update rca_cases set status = 'person' where id = ${k.id}`; if (!k.told_at && !hush) { await q`update rca_cases set told_at = now() where id = ${k.id}`; told.set(head.perm, (told.get(head.perm) ?? 0) + 1) } }
        }
        for (const k of known.values()) if (!live.has(k.subject) && k.status === 'open' && k.seen < 2 && !k.actions.length && !k.recurrences) await q`delete from rca_cases where id = ${k.id}` // gone before it was confirmed: a passing moment, not a problem
        else if (!live.has(k.subject) && ['open', 'fixing', 'person'].includes(k.status)) {
          if (k.status === 'fixing' && new Date(k.check_at) > new Date() && k.actions.some((a: Action) => a.result === 'waiting' && !REMINDER.test(a.fix))) continue // gone, but the remedy has not proved itself yet
          await q`update rca_cases set status = 'resolved', resolved_at = now(), check_at = null, actions = ${q.json(k.actions.map((a: Action) => (a.result === 'waiting' ? { ...a, result: 'worked' } : a)))} where id = ${k.id}`; out.resolved++
        }
      })
    } catch (e: any) { // one broken check must not stop the others, and is itself a fault worth noting
      out.failed.push(rule.key)
      observe({ schema: c.user.company.schema, kind: 'error', route: `rca:${rule.key}`, code: String(e?.code ?? ''), en: String(e?.message ?? e), place: placeOf(e) })
    }
  }
  for (const [perm, count] of told) await notify(c, { perm: perm.split('|')[0]!, ar: `كاشف الأسباب الجذرية: ${count} مشكلة تحتاج قرارك`, en: `Root cause finder: ${count} problems need your decision`, link: '/rca' })
  await followUp(c)
  await sql`delete from rca_events where day < current_date - 90`
  await sql`update rca_state set last_at = now(), checks = checks + 1`
  return out
}
/** Adopts the strongest preventive action when a problem is serious or has come back. */
async function prevent(c: Ctx, k: Row, causes: { key: string; score: number }[], all: boolean) {
  if (!all && k.rpn < 200 && !k.recurrences) return
  for (const x of causes.filter((y) => y.score >= CONFIRMED).slice(0, all ? 9 : 1).flatMap((y) => preventions(k.rule, y.key)).slice(0, all ? 9 : 1))
    await c.sql`insert into rca_preventions ${c.sql({ case_id: k.id, ...x, due_on: addDays(today(), 14), auto: true })} on conflict do nothing`
}
/** Did the preventive action hold? The problem itself answers, a month after the action was carried out. */
async function followUp(c: Ctx) {
  const { sql } = c
  await sql`update rca_preventions p set status = case when k.status not in ('resolved','dismissed') or k.recurrences > 0 and k.first_at > p.done_on + interval '1 day' then 'ineffective' else 'effective' end from rca_cases k where k.id = p.case_id and p.status = 'done' and p.check_on <= ${today()}`
  for (const p of await sql`update rca_preventions p set reminded_at = now() from rca_cases k where k.id = p.case_id and p.status = 'open' and p.due_on < ${today()} and (p.reminded_at is null or p.reminded_at < now() - interval '7 days') returning p.ar, p.en, p.owner_id, k.write_perm`)
    await notify(c, { ...(p.owner_id ? { users: [p.owner_id] } : { perm: p.write_perm.split('|')[0] }), ar: `إجراء وقائي فات موعده: ${p.ar}`.slice(0, 300), en: `Preventive action overdue: ${p.en}`.slice(0, 300), link: '/rca?t=ZRCA_PREV' })
}
/** A remedy that was tried and did not last a month is not tried again first. */
const recent = (k: Row) => (k.resolved_at && Date.now() - new Date(k.resolved_at).getTime() < 30 * 864e5 ? k.actions.filter((a: Action) => a.result !== 'undone' && !REMINDER.test(a.fix) && !/^(request|resend|ask-again|analyze|free)$/.test(a.fix)).map((a: Action) => a.fix) : [])

export async function sweepAll() {
  let bad: unknown
  await writeEvents().catch((e) => { bad = e })
  for (const schema of await companySchemas()) try { // trouble in one company must not leave the others unchecked
    await db.begin(async (s) => { const sql = s as unknown as Tx; await useSchema(sql, schema); await sweep({ sql, user: { id: null, permissions: ['*'], company: { id: 0, schema } } as any }) })
  } catch (e) { bad = e }
  if (bad) throw bad
}
export function startRootCause(log: (e: unknown) => void) {
  let busy = false
  const guard = (fn: () => Promise<unknown>) => async () => { if (busy) return; busy = true; try { await fn() } catch (e) { log(e) } finally { busy = false } }
  const round_ = async () => { await sweepAll(); void changedAll() }
  const first = setTimeout(guard(round_), 45_000), minute = setInterval(guard(writeEvents), 60_000), round = setInterval(guard(round_), 15 * 60_000 + 7_000)
  return () => { clearTimeout(first); clearInterval(minute); clearInterval(round) }
}

export function rootCauseRoutes(app: FastifyInstance) {
  const tag = 'Root cause', perm = 'admin:read|finance:read|inventory:read|purchase:read|sales:read|assets:read'
  const mine = (u: Ctx['user'], k: Row) => k.perm.split('|').some((p: string) => can(u, p))
  const open = async (c: Ctx, id: number) => { const k = await one(c.sql, c.sql`select * from rca_cases where id = ${id} for update`); need(c.user, k.write_perm); return k }
  route(app, { method: 'GET', url: '/rca', perm, tag, summary: 'Problems found, their root causes, and what was done about them' }, async ({ sql, user }) => {
    const { fixes } = await learned(sql)
    const plans = await sql`select p.*, u.name as owner from rca_preventions p left join users u on u.id = p.owner_id order by p.status <> 'open', p.due_on, p.id`
    const own = new Set(plans.filter((p) => p.owner_id === user.id && p.status === 'open').map((p) => p.case_id))
    const rows = (await sql`select * from rca_cases where status not in ('resolved','dismissed') or resolved_at > now() - interval '60 days' order by array_position(array['person','open','fixing','resolved','dismissed'], status), rpn desc, id limit 500`).filter((k) => mine(user, k) || own.has(k.id)), names = new Map((await sql`select id, name from users`).map((u) => [u.id, u.name]))
    const cases = rows.map((k) => ({ ...k, causes: k.causes.map((c: Row) => ({ ...c, record: c.fix ? record(fixes, k.rule, c.fix.key) : null })), suggest: k.causes.filter((c: Row) => c.score >= CONFIRMED).flatMap((c: Row) => preventions(k.rule, c.key)), plans: plans.filter((p) => p.case_id === k.id).map((p) => ({ ...p, mine: p.owner_id === user.id })), rule_name: ruleOf(k.rule)?.name, may: k.write_perm.split('|').some((p: string) => can(user, p)), actions: k.actions.map((a: Action) => ({ ...a, by: a.by ? names.get(a.by) : null, undo: a.changes.length > 0 && a.result !== 'undone', changes: undefined })) }))
    const pareto = [...Map.groupBy(cases.filter((k: Row) => k.status !== 'dismissed' && k.causes[0]?.score >= CONFIRMED), (k: Row) => `${k.rule}|${k.causes[0].key}`)].map(([, xs]) => ({ cause: cause(xs as Row[]), rule: (xs[0] as Row).rule_name, count: xs.length, rpn: xs.reduce((s: number, k: Row) => s + k.rpn * (1 + k.recurrences), 0) })).sort((a, b) => b.rpn - a.rpn)
    const all = pareto.reduce((s, x) => s + x.rpn, 0); let run = 0
    return { users: can(user, 'admin:read') || can(user, 'inventory:write') || can(user, 'purchase:write') ? await sql`select id, name from users where active order by name` : [], auto: (await setting(sql, 'root_cause'))?.auto ?? 'full', ...(await sql`select last_at, checks from rca_state`)[0], rules: RULES.filter((r) => r.perm.split('|').some((p) => can(user, p))).map((r) => ({ key: r.key, name: r.name })), cases, pareto: pareto.map((x) => { run += x.rpn; return { ...x, share: Math.round((run / all) * 100) } }) }
  })
  const cause = (xs: Row[]): L => (new Set(xs.map((k) => k.causes[0].cause[1])).size === 1 ? xs[0]!.causes[0].cause : [xs[0]!.causes[0].cause[0].split(':')[0], xs[0]!.causes[0].cause[1].split(':')[0]])
  route(app, { method: 'POST', url: '/rca/run', perm, tag, summary: 'Look for problems now' }, async (c) => { await writeEventsOf(c.sql, c.user.company.schema); return sweep({ ...c, user: { ...c.user, id: null } as any }) })
  route(app, { method: 'PUT', url: '/rca/settings', perm: 'admin:write', tag, summary: 'How much is repaired without asking', body: z.object({ auto: z.enum(['off', 'safe', 'full']) }) }, async ({ sql, body }) => { await sql`insert into settings values ('root_cause', ${sql.json(body)}) on conflict (key) do update set value = excluded.value` })
  route(app, { method: 'POST', url: '/rca/:id/fix', perm, tag, summary: 'Carry out one remedy', body: z.object({ fix: z.string().max(80) }) }, async (c) => {
    const k = await open(c, c.id), f = (await ruleOf(k.rule).find(c)).find((x) => x.subject === k.subject)?.causes.map((x) => x.fix).find((x) => x?.key === c.body.fix)
    if (!f) fail('لم تعد المشكلة قائمة أو تغيّر سببها؛ افحص من جديد', 'The problem is gone or has another cause now; check again')
    if (k.actions.some((a: Action) => a.fix === f!.key && a.result === 'waiting')) fail('نُفّذ هذا العلاج وينتظر التحقق', 'This remedy was carried out and is waiting for its check')
    await remedy(c, k, f!); return { ok: true }
  })
  route(app, { method: 'POST', url: '/rca/:id/undo', perm, tag, summary: 'Put back what a remedy changed', body: z.object({ at: z.string().max(40) }) }, async (c) => {
    const { sql } = c, k = await open(c, c.id), a = k.actions.find((x: Action) => x.at === c.body.at) as Action | undefined
    if (!a?.changes.length || a.result === 'undone') fail('لا يوجد ما يُعاد', 'There is nothing to put back')
    for (const x of a!.changes) {
      const [now] = await sql`select ${sql(x.column)}::text as v from ${sql(x.table)} where id = ${x.id} for no key update`
      const same = now && (x.new === null ? now.v === null : /^-?[\d.]+$/.test(String(x.new)) ? now.v !== null && D(now.v).eq(x.new) : now.v === String(x.new))
      if (!same) fail('تغيّرت القيمة بعد العلاج، فلا تُعاد تلقائياً', 'The value was changed after the remedy, so it is not put back automatically')
      await sql`update ${sql(x.table)} set ${sql({ [x.column]: x.old })} where id = ${x.id}`
    }
    a!.result = 'undone'
    await sql`update rca_cases set actions = ${sql.json(k.actions)}, status = case when status = 'fixing' then 'person' else status end, told_at = now() where id = ${k.id}`
  })
  route(app, { method: 'GET', url: '/rca/processes', perm, tag, summary: 'How often each kind of work goes right: sigma level and control chart' }, ({ sql, user }) => measure(sql, (p) => can(user, p)))
  route(app, { method: 'POST', url: '/rca/:id/prevent', perm, tag, summary: 'Adopt a preventive action', body: z.object({ key: z.string().max(60).nullish(), text: z.string().trim().min(5).max(500).nullish(), owner_id: zId.nullish(), due_on: zDate }).refine((b) => b.key || b.text, 'key | text') }, async (c) => {
    const k = await open(c, c.id), b = c.body, x = b.key ? k.causes.flatMap((y: Row) => preventions(k.rule, y.key)).find((y: Row) => y.key === b.key) : { key: `own-${Date.now()}`, strength: 'proof', ar: b.text, en: b.text }
    if (!x) fail('الإجراء غير موجود', 'No such action', 404)
    const r = (await c.sql`insert into rca_preventions ${c.sql({ case_id: k.id, ...x, owner_id: b.owner_id ?? null, due_on: b.due_on, created_by: c.user.id })} on conflict (case_id, key) do update set owner_id = excluded.owner_id, due_on = excluded.due_on, status = 'open', done_on = null, check_on = null, evidence = null returning *`)[0]!
    if (b.owner_id && b.owner_id !== c.user.id) await notify(c, { users: [b.owner_id], ar: `إجراء وقائي مسند إليك حتى ${b.due_on}: ${x.ar}`.slice(0, 300), en: `Preventive action for you by ${b.due_on}: ${x.en}`.slice(0, 300), link: '/rca?t=ZRCA_PREV' })
    return r
  })
  route(app, { method: 'POST', url: '/rca/preventions/:id/done', perm, tag, summary: 'A preventive action was carried out', body: z.object({ evidence: z.string().trim().min(3).max(1000) }) }, async (c) => {
    const p = await one(c.sql, c.sql`select p.*, k.write_perm from rca_preventions p join rca_cases k on k.id = p.case_id where p.id = ${c.id} for update of p`)
    if (p.owner_id !== c.user.id) need(c.user, p.write_perm)
    if (p.status !== 'open') fail('الإجراء ليس مفتوحاً', 'The action is not open')
    await c.sql`update rca_preventions set status = 'done', evidence = ${c.body.evidence}, done_on = ${today()}, check_on = ${addDays(today(), 30)} where id = ${c.id}`
  })
  route(app, { method: 'POST', url: '/rca/preventions/:id/cancel', perm, tag, summary: 'A preventive action is not needed', body: z.object({ evidence: z.string().trim().min(3).max(1000) }) }, async (c) => {
    const p = await one(c.sql, c.sql`select p.*, k.write_perm from rca_preventions p join rca_cases k on k.id = p.case_id where p.id = ${c.id} for update of p`); need(c.user, p.write_perm)
    if (p.status !== 'open') fail('الإجراء ليس مفتوحاً', 'The action is not open')
    await c.sql`update rca_preventions set status = 'cancelled', evidence = ${c.body.evidence} where id = ${c.id}`
  })
  route(app, { method: 'POST', url: '/rca/:id/dismiss', perm, tag, summary: 'Not a problem: do not show it for a month', body: z.object({ note: z.string().trim().min(3).max(500) }) }, async (c) => { const k = await open(c, c.id); await c.sql`update rca_cases set status = 'dismissed', note = ${c.body.note}, resolved_at = now(), closed_by = ${c.user.id} where id = ${k.id}` })
}
