import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, fail, list, monthEnd, need, nextNumber, one, r2, route, sum, today, zDate, zId, zList, zMoney, type Num } from '../core.ts'
import type { Tx } from '../db.ts'
import { assertBank, post, type Line } from '../ledger.ts'

type Reason = 'termination' | 'resignation' | 'end_of_contract' | 'cause'
/** Complete years plus the fraction of the current one, by calendar: 1 Jan 2020 to 31 Dec 2024 is exactly 5. */
export function serviceYears(from: string, last: string): number {
  const end = addDays(last, 1), y0 = Number(from.slice(0, 4))
  const on = (y: number) => { const d = `${y}${from.slice(4)}`; return from.endsWith('02-29') && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? `${y}-03-01` : d }
  let n = Number(end.slice(0, 4)) - y0
  if (on(y0 + n) > end) n--
  const a = Date.parse(on(y0 + n)), b = Date.parse(on(y0 + n + 1))
  return n + (Date.parse(end) - a) / (b - a)
}
/** Saudi Labour Law, articles 84 and 85: half a month's wage per year for five years, a month per year after that; less when the employee resigns, nothing under article 80. */
export function eosAward(wage: Num, years: number, reason: Reason) {
  if (reason === 'cause' || years <= 0) return D(0)
  const y = D(years.toFixed(6)), full = D(wage).times((y.gt(5) ? D(5) : y).div(2).plus(y.gt(5) ? y.minus(5) : 0))
  const part = reason !== 'resignation' || y.gte(10) ? [1, 1] : y.lt(2) ? [0, 1] : y.lt(5) || y.eq(5) ? [1, 3] : [2, 3]
  return r2(full.times(part[0]!).div(part[1]!))
}

const staff = (sql: Tx) => sql`select e.id, e.code, e.name, e.hire_date, e.left_on, e.status, d.cost_center_id, d.name as department, e.basic + e.housing + e.transport as wage, coalesce((select sum(amount) from eos_entries where employee_id = e.id), 0) as provided from employees e join departments d on d.id = e.department_id`

