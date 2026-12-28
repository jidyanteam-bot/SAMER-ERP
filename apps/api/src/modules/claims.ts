import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, can, fail, fourEyes, list, need, nextNumber, one, route, sum, today, zAmount, zDate, zId, zList, zMoney, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertBank, assertFreeAccounts, post, type Line } from '../ledger.ts'
import { notify } from './comms.ts'

const zClaim = z.object({
  employee_id: zId.nullish(), date: zDate.default(today), purpose: z.string().trim().min(1).max(500),
  lines: z.array(z.object({ date: zDate, description: z.string().trim().min(1).max(500), account_id: zId, amount: zAmount, tax: zMoney.default('0'), cost_center_id: zId.nullish(), project_id: zId.nullish() })).min(1).max(100),
})

/** What employees paid for the company from their own pocket. Everyone claims for themselves; HR may claim for anyone. */
export function claimRoutes(app: FastifyInstance) {
  const tag = 'HR'
  const me = async ({ sql, user }: Ctx) => (await sql`select id from employees where lower(email) = lower(${user.email}) and status = 'active' order by id limit 1`)[0]?.id as number | undefined
  const base = (sql: Tx) => sql`select c.*, e.name as employee, u.name as decided_by_name from claims c join employees e on e.id = c.employee_id left join users u on u.id = c.decided_by`
  /** Whose claims the user may see: null for everyone's. (A query fragment must not be returned from here: awaiting it would run it.) */
  const only = async (c: Ctx) => can(c.user, 'hr:read') || can(c.user, 'finance:read') ? null : (await me(c)) ?? 0
  const visible = (c: Ctx, id: number | null) => id === null ? c.sql`true` : c.sql`employee_id = ${id}`
  const load = async (c: Ctx, id: number) => { const x = await one(c.sql, c.sql`select * from claims where id = ${id} and ${visible(c, await only(c))} for no key update`); return x }
  /** Whose claim it is: chosen by HR, otherwise the signed-in employee. */
  const owner = async (c: Ctx, asked?: number | null) => {
    const own = await me(c)
    if (!asked || asked === own) return own ?? fail('حسابك غير مرتبط بموظف: سجّل بريدك في ملف الموظف، أو اختر الموظف', 'Your account is not linked to an employee: put your e-mail in the employee record, or choose the employee')
    need(c.user, 'hr:write')
    await one(c.sql, c.sql`select 1 from employees where id = ${asked} and status = 'active'`)
    return asked
  }
  const write = async (c: Ctx, id: number, b: z.output<typeof zClaim>) => {
    for (const l of b.lines) if (D(l.tax).gte(l.amount)) fail('الضريبة جزء من المبلغ ولا تتجاوزه', 'Tax is part of the amount and cannot exceed it')
    await assertFreeAccounts(c.sql, b.lines.map((l) => l.account_id), false)
    if ((await c.sql`select 1 from accounts where id = any(${b.lines.map((l) => l.account_id)}) and type not in ('expense','asset')`).length) fail('اختر حسابات مصروفات', 'Choose expense accounts')
    await c.sql`insert into claim_lines ${c.sql(b.lines.map((l) => ({ ...l, cost_center_id: l.cost_center_id ?? null, project_id: l.project_id ?? null, claim_id: id })))}`
  }
  const total = (b: z.output<typeof zClaim>) => sum(b.lines.map((l) => l.amount)).toFixed(2)
  const undecided = (x: Row) => { if (x.status !== 'pending') fail('سبق البت في الطلب', 'Already decided') }

  route(app, { method: 'GET', url: '/claims', perm: null, tag, summary: 'Expense claims', query: zList }, async (c) => list(c.sql, c.sql`select * from (${base(c.sql)}) x where ${visible(c, await only(c))}`, c.query, { search: ['number', 'employee', 'purpose'], filters: ['status', 'employee_id'] }))
  route(app, { method: 'GET', url: '/claims/:id', perm: null, tag, summary: 'Expense claim' }, async (c) => ({ ...(await one(c.sql, c.sql`select x.*, x.employee_id = ${(await me(c)) ?? 0} or x.created_by = ${c.user.id} as own from (${base(c.sql)}) x where id = ${c.id} and ${visible(c, await only(c))}`)),
    lines: await c.sql`select l.*, a.code || ' ' || a.name as account, a.name_en as account_en, k.name as cost_center, p.name as project from claim_lines l join accounts a on a.id = l.account_id left join cost_centers k on k.id = l.cost_center_id left join projects p on p.id = l.project_id where claim_id = ${c.id} order by l.id`,
    entries: await c.sql`select id, number from journal_entries where source_type = 'claim' and source_id = ${c.id} order by id` }))
  route(app, { method: 'POST', url: '/claims', perm: null, tag, summary: 'Claim expenses', body: zClaim }, async (c) => {
    const b = c.body, employee_id = await owner(c, b.employee_id)
    const [x] = await c.sql`insert into claims ${c.sql({ number: await nextNumber(c.sql, 'EXP', b.date), employee_id, date: b.date, purpose: b.purpose, total: total(b), created_by: c.user.id })} returning *`
    await write(c, x!.id, b)
    await notify(c, { perm: 'hr:approve', ar: `مطالبة مصروفات ${x!.number} تنتظر الاعتماد`, en: `Expense claim ${x!.number} is waiting for approval`, link: `/claims/${x!.id}` })
    return x
  })
  route(app, { method: 'PUT', url: '/claims/:id', perm: null, tag, summary: 'Change a claim that is not decided yet', body: zClaim }, async (c) => {
    const b = c.body, x = await load(c, c.id)
    undecided(x)
    const employee_id = await owner(c, b.employee_id ?? x.employee_id)
    if (x.employee_id !== employee_id || x.employee_id !== (await me(c))) need(c.user, 'hr:write')
    await c.sql`delete from claim_lines where claim_id = ${c.id}`
    await write(c, c.id, b)
    return one(c.sql, c.sql`update claims set ${c.sql({ employee_id, date: b.date, purpose: b.purpose, total: total(b) })} where id = ${c.id} returning *`)
  })
  route(app, { method: 'POST', url: '/claims/:id/decide', perm: 'hr:approve', tag, summary: 'Approve and post a claim, or reject it', body: z.object({ approve: z.boolean(), date: zDate.default(today), reason: z.string().trim().max(500).nullish() }) }, async (c) => {
    const { sql, id, body: b } = c, x = await one(sql, sql`select * from claims where id = ${id} for no key update`)
    undecided(x)
    await fourEyes(c, x.created_by)
    if (x.employee_id === (await me(c)) && b.approve) fail('لا يعتمد الموظف مطالبته', 'Nobody approves their own claim', 403)
    if (b.approve) {
      const lines: Line[] = [{ account: 'staff_payable', amount: D(x.total).neg() }]
      for (const l of await sql`select * from claim_lines where claim_id = ${id} order by id`) lines.push({ account: l.account_id, amount: D(l.amount).minus(l.tax), cc: l.cost_center_id, project: l.project_id, memo: l.description }, { account: 'tax_input', amount: l.tax })
      await post(c, { date: b.date, memo: `مصروفات ${x.number} — ${x.purpose}`, source: ['claim', id], lines })
    } else if (!b.reason) fail('اكتب سبب الرفض', 'Give the reason for rejecting')
    if (x.created_by) await notify(c, { users: [x.created_by], ar: `${b.approve ? 'اعتُمدت' : 'رُفضت'} مطالبة المصروفات ${x.number}`, en: `Expense claim ${x.number} was ${b.approve ? 'approved' : 'rejected'}`, link: `/claims/${id}` })
    return one(sql, sql`update claims set status = ${b.approve ? 'approved' : 'rejected'}, reason = ${b.reason || null}, decided_by = ${c.user.id} where id = ${id} returning *`)
  })
  route(app, { method: 'POST', url: '/claims/:id/pay', perm: 'finance:write', tag, summary: 'Pay the employee back', body: z.object({ date: zDate.default(today), bank_account_id: zId }) }, async (c) => {
    const { sql, id, body: b } = c, x = await one(sql, sql`select * from claims where id = ${id} for no key update`)
    if (x.status !== 'approved') fail('تُصرف المطالبة المعتمدة مرة واحدة', 'Only an approved claim can be paid, and only once')
    await assertBank(sql, b.bank_account_id)
    await post(c, { date: b.date, memo: `صرف مصروفات ${x.number}`, source: ['claim', id], lines: [{ account: 'staff_payable', amount: x.total }, { account: b.bank_account_id, amount: D(x.total).neg() }] })
    return one(sql, sql`update claims set status = 'paid' where id = ${id} returning *`)
  })
}
