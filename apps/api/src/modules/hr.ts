import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, fail, fourEyes, list, monthEnd, monthStart, nextNumber, one, r2, route, setting, sum, today, zDate, zId, zList } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertBank, post, type Line } from '../ledger.ts'
import { notify } from './comms.ts'

export function hrRoutes(app: FastifyInstance) {
  const tag = 'HR'
  route(app, { method: 'GET', url: '/leaves', perm: 'hr:read', tag, summary: 'Leave requests', query: zList }, ({ sql, query }) =>
    list(sql, sql`select l.*, e.name as employee, u.name as decided_by_name from leaves l join employees e on e.id = l.employee_id left join users u on u.id = l.decided_by`, query, { search: ['employee', 'reason'], filters: ['status', 'employee_id', 'type'] }))
  const zLeave = z.object({ employee_id: zId, type: z.enum(['annual', 'sick', 'unpaid']), from_date: zDate, to_date: zDate, reason: z.string().max(500).nullish() })
  const checkLeave = async (sql: Tx, b: z.output<typeof zLeave>, id = 0) => {
    if (b.to_date < b.from_date) fail('تاريخ النهاية قبل البداية', 'End date is before start date')
    await one(sql, sql`select id from employees where id = ${b.employee_id} for no key update`)
    const [clash] = await sql`select 1 from leaves where employee_id = ${b.employee_id} and status <> 'rejected' and id <> ${id} and daterange(from_date, to_date, '[]') && daterange(${b.from_date}::date, ${b.to_date}::date, '[]')`
    if (clash) fail('تتداخل مع إجازة أخرى', 'Overlaps another leave')
  }
  route(app, { method: 'PUT', url: '/leaves/:id', perm: 'hr:write', tag, summary: 'Change a request that is not decided yet', body: zLeave }, async ({ sql, id, body: b }) => {
    await checkLeave(sql, b, id)
    const l = await one(sql, sql`select * from leaves where id = ${id} for no key update`)
    if (l.status !== 'pending') fail('سبق البت في الطلب', 'Already decided')
    return (await sql`update leaves set ${sql({ ...b, reason: b.reason ?? null })} where id = ${id} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/leaves', perm: 'hr:write', tag, summary: 'Request leave', body: zLeave }, async (c) => {
    const { sql, body: b } = c
    await checkLeave(sql, b)
    await notify(c, { perm: 'hr:approve', ar: 'طلب إجازة جديد ينتظر البت', en: 'A leave request is waiting for a decision', link: '/leaves' })
    return (await sql`insert into leaves ${sql({ ...b, reason: b.reason ?? null })} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/leaves/:id/decide', perm: 'hr:approve', tag, summary: 'Approve or reject leave', body: z.object({ approve: z.boolean() }) }, async ({ sql, id, body, user }) => {
    const l = await one(sql, sql`select l.*, e.annual_leave_days from leaves l join employees e on e.id = l.employee_id where l.id = ${id} for no key update`)
    if (l.status !== 'pending') fail('سبق البت في الطلب', 'Already decided')
    if (body.approve && l.type === 'annual') {
      const [u] = await sql`select coalesce(sum(days), 0)::int as used from leaves where employee_id = ${l.employee_id} and type = 'annual' and status = 'approved' and extract(year from from_date) = extract(year from ${l.from_date}::date)`
      if (u!.used + l.days > l.annual_leave_days) fail(`الرصيد المتبقي ${l.annual_leave_days - u!.used} يوم فقط`, `Only ${l.annual_leave_days - u!.used} days left`)
    }
    if (body.approve && l.type === 'unpaid') {
      const [r] = await sql`select 1 from payroll_runs where status <> 'draft' and make_date(year, month, 1) <= ${l.to_date}::date and make_date(year, month, 1) + interval '1 month' > ${l.from_date}::date`
      if (r) fail('رواتب هذه الفترة مرحّلة', 'Payroll for this period is already posted')
    }
    return (await sql`update leaves set status = ${body.approve ? 'approved' : 'rejected'}, decided_by = ${user.id} where id = ${id} returning *`)[0]
  })

  // ── Payroll: attendance + leave → payslips → GL per cost center → bank ──
  route(app, { method: 'GET', url: '/payroll', perm: 'hr:read', tag, summary: 'Payroll runs', query: zList }, ({ sql, query }) => list(sql, sql`select * from payroll_runs`, query, { search: ['number'], filters: ['status'], order: 'x.year desc, x.month desc' }))
  route(app, { method: 'GET', url: '/payroll/:id', perm: 'hr:read', tag, summary: 'Payroll run with payslips' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select * from payroll_runs where id = ${id}`)),
    lines: await sql`select l.*, e.code, e.name as employee, e.iban, c.name as cost_center from payroll_lines l join employees e on e.id = l.employee_id left join cost_centers c on c.id = l.cost_center_id where run_id = ${id} order by e.code`,
  }))
  route(app, { method: 'POST', url: '/payroll', perm: 'hr:write', tag, summary: 'Calculate (or recalculate) a month', body: z.object({ year: z.coerce.number().int().min(2000).max(2100), month: z.coerce.number().int().min(1).max(12) }) }, async ({ sql, body: { year, month }, user }) => {
    const [old] = await sql`select * from payroll_runs where year = ${year} and month = ${month} for no key update`
    if (old && old.status !== 'draft') fail('رواتب هذا الشهر مرحّلة', 'Payroll for this month is already posted')
    const run = old ?? (await sql`insert into payroll_runs ${sql({ number: await nextNumber(sql, 'PR', monthEnd(year, month)), year, month, created_by: user.id })} returning *`)[0]!
    await sql`delete from payroll_lines where run_id = ${run.id}`
    const lines = await calculate(sql, year, month)
    if (!lines.length) fail('لا يوجد موظفون نشطون في هذه الفترة', 'No active employees in this period')
    await sql`insert into payroll_lines ${sql(lines.map((l) => ({ ...l, run_id: run.id })))}`
    const t = (k: string) => sum(lines.map((l) => l[k]))
    return (await sql`update payroll_runs set ${sql({ gross: t('salary').plus(t('overtime')).toFixed(2), deductions: t('unpaid_leave').plus(t('insurance')).toFixed(2), net: t('net').toFixed(2), employer_cost: t('employer_insurance').toFixed(2) })} where id = ${run.id} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/payroll/:id/post', perm: 'hr:approve', tag, summary: 'Approve and post to the GL' }, async (c) => {
    const { sql, id } = c
    const run = await one(sql, sql`select * from payroll_runs where id = ${id} for no key update`)
    if (run.status !== 'draft') fail('المسيّر مرحّل مسبقاً', 'Already posted')
    await fourEyes(c, run.created_by)
    const gl: Line[] = []
    for (const l of await sql`select * from payroll_lines where run_id = ${id}`) gl.push(
      { account: 'salaries', amount: D(l.salary).plus(l.overtime).minus(l.unpaid_leave), cc: l.cost_center_id },
      { account: 'social_expense', amount: l.employer_insurance, cc: l.cost_center_id },
      { account: 'social_payable', amount: D(l.insurance).plus(l.employer_insurance).neg() },
      { account: 'salaries_payable', amount: D(l.net).neg() })
    await post(c, { date: monthEnd(run.year, run.month), memo: `رواتب ${run.month}/${run.year}`, source: ['payroll', id], lines: gl })
    return (await sql`update payroll_runs set status = 'posted' where id = ${id} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/payroll/:id/pay', perm: 'finance:write', tag, summary: 'Pay net salaries from bank', body: z.object({ date: zDate.default(today), bank_account_id: zId }) }, async (c) => {
    const { sql, id, body } = c
    const run = await one(sql, sql`select * from payroll_runs where id = ${id} for no key update`)
    if (run.status !== 'posted') fail('يجب ترحيل المسيّر أولاً، ولا يُصرف مرتين', 'Run must be posted and not yet paid')
    await assertBank(sql, body.bank_account_id)
    await post(c, { date: body.date, memo: `صرف رواتب ${run.month}/${run.year}`, source: ['payroll', id], lines: [{ account: 'salaries_payable', amount: run.net }, { account: body.bank_account_id, amount: D(run.net).neg() }] })
    return (await sql`update payroll_runs set status = 'paid' where id = ${id} returning *`)[0]
  })
}

async function calculate(sql: Tx, year: number, month: number): Promise<Row[]> {
  const from = monthStart(year, month), to = monthEnd(year, month)
  const [ee, er, factor] = [await setting(sql, 'insurance_employee_pct'), await setting(sql, 'insurance_employer_pct'), await setting(sql, 'overtime_factor')]
  const staff = await sql`select e.*, d.cost_center_id,
      coalesce((select sum(overtime) from attendance where employee_id = e.id and date between ${from} and ${to}), 0) as ot,
      coalesce((select sum(least(to_date, ${to}::date) - greatest(from_date, ${from}::date) + 1) from leaves where employee_id = e.id and type = 'unpaid' and status = 'approved' and from_date <= ${to} and to_date >= ${from}), 0)::int as unpaid
    from employees e join departments d on d.id = e.department_id where e.hire_date <= ${to} and (e.status = 'active' or e.left_on >= ${from}) order by e.id`
  return staff.map((e) => {
    // salaries are monthly on a 30-day basis; someone hired mid-month is paid from the hire date
    // and someone who left is paid up to the last working day
    const first = e.hire_date > from ? Math.min(Number(e.hire_date.slice(8)), 30) : 1, last = e.status === 'left' && e.left_on < to ? Math.min(Number(e.left_on.slice(8)), 30) : 30
    const worked = Math.max(1, last - first + 1)
    const full = D(e.basic).plus(e.housing).plus(e.transport)
    const salary = r2(full.times(worked).div(30))
    const overtime = r2(D(e.basic).div(240).times(e.ot).times(factor))
    const unpaidDays = e.unpaid >= dayCount(from, to) ? worked : Math.min(e.unpaid, worked)
    const unpaid_leave = unpaidDays === worked ? salary : r2(full.times(unpaidDays).div(30))
    const base = e.insured ? r2(D(e.basic).plus(e.housing)) : D(0)
    const cap = salary.plus(overtime).minus(unpaid_leave)
    const due = r2(base.times(ee).div(100)), insurance = due.gt(cap) ? cap : due
    return { employee_id: e.id, cost_center_id: e.cost_center_id, salary: salary.toFixed(2), overtime: overtime.toFixed(2), unpaid_leave: unpaid_leave.toFixed(2), insurance: insurance.toFixed(2), employer_insurance: r2(base.times(er).div(100)).toFixed(2), net: cap.minus(insurance).toFixed(2) }
  })
}
const dayCount = (from: string, to: string) => Math.round((Date.parse(addDays(to, 1)) - Date.parse(from)) / 864e5)
