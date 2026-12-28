import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, fail, list, one, r2, route, today, zAmount, zDate, zId, zList, zPrice, zSigned, type Ctx } from '../core.ts'
import type { Row } from '../db.ts'

const text = z.string().trim().max(2000).nullish(), name = z.string().trim().min(1).max(120), active = z.boolean().default(true)
const every = z.enum(['week', 'month', 'quarter', 'year'])
/** The effect of an entry on the wallet it belongs to. */
const SIGN = `case when kind in ('income','borrow','collect','goal_out') then 1 else -1 end`

/** The next date of a bill, on the day it was first due; the 31st falls on the last day of shorter months. */
export function nextDate(date: string, step: z.output<typeof every> | number, anchor: number) {
  if (step === 'week') return addDays(date, 7)
  const months = typeof step === 'number' ? step : { month: 1, quarter: 3, year: 12 }[step], [y, m] = date.split('-').map(Number) as [number, number]
  const first = new Date(Date.UTC(y, m - 1 + months, 1)), last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return `${first.toISOString().slice(0, 8)}${String(Math.min(anchor, last)).padStart(2, '0')}`
}

/** Everything here belongs to one person: each query is limited to the signed-in user, and the company's administrators have no screen for it. */
export function personalRoutes(app: FastifyInstance) {
  const tag = 'Personal', perm = null
  const mine = (c: Ctx, table: string, id: number) => one(c.sql, c.sql`select * from public.${c.sql(table)} where id = ${id} and user_id = ${c.user.home_id} for no key update`)
  const add = async (c: Ctx, table: string, row: Row) => (await c.sql`insert into public.${c.sql(table)} ${c.sql({ ...row, user_id: c.user.home_id })} returning *`)[0]!

  const wallets = ({ sql, user }: Ctx) => sql`select w.*, w.opening + coalesce((select sum(amount * ${sql.unsafe(SIGN)}) from public.me_entries where wallet_id = w.id), 0) + coalesce((select sum(amount) from public.me_entries where to_wallet_id = w.id), 0) as balance from public.me_wallets w where user_id = ${user.home_id}`
  const goals = ({ sql, user }: Ctx) => sql`select g.*, s.saved, least(100, round(s.saved * 100 / g.target, 1)) as pct from public.me_goals g cross join lateral (select coalesce(sum(case kind when 'goal_in' then amount else -amount end), 0) as saved from public.me_entries where goal_id = g.id) s where g.user_id = ${user.home_id}`
  const debts = ({ sql, user }: Ctx) => sql`select d.*, d.amount - s.settled as remaining, case when d.amount = s.settled then 'paid' when d.due_date < ${today()} then 'overdue' else 'open' end as status from public.me_debts d cross join lateral (select coalesce(sum(amount), 0) as settled from public.me_entries where debt_id = d.id and kind in ('collect','repay')) s where d.user_id = ${user.home_id}`
  const month = (c: Ctx, from: string) => c.sql`select category, kind, sum(amount) as amount from public.me_entries where user_id = ${c.user.home_id} and kind in ('income','expense') and date >= ${from}::date and date < ${from}::date + interval '1 month' group by 1, 2 order by 3 desc`

  // plain records: list, add, change
  const simple = (url: string, table: string, schema: z.ZodObject, base: (c: Ctx) => any, search: string[], filters: string[], order: string, before?: (c: Ctx, b: Row) => Promise<unknown>) => {
    route(app, { method: 'GET', url: `/me/${url}`, perm, tag, summary: `My ${url}`, query: zList }, (c) => list(c.sql, base(c), c.query, { search, filters, order }))
    route(app, { method: 'POST', url: `/me/${url}`, perm, tag, summary: `Add to my ${url}`, body: schema }, async (c) => { const b = c.body as Row; await before?.(c, b); return add(c, table, b) })
    route(app, { method: 'PUT', url: `/me/${url}/:id`, perm, tag, summary: `Change one of my ${url}`, body: schema }, async (c) => { const b = c.body as Row; await mine(c, table, c.id); await before?.(c, b); return one(c.sql, c.sql`update public.${c.sql(table)} set ${c.sql(b)} where id = ${c.id} returning *`) })
  }
  simple('wallets', 'me_wallets', z.object({ name, kind: z.enum(['cash', 'bank', 'card', 'savings']), opening: zSigned.default('0'), active }), wallets, ['name'], ['kind'], 'x.id')
  simple('goals', 'me_goals', z.object({ name, target: zAmount, due_date: zDate.nullish(), active }), goals, ['name'], [], 'x.active desc, x.due_date nulls last')
  simple('budgets', 'me_budgets', z.object({ category: name, amount: zAmount }), ({ sql, user }) => sql`select b.*, coalesce(s.spent, 0) as spent, b.amount - coalesce(s.spent, 0) as remaining, round(coalesce(s.spent, 0) * 100 / b.amount, 1) as pct from public.me_budgets b
    left join (select category, sum(amount) as spent from public.me_entries where user_id = ${user.home_id} and kind = 'expense' and date >= date_trunc('month', ${today()}::date) and date < date_trunc('month', ${today()}::date) + interval '1 month' group by 1) s using (category) where b.user_id = ${user.home_id}`, ['category'], [], 'x.category')
  simple('tasks', 'me_tasks', z.object({ title: name, body: text, due_date: zDate.nullish(), done: z.boolean().default(false) }), ({ sql, user }) => sql`select * from public.me_tasks where user_id = ${user.home_id}`, ['title', 'body'], ['done'], 'x.done, x.due_date nulls last, x.id desc')
  simple('bills', 'me_bills', z.object({ name, category: name, amount: zAmount, wallet_id: zId, every: every.default('month'), next_date: zDate, active }), ({ sql, user }) => sql`select b.*, w.name as wallet, b.next_date - ${today()}::date as days from public.me_bills b join public.me_wallets w on w.id = b.wallet_id where b.user_id = ${user.home_id}`, ['name', 'category'], [], 'x.active desc, x.next_date',
    async (c, b) => { await mine(c, 'me_wallets', b.wallet_id); b.anchor = Number(b.next_date.slice(8)) })

  // ── Income, expenses and transfers ──
  const zEntry = z.object({ date: zDate.default(today), kind: z.enum(['income', 'expense', 'transfer']), wallet_id: zId, to_wallet_id: zId.nullish(), category: z.string().trim().max(120).nullish(), amount: zAmount, note: text })
  const entry = async (c: Ctx, b: z.output<typeof zEntry>) => {
    await mine(c, 'me_wallets', b.wallet_id)
    if (b.kind === 'transfer') {
      if (!b.to_wallet_id || b.to_wallet_id === b.wallet_id) fail('اختر محفظة أخرى للتحويل إليها', 'Choose another wallet to transfer to')
      await mine(c, 'me_wallets', b.to_wallet_id!)
    } else if (!b.category) fail('اكتب التصنيف', 'Enter a category')
    return { ...b, note: b.note || null, to_wallet_id: b.kind === 'transfer' ? b.to_wallet_id! : null, category: b.kind === 'transfer' ? null : b.category! }
  }
  route(app, { method: 'GET', url: '/me/entries', perm, tag, summary: 'My income and expenses', query: zList }, ({ sql, user, query }) =>
    list(sql, sql`select e.*, w.name as wallet, t.name as to_wallet, coalesce(e.category, g.name, d.person) as about, e.kind in ('income','expense','transfer') as editable from public.me_entries e join public.me_wallets w on w.id = e.wallet_id left join public.me_wallets t on t.id = e.to_wallet_id left join public.me_goals g on g.id = e.goal_id left join public.me_debts d on d.id = e.debt_id where e.user_id = ${user.home_id}`,
      query, { search: ['about', 'note', 'wallet'], filters: ['kind', 'wallet_id', 'editable'], order: 'x.date desc, x.id desc' }))
  route(app, { method: 'POST', url: '/me/entries', perm, tag, summary: 'Record income, an expense or a transfer', body: zEntry }, async (c) => add(c, 'me_entries', await entry(c, c.body)))
  route(app, { method: 'PUT', url: '/me/entries/:id', perm, tag, summary: 'Change an entry', body: zEntry }, async (c) => {
    if (!['income', 'expense', 'transfer'].includes((await mine(c, 'me_entries', c.id)).kind)) fail('هذه حركة ادخار أو دين؛ احذفها وسجّلها من جديد', 'This belongs to a goal or a debt; delete it and record it again')
    return one(c.sql, c.sql`update public.me_entries set ${c.sql(await entry(c, c.body))} where id = ${c.id} returning *`)
  })
  route(app, { method: 'POST', url: '/me/entries/:id/delete', perm, tag, summary: 'Delete an entry' }, async (c) => {
    const e = await mine(c, 'me_entries', c.id)
    if (['lend', 'borrow'].includes(e.kind)) { // the debt itself goes with its first entry
      if ((await c.sql`select 1 from public.me_entries where debt_id = ${e.debt_id} and id <> ${e.id}`).length) fail('احذف دفعات هذا الدين أولاً', 'Delete the payments of this debt first')
      await c.sql`delete from public.me_debts where id = ${e.debt_id}`
    } else await c.sql`delete from public.me_entries where id = ${e.id}`
    if (e.goal_id) await covered(c, e.goal_id)
  })
  const covered = async (c: Ctx, id: number) => { if (D((await one(c.sql, c.sql`select * from (${goals(c)}) g where id = ${id}`)).saved).lt(0)) fail('المبلغ أكبر من المدخر في هذا الهدف', 'More than was saved for this goal') }

  route(app, { method: 'POST', url: '/me/goals/:id/save', perm, tag, summary: 'Put money aside for a goal, or take it back', body: z.object({ date: zDate.default(today), wallet_id: zId, amount: zAmount, back: z.boolean().default(false) }) }, async (c) => {
    const { back, ...b } = c.body
    await mine(c, 'me_goals', c.id); await mine(c, 'me_wallets', b.wallet_id)
    const e = await add(c, 'me_entries', { ...b, kind: back ? 'goal_out' : 'goal_in', goal_id: c.id })
    await covered(c, c.id)
    return e
  })
  route(app, { method: 'POST', url: '/me/bills/:id/pay', perm, tag, summary: 'Pay a bill and move it to its next date', body: z.object({ date: zDate.default(today), amount: zAmount.nullish() }) }, async (c) => {
    const b = await mine(c, 'me_bills', c.id)
    if (!b.active) fail('هذه الفاتورة موقوفة', 'This bill is not active')
    await c.sql`update public.me_bills set next_date = ${nextDate(b.next_date, b.every, b.anchor)} where id = ${b.id}`
    return add(c, 'me_entries', { date: c.body.date, kind: 'expense', wallet_id: b.wallet_id, category: b.category, amount: c.body.amount ?? b.amount, note: b.name, bill_id: b.id })
  })

  // ── Debts ──
  const zDebt = z.object({ person: name, due_date: zDate.nullish(), note: text })
  route(app, { method: 'GET', url: '/me/debts', perm, tag, summary: 'What I lent and borrowed', query: zList }, (c) => list(c.sql, debts(c), c.query, { search: ['person', 'note'], filters: ['status', 'direction'], order: 'x.id desc' }))
  route(app, { method: 'POST', url: '/me/debts', perm, tag, summary: 'Lend or borrow money', body: zDebt.extend({ direction: z.enum(['lent', 'borrowed']), amount: zAmount, date: zDate.default(today), wallet_id: zId }) }, async (c) => {
    const { wallet_id, ...b } = c.body
    await mine(c, 'me_wallets', wallet_id)
    const d = await add(c, 'me_debts', { ...b, note: b.note || null, due_date: b.due_date ?? null })
    await add(c, 'me_entries', { date: b.date, kind: b.direction === 'lent' ? 'lend' : 'borrow', wallet_id, amount: b.amount, debt_id: d.id })
    return d
  })
  route(app, { method: 'PUT', url: '/me/debts/:id', perm, tag, summary: 'Change the person, due date or note', body: zDebt }, async (c) => { await mine(c, 'me_debts', c.id); return one(c.sql, c.sql`update public.me_debts set ${c.sql({ person: c.body.person, due_date: c.body.due_date ?? null, note: c.body.note || null })} where id = ${c.id} returning *`) })
  route(app, { method: 'POST', url: '/me/debts/:id/settle', perm, tag, summary: 'Record a repayment', body: z.object({ date: zDate.default(today), wallet_id: zId, amount: zAmount }) }, async (c) => {
    const d = await mine(c, 'me_debts', c.id); await mine(c, 'me_wallets', c.body.wallet_id)
    const { remaining } = await one(c.sql, c.sql`select * from (${debts(c)}) d where id = ${c.id}`)
    if (D(c.body.amount).gt(remaining)) fail(`المتبقي ${remaining} فقط`, `Only ${remaining} is left`)
    return add(c, 'me_entries', { ...c.body, kind: d.direction === 'lent' ? 'collect' : 'repay', debt_id: d.id })
  })

  route(app, { method: 'GET', url: '/me/categories', perm, tag, summary: 'Categories I have used' }, async ({ sql, user }) => (await sql`select category from public.me_entries where user_id = ${user.home_id} and category is not null union select category from public.me_budgets where user_id = ${user.home_id} order by 1`).map((r) => r.category))
  route(app, { method: 'GET', url: '/me/summary', perm, tag, summary: 'My money at a glance' }, async (c) => {
    const { sql, user } = c, from = `${today().slice(0, 8)}01`
    const w = await sql`select * from (${wallets(c)}) w where active or balance <> 0 order by id`, g = await sql`select * from (${goals(c)}) g where active order by due_date nulls last`, d = await sql`select * from (${debts(c)}) d where remaining > 0`
    const cats = await month(c, from), total = (rows: readonly Row[], k = 'amount') => rows.reduce((s, r) => s.plus(r[k]), D(0))
    const lent = total(d.filter((x) => x.direction === 'lent'), 'remaining'), borrowed = total(d.filter((x) => x.direction === 'borrowed'), 'remaining'), cash = total(w, 'balance'), saved = total(g, 'saved')
    return {
      wallets: w, goals: g, cash: cash.toFixed(2), saved: saved.toFixed(2), lent: lent.toFixed(2), borrowed: borrowed.toFixed(2), worth: cash.plus(saved).plus(lent).minus(borrowed).toFixed(2),
      income: total(cats.filter((x) => x.kind === 'income')).toFixed(2), expense: total(cats.filter((x) => x.kind === 'expense')).toFixed(2), categories: cats.filter((x) => x.kind === 'expense'),
      months: await sql`select to_char(m, 'YYYY-MM') as month, coalesce(sum(amount) filter (where kind = 'income'), 0)::float as income, coalesce(sum(amount) filter (where kind = 'expense'), 0)::float as expense
        from generate_series(${from}::date - interval '5 months', ${from}::date, interval '1 month') m left join public.me_entries e on date_trunc('month', e.date) = m and e.user_id = ${user.home_id} group by m order by m`,
      bills: await sql`select b.*, b.next_date - ${today()}::date as days from public.me_bills b where user_id = ${user.home_id} and active and next_date <= ${addDays(today(), 14)} order by next_date`,
      over: await sql`select b.category, b.amount, s.spent from public.me_budgets b join (select category, sum(amount) as spent from public.me_entries where user_id = ${user.home_id} and kind = 'expense' and date >= ${from}::date and date < ${from}::date + interval '1 month' group by 1) s using (category) where b.user_id = ${user.home_id} and s.spent > b.amount * 0.9 order by 1`,
      tasks: await sql`select * from public.me_tasks where user_id = ${user.home_id} and not done order by due_date nulls last, id desc limit 6`,
    }
  })
  // 2.5 % of what has been held for a lunar year, once it reaches the value of 85 g of gold
  route(app, { method: 'GET', url: '/me/zakat', perm, tag, summary: 'Zakat on money', query: z.object({ gold_price: zAmount, extra: zPrice.default('0'), deduct: zPrice.default('0') }) }, async (c) => {
    const q = c.query, w = await c.sql`select balance from (${wallets(c)}) w`, g = await c.sql`select saved from (${goals(c)}) g`, d = await c.sql`select direction, remaining from (${debts(c)}) d where direction = 'lent'`
    const own = [...w.map((x) => x.balance), ...g.map((x) => x.saved)].reduce((s, v) => s.plus(v), D(0)), lent = d.reduce((s, x) => s.plus(x.remaining), D(0))
    const base = own.plus(lent).plus(q.extra).minus(q.deduct), nisab = D(q.gold_price).times(85), due = base.gte(nisab)
    return { own: own.toFixed(2), lent: lent.toFixed(2), base: base.toFixed(2), nisab: nisab.toFixed(2), due, zakat: (due ? r2(base.times('0.025')) : D(0)).toFixed(2) }
  })
}
