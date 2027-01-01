import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { list, route, zDate, zId, zList, zMoney, zPrice, zQty, zRate, zPct, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { fail } from '../core.ts'
import { validGtin } from '../barcode.ts'

const name = z.string().trim().min(1).max(200)
const code = z.string().trim().min(1).max(40)
const text = z.string().max(2000).nullish()
const active = z.boolean().default(true)
const oq = zPrice.default('0')

type Resource = { url: string; table: string; mod: string; tag: string; schema: z.ZodObject; search: string[]; filters?: string[]; order?: string; view?: (sql: Tx) => any; before?: (c: Ctx, body: Row, old?: boolean) => Promise<void> } // before: also sees the row being replaced (old = true)

/** Plain master data: one declaration gives list / create / update with validation, permissions and audit. */
export const resources: Resource[] = [
  { url: '/partners', table: 'partners', mod: 'partners', tag: 'Master data', search: ['code', 'name', 'phone', 'email', 'tax_number'], filters: ['is_customer', 'is_supplier'],
    schema: z.object({ code, name, is_customer: z.boolean().default(false), is_supplier: z.boolean().default(false), tax_number: text, email: text, phone: text, address: text, currency: z.string().length(3), payment_days: z.coerce.number().int().min(0).max(3650).default(30), credit_limit: zMoney.default('0'), price_list_id: zId.nullish(), gln: z.string().regex(/^\d{13}$/, 'GLN has 13 digits').nullish().or(z.literal('')), intercompany_id: zId.nullish(), needs_certificate: z.string().max(40).nullish(), active }),
    before: async ({ sql, user }, b) => { if (b.intercompany_id && (b.intercompany_id === user.company.id || !(await sql`select 1 from public.companies where id = ${b.intercompany_id}`).length)) fail('اختر شركة أخرى من المجموعة', 'Choose another company of the group') },
    view: (sql) => sql`select p.*, coalesce((select sum(base) from open_balances where partner_id = p.id and side = 'sale'), 0) as receivable,
      coalesce((select sum(base) from open_balances where partner_id = p.id and side = 'purchase'), 0) as payable from partners p` },
  { url: '/products', table: 'products', mod: 'inventory', tag: 'Master data', search: ['sku', 'name', 'name_en', 'barcode'], filters: ['type'],
    before: async (_c, b) => { if (b.track_serials) b.track_lots = true },
    schema: z.object({ sku: code, name, name_en: text, type: z.enum(['goods', 'raw', 'finished', 'service']), uom: z.string().min(1).max(30).default('قطعة'), barcode: z.string().trim().min(1).max(60).nullish(), sale_price: zPrice.default('0'), purchase_price: zPrice.default('0'), tax_id: zId.nullish(), supplier_id: zId.nullish(), reorder_point: oq, reorder_qty: oq, track_lots: z.boolean().default(false), track_serials: z.boolean().default(false), weight: oq, shelf_life_days: z.coerce.number().int().min(1).max(36500).nullish(), lead_time_days: z.coerce.number().int().min(0).max(730).default(7), pack_qty: zQty.default('1'), crate_qty: oq, pallet_qty: oq, active }),
    view: (sql) => sql`select p.*, s.on_hand, s.value, s.reserved, s.incoming, s.blocked, s.loaded, s.on_hand - s.reserved as available from products p left join stock_position s on s.product_id = p.id` },
  { url: '/warehouses', table: 'warehouses', mod: 'inventory', tag: 'Master data', search: ['code', 'name'], filters: ['kind'],
    schema: z.object({ code, name, kind: z.enum(['depot', 'warehouse', 'store']).default('warehouse'), source_id: zId.nullish(), address: text, active }),
    view: (sql) => sql`select w.*, coalesce((select sum(value) from stock_balances where warehouse_id = w.id), 0) as value, s.name as source from warehouses w left join warehouses s on s.id = w.source_id where w.kind in ('depot', 'warehouse', 'store')` },
  { url: '/barcodes', table: 'product_barcodes', mod: 'inventory', tag: 'Master data', search: ['code', 'sku', 'product'], filters: ['product_id'], schema: z.object({ code: z.string().trim().min(3).max(60), product_id: zId, uom: z.string().trim().min(1).max(30).default('كرتون'), factor: zQty.default('1') }),
    before: async (_c, b) => { if (!validGtin(b.code)) fail(`رقم التحقق في الباركود ${b.code} خاطئ؛ أعد مسحه`, `Barcode ${b.code} has a wrong check digit; scan it again`) },
    view: (sql) => sql`select b.*, p.sku, p.name as product, p.name_en as product_en from product_barcodes b join products p on p.id = b.product_id` },
  { url: '/site-products', table: 'site_products', mod: 'inventory', tag: 'Master data', search: ['sku', 'product', 'warehouse', 'bin'], filters: ['warehouse_id', 'product_id'], schema: z.object({ warehouse_id: zId, product_id: zId, bin: z.string().trim().max(40).nullish(), min_qty: oq, max_qty: oq }),
    view: (sql) => sql`select s.*, p.sku, p.name as product, p.name_en as product_en, w.name as warehouse, coalesce(b.qty, 0) as on_hand from site_products s join products p on p.id = s.product_id join warehouses w on w.id = s.warehouse_id left join stock_balances b on b.product_id = s.product_id and b.warehouse_id = s.warehouse_id` },
  { url: '/currencies', table: 'currencies', mod: 'finance', tag: 'Finance', search: ['code', 'name'], order: 'x.code', schema: z.object({ code: z.string().regex(/^[A-Z]{3}$/), name, rate: zRate }) },
  { url: '/taxes', table: 'taxes', mod: 'finance', tag: 'Finance', search: ['name'], schema: z.object({ name, rate: zPct, active }) },
  { url: '/accounts', table: 'accounts', mod: 'finance', tag: 'Finance', search: ['code', 'name', 'name_en'], filters: ['type'], order: 'x.code',
    schema: z.object({ code, name, name_en: name, type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']), parent_id: zId.nullish(), is_group: z.boolean().default(false), is_bank: z.boolean().default(false), active }),
    view: (sql) => sql`select a.*, coalesce((select sum(debit - credit) from journal_lines where account_id = a.id), 0) as balance from accounts a` },
  { url: '/cost-centers', table: 'cost_centers', mod: 'finance', tag: 'Finance', search: ['code', 'name'], order: 'x.code', schema: z.object({ code, name, active }) },
  { url: '/budgets', table: 'budgets', mod: 'finance', tag: 'Finance', search: ['account', 'cost_center'], filters: ['year'], schema: z.object({ year: z.coerce.number().int().min(2000).max(2100), account_id: zId, cost_center_id: zId.nullish(), amount: zMoney }),
    view: (sql) => sql`select b.*, a.code || ' ' || a.name as account, a.name_en as account_en, c.name as cost_center from budgets b join accounts a on a.id = b.account_id left join cost_centers c on c.id = b.cost_center_id` },
  { url: '/work-centers', table: 'work_centers', mod: 'manufacturing', tag: 'Manufacturing', search: ['code', 'name'], schema: z.object({ code, name, hourly_rate: zMoney, active }) },
  { url: '/departments', table: 'departments', mod: 'hr', tag: 'HR', search: ['name'], schema: z.object({ name, cost_center_id: zId.nullish(), active }),
    view: (sql) => sql`select d.*, c.name as cost_center, (select count(*)::int from employees where department_id = d.id and status = 'active') as headcount from departments d left join cost_centers c on c.id = d.cost_center_id` },
  { url: '/employees', table: 'employees', mod: 'hr', tag: 'HR', search: ['code', 'name', 'job_title', 'department'], filters: ['status', 'department_id'],
    schema: z.object({ code, name, department_id: zId, job_title: name, email: text, phone: text, iban: text, hire_date: zDate, status: z.enum(['active', 'left']).default('active'), left_on: zDate.nullish(), basic: zMoney, housing: zMoney.default('0'), transport: zMoney.default('0'), insured: z.boolean().default(true), annual_leave_days: z.coerce.number().int().min(0).max(365).default(21) }),
    before: async (_c, b, old) => { if (old) return; if (b.status === 'active') b.left_on = null; else if (!b.left_on) fail('أدخل تاريخ ترك العمل', 'Enter the last working day') },
    view: (sql) => sql`select e.*, coalesce((select sum(amount) from eos_entries where employee_id = e.id), 0) as eos_provision, d.name as department, e.basic + e.housing + e.transport as gross,
      e.annual_leave_days - coalesce((select sum(days) from leaves where employee_id = e.id and type = 'annual' and status = 'approved' and extract(year from from_date) = extract(year from current_date)), 0)::int as leave_balance
      from employees e join departments d on d.id = e.department_id` },
  { url: '/attendance', table: 'attendance', mod: 'hr', tag: 'HR', search: ['employee'], filters: ['employee_id'], order: 'x.date desc, x.id desc', schema: z.object({ employee_id: zId, date: zDate, hours: zMoney, overtime: zMoney.default('0') }),
    view: (sql) => sql`select a.*, e.name as employee from attendance a join employees e on e.id = a.employee_id`,
    before: async ({ sql }, b) => {
      const [r] = await sql`select 1 from payroll_runs where status <> 'draft' and make_date(year, month, 1) = date_trunc('month', ${b.date}::date)::date`
      if (r) fail('رواتب هذا الشهر مرحّلة', 'Payroll for this month is already posted')
    } },
  { url: '/projects', table: 'projects', mod: 'projects', tag: 'Projects', search: ['code', 'name', 'customer'], filters: ['status'],
    schema: z.object({ code, name, partner_id: zId.nullish(), manager_id: zId.nullish(), start_date: zDate, end_date: zDate.nullish(), budget: zMoney.default('0'), billing_rate: zMoney.default('0'), status: z.enum(['planned', 'active', 'done', 'cancelled']).default('active') }),
    view: (sql) => sql`select p.*, c.name as customer, e.name as manager, coalesce(g.revenue, 0) as revenue, coalesce(g.cost, 0) as cost, coalesce(g.revenue, 0) - coalesce(g.cost, 0) as margin,
      (select count(*)::int from tasks where project_id = p.id) as tasks, (select count(*)::int from tasks where project_id = p.id and status = 'done') as tasks_done
      from projects p left join partners c on c.id = p.partner_id left join employees e on e.id = p.manager_id
      left join lateral (select sum(l.credit - l.debit) filter (where a.type = 'income') as revenue, sum(l.debit - l.credit) filter (where a.type = 'expense') as cost
        from journal_lines l join accounts a on a.id = l.account_id join journal_entries je on je.id = l.entry_id where l.project_id = p.id and je.kind <> 'closing') g on true` },
  { url: '/tasks', table: 'tasks', mod: 'projects', tag: 'Projects', search: ['title', 'project', 'assignee'], filters: ['project_id', 'status'],
    schema: z.object({ project_id: zId, title: name, assignee_id: zId.nullish(), due_date: zDate.nullish(), estimated_hours: zMoney.default('0'), status: z.enum(['todo', 'doing', 'review', 'done']).default('todo') }),
    view: (sql) => sql`select t.*, p.name as project, e.name as assignee, coalesce((select sum(hours) from timesheets where task_id = t.id), 0) as hours from tasks t join projects p on p.id = t.project_id left join employees e on e.id = t.assignee_id` },
  { url: '/opportunities', table: 'opportunities', mod: 'crm', tag: 'CRM', search: ['title', 'company', 'contact_name', 'email'], filters: ['stage'],
    schema: z.object({ title: name, company: name, contact_name: text, email: text, phone: text, partner_id: zId.nullish(), stage: z.enum(['new', 'qualified', 'proposal', 'negotiation', 'won', 'lost']).default('new'), probability: z.coerce.number().int().min(0).max(100).default(10), expected_value: zMoney.default('0'), expected_close: zDate.nullish(), source: text, notes: text }),
    view: (sql) => sql`select o.*, round(o.expected_value * o.probability / 100, 2) as weighted, u.name as owner, (select number from orders where opportunity_id = o.id order by id limit 1) as order_number from opportunities o left join users u on u.id = o.owner_id` },
]

export function masterRoutes(app: FastifyInstance) {
  for (const r of resources) {
    const pk = r.table === 'currencies' ? 'code' : 'id'
    const view = r.view ?? ((sql: Tx) => sql`select * from ${sql(r.table)}`)
    route(app, { method: 'GET', url: r.url, perm: `${r.mod}:read`, tag: r.tag, summary: `List ${r.table}`, query: zList }, ({ sql, query }) => list(sql, view(sql), query, r))
    route(app, { method: 'POST', url: r.url, perm: `${r.mod}:write`, tag: r.tag, summary: `Create ${r.table}`, body: r.schema }, async (c) => {
      await r.before?.(c, c.body)
      const body: Row = r.table === 'opportunities' ? { ...c.body, owner_id: c.user.id } : c.body
      return (await c.sql`insert into ${c.sql(r.table)} ${c.sql(clean(body))} returning *`)[0]
    })
    route(app, { method: 'PUT', url: `${r.url}/:${pk}`, perm: `${r.mod}:write`, tag: r.tag, summary: `Update ${r.table}`, body: r.schema }, async (c) => {
      const [old] = await c.sql`select * from ${c.sql(r.table)} where ${c.sql(pk)} = ${c.params[pk]} for no key update`
      if (!old) fail('السجل غير موجود', 'Record not found', 404)
      await r.before?.(c, old!, true)
      await r.before?.(c, c.body)
      return (await c.sql`update ${c.sql(r.table)} set ${c.sql(clean(c.body))} where ${c.sql(pk)} = ${c.params[pk]} returning *`)[0]
    })
  }

  // Slim lists for drop-downs: readable by every signed-in user, so no salaries, balances or costs here.
  route(app, { method: 'GET', url: '/lookups', perm: null, tag: 'Master data', summary: 'Reference lists for forms' }, async ({ sql, user }) => {
    const q = {
      partners: sql`select id, code, name, is_customer, is_supplier, currency from partners where active order by name`,
      products: sql`select id, sku, name, name_en, type, uom, sale_price, purchase_price, tax_id, track_lots, track_serials, shelf_life_days, barcode from products where active order by sku`,
      warehouses: sql`select id, code, name, kind, source_id from warehouses where active and kind in ('depot', 'warehouse', 'store') order by id`,
      currencies: sql`select code, name, rate from currencies order by code`,
      taxes: sql`select id, name, rate from taxes where active order by rate desc`,
      accounts: sql`select id, code, name, name_en, type, is_group, is_bank, is_control from accounts where active order by code`,
      cost_centers: sql`select id, code, name from cost_centers where active order by code`,
      projects: sql`select id, code, name from projects where status in ('planned', 'active') order by code`,
      departments: sql`select id, name from departments where active order by name`,
      employees: sql`select id, code, name from employees where status = 'active' order by name`,
      work_centers: sql`select id, code, name from work_centers where active order by code`,
      tasks: sql`select id, title as name, project_id from tasks where status <> 'done' order by id`,
      carriers: sql`select id, code, name from carriers where active order by name`,
      ship_routes: sql`select id, code, name, name_en, kind, salesperson, sales_code, driver, track_no, truck, warehouse_id from ship_routes where active order by code`,
      price_lists: sql`select id, name, currency from price_lists where active order by name`,
      companies: sql`select id, coalesce(nullif(name, ''), 'الشركة الرئيسية') as name from public.companies order by id`,
      production: sql`select m.id, m.number as code, p.name, m.status from production_orders m join products p on p.id = m.product_id where m.status in ('draft', 'issued') order by m.id desc`,
      work_orders: sql`select w.id, w.number as code, e.name from work_orders w join equipment e on e.id = w.equipment_id where w.status = 'open' order by w.id desc`,
      equipment: sql`select id, code, name from equipment where active order by code`,
      agents: sql`select u.id, u.name from users u join roles r on r.id = u.role_id where u.active and r.permissions && array['*', 'crm:write'] order by u.name`,
      wallets: sql`select id, name from public.me_wallets where active and user_id = ${user.home_id} order by id`,
      settings: sql`select key, value from settings where key in ('company', 'base_currency', 'print')`,
    }
    const rows = await Promise.all(Object.values(q))
    return Object.fromEntries(Object.keys(q).map((k, i) => [k, rows[i]]))
  })
}
export const clean = (b: Row) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v === undefined || v === '' ? null : v]))
