/**
 * Fills an EMPTY company with six months of realistic activity.
 * Everything goes through the public API, so the demo exercises the same rules as real users.
 */
import { randomBytes } from 'node:crypto'
import { buildApp } from './app.ts'
import { addDays, monthEnd, monthStart, today } from './core.ts'
import { db } from './db.ts'
import { migrate } from './migrate.ts'
import { hashPassword } from './modules/admin.ts'

const PASSWORD = process.env.DEMO_PASSWORD ?? randomBytes(6).toString('base64url') + '-demo'
process.env.LOGIN_RATE_LIMIT = '100'
await migrate()
if ((await db`select 1 from partners limit 1`).length || (await db`select 1 from journal_entries limit 1`).length) {
  console.error('The database already holds data; demo data is only loaded into an empty company.')
  process.exit(1)
}
const app = await buildApp()
const USERS: [string, string, number][] = [['demo', 'مدير العرض', 1], ['cfo', 'سارة المالكي', 2], ['accountant', 'خالد المحاسب', 3], ['sales', 'نورة المبيعات', 4], ['buyer', 'فهد المشتريات', 5], ['store', 'ماجد المستودع', 6], ['factory', 'علي الإنتاج', 7], ['hr', 'ريم الموارد', 8], ['pm', 'هند المشاريع', 9]]
const hash = await hashPassword(PASSWORD)
for (const [u, name, role_id] of USERS) await db`insert into users ${db({ email: `${u}@example.com`, name, role_id, password_hash: hash })}`

