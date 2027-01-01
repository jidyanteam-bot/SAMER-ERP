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

export async function fill(PASSWORD: string) {
  process.env.LOGIN_RATE_LIMIT = '100'
  await migrate()
  if ((await db`select 1 from partners limit 1`).length || (await db`select 1 from journal_entries limit 1`).length) {
    throw new Error('The database already holds data; demo data is only loaded into an empty company.')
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
  // the figures below are small round ones; K turns them into pounds of a believable size, and the dollar rate is only a sample
  const K = 800, a = await as('demo'), cfo = await as('cfo')
  const add = async (url: string, b: any): Promise<number> => (await a('POST', url, b)).id
  const [Y, M] = today().split('-').map(Number) as [number, number]
  const months = [5, 4, 3, 2, 1, 0].map((k) => { const d = new Date(Date.UTC(Y, M - 1 - k, 1)); return [d.getUTCFullYear(), d.getUTCMonth() + 1] as [number, number] })
  const start = monthStart(...months[0]!)
  const cap = (d: string) => (d > today() ? today() : d)

  await a('PUT', '/settings', { company: { name: 'شركة الأثاث الحديث (بيانات تجريبية)', tax_number: '300000000000003', address: 'الخرطوم، حي الرياض، شارع المشتل', phone: '0110000000', street: 'شارع المشتل', building: '7421', district: 'الرياض', city: 'الخرطوم', postal: '12241', cr_number: '1010000000', gln: '6281000000006' }, einvoicing: false })
  await a('PUT', '/settings', { po_approval_limit: 50000 * K })
  await a('PUT', '/settings/currency', { base: 'SDG', usd_rate: 3000 })
  await a('POST', '/currencies', { code: 'EUR', name: 'يورو', rate: 3280 })
  const cc: number[] = []
  for (const [code, name] of [['100', 'المبيعات'], ['200', 'الإنتاج'], ['300', 'الإدارة']]) cc.push(await add('/cost-centers', { code, name }))
  const acc = Object.fromEntries((await a('GET', '/lookups')).accounts.map((x: any) => [x.code, x.id]))
  const bank = acc['1102']
  await a('POST', '/journal', { date: start, memo: 'رأس المال المدفوع', lines: [{ account_id: bank, debit: 900000 * K }, { account_id: acc['3101'], credit: 900000 * K }] })

  const partner = (code: string, name: string, side: string, more: any = {}) => add('/partners', { code, name, currency: 'SDG', [`is_${side}`]: true, ...more })
  const customers = [await partner('C-001', 'فنادق الواحة', 'customer', { credit_limit: 400000 * K, phone: '0500000001' }), await partner('C-002', 'مكاتب الأفق', 'customer', { payment_days: 15 }), await partner('C-003', 'مدارس المستقبل', 'customer', { payment_days: 45 }), await partner('C-004', 'Harbor Interiors', 'customer', { currency: 'USD' })]
  const wood = await partner('S-001', 'مؤسسة الأخشاب الوطنية', 'supplier'), metal = await partner('S-002', 'مصنع المعادن الحديثة', 'supplier'), world = await partner('S-003', 'Euro Office GmbH', 'supplier', { currency: 'EUR' }), land = await partner('S-004', 'شركة العقارات المتحدة', 'supplier', { payment_days: 0 })
  const ENGLISH: Record<string, string> = { 'RM-WOOD': 'Beech board', 'RM-LEG': 'Metal legs (set)', 'RM-VAR': 'Varnish', 'FG-DESK': 'Executive desk', 'FG-TABLE': 'Meeting table', 'TR-CHAIR': 'Office chair', 'SV-INST': 'Installation', 'TR-POLISH': 'Wood polish 500 ml', 'KD-SHELF': 'Bookcase, knocked down (CKD)', 'KD-PANEL': 'Cabinet panels', 'KD-SCREW': 'Screw set', 'TR-LAMP': 'Smart desk lamp' }
  const product = (sku: string, name: string, type: string, uom: string, purchase_price: number, sale_price: number, more: any = {}) => add('/products', { sku, name, name_en: ENGLISH[sku], type, uom, purchase_price: Math.round(purchase_price * K), sale_price: Math.round(sale_price * K), tax_id: 1, ...more })
  const plank = await product('RM-WOOD', 'لوح خشب زان', 'raw', 'لوح', 85, 0, { supplier_id: wood, reorder_point: 80, reorder_qty: 150 })
  const leg = await product('RM-LEG', 'أرجل معدنية (طقم)', 'raw', 'طقم', 60, 0, { supplier_id: metal, reorder_point: 40, reorder_qty: 60 })
  const varnish = await product('RM-VAR', 'ورنيش', 'raw', 'لتر', 32, 0, { supplier_id: wood, reorder_point: 30, reorder_qty: 60 })
  const desk = await product('FG-DESK', 'مكتب تنفيذي', 'finished', 'قطعة', 0, 1690, { reorder_point: 5, reorder_qty: 15 })
  const table = await product('FG-TABLE', 'طاولة اجتماعات', 'finished', 'قطعة', 0, 2900, { reorder_point: 2, reorder_qty: 6 })
  const chair = await product('TR-CHAIR', 'كرسي مكتبي', 'goods', 'قطعة', 95, 690, { supplier_id: world, reorder_point: 25, reorder_qty: 60 })
  const install = await product('SV-INST', 'خدمة التركيب', 'service', 'زيارة', 0, 350)
  await a('PUT', '/warehouses/1', { ...(await a('GET', '/warehouses?q=MAIN')).rows[0], kind: 'depot' })
  await add('/warehouses', { code: 'SHOW', name: 'معرض البيع', kind: 'store', source_id: 1, address: 'الخرطوم' })
  const cut = await add('/work-centers', { code: 'WC-CUT', name: 'القص', hourly_rate: 55 * K }), asm = await add('/work-centers', { code: 'WC-ASM', name: 'التجميع', hourly_rate: 45 * K })
  await a('POST', '/boms', { product_id: desk, lines: [{ product_id: plank, qty: 3, scrap_pct: 5 }, { product_id: leg, qty: 1 }, { product_id: varnish, qty: 0.8 }], operations: [{ work_center_id: cut, name: 'قص الألواح', minutes: 40 }, { work_center_id: asm, name: 'تجميع وتشطيب', minutes: 75 }] })
  await a('POST', '/boms', { product_id: table, lines: [{ product_id: plank, qty: 7, scrap_pct: 5 }, { product_id: leg, qty: 2 }, { product_id: varnish, qty: 2 }], operations: [{ work_center_id: cut, name: 'قص الألواح', minutes: 70 }, { work_center_id: asm, name: 'تجميع وتشطيب', minutes: 120 }] })

  const dep: number[] = []
  for (const [i, name] of ['المبيعات والتسويق', 'المصنع', 'الإدارة العامة'].entries()) dep.push(await add('/departments', { name, cost_center_id: cc[i] }))
  const staff: number[] = []
  for (const [i, [name, d, job_title, basic]] of ([['نورة سالم', 0, 'مندوبة مبيعات', 7000], ['ياسر عمر', 0, 'مصمم داخلي', 9000], ['علي حسن', 1, 'مشرف إنتاج', 8000], ['سعيد جمال', 1, 'نجار', 4500], ['محمود طه', 1, 'فني تجميع', 4200], ['سارة المالكي', 2, 'مديرة مالية', 15000], ['ريم ناصر', 2, 'أخصائية موارد بشرية', 8000]] as [string, number, string, number][]).entries())
    staff.push(await add('/employees', { code: `E-${101 + i}`, name, department_id: dep[d], job_title, hire_date: addDays(start, -400 + i * 40), basic: basic * K, housing: basic / 4 * K, transport: 400 * K }))
  await add('/assets', { code: 'FA-001', name: 'خط قص آلي', category: 'آلات', acquired_on: addDays(start, 2), cost: 180000 * K, salvage: 20000 * K, life_months: 96, supplier_id: metal, external_ref: 'M-7781', tax_id: 1, cost_center_id: cc[1] })
  await add('/assets', { code: 'FA-002', name: 'شاحنة توصيل', category: 'مركبات', acquired_on: addDays(start, 5), cost: 95000 * K, salvage: 15000 * K, life_months: 60, supplier_id: metal, external_ref: 'M-7790', tax_id: 1, cost_center_id: cc[0] })
  for (const [code, amount] of [['5301', 110000], ['5303', 40000], ['5201', 800000]] as const) await a('POST', '/budgets', { year: Y, account_id: acc[code], amount: amount * K })
  const project = await add('/projects', { code: 'P-001', name: 'تأثيث مقر مكاتب الأفق', partner_id: customers[1], manager_id: staff[1], start_date: months[3] ? monthStart(...months[3]) : start, budget: 60000 * K, billing_rate: 220 * K })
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
    const rent = await a('POST', '/purchases/invoices', { partner_id: land, date: day(1), external_ref: `R-${y}-${m}`, lines: [{ description: `إيجار شهر ${m}`, account_id: acc['5301'], price: 9000 * K, tax_id: 1, cost_center_id: cc[2] }] })
    await settleDoc(rent, 'out', day(1))
    const b1 = past(2) && (await buy(wood, day(2), [{ product_id: plank, qty: 260 + k * 20 }, { product_id: varnish, qty: 90 }], `W-${y}${m}`))
    if (past(2)) await buy(metal, day(2), [{ product_id: leg, qty: 80 + k * 5 }], `L-${y}${m}`, k !== 5)
    if (past(3) && k % 2 === 0) await buy(world, day(3), [{ product_id: chair, qty: 130 }], `EU-${y}${m}`)
    if (past(7)) await make(desk, 34 + k * 3, day(7))
    if (past(8)) await make(table, 14 + k, day(8))
    if (past(12)) { const i = await sell(customers[0]!, day(12), [{ product_id: desk, qty: 16 + k * 2 }, { product_id: chair, qty: 20, discount: 5 }, { product_id: install, qty: 2 }]); if (k < 5 && past(28)) await settleDoc(i, 'in', day(28)) }
    if (past(15)) { const i = await sell(customers[1]!, day(15), [{ product_id: table, qty: 5 + k }, { product_id: chair, qty: 18 }]); if (k < 4 && past(27)) await settleDoc(i, 'in', day(27)) }
    if (past(18)) { const i = await sell(customers[2]!, day(18), [{ product_id: desk, qty: 12 + k }, { product_id: table, qty: 3 }]); if (k < 2) await settleDoc(i, 'in', cap(addDays(day(18), 40))) }
    if (past(20) && k % 2) { const i = await sell(customers[3]!, day(20), [{ product_id: table, qty: 4, price: 820 }]); if (k < 4) await settleDoc(i, 'in', cap(addDays(day(20), 25)), 2976 + k * 8) }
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
  // supply chain: batches with expiry, damage, a store replenished by transfer orders, a kit, a requisition and an open wave
  const madani = await add('/warehouses', { code: 'MED', name: 'فرع ود مدني', kind: 'store', source_id: 1, address: 'ود مدني' })
  const polish = await product('TR-POLISH', 'ملمّع خشب 500 مل', 'goods', 'عبوة', 14, 39, { supplier_id: world, track_lots: true, shelf_life_days: 540, pack_qty: 12, lead_time_days: 14, barcode: '6281000000014' })
  await a('POST', '/barcodes', { product_id: polish, code: '16281000000011', uom: 'كرتون', factor: 12 })
  const receive = async (lots: any[], date: string, ref: string) => {
    const o = await a('POST', '/purchases/orders', { partner_id: wood, warehouse_id: 1, date, expected_date: cap(addDays(date, 6)), lines: [{ product_id: polish, qty: lots.reduce((s, l) => s + l.qty, 0), price: 14 * K }] })
    await a('POST', `/purchases/orders/${o.id}/confirm`)
    const { lines } = await a('GET', `/purchases/orders/${o.id}`)
    await a('POST', `/purchases/orders/${o.id}/ship`, { date: cap(addDays(date, 5)), delivery_note: ref, lines: [{ order_line_id: lines[0].id, qty: lines[0].qty, lots }] })
    await a('POST', `/purchases/orders/${o.id}/invoice`, { date: cap(addDays(date, 5)), external_ref: ref })
  }
  await receive([{ code: 'PL-2401', expiry_date: addDays(today(), -4), qty: 72 }, { code: 'PL-2402', expiry_date: addDays(today(), 18), qty: 96 }], addDays(today(), -70), 'DN-501')
  await receive([{ code: 'PL-2403', expiry_date: addDays(today(), 400), qty: 240, damaged: 6 }], addDays(today(), -20), 'DN-544')
  for (const w of [2, 7, 13, 21, 30]) await sell(customers[w % 3]!, addDays(today(), -w), [{ product_id: polish, qty: 9 + (w % 4) }])
  for (const [warehouse_id, product_id, bin, min_qty, max_qty] of [[1, polish, 'A-01-2', 48, 240], [1, chair, 'B-02-1', 25, 90], [1, desk, 'C-01-1', 5, 15], [2, polish, 'S-1', 12, 36], [2, chair, 'S-2', 6, 12], [madani, polish, 'S-1', 12, 36], [madani, chair, 'S-2', 6, 12]] as const) await add('/site-products', { warehouse_id, product_id, bin, min_qty, max_qty })
  const sto = async (to_id: number, lines: any[]) => { const x = await add('/transfers', { from_id: 1, to_id, date: today(), expected_date: addDays(today(), 2), lines }); await a('POST', `/transfers/${x}/confirm`); return x }
  const arrived = await sto(2, [{ product_id: polish, qty: 24 }]), moving = await sto(madani, [{ product_id: polish, qty: 24 }, { product_id: chair, qty: 4 }])
  await a('POST', `/transfers/${arrived}/ship`, {}); await a('POST', `/transfers/${moving}/ship`, {})
  const [arrival] = (await a('GET', `/transfers/${arrived}`)).lines
  await a('POST', `/transfers/${arrived}/receive`, { lines: [{ line_id: arrival.id, qty: 23, damaged_qty: 1 }] })
  const kit = await product('KD-SHELF', 'خزانة كتب مفككة (CKD)', 'goods', 'طقم', 210, 480, { supplier_id: world }), [panel, screws] = [await product('KD-PANEL', 'ألواح خزانة', 'raw', 'مجموعة', 180, 0), await product('KD-SCREW', 'طقم براغي', 'raw', 'كيس', 30, 0)]
  await a('POST', '/boms', { product_id: kit, kind: 'kit', lines: [{ product_id: panel, qty: 1 }, { product_id: screws, qty: 2 }] })
  await a('POST', '/inventory/docs', { kind: 'opening', date: today(), warehouse_id: 1, lines: [{ product_id: kit, qty: 12, unit_cost: 210 }] })
  await a('POST', '/kd', { direction: 'disassemble', product_id: kit, warehouse_id: 1, qty: 4, date: today() })
  await a('POST', '/kd', { direction: 'assemble', product_id: kit, warehouse_id: 1, qty: 1, date: today() })
  const pr = await add('/requisitions', { warehouse_id: 1, date: today(), required_date: addDays(today(), 12), reason: 'تجهيز موسم المعارض', lines: [{ product_id: varnish, qty: 40, supplier_id: wood }, { product_id: leg, qty: 25, supplier_id: metal }] })
  await a('POST', `/requisitions/${pr}/submit`)
  for (const [c, priority, qty] of [[0, 2, 30], [2, 5, 18]] as const) { const o = await a('POST', '/sales/orders', { partner_id: customers[c], warehouse_id: 1, date: today(), priority, lines: [{ product_id: polish, qty }] }); if ((await a('POST', `/sales/orders/${o.id}/confirm`)).status === 'pending') await cfo('POST', `/sales/orders/${o.id}/approve`) }
  await a('POST', '/waves', { warehouse_id: 1, date: today() })
  // work left open on purpose so that every department has something to do
  const big = await a('POST', '/sales/orders', { partner_id: customers[1], warehouse_id: 1, date: today(), expected_date: addDays(today(), 14), lines: [{ product_id: desk, qty: 120 }, { product_id: table, qty: 40 }] })
  await a('POST', `/sales/orders/${big.id}/confirm`)
  const po = await a('POST', '/purchases/orders', { partner_id: wood, warehouse_id: 1, date: today(), lines: [{ product_id: plank, qty: 700 }] })
  await a('POST', `/purchases/orders/${po.id}/confirm`)
  await a('POST', '/leaves', { employee_id: staff[3], type: 'annual', from_date: addDays(today(), 10), to_date: addDays(today(), 14), reason: 'إجازة عائلية' })
  for (const [title, company, stage, probability, expected_value] of [['تجهيز فرع ود مدني', 'مقاهي السحاب', 'proposal', 60, 85000], ['أثاث قاعات تدريب', 'أكاديمية رواد', 'qualified', 35, 140000], ['مكاتب المقر الجديد', 'بنك النيل الرقمي', 'negotiation', 75, 320000], ['استفسار كراسي', 'عيادات الشفاء', 'new', 10, 18000]]) await a('POST', '/opportunities', { title, company, stage, probability, expected_value: Number(expected_value) * K, expected_close: addDays(today(), 30) })

  // sourcing: a price list, a supplier contract, a quotation round and freight on an import
  const retail = await add('/price-lists', { name: 'أسعار المعرض (شاملة الضريبة)', currency: 'SDG', includes_tax: true, lines: [{ product_id: chair, price: 749 * K }, { product_id: chair, min_qty: 10, price: 699 * K }, { product_id: polish, price: 45 * K }, { product_id: desk, price: 1899 * K }] })
  const contract = await add('/contracts', { partner_id: metal, start_date: today(), end_date: addDays(today(), 365), currency: 'SDG', notes: 'توريد سنوي', lines: [{ product_id: leg, price: 57 * K, committed_qty: 600 }, { product_id: leg, min_qty: 100, price: 54 * K }] })
  await cfo('POST', `/contracts/${contract}/activate`)
  const steel = await partner('S-005', 'Gulf Steel Works', 'supplier', { currency: 'USD' })
  const rfq = await add('/rfqs', { warehouse_id: 1, due_date: addDays(today(), 7), notes: 'التسليم على دفعتين', suppliers: [metal, steel, wood], lines: [{ product_id: leg, qty: 200 }, { product_id: varnish, qty: 80 }] })
  const [q1, q2] = (await a('GET', `/rfqs/${rfq}`)).lines.map((l: any) => l.id)
  await a('POST', `/rfqs/${rfq}/quote`, { partner_id: metal, currency: 'SDG', lead_days: 7, prices: [{ rfq_line_id: q1, price: 56 * K }, { rfq_line_id: q2, price: 35 * K }] })
  await a('POST', `/rfqs/${rfq}/quote`, { partner_id: steel, currency: 'USD', lead_days: 21, valid_until: addDays(today(), 30), prices: [{ rfq_line_id: q1, price: 13.9 }] })
  const [import1] = (await a('GET', '/landed-costs/receipts')).filter((r: any) => r.partner === 'Euro Office GmbH')
  await a('POST', '/landed-costs', { memo: 'شحن بحري وتخليص', amount: 2400 * K, shipments: [import1.id] })
  await a('POST', '/purchases/invoices', { partner_id: land, date: today(), external_ref: 'FRT-118', lines: [{ description: 'شحن بحري وتخليص', account_id: acc['2117'], price: 2400 * K, tax_id: 1 }] })
  // serial numbers, bins, quality and a carrier
  const lamp = await product('TR-LAMP', 'مصباح مكتبي ذكي', 'goods', 'قطعة', 140, 320, { supplier_id: world, track_serials: true, weight: 1.4, barcode: '6281000000021' })
  const order = async (partner_id: number, lines: any[]) => { const o = await a('POST', '/purchases/orders', { partner_id, warehouse_id: 1, date: today(), lines }); if ((await a('POST', `/purchases/orders/${o.id}/confirm`)).status === 'pending') await cfo('POST', `/purchases/orders/${o.id}/approve`); return a('GET', `/purchases/orders/${o.id}`) }
  const lo = await order(wood, [{ product_id: lamp, qty: 24 }])
  await a('POST', `/purchases/orders/${lo.id}/ship`, { delivery_note: 'DN-601', lines: [{ order_line_id: lo.lines[0].id, qty: 24, lots: Array.from({ length: 24 }, (_, i) => ({ code: `LMP-${String(1001 + i)}`, qty: 1 })) }] })
  for (const [warehouse_id, aisle, bays, levels] of [[1, 'A', 4, 3], [1, 'B', 3, 3], [2, 'S', 2, 2]]) await a('POST', '/bins/generate', { warehouse_id, aisle, bays, levels })
  const bins = Object.fromEntries((await a('GET', '/bins?warehouse_id=1&limit=100')).rows.map((b: any) => [b.code, b.id])), waiting = await a('GET', '/putaway?warehouse_id=1')
  const shelf = (p: number, bin: string, lines = 99) => waiting.filter((x: any) => x.product_id === p).slice(0, lines).map((x: any) => ({ product_id: p, lot_id: x.lot_id, to_bin_id: bins[bin], qty: x.qty }))
  await a('POST', '/putaway', { warehouse_id: 1, lines: [...shelf(polish, 'A-01-2'), ...shelf(chair, 'B-02-1'), ...shelf(lamp, 'A-02-1', 16)] })
  await a('POST', '/quality/plans', { product_id: varnish, sampling: 'fixed', sample_value: 3, lines: [{ name: 'اللزوجة', kind: 'measure', min: 85, max: 95, unit: 'KU' }, { name: 'سلامة العبوة', kind: 'pass' }] })
  for (const [n, done] of [[60, true], [45, false]] as const) {
    const o = await order(wood, [{ product_id: varnish, qty: n }])
    await a('POST', `/purchases/orders/${o.id}/ship`, {})
    if (!done) continue
    const { id } = (await a('GET', '/quality/inspections?status=open')).rows[0], { results } = await a('GET', `/quality/inspections/${id}`)
    await a('POST', `/quality/inspections/${id}/decide`, { accepted_qty: n, results: results.map((r: any) => (r.kind === 'measure' ? { id: r.id, low: 88, high: 92 } : { id: r.id, failed: 0 })) })
  }
  const carrier = await add('/carriers', { code: 'FAST', name: 'الناقل السريع', phone: '920000000', tracking_url: 'https://example.com/track?id={no}' })
  const dn = (await a('GET', '/shipments?kind=delivery&limit=2')).rows
  for (const [i, s] of dn.entries()) { const p = await a('POST', `/shipments/${s.id}/parcels`, { carrier_id: carrier, boxes: 2 + i, weight: 34, cost: 60 * K, tracking_no: `FS${88120 + i}` }); await a('POST', `/parcels/${p.id}/status`, { status: 'shipped' }); if (i) await a('POST', `/parcels/${p.id}/status`, { status: 'delivered' }) }
  // the showroom till
  const walkin = await partner('C-000', 'عميل نقدي', 'customer', { payment_days: 0 })
  const till = await add('/pos/registers', { code: 'POS-1', name: 'كاشير المعرض', warehouse_id: 2, customer_id: walkin, cash_account_id: acc['1101'], card_account_id: bank, price_list_id: retail })
  const cashier = await as('sales'), shift = await cashier('POST', '/pos/sessions', { register_id: till, opening_cash: 500 * K })
  for (const [lines, card] of [[[{ product_id: polish, qty: 2 }], 0], [[{ product_id: chair, qty: 1 }], 749], [[{ product_id: polish, qty: 1 }, { product_id: chair, qty: 1 }], 500]] as const) await cashier('POST', '/pos/sales', { session_id: shift.id, lines, card: card * K, tendered: 500 * K })
  // a delivery that is prepared but has not left yet: VL02N changes it, then goods issue is posted
  const next = await a('POST', '/sales/orders', { partner_id: customers[1], warehouse_id: 1, date: today(), lines: [{ product_id: chair, qty: 6 }, { product_id: polish, qty: 4 }] })
  if ((await a('POST', `/sales/orders/${next.id}/confirm`)).status === 'pending') await cfo('POST', `/sales/orders/${next.id}/approve`)
  await a('POST', '/deliveries', { order_id: next.id, contact: 'مشرف الاستلام', phone: '0550000000', notes: 'التسليم قبل الظهر' })
  // treasury: an advance, a bank statement partly matched, and foreign balances at last month's end
  await a('POST', '/payments', { direction: 'in', partner_id: customers[1], date: today(), bank_account_id: bank, currency: 'SDG', amount: 15000 * K, advance: true, reference: 'دفعة مقدمة' })
  const booked = (await a('GET', `/bank/ledger?account_id=${bank}`)).filter((l: any) => l.payment).slice(0, 14)
  await a('POST', '/bank/import', { account_id: bank, content: ['Date,Description,Reference,Amount', ...booked.map((l: any) => `${l.date},${l.payment} ${l.partner},${l.payment},${l.amount}`), `${today()},رسوم إدارة الحساب,,${-57.5 * K}`, `${today()},إيداع نقدي غير معروف,,${1200 * K}`].join('\n') })
  const lastEnd = addDays(monthStart(Y, M), -1)
  if ((await a('GET', `/fx/exposure?date=${lastEnd}`)).length) await cfo('POST', '/fx/revaluations', { date: lastEnd, rates: { EUR: 3344 } }).catch(() => {})
  // what the staff would be owed if they left
  await cfo('POST', '/eos/provision', { year: Number(lastEnd.slice(0, 4)), month: Number(lastEnd.slice(5, 7)) })

  // what repeats: support contracts to customers, and the insurance paid for a year
  const support = await add('/subscriptions', { name: 'صيانة أثاث شهرية', partner_id: customers[0], start_date: addDays(monthStart(Y, M), -1), every: 1, lines: [{ description: 'زيارة صيانة شهرية', account_id: acc['4102'], qty: 1, price: 1200 * K, tax_id: 1 }] })
  await a('POST', '/subscriptions/run', { date: today(), id: support })
  await add('/subscriptions', { name: 'تأجير كراسي قاعة التدريب', partner_id: customers[1], start_date: today(), every: 3, end_date: addDays(today(), 364), lines: [{ description: 'إيجار ربع سنوي', account_id: acc['4102'], qty: 20, price: 90 * K, tax_id: 1 }] })
  await add('/recurring-entries', { name: 'إطفاء تأمين المعرض', start_date: today(), every: 1, lines: [{ account_id: acc['5304'], debit: 500 * K }, { account_id: acc['1150'], credit: 500 * K }] })
  // maintenance and customer service
  const saw = await add('/equipment', { code: 'CNC-1', name: 'ماكينة قص الأخشاب', location: 'المصنع', serial: 'SN-77120', every_days: 90, next_service: addDays(today(), 3) }), van = await add('/equipment', { code: 'VAN-1', name: 'شاحنة التوصيل', location: 'الخرطوم', serial: 'أ ب ج 1234', every_days: 60, next_service: addDays(today(), -4) })
  const job = await a('POST', '/work-orders', { equipment_id: saw, kind: 'repair', date: addDays(today(), -9), description: 'صوت غير طبيعي عند القص، استبدال وتشحيم', employee_id: staff[2] })
  await a('POST', `/work-orders/${job.id}/complete`, { date: addDays(today(), -8), hours: 3, downtime: 5, notes: 'استُبدلت القطعة التالفة وعادت الماكينة للعمل', warehouse_id: 1, parts: [{ product_id: varnish, qty: 1 }] })
  await a('POST', '/work-orders', { equipment_id: van, kind: 'preventive', date: today(), description: 'تغيير الزيت والفلاتر وفحص الإطارات', employee_id: staff[1] })
  // reservations: spare parts for the van, consumables for the plant, one partly issued
  const repair = (await a('GET', '/work-orders?status=open')).rows[0]
  await a('POST', '/reservations', { purpose: 'maintenance', work_order_id: repair.id, warehouse_id: 1, need_date: addDays(today(), 2), recipient: 'ورشة الصيانة', lines: [{ product_id: varnish, qty: 1 }] })
  const used = await a('POST', '/reservations', { purpose: 'cost_center', cost_center_id: cc[1], warehouse_id: 1, need_date: addDays(today(), 1), recipient: 'مشرف المصنع', notes: 'مستهلكات خط القص', lines: [{ product_id: varnish, qty: 4 }] })
  await a('POST', `/reservations/${used.id}/issue`, { lines: [{ reservation_line_id: (await a('GET', `/reservations/${used.id}`)).lines[0].id, qty: 1.5 }] })
  // goods still on their way in, so that the goods movement screen has work waiting
  for (const [partner_id, days, lines] of [[world, 1, [{ product_id: polish, qty: 48, price: 3.4 }]], [wood, 3, [{ product_id: varnish, qty: 40 }, { product_id: plank, qty: 60 }]]] as const) {
    const o = await a('POST', '/purchases/orders', { partner_id, warehouse_id: 1, date: today(), expected_date: addDays(today(), days), lines })
    if ((await a('POST', `/purchases/orders/${o.id}/confirm`)).status === 'pending') await cfo('POST', `/purchases/orders/${o.id}/approve`)
  }
  await add('/production', { product_id: table, qty: 4, warehouse_id: 1, date: today(), due_date: addDays(today(), 5) })
  const running = await add('/production', { product_id: desk, qty: 6, warehouse_id: 1, date: today(), due_date: addDays(today(), 2) }); await a('POST', `/production/${running}/issue`, { date: today() })
  await a('POST', '/reservations', { purpose: 'transfer', to_warehouse_id: 2, warehouse_id: 1, need_date: addDays(today(), 1), recipient: 'مشرف المعرض', notes: 'عرض موسم الخريف', lines: [{ product_id: desk, qty: 2 }] })
  await sto(2, [{ product_id: desk, qty: 3 }])
  const agents = await a('GET', '/tickets/agents'), rep = agents.find((x: any) => x.name === USERS.find(([u]) => u === 'sales')![1])?.id
  for (const [subject, partner_id, priority, note, end] of [['كرسي بذراع مرتخية', customers[0], 'high', 'حُدد موعد زيارة الفني', ''], ['طلب فاتورة معدلة', customers[1], 'normal', 'أُرسلت الفاتورة', 'solved'], ['استفسار عن موعد التسليم', customers[2], 'urgent', '', '']] as const) {
    const x = await a('POST', '/tickets', { subject, partner_id, priority, assignee_id: rep ?? null, description: subject })
    if (note) await a('POST', `/tickets/${x.id}/note`, { body: note })
    if (end) await a('POST', `/tickets/${x.id}/status`, { status: end, rating: 5 })
  }
  const trip = await a('POST', '/claims', { employee_id: staff[0], purpose: 'زيارة عميل في ود مدني', date: addDays(today(), -6), lines: [{ date: addDays(today(), -6), description: 'تذكرة طيران', account_id: acc['5304'], amount: 690 * K, tax: 90 * K }, { date: addDays(today(), -6), description: 'سيارة أجرة', account_id: acc['5304'], amount: 85 * K }] })
  await cfo('POST', `/claims/${trip.id}/decide`, { approve: true })
  await a('POST', '/claims', { employee_id: staff[1], purpose: 'أدوات مكتبية', date: today(), lines: [{ date: today(), description: 'أحبار وورق', account_id: acc['5304'], amount: 230 * K, tax: 30 * K }] })
  await a('POST', '/saved-reports', { name: 'المبيعات الشهرية', shared: true, definition: { source: 'sales', group: ['date'], values: [{ key: 'net', how: 'sum' }, { key: 'number', how: 'count' }] } })
  // invented certificates: one in order, one about to expire, one that fails the tests
  const cert = (number: string, standard: string, edition: number, partner_id: number | null, from: number, days: number, more: any = {}) => add('/certificates', { number, standard, edition, partner_id, issuer: 'جهة منح تجريبية', accreditor: 'جهة اعتماد تجريبية', issued_on: addDays(today(), -from), expires_on: addDays(today(), days - from), scope: 'تصنيع الأثاث المكتبي وتوريده', notes: 'بيان تجريبي', ...more })
  await cert('DEMO-QMS-001', 'ISO 9001', 2015, null, 400, 1095, { last_audit_on: addDays(today(), -40) }); await cert('DEMO-EMS-114', 'ISO 14001', 2015, wood, 1055, 1095, { last_audit_on: addDays(today(), -330) }); await cert('DEMO-X-77', 'ISO 9001', 2008, metal, 200, 1825, { issuer: 'ISO', accreditor: null })
  // the owner's own money, which only this user can see
  const cashbox = await add('/me/wallets', { name: 'النقد', kind: 'cash', opening: 1200 * K }), salary = await add('/me/wallets', { name: 'حساب الراتب', kind: 'bank', opening: 18500 * K })
  for (const back of [2, 1, 0]) {
    const on = (d: number) => { const x = addDays(addDays(monthStart(Y, M), -28 * back).slice(0, 8) + '01', d); return x > today() ? today() : x }
    await a('POST', '/me/entries', { kind: 'income', wallet_id: salary, category: 'راتب', amount: 14000 * K, date: on(0) })
    for (const [category, amount, d, w] of [['سكن', 4000, 1, salary], ['طعام', 1450 + 90 * back, 6, cashbox], ['مواصلات', 520, 9, salary], ['ترفيه', 300 + 60 * back, 14, salary]] as const) await a('POST', '/me/entries', { kind: 'expense', wallet_id: w, category, amount: amount * K, date: on(d) })
    await a('POST', '/me/entries', { kind: 'transfer', wallet_id: salary, to_wallet_id: cashbox, amount: 1500 * K, date: on(2) })
  }
  const goal = await add('/me/goals', { name: 'رحلة العائلة', target: 15000 * K, due_date: addDays(today(), 200) })
  await a('POST', `/me/goals/${goal}/save`, { wallet_id: salary, amount: 6000 * K })
  await a('POST', '/me/debts', { person: 'سالم', direction: 'lent', amount: 800 * K, wallet_id: salary, due_date: addDays(today(), 12) })
  for (const [name, amount, d] of [['الإنترنت', 287.5, 4], ['الكهرباء', 340, 9]] as const) await add('/me/bills', { name, category: 'فواتير', amount: Math.round(amount * K), wallet_id: salary, every: 'month', next_date: addDays(today(), d) })
  await add('/me/budgets', { category: 'طعام', amount: 1500 * K })
  await add('/me/tasks', { title: 'تجديد رخصة القيادة', due_date: addDays(today(), 20) })

  // office hospitality goods that go out on trucks: city routes every day, and longer trips to other regions
  const food = await partner('S-006', 'مؤسسة ضيافة المكاتب', 'supplier'), goods: [number, number][] = []
  for (const [sku, name, name_en, uom, buy, sell, crate_qty, pallet_qty, days] of [['HS-WATER', 'ماء شرب 330 مل (كرتون)', 'Drinking water 330 ml (carton)', 'كرتون', 9, 14, 0, 60, 0], ['HS-MILK', 'حليب طازج 1 لتر', 'Fresh milk 1 L', 'علبة', 4.2, 6, 12, 480, 9], ['HS-JUICE', 'عصير برتقال 1 لتر', 'Orange juice 1 L', 'علبة', 5.5, 8.5, 12, 480, 20], ['HS-DATES', 'تمر سكري 500 جم', 'Sukkari dates 500 g', 'علبة', 11, 18, 24, 0, 300], ['HS-COFFEE', 'قهوة عربية 250 جم', 'Arabic coffee 250 g', 'علبة', 16, 26, 24, 0, 0]] as const)
    goods.push([await product(sku, name, 'goods', uom, buy, sell, { name_en, supplier_id: food, crate_qty, pallet_qty, ...(days && { track_lots: true, shelf_life_days: days }) }), days])
  const [water, milk, juice, dates, coffee] = goods.map(([id]) => id) as [number, number, number, number, number]
  for (const [ago, share] of [[8, 1], [3, 1.5]] as const) {
    const on = addDays(today(), -ago), o = await a('POST', '/purchases/orders', { partner_id: food, warehouse_id: 1, date: on, expected_date: on, lines: goods.map(([product_id], i) => ({ product_id, qty: [500, 720, 480, 240, 200][i]! * share, price: [7200, 3360, 4400, 8800, 12800][i] })) })
    await a('POST', `/purchases/orders/${o.id}/confirm`)
    const { lines } = await a('GET', `/purchases/orders/${o.id}`)
    await a('POST', `/purchases/orders/${o.id}/ship`, { date: on, delivery_note: `DN-7${ago}`, lines: lines.map((l: any) => { const days = goods.find(([id]) => id === l.product_id)![1]; return { order_line_id: l.id, qty: l.qty, ...(days && { lots: [{ code: `H${on.slice(5).replace('-', '')}-${String(l.product_id)}`, expiry_date: addDays(on, days), qty: Number(l.qty) }] }) } }) })
    await a('POST', `/purchases/orders/${o.id}/invoice`, { date: on, external_ref: `HS-7${ago}` })
  }
  const route = async (code: string, name: string, name_en: string, kind: string, region: string, salesperson: string, sales_code: string, driver: string, track_no: string, more: any) => add('/ship-routes', { code, name, name_en, kind, region, salesperson, sales_code, driver, track_no, truck: kind === 'daily' ? '4 TON' : '12 TON', division: kind === 'daily' ? 'DD' : 'ST', warehouse_id: 1, cash_account_id: acc['1101'], cost_center_id: cc[0], ...more })
  const custody = async (code: string, name: string) => partner(code, name, 'customer', { payment_days: 7 })
  const north = await route('R-01', 'بحري', 'Bahri', 'daily', 'ولاية الخرطوم', 'Yasser Osman', 'S-11', 'Munir Hassan', '4471', { customer_id: await custody('V-01', 'عهدة خط بحري') }), east = await route('R-02', 'أم درمان', 'Omdurman', 'daily', 'ولاية الخرطوم', 'Badr Eldin Ali', 'S-12', 'Reda Salem', '4482', { customer_id: await custody('V-02', 'عهدة خط أم درمان') }), south = await route('R-03', 'جنوب الخرطوم', 'South Khartoum', 'daily', 'ولاية الخرطوم', 'Faisal Idris', 'S-13', 'Omar Naji', '4493', { customer_id: await custody('V-03', 'عهدة خط جنوب الخرطوم') })
  const portSudan = await route('T-PZU', 'بورتسودان', 'Port Sudan', 'state', 'ولاية البحر الأحمر', 'Sami Abdalla', 'S-21', 'Jamal Fathi', '9031', { customer_id: await partner('C-010', 'موزع ولاية البحر الأحمر', 'customer', { payment_days: 30 }), days: 1 }), gezira = await route('T-MED', 'ود مدني', 'Wad Madani', 'state', 'ولاية الجزيرة', 'Sami Abdalla', 'S-21', 'Waleed Anwar', '9042', { to_warehouse_id: madani, days: 2, cash_account_id: null })
  const haul = async (route_id: number, ago: number, take: number[], back: [number, number, number, number][] | null, cash?: number) => { // back: product, returned, damaged, perished
    const date = addDays(today(), -ago), items = [water, milk, juice, dates, coffee], bill = await a('POST', '/ship-bills', { route_id, date, carry: ago < 4, checker: 'Majed', lines: items.flatMap((product_id, i) => (take[i] ? [{ product_id, request_qty: take[i] }] : [])) })
    if (back) await a('POST', `/ship-bills/${bill.id}/load`, {})
    if (!back?.length) return bill.id
    const { crates_out } = await a('GET', `/ship-bills/${bill.id}`)
    await a('POST', `/ship-bills/${bill.id}/back`, { date, crates_back: Math.max(0, crates_out - 2), crates_damaged: 1, lines: back.map(([i, r, damage, perished]) => ({ product_id: items[i], return: r, damage, perished })) })
    await a('POST', `/ship-bills/${bill.id}/settle`, { date, ...(cash && { cash: cash * K }) })
    return bill.id
  }
  await haul(north, 5, [40, 96, 60, 24, 12], [[1, 8, 2, 0], [2, 4, 0, 0]], 1500); await haul(east, 5, [36, 72, 48, 0, 24], [[1, 6, 0, 3], [0, 2, 1, 0]], 1200); await haul(south, 5, [30, 84, 36, 24, 0], [[2, 0, 1, 0], [1, 5, 0, 0]], 900)
  await haul(gezira, 4, [120, 0, 96, 48, 48], [[2, 0, 3, 0]])
  await haul(north, 2, [44, 108, 60, 0, 24], [[1, 12, 1, 0], [0, 3, 0, 0]], 1700); await haul(east, 2, [30, 84, 48, 24, 12], [[1, 9, 0, 2], [2, 5, 1, 0]], 1300); await haul(south, 2, [38, 96, 36, 0, 12], [[1, 4, 2, 0]], 1100)
  await haul(portSudan, 1, [100, 120, 96, 48, 24], []); await haul(north, 0, [42, 96, 60, 24, 12], []); await haul(east, 0, [34, 84, 48, 0, 24], null); await haul(south, 0, [32, 84, 36, 24, 12], null); await haul(gezira, 0, [100, 0, 84, 48, 36], null)

  const bad = (await a('GET', '/reports/integrity')).filter((r: any) => !r.ok)
  if (bad.length) throw new Error(`Demo data does not reconcile: ${JSON.stringify(bad)}`)
  console.log(`\nDemo company ready; all ledgers reconcile.\nPassword for every demo user: ${PASSWORD}\n${USERS.map(([u, , r]) => `  ${u}@example.com (role ${r})`).join('\n')}`)
  await app.close()
}

if (import.meta.main) {
  await fill(process.env.DEMO_PASSWORD ?? randomBytes(6).toString('base64url') + '-demo')
  await db.end()
}
