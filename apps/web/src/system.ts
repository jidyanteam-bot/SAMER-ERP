/** English for what the server itself writes in Arabic: entry texts, default sites, units, roles and taxes. Names that people typed stay as they are. */
const WORDS: Record<string, string> = {
  'المستودع الرئيسي': 'Main warehouse', 'بضاعة بالطريق': 'Goods in transit', 'الشركة الرئيسية': 'Main company', 'شركتي': 'My company', 'الإدارة': 'Head office', 'غير موزع': 'Not assigned', 'عميل نقدي': 'Cash customer', 'أرباح غير مقفلة': 'Unclosed profit',
  'مدير النظام': 'Administrator', 'مدير مالي': 'Finance manager', 'محاسب': 'Accountant', 'مندوب مبيعات': 'Sales representative', 'مسؤول مشتريات': 'Buyer', 'أمين مستودع': 'Storekeeper', 'مشرف إنتاج': 'Production supervisor', 'موارد بشرية': 'HR officer', 'مدير مشاريع': 'Project manager',
  'ضريبة القيمة المضافة 15%': 'VAT 15%', 'صفرية 0%': 'Zero rated 0%', 'ريال سعودي': 'Saudi riyal', 'جنيه سوداني': 'Sudanese pound', 'دولار أمريكي': 'US dollar', 'يورو': 'Euro',
  'قطعة': 'pcs', 'حبة': 'pcs', 'عبوة': 'pack', 'كرتون': 'carton', 'علبة': 'box', 'كيس': 'bag', 'طقم': 'set', 'مجموعة': 'set', 'لوح': 'board', 'لتر': 'l', 'كجم': 'kg', 'كيلو': 'kg', 'كيلوجرام': 'kg', 'جرام': 'g', 'طن': 't', 'متر': 'm', 'متر مربع': 'm²', 'رول': 'roll', 'زوج': 'pair', 'دزينة': 'dozen', 'ساعة': 'hour', 'يوم': 'day', 'زيارة': 'visit', 'خدمة': 'service', 'مشروع': 'project', 'باليت': 'pallet', 'طبلية': 'pallet', 'صندوق': 'case',
  'راتب': 'Salary', 'طعام': 'Food', 'سكن': 'Housing', 'مواصلات': 'Transport', 'فواتير': 'Bills', 'صحة': 'Health', 'تعليم': 'Education', 'تسوق': 'Shopping', 'ترفيه': 'Leisure', 'صدقة': 'Charity', 'أخرى': 'Other',
  'رأس المال المدفوع': 'Paid-in capital', 'ساعات عمل على مشروع': 'Hours worked on a project', 'انتهاء الصلاحية': 'Expired', 'استيراد من ملف': 'Imported from a file', 'خطة التجديد': 'Replenishment plan',
}
/** What an entry says before the number of its document. The longer text comes before the shorter one that starts the same way. */
const MEMOS: [string, string][] = [
  ['عكس تقييم أرصدة العملات', 'Reversal of currency revaluation'], ['تقييم أرصدة العملات', 'Currency revaluation'], ['مخصص نهاية الخدمة', 'End of service provision'], ['توزيع دفعة مقدمة', 'Use of advance payment'], ['تكاليف إضافية', 'Landed costs'], ['صرف مصروفات', 'Expenses paid'], ['صرف مخزني', 'Goods issue'], ['إرجاع صرف', 'Return of goods issue'], ['صرف مواد', 'Materials issued'], ['صرف رواتب', 'Salaries paid'],
  ['إتمام إنتاج', 'Production completed'], ['مستند مخزني', 'Stock document'], ['استبعاد أصل', 'Asset disposal'], ['عجز بالطريق', 'Loss in transit'], ['فرق تقريب', 'Rounding difference'], ['فرق درج', 'Cash drawer difference'], ['عكس تسليم', 'Delivery reversed'], ['نقص الحجز', 'Shortage of reservation'], ['إقفال سنة', 'Closing of year'], ['تجميع طقم', 'Kit assembled'], ['تفكيك طقم', 'Kit taken apart'], ['سند قبض', 'Receipt'], ['سند صرف', 'Payment'],
  ['استلام', 'Goods receipt'], ['تسليم', 'Delivery'], ['مرتجع', 'Return'], ['فاتورة', 'Invoice'], ['إشعار', 'Credit note'], ['إهلاك', 'Depreciation'], ['رواتب', 'Payroll'], ['مصروفات', 'Expenses'], ['صيانة', 'Maintenance'], ['تصفية', 'Settlement'], ['إلغاء', 'Cancelled:'], ['عكس', 'Reversal of'],
]
const AR = /[\u0600-\u06ff]/, REST = /^\s+(?=[A-Z0-9(]|[^\s—]+ (?:[A-Z]{2,5}-|\())/
export function english(s: string): string {
  if (!AR.test(s)) return s
  const w = WORDS[s.trim()]; if (w) return w
  const site = /^(.*) – (?:محجوز|معزول) \(تالف\/منتهي\)$/.exec(s); if (site) return `${english(site[1]!)} – blocked (damaged/expired)`
  const truck = /^شاحنة ([\w./-]+)$/.exec(s); if (truck) return `Truck ${truck[1]}`
  const hours = /^(.*) — ساعات عمل$/.exec(s); if (hours) return `${hours[1]} — hours worked`
  const every = /^صيانة دورية كل (\d+) يوماً$/.exec(s); if (every) return `Preventive maintenance every ${every[1]} days`
  for (const [ar, en] of MEMOS) if (s.startsWith(ar)) { const rest = s.slice(ar.length); if (/^ (إلغاء|عكس|رواتب|إهلاك)/.test(rest)) return `${en} ${english(rest.trim())}`; if (REST.test(rest)) { const i = rest.indexOf(': '); return en + (i > 0 && ['عكس'].includes(ar) ? rest.slice(0, i + 2) + english(rest.slice(i + 2)) : rest) } }
  return s
}
/** Fields the server fills in itself. Their English is put beside them as `<field>_en`, so the record as stored stays untouched. */
const KEYS = new Set(['name', 'warehouse', 'to_warehouse', 'from_warehouse', 'warehouse_name', 'from_site', 'to_site', 'from_name', 'to_name', 'bank', 'target', 'site', 'location', 'memo', 'uom', 'scanned_uom', 'role', 'tax', 'tax_name', 'category', 'reason', 'note', 'description', 'company', 'parent', 'source', 'party', 'partner', 'customer'])
export function localize<T>(v: T): T {
  if (Array.isArray(v)) v.forEach(localize)
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) { const x = (v as any)[k]; if (typeof x === 'string') { if (KEYS.has(k) && !(v as any)[`${k}_en`] && AR.test(x)) { const e = english(x); if (e !== x) (v as any)[`${k}_en`] = e } } else if (x && typeof x === 'object') localize(x) }
  return v
}