async function as(u: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${u}@example.com`, password: PASSWORD } })
  const sid = r.cookies[0]!.value
  return async (method: string, url: string, payload?: any) => {
    const r = await app.inject({ method: method as any, url: `/api${url}`, cookies: { sid }, ...(payload && { payload }) })
    if (r.statusCode !== 200) throw new Error(`${method} ${url} ${JSON.stringify(payload)} → ${r.body}`)
    return r.json()
  }
}
const a = await as('demo'), cfo = await as('cfo')
const add = async (url: string, b: any): Promise<number> => (await a('POST', url, b)).id
const [Y, M] = today().split('-').map(Number) as [number, number]
const months = [5, 4, 3, 2, 1, 0].map((k) => { const d = new Date(Date.UTC(Y, M - 1 - k, 1)); return [d.getUTCFullYear(), d.getUTCMonth() + 1] as [number, number] })
const start = monthStart(...months[0]!)
const cap = (d: string) => (d > today() ? today() : d)

await a('PUT', '/settings', { company: { name: 'شركة الأثاث الحديث (بيانات تجريبية)', tax_number: '300000000000003', address: 'الرياض', phone: '0110000000' } })
await a('POST', '/currencies', { code: 'USD', name: 'دولار أمريكي', rate: 3.75 })
await a('POST', '/currencies', { code: 'EUR', name: 'يورو', rate: 4.1 })
const cc: number[] = []
for (const [code, name] of [['100', 'المبيعات'], ['200', 'الإنتاج'], ['300', 'الإدارة']]) cc.push(await add('/cost-centers', { code, name }))
const acc = Object.fromEntries((await a('GET', '/lookups')).accounts.map((x: any) => [x.code, x.id]))
const bank = acc['1102']
await a('POST', '/journal', { date: start, memo: 'رأس المال المدفوع', lines: [{ account_id: bank, debit: 900000 }, { account_id: acc['3101'], credit: 900000 }] })

const partner = (code: string, name: string, side: string, more: any = {}) => add('/partners', { code, name, currency: 'SAR', [`is_${side}`]: true, ...more })
const customers = [await partner('C-001', 'فنادق الواحة', 'customer', { credit_limit: 400000, phone: '0500000001' }), await partner('C-002', 'مكاتب الأفق', 'customer', { payment_days: 15 }), await partner('C-003', 'مدارس المستقبل', 'customer', { payment_days: 45 }), await partner('C-004', 'Harbor Interiors', 'customer', { currency: 'USD' })]
const wood = await partner('S-001', 'مؤسسة الأخشاب الوطنية', 'supplier'), metal = await partner('S-002', 'مصنع المعادن الحديثة', 'supplier'), world = await partner('S-003', 'Euro Office GmbH', 'supplier', { currency: 'EUR' }), land = await partner('S-004', 'شركة العقارات المتحدة', 'supplier', { payment_days: 0 })
const product = (sku: string, name: string, type: string, uom: string, purchase_price: number, sale_price: number, more: any = {}) => add('/products', { sku, name, type, uom, purchase_price, sale_price, tax_id: 1, ...more })
const plank = await product('RM-WOOD', 'لوح خشب زان', 'raw', 'لوح', 85, 0, { supplier_id: wood, reorder_point: 80, reorder_qty: 150 })
const leg = await product('RM-LEG', 'أرجل معدنية (طقم)', 'raw', 'طقم', 60, 0, { supplier_id: metal, reorder_point: 40, reorder_qty: 60 })
const varnish = await product('RM-VAR', 'ورنيش', 'raw', 'لتر', 32, 0, { supplier_id: wood, reorder_point: 30, reorder_qty: 60 })
const desk = await product('FG-DESK', 'مكتب تنفيذي', 'finished', 'قطعة', 0, 1690, { reorder_point: 5, reorder_qty: 15 })
const table = await product('FG-TABLE', 'طاولة اجتماعات', 'finished', 'قطعة', 0, 2900, { reorder_point: 2, reorder_qty: 6 })
const chair = await product('TR-CHAIR', 'كرسي مكتبي', 'goods', 'قطعة', 95, 690, { supplier_id: world, reorder_point: 25, reorder_qty: 60 })
const install = await product('SV-INST', 'خدمة التركيب', 'service', 'زيارة', 0, 350)
await add('/warehouses', { code: 'SHOW', name: 'معرض البيع' })
const cut = await add('/work-centers', { code: 'WC-CUT', name: 'القص', hourly_rate: 55 }), asm = await add('/work-centers', { code: 'WC-ASM', name: 'التجميع', hourly_rate: 45 })
await a('POST', '/boms', { product_id: desk, lines: [{ product_id: plank, qty: 3, scrap_pct: 5 }, { product_id: leg, qty: 1 }, { product_id: varnish, qty: 0.8 }], operations: [{ work_center_id: cut, name: 'قص الألواح', minutes: 40 }, { work_center_id: asm, name: 'تجميع وتشطيب', minutes: 75 }] })
await a('POST', '/boms', { product_id: table, lines: [{ product_id: plank, qty: 7, scrap_pct: 5 }, { product_id: leg, qty: 2 }, { product_id: varnish, qty: 2 }], operations: [{ work_center_id: cut, name: 'قص الألواح', minutes: 70 }, { work_center_id: asm, name: 'تجميع وتشطيب', minutes: 120 }] })

const dep: number[] = []
for (const [i, name] of ['المبيعات والتسويق', 'المصنع', 'الإدارة العامة'].entries()) dep.push(await add('/departments', { name, cost_center_id: cc[i] }))
const staff: number[] = []
for (const [i, [name, d, job_title, basic]] of ([['نورة سالم', 0, 'مندوبة مبيعات', 7000], ['ياسر عمر', 0, 'مصمم داخلي', 9000], ['علي حسن', 1, 'مشرف إنتاج', 8000], ['سعيد جمال', 1, 'نجار', 4500], ['محمود طه', 1, 'فني تجميع', 4200], ['سارة المالكي', 2, 'مديرة مالية', 15000], ['ريم ناصر', 2, 'أخصائية موارد بشرية', 8000]] as [string, number, string, number][]).entries())
  staff.push(await add('/employees', { code: `E-${101 + i}`, name, department_id: dep[d], job_title, hire_date: addDays(start, -400 + i * 40), basic, housing: basic / 4, transport: 400 }))
await add('/assets', { code: 'FA-001', name: 'خط قص آلي', category: 'آلات', acquired_on: addDays(start, 2), cost: 180000, salvage: 20000, life_months: 96, supplier_id: metal, external_ref: 'M-7781', tax_id: 1, cost_center_id: cc[1] })
await add('/assets', { code: 'FA-002', name: 'شاحنة توصيل', category: 'مركبات', acquired_on: addDays(start, 5), cost: 95000, salvage: 15000, life_months: 60, supplier_id: metal, external_ref: 'M-7790', tax_id: 1, cost_center_id: cc[0] })
for (const [code, amount] of [['5301', 110000], ['5303', 40000], ['5201', 800000]] as const) await a('POST', '/budgets', { year: Y, account_id: acc[code], amount })
const project = await add('/projects', { code: 'P-001', name: 'تأثيث مقر مكاتب الأفق', partner_id: customers[1], manager_id: staff[1], start_date: months[3] ? monthStart(...months[3]) : start, budget: 60000, billing_rate: 220 })
const tasks = [await add('/tasks', { project_id: project, title: 'المخططات والتصميم', assignee_id: staff[1], estimated_hours: 60, status: 'done' }), await add('/tasks', { project_id: project, title: 'الإشراف على التركيب', assignee_id: staff[1], estimated_hours: 30, status: 'doing' })]

const buy = async (partner_id: number, date: string, lines: any[], ref: string, finish = true) => {
  const o = await a('POST', '/purchases/orders', { partner_id, warehouse_id: 1, date, lines, cost_center_id: cc[1] })
  if ((await a('POST', `/purchases/orders/${o.id}/confirm`)).status === 'pending') await cfo('POST', `/purchases/orders/${o.id}/approve`)
  await a('POST', `/purchases/orders/${o.id}/ship`, { date: cap(addDays(date, 3)) })
  if (finish) return a('POST', `/purchases/orders/${o.id}/invoice`, { date: cap(addDays(date, 4)), external_ref: ref })
}
const make = async (product_id: number, qty: number, date: string) => {
  const m = await add('/production', { product_id, qty, warehouse_id: 1, date })
  await a('POST', `/production/${m}/issue`, { date }); await a('POST', `/production/${m}/complete`, { date: cap(addDays(date, 3)) })
}
const sell = async (partner_id: number, date: string, lines: any[]) => {
  const o = await a('POST', '/sales/orders', { partner_id, warehouse_id: 1, date, lines, cost_center_id: cc[0] })
  if ((await a('POST', `/sales/orders/${o.id}/confirm`)).status === 'pending') await cfo('POST', `/sales/orders/${o.id}/approve`)
  await a('POST', `/sales/orders/${o.id}/ship`, { date: cap(addDays(date, 2)) })
  return a('POST', `/sales/orders/${o.id}/invoice`, { date: cap(addDays(date, 3)) })
}
const settleDoc = (i: any, direction: string, date: string, rate?: number) => a('POST', '/payments', { direction, partner_id: i.partner_id, date, bank_account_id: bank, currency: i.currency, rate, amount: i.total, allocations: [{ invoice_id: i.id, amount: i.total }] })

for (const [k, [y, m]] of months.entries()) {
  const day = (n: number) => `${monthStart(y, m).slice(0, 8)}${String(n).padStart(2, '0')}`
  const past = (n: number) => day(n) <= today()
  if (!past(1)) continue
  const rent = await a('POST', '/purchases/invoices', { partner_id: land, date: day(1), external_ref: `R-${y}-${m}`, lines: [{ description: `إيجار شهر ${m}`, account_id: acc['5301'], price: 9000, tax_id: 1, cost_center_id: cc[2] }] })
  await settleDoc(rent, 'out', day(1))
  const b1 = past(2) && (await buy(wood, day(2), [{ product_id: plank, qty: 260 + k * 20 }, { product_id: varnish, qty: 90 }], `W-${y}${m}`))
  if (past(2)) await buy(metal, day(2), [{ product_id: leg, qty: 80 + k * 5 }], `L-${y}${m}`, k !== 5)
  if (past(3) && k % 2 === 0) await buy(world, day(3), [{ product_id: chair, qty: 130 }], `EU-${y}${m}`)
  if (past(7)) await make(desk, 34 + k * 3, day(7))
  if (past(8)) await make(table, 14 + k, day(8))
  if (past(12)) { const i = await sell(customers[0]!, day(12), [{ product_id: desk, qty: 16 + k * 2 }, { product_id: chair, qty: 20, discount: 5 }, { product_id: install, qty: 2 }]); if (k < 5 && past(28)) await settleDoc(i, 'in', day(28)) }
  if (past(15)) { const i = await sell(customers[1]!, day(15), [{ product_id: table, qty: 5 + k }, { product_id: chair, qty: 18 }]); if (k < 4 && past(27)) await settleDoc(i, 'in', day(27)) }
  if (past(18)) { const i = await sell(customers[2]!, day(18), [{ product_id: desk, qty: 12 + k }, { product_id: table, qty: 3 }]); if (k < 2) await settleDoc(i, 'in', cap(addDays(day(18), 40))) }
  if (past(20) && k % 2) { const i = await sell(customers[3]!, day(20), [{ product_id: table, qty: 4, price: 820 }]); if (k < 4) await settleDoc(i, 'in', cap(addDays(day(20), 25)), 3.72 + k / 100) }
  if (b1 && past(28)) await settleDoc(b1, 'out', day(28))
  if (past(10)) for (const e of [staff[3], staff[4]]) await a('POST', '/attendance', { employee_id: e, date: day(10), hours: 8, overtime: 3 + k })
  if (k >= 2) for (const n of [6, 13, 21]) if (past(n)) { const s = await add('/timesheets', { project_id: project, task_id: tasks[n > 10 ? 1 : 0], employee_id: staff[1], date: day(n), hours: 7, description: 'عمل ميداني' }); if (k < 5) await a('POST', `/timesheets/${s}/approve`) }
  if (monthEnd(y, m) <= today()) {
    const run = await a('POST', '/payroll', { year: y, month: m })
    await cfo('POST', `/payroll/${run.id}/post`); await cfo('POST', `/payroll/${run.id}/pay`, { date: monthEnd(y, m), bank_account_id: bank })
    await cfo('POST', '/depreciation', { year: y, month: m })
  }
}
await a('POST', `/projects/${project}/bill`, { date: today(), tax_id: 1 })
const inv = (await a('GET', `/sales/invoices?partner_id=${customers[2]}&status=open`)).rows[0]
if (inv) await a('POST', `/sales/invoices/${inv.id}/return`, { date: today(), reason: 'قطعة بها خدش', lines: [{ invoice_line_id: (await a('GET', `/sales/invoices/${inv.id}`)).lines[0].id, qty: 1 }] })
await a('POST', '/inventory/docs', { kind: 'transfer', date: today(), warehouse_id: 1, to_warehouse_id: 2, reason: 'عرض في الصالة', lines: [{ product_id: desk, qty: 3 }, { product_id: chair, qty: 6 }] })
// work left open on purpose so that every department has something to do
const big = await a('POST', '/sales/orders', { partner_id: customers[1], warehouse_id: 1, date: today(), expected_date: addDays(today(), 14), lines: [{ product_id: desk, qty: 120 }, { product_id: table, qty: 40 }] })
await a('POST', `/sales/orders/${big.id}/confirm`)
const po = await a('POST', '/purchases/orders', { partner_id: wood, warehouse_id: 1, date: today(), lines: [{ product_id: plank, qty: 700 }] })
await a('POST', `/purchases/orders/${po.id}/confirm`)
await a('POST', '/leaves', { employee_id: staff[3], type: 'annual', from_date: addDays(today(), 10), to_date: addDays(today(), 14), reason: 'إجازة عائلية' })
for (const [title, company, stage, probability, expected_value] of [['تجهيز فرع جدة', 'مقاهي السحاب', 'proposal', 60, 85000], ['أثاث قاعات تدريب', 'أكاديمية رواد', 'qualified', 35, 140000], ['مكاتب المقر الجديد', 'بنك الخليج الرقمي', 'negotiation', 75, 320000], ['استفسار كراسي', 'عيادات الشفاء', 'new', 10, 18000]]) await a('POST', '/opportunities', { title, company, stage, probability, expected_value, expected_close: addDays(today(), 30) })

const bad = (await a('GET', '/reports/integrity')).filter((r: any) => !r.ok)
if (bad.length) throw new Error(`Demo data does not reconcile: ${JSON.stringify(bad)}`)
console.log(`\nDemo company ready; all ledgers reconcile.\nPassword for every demo user: ${PASSWORD}\n${USERS.map(([u, , r]) => `  ${u}@example.com (role ${r})`).join('\n')}`)
await app.close(); await db.end()