export function eosRoutes(app: FastifyInstance) {
  const tag = 'End of service'
  route(app, { method: 'GET', url: '/eos', perm: 'hr:read', tag, summary: 'What every employee has earned so far', query: z.object({ date: zDate.default(today) }) }, async ({ sql, query: q }) =>
    (await sql`select * from (${staff(sql)}) x where status = 'active' and hire_date <= ${q.date} order by code`).map((e) => {
      const years = serviceYears(e.hire_date, q.date)
      return { ...e, years: years.toFixed(2), entitlement: eosAward(e.wage, years, 'termination').toFixed(2), if_resigned: eosAward(e.wage, years, 'resignation').toFixed(2) }
    }))
  route(app, { method: 'POST', url: '/eos/provision', perm: 'hr:approve', tag, summary: 'Bring the provision up to date at month end', body: z.object({ year: z.coerce.number().int().min(2000).max(2100), month: z.coerce.number().int().min(1).max(12) }) }, async (c) => {
    const { sql, body: { year, month } } = c, date = monthEnd(year, month)
    await sql`select pg_advisory_xact_lock(4715)`
    if ((await sql`select 1 from eos_entries where date > ${date} and kind = 'provision'`).length) fail('سُجل مخصص لشهر لاحق', 'A later month is already provided for')
    const gl: Line[] = []
    let total = D(0)
    for (const e of await sql`select * from (${staff(sql)}) x where status = 'active' and hire_date <= ${date} order by id`) {
      const change = eosAward(e.wage, serviceYears(e.hire_date, date), 'termination').minus(e.provided)
      if (change.isZero()) continue
      await sql`insert into eos_entries ${sql({ employee_id: e.id, date, amount: change.toFixed(2), kind: 'provision' })}`
      gl.push({ account: 'eos_expense', amount: change, cc: e.cost_center_id }, { account: 'eos_provision', amount: change.neg() })
      total = total.plus(change)
    }
    if (!gl.length) fail('المخصص محدّث لهذا الشهر', 'The provision is already up to date')
    await post(c, { date, memo: `مخصص نهاية الخدمة ${month}/${year}`, source: ['eos', year * 100 + month], lines: gl })
    return { total: total.toFixed(2) }
  })
  const zSettle = z.object({ employee_id: zId, date: zDate, reason: z.enum(['termination', 'resignation', 'end_of_contract', 'cause']), leave_days: z.coerce.number().min(0).max(365).default(0), deductions: zMoney.default('0'), bank_account_id: zId.nullish() })
  const work = async (sql: Tx, b: z.output<typeof zSettle>) => {
    const e = await one(sql, sql`select * from (${staff(sql)}) x where id = ${b.employee_id}`)
    if (b.date < e.hire_date) fail('التاريخ قبل التعيين', 'The date is before hiring')
    const years = serviceYears(e.hire_date, b.date), award = eosAward(e.wage, years, b.reason), leave_pay = r2(D(e.wage).div(30).times(b.leave_days))
    return { e, years, award, leave_pay, net: award.plus(leave_pay).minus(b.deductions) }
  }
  route(app, { method: 'POST', url: '/eos/preview', perm: 'hr:read', tag, summary: 'Work out a settlement without posting it', body: zSettle }, async ({ sql, body }) => { const w = await work(sql, body); return { years: w.years.toFixed(2), wage: w.e.wage, award: w.award.toFixed(2), leave_pay: w.leave_pay.toFixed(2), net: w.net.toFixed(2) } })
  route(app, { method: 'GET', url: '/eos/settlements', perm: 'hr:read', tag, summary: 'Settlements', query: zList }, ({ sql, query }) => list(sql, sql`select s.*, e.code, e.name as employee from eos_settlements s join employees e on e.id = s.employee_id`, query, { search: ['number', 'employee', 'code'], filters: ['reason'] }))
  route(app, { method: 'POST', url: '/eos/settlements', perm: 'hr:approve', tag, summary: 'End the service of an employee and pay what is due', body: zSettle }, async (c) => {
    const { sql, body: b, user } = c
    need(user, 'finance:write')
    await one(sql, sql`select status from employees where id = ${b.employee_id} for no key update`)
    if ((await sql`select 1 from eos_settlements where employee_id = ${b.employee_id}`).length) fail('سبقت تصفية هذا الموظف', 'This employee was already settled')
    const w = await work(sql, b)
    if (w.net.lt(0)) fail('الخصومات أكبر من المستحق', 'Deductions exceed what is due')
    if (w.net.gt(0)) await assertBank(sql, b.bank_account_id ?? fail('اختر حساب الصرف', 'Choose the account to pay from'))
    const [s] = await sql`insert into eos_settlements ${sql({ number: await nextNumber(sql, 'EOS', b.date), employee_id: b.employee_id, date: b.date, reason: b.reason, years: w.years.toFixed(4), wage: w.e.wage, award: w.award.toFixed(2), leave_days: String(b.leave_days), leave_pay: w.leave_pay.toFixed(2), deductions: b.deductions, net: w.net.toFixed(2), created_by: user.id })} returning *`
    if (!D(w.e.provided).isZero()) await sql`insert into eos_entries ${sql({ employee_id: b.employee_id, date: b.date, amount: D(w.e.provided).neg().toFixed(2), kind: 'settlement' })}`
    // the provision is used up; what it did not cover (or covered too much) goes to this year's expense
    await post(c, { date: b.date, memo: `تصفية ${w.e.name} ${s!.number}`, source: ['eos_settlement', s!.id], lines: [
      { account: 'eos_provision', amount: w.e.provided }, { account: 'eos_expense', amount: sum([w.award, w.leave_pay]).minus(w.e.provided), cc: w.e.cost_center_id }, { account: 'salaries', amount: D(b.deductions).neg(), cc: w.e.cost_center_id },
      ...(w.net.gt(0) ? [{ account: b.bank_account_id!, amount: w.net.neg() }] : []),
    ] })
    await sql`update employees set status = 'left', left_on = ${b.date} where id = ${b.employee_id}`
    return s
  })
}
