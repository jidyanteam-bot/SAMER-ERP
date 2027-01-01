import type { Tx } from './db.ts'

type T = 'asset' | 'liability' | 'equity' | 'income' | 'expense'
// code, Arabic, English, type, flags: g = group, b = bank, c = control
const CHART: [string, string, string, T, string?][] = [
  ['1', 'الأصول', 'Assets', 'asset', 'g'],
  ['11', 'الأصول المتداولة', 'Current assets', 'asset', 'g'],
  ['1101', 'الصندوق', 'Cash on hand', 'asset', 'b'],
  ['1102', 'البنك', 'Bank', 'asset', 'b'],
  ['1110', 'الذمم المدينة', 'Accounts receivable', 'asset', 'c'],
  ['1115', 'تقييم أرصدة العملات الأجنبية', 'Foreign currency revaluation', 'asset'],
  ['1120', 'ضريبة المدخلات', 'Input VAT', 'asset'],
  ['1130', 'مخزون بضائع', 'Inventory – goods', 'asset', 'c'],
  ['1131', 'مخزون مواد خام', 'Inventory – raw materials', 'asset', 'c'],
  ['1132', 'مخزون إنتاج تام', 'Inventory – finished goods', 'asset', 'c'],
  ['1140', 'إنتاج تحت التشغيل', 'Work in progress', 'asset', 'c'],
  ['1150', 'مصروفات مدفوعة مقدماً', 'Prepaid expenses', 'asset'],
  ['12', 'الأصول الثابتة', 'Fixed assets', 'asset', 'g'],
  ['1201', 'الأصول الثابتة – التكلفة', 'Fixed assets – cost', 'asset', 'c'],
  ['1209', 'مجمع الإهلاك', 'Accumulated depreciation', 'asset', 'c'],
  ['2', 'الالتزامات', 'Liabilities', 'liability', 'g'],
  ['2110', 'الذمم الدائنة', 'Accounts payable', 'liability', 'c'],
  ['2115', 'بضاعة مستلمة غير مفوترة', 'Goods received not invoiced', 'liability', 'c'],
  ['2117', 'تكاليف شراء إضافية تحت التوزيع', 'Landed cost clearing', 'liability'],
  ['2120', 'ضريبة المخرجات', 'Output VAT', 'liability'],
  ['2130', 'رواتب مستحقة', 'Salaries payable', 'liability', 'c'],
  ['2135', 'مستحقات الموظفين عن المصروفات', 'Employee expenses payable', 'liability', 'c'],
  ['2140', 'تأمينات اجتماعية مستحقة', 'Social insurance payable', 'liability'],
  ['2150', 'مخصص مكافأة نهاية الخدمة', 'End of service provision', 'liability', 'c'],
  ['2200', 'قروض', 'Loans', 'liability'],
  ['3', 'حقوق الملكية', 'Equity', 'equity', 'g'],
  ['3101', 'رأس المال', 'Share capital', 'equity'],
  ['3201', 'أرباح مبقاة', 'Retained earnings', 'equity'],
  ['3301', 'أرصدة افتتاحية', 'Opening balances', 'equity'],
  ['4', 'الإيرادات', 'Income', 'income', 'g'],
  ['4101', 'مبيعات بضائع', 'Sales of goods', 'income'],
  ['4102', 'إيرادات خدمات', 'Service revenue', 'income'],
  ['4109', 'مردودات المبيعات', 'Sales returns', 'income'],
  ['4201', 'إيرادات أخرى', 'Other income', 'income'],
  ['5', 'المصروفات', 'Expenses', 'expense', 'g'],
  ['5101', 'تكلفة البضاعة المباعة', 'Cost of goods sold', 'expense'],
  ['5102', 'فروق أسعار الشراء', 'Purchase price variance', 'expense'],
  ['5103', 'فروق وتسويات المخزون', 'Inventory adjustments', 'expense'],
  ['5104', 'تكاليف صناعية محمّلة', 'Manufacturing cost absorbed', 'expense'],
  ['5105', 'خدمات مشتراة', 'Purchased services', 'expense'],
  ['5106', 'خسائر بضاعة تالفة', 'Damaged goods', 'expense'],
  ['5107', 'خسائر بضاعة منتهية الصلاحية', 'Expired goods', 'expense'],
  ['5108', 'عجز بضاعة بالطريق', 'Goods lost in transit', 'expense'],
  ['5201', 'رواتب وأجور', 'Salaries and wages', 'expense'],
  ['5202', 'تأمينات اجتماعية', 'Social insurance', 'expense'],
  ['5203', 'عمالة المشاريع', 'Project labour', 'expense'],
  ['5204', 'أجور محمّلة على المشاريع', 'Labour charged to projects', 'expense'],
  ['5205', 'مكافأة نهاية الخدمة', 'End of service expense', 'expense'],
  ['5301', 'إيجارات', 'Rent', 'expense'],
  ['5302', 'كهرباء ومياه واتصالات', 'Utilities', 'expense'],
  ['5303', 'تسويق وإعلان', 'Marketing', 'expense'],
  ['5304', 'مصروفات إدارية', 'Office and administration', 'expense'],
  ['5305', 'عجز وزيادة الصندوق', 'Cash over and short', 'expense'],
  ['5306', 'رسوم بنكية', 'Bank charges', 'expense'],
  ['5307', 'صيانة وإصلاح', 'Repairs and maintenance', 'expense'],
  ['5308', 'مواد ومستلزمات مستهلكة', 'Materials and supplies consumed', 'expense'],
  ['5401', 'مصروف الإهلاك', 'Depreciation', 'expense'],
  ['5402', 'أرباح وخسائر استبعاد الأصول', 'Gain/loss on asset disposal', 'expense'],
  ['5501', 'فروق عملة', 'Exchange differences', 'expense'],
  ['5502', 'فروق عملة غير محققة', 'Unrealised exchange differences', 'expense'],
]
const MAP: Record<string, string> = {
  receivable: '1110', payable: '2110', tax_input: '1120', tax_output: '2120', inventory_goods: '1130', inventory_raw: '1131', inventory_finished: '1132', wip: '1140', grni: '2115',
  asset_cost: '1201', asset_accumulated: '1209', depreciation_expense: '5401', asset_disposal: '5402', salaries: '5201', social_expense: '5202', salaries_payable: '2130', social_payable: '2140',
  revenue_goods: '4101', revenue_services: '4102', sales_returns: '4109', cogs: '5101', price_variance: '5102', inventory_adjustment: '5103', damage_loss: '5106', expired_loss: '5107', transit_loss: '5108', manufacturing_absorbed: '5104', service_expense: '5105',
  project_labour: '5203', labour_absorbed: '5204', fx_difference: '5501', fx_revaluation: '1115', fx_unrealised: '5502', landed_clearing: '2117', eos_provision: '2150', eos_expense: '5205', cash_difference: '5305', retained_earnings: '3201', opening_equity: '3301', staff_payable: '2135', maintenance_expense: '5307', consumption_expense: '5308',
}
const all = (...m: string[]) => m.flatMap((x) => [`${x}:read`, `${x}:write`, `${x}:approve`])
const read = (...m: string[]) => m.map((x) => `${x}:read`)
export const ROLES: [string, string, string[]][] = [
  ['مدير النظام', 'Administrator', ['*']],
  ['مدير مالي', 'Finance manager', [...all('finance', 'assets'), 'partners:write', 'purchase:approve', 'purchase:write', 'sales:approve', 'hr:approve', 'inventory:approve', ...read('partners', 'sales', 'purchase', 'inventory', 'manufacturing', 'hr', 'projects')]],
  ['محاسب', 'Accountant', ['finance:read', 'finance:write', 'assets:read', 'assets:write', 'partners:read', 'partners:write', 'sales:read', 'purchase:read', 'purchase:write', 'inventory:read']],
  ['مندوب مبيعات', 'Sales representative', ['sales:read', 'sales:write', 'crm:read', 'crm:write', 'partners:read', 'partners:write', 'inventory:read']],
  ['مسؤول مشتريات', 'Buyer', ['purchase:read', 'purchase:write', 'partners:read', 'partners:write', 'inventory:read', 'manufacturing:read']],
  ['أمين مستودع', 'Storekeeper', ['inventory:read', 'inventory:write', 'sales:read', 'purchase:read']],
  ['مشرف إنتاج', 'Production supervisor', ['manufacturing:read', 'manufacturing:write', 'inventory:read', 'purchase:read', 'purchase:write']],
  ['موارد بشرية', 'HR officer', ['hr:read', 'hr:write']],
  ['مدير مشاريع', 'Project manager', [...all('projects'), 'partners:read', 'sales:read', 'sales:write']],
]

