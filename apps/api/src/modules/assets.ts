import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, list, monthEnd, need, one, r2, route, sum, today, zAmount, zDate, zId, zList, zMoney } from '../core.ts'
import { accountId, assertBank, post, type Line } from '../ledger.ts'
import { directInvoice } from './trade.ts'

export function assetRoutes(app: FastifyInstance) {
  const tag = 'Fixed assets'
  route(app, { method: 'GET', url: '/assets', perm: 'assets:read', tag, summary: 'Asset register', query: zList }, ({ sql, query }) =>
    list(sql, sql`select a.*, a.cost - a.accumulated as book_value, c.name as cost_center, i.number as invoice from assets a left join cost_centers c on c.id = a.cost_center_id left join invoices i on i.id = a.invoice_id`, query, { search: ['code', 'name', 'category'], filters: ['status'] }))
  route(app, { method: 'POST', url: '/assets', perm: 'assets:write', tag, summary: 'Acquire an asset (raises the supplier invoice)', body: z.object({
    code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(200), category: z.string().min(1).max(100), cost_center_id: zId.nullish(), acquired_on: zDate.default(today), cost: zAmount, salvage: zMoney.default('0'),
    life_months: z.coerce.number().int().min(1).max(1200), supplier_id: zId, external_ref: z.string().trim().min(1).max(100), tax_id: zId.nullish(),
  }) }, async (c) => {
    need(c.user, 'purchase:write')
    const { supplier_id, external_ref, tax_id, ...a } = c.body
    if (D(a.salvage).gt(a.cost)) fail('القيمة التخريدية أكبر من التكلفة', 'Salvage exceeds cost')
    const base = (await c.sql`select value from settings where key = 'base_currency'`)[0]!.value
    const inv = await directInvoice(c, 'purchase', { partner_id: supplier_id, external_ref, date: a.acquired_on, currency: base, lines: [{ description: `${a.code} ${a.name}`, account_id: await accountId(c.sql, 'asset_cost'), price: a.cost, tax_id }] }, 'asset')
    return (await c.sql`insert into assets ${c.sql({ ...a, cost_center_id: a.cost_center_id ?? null, invoice_id: inv.id })} returning *`)[0]
  })
  route(app, { method: 'PUT', url: '/assets/:id', perm: 'assets:write', tag, summary: 'Change name, category and cost center', body: z.object({ name: z.string().trim().min(1).max(200), category: z.string().min(1).max(100), cost_center_id: zId.nullish() }) }, async ({ sql, id, body: b }) => {
    const a = await one(sql, sql`select * from assets where id = ${id} for no key update`)
    if (a.status !== 'active') fail('الأصل مستبعد', 'The asset is disposed')
    return (await sql`update assets set ${sql({ ...b, cost_center_id: b.cost_center_id ?? null })} where id = ${id} returning *`)[0]
  })
  route(app, { method: 'GET', url: '/depreciation', perm: 'assets:read', tag, summary: 'Depreciation runs', query: zList }, ({ sql, query }) => list(sql, sql`select r.*, (select count(*)::int from depreciation_lines where run_id = r.id) as assets from depreciation_runs r`, query, { search: ['year'], order: 'x.year desc, x.month desc' }))
  route(app, { method: 'POST', url: '/depreciation', perm: 'assets:approve', tag, summary: 'Run straight-line depreciation up to a month', body: z.object({ year: z.coerce.number().int().min(2000).max(2100), month: z.coerce.number().int().min(1).max(12) }) }, async (c) => {
    const { sql, body: { year, month } } = c
    await sql`select pg_advisory_xact_lock(4713)`
    const [later] = await sql`select 1 from depreciation_runs where (year, month) >= (${year}, ${month})`
    if (later) fail('سبق تشغيل الإهلاك لهذا الشهر أو لشهر بعده', 'Depreciation already ran for this or a later month')
    const date = monthEnd(year, month)
    const rows = await sql`select *, ((${year}::int - extract(year from acquired_on)) * 12 + ${month}::int - extract(month from acquired_on) + 1)::int as elapsed from assets where status = 'active' and acquired_on <= ${date} order by id for no key update`
    // target-based: skipped months are caught up and the last month lands exactly on cost − salvage
    const lines = rows.map((a) => ({ a, amount: r2(D(a.cost).minus(a.salvage).times(Math.min(a.elapsed, a.life_months)).div(a.life_months)).minus(a.accumulated) })).filter((l) => l.amount.gt(0))
    if (!lines.length) fail('لا يوجد ما يُهلك', 'Nothing to depreciate')
    const total = sum(lines.map((l) => l.amount))
    const [run] = await sql`insert into depreciation_runs ${sql({ year, month, total: total.toFixed(2) })} returning *`
    await sql`insert into depreciation_lines ${sql(lines.map((l) => ({ run_id: run!.id, asset_id: l.a.id, amount: l.amount.toFixed(2) })))}`
    for (const l of lines) await sql`update assets set accumulated = accumulated + ${l.amount.toFixed(2)} where id = ${l.a.id}`
    await post(c, { date, memo: `إهلاك ${month}/${year}`, source: ['depreciation', run!.id], lines: [...lines.map((l) => ({ account: 'depreciation_expense', amount: l.amount, cc: l.a.cost_center_id })), { account: 'asset_accumulated', amount: total.neg() }] })
    return run
  })
  route(app, { method: 'POST', url: '/assets/:id/dispose', perm: 'assets:approve', tag, summary: 'Sell or scrap an asset', body: z.object({ date: zDate.default(today), proceeds: zMoney.default('0'), bank_account_id: zId.nullish() }) }, async (c) => {
    const { sql, id, body: b } = c
    const a = await one(sql, sql`select * from assets where id = ${id} for no key update`)
    if (a.status !== 'active') fail('الأصل مستبعد مسبقاً', 'Already disposed')
    if (b.date < a.acquired_on) fail('تاريخ الاستبعاد قبل الاقتناء', 'Disposal date is before acquisition')
    const gl: Line[] = [{ account: 'asset_accumulated', amount: a.accumulated }, { account: 'asset_cost', amount: D(a.cost).neg() }]
    if (D(b.proceeds).gt(0)) {
      if (!b.bank_account_id) fail('اختر حساب البنك', 'Choose the bank account')
      await assertBank(sql, b.bank_account_id!)
      gl.push({ account: b.bank_account_id!, amount: b.proceeds })
    }
    gl.push({ account: 'asset_disposal', amount: D(a.cost).minus(a.accumulated).minus(b.proceeds), cc: a.cost_center_id })
    await post(c, { date: b.date, memo: `استبعاد أصل ${a.code}`, source: ['asset', id], lines: gl })
    return (await sql`update assets set status = 'disposed', disposed_on = ${b.date}, proceeds = ${b.proceeds} where id = ${id} returning *`)[0]
  })
}