/** The currencies books can be kept in; the first is what a new company starts with. */
export const BASES = { SDG: 'جنيه سوداني', USD: 'دولار أمريكي' }
const NAMES: Record<string, string> = { ...BASES, SAR: 'ريال سعودي' }

/** Minimum data for an empty company, including its first administrator. */
export async function bootstrap(sql: Tx, o: { email: string; name: string; password_hash: string; currency: string; company: string }) {
  const settings: Record<string, any> = {
    company: { name: o.company, tax_number: '', address: '', phone: '' }, base_currency: o.currency, four_eyes: true, po_approval_limit: 50000,
    price_tolerance_pct: 5, insurance_employee_pct: 9.75, insurance_employer_pct: 11.75, overtime_factor: 1.5,
    einvoicing: false, email_notifications: false, smtp: { host: '', port: 587, secure: false, user: '', from: '' },
    print: { paper: 'A4', lang: 'screen', footer: '', terms: '', signatures: true, logo: true },
  }
  for (const [key, value] of Object.entries(settings)) await sql`insert into settings values (${key}, ${sql.json(value)})`
  for (const [name, name_en, permissions] of ROLES) await sql`insert into roles ${sql({ name, name_en, permissions })}`
  await sql`insert into users (email, name, password_hash, role_id) values (${o.email}, ${o.name}, ${o.password_hash}, 1)`
  await sql`insert into currencies ${sql([{ code: o.currency, name: NAMES[o.currency] ?? o.currency, rate: '1' }])}`
  await sql`insert into taxes ${sql([{ name: 'ضريبة القيمة المضافة 15%', rate: '15' }, { name: 'صفرية 0%', rate: '0' }])}`
  const ids = new Map<string, number>()
  for (const [code, name, name_en, type, f = ''] of CHART) {
    const parent = [...ids.keys()].filter((k) => code.startsWith(k)).sort((a, b) => b.length - a.length)[0]
    const [a] = await sql`insert into accounts ${sql({ code, name, name_en, type, parent_id: parent ? ids.get(parent)! : null, is_group: f === 'g', is_bank: f === 'b', is_control: f === 'c' })} returning id`
    if (f === 'g') ids.set(code, a!.id)
  }
  for (const [key, code] of Object.entries(MAP)) await sql`insert into account_map select ${key}, name, name_en, id from accounts where code = ${code}`
  await sql`insert into warehouses (code, name) values ('MAIN', 'المستودع الرئيسي')`
}
