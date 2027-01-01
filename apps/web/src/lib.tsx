import { QueryClient, useMutation, useQuery } from '@tanstack/react-query'
import { localize } from './system.ts'
import { createContext, useContext, useSyncExternalStore } from 'react'

export type Row = Record<string, any>
export type Label = [ar: string, en: string]
export type Lang = 'ar' | 'en'

/** Arabic until the user chooses; inside the Android app, the language of the device until then. */
// the sample company opens at an address of its own and is told the language of the window it came from
const told = new URLSearchParams(location.search).get('lang')
if (told === 'ar' || told === 'en') localStorage.setItem('lang', told)
export let lang: Lang = (localStorage.getItem('lang') ?? ((window as any).SSERPAndroid && !navigator.language.startsWith('ar') ? 'en' : 'ar')) === 'en' ? 'en' : 'ar'
/** Runs `fn` as if the screen were in another language: a document can be printed in the language of whoever receives it. */
export function inLang<T>(l: Lang, fn: () => T): T { const was = lang; lang = l; try { return fn() } finally { lang = was } }
export const setLang = (l: Lang) => { localStorage.setItem('lang', l); location.reload() }
export const t = (l: Label) => (lang === 'ar' ? l[0] : l[1])
/** Picks the localized name of a record that carries both. */
export const nameOf = (r: Row, key = 'name') => (lang === 'en' && r[`${key}_en`]) || r[key]

export class ApiError extends Error { status: number; constructor(m: string, s: number) { super(m); this.status = s } }
/** This window. The server tells the others about a change, and this one knows its own. */
export const tab = crypto.getRandomValues(new Uint32Array(3)).join('-')
/** `check` asks the server to do everything and undo it again: the answer says whether it would work. */
export async function api<T = any>(path: string, method = 'GET', body?: unknown, check = false): Promise<T> {
  const r = await fetch(`/api${path}`, { method, headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(check && { 'x-rehearse': '1' }), ...(method !== 'GET' && { 'x-tab': tab }) }, ...(body !== undefined && { body: JSON.stringify(body) }) }).catch(() => {
    throw new ApiError(t(['تعذر الاتصال بالخادم', 'Cannot reach the server']), 0)
  })
  const data = await r.json().catch(() => null)
  if (!r.ok) throw new ApiError(data?.error?.[lang] ?? `HTTP ${r.status}`, r.status)
  return localize(data)
}

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, retry: (n, e) => n < 2 && (e as ApiError).status === 0 } },
})
export const useApi = <T = any,>(path: string | null, opts: Row = {}) => useQuery<T>({ queryKey: [path], queryFn: () => api<T>(path!), enabled: path !== null, ...opts })
export const useLookups = () => useApi<Record<string, Row[]>>('/lookups', { staleTime: 60_000 }).data
/** The status bar at the foot of the window: the outcome of the last step. S success, W warning, E error. */
export type Message = { type: 'S' | 'W' | 'E'; text: string; at: number }
let message: Message | null = null
const watchers = new Set<() => void>()
export const say = (type: Message['type'], text: string) => { message = { type, text, at: Date.now() }; watchers.forEach((f) => f()) }
/** Clears what an earlier step said, but keeps a message that has only just appeared. */
export const hush = () => { if (message && Date.now() - message.at > 800) { message = null; watchers.forEach((f) => f()) } }
export const useMessage = () => useSyncExternalStore((f) => { watchers.add(f); return () => watchers.delete(f) }, () => message)
/** Set while a form holds input that is not saved yet. */
export const unsaved = { form: null as object | null }

/** Departments are linked, so any write may change any screen: refresh them all. */
export const useSend = (onDone?: (r: any) => void) =>
  useMutation({
    mutationFn: (v: { path: string; method?: string; body?: unknown }) => api(v.path, v.method ?? 'POST', v.body),
    onSuccess: (r) => { unsaved.form = null; say('S', typeof r?.number === 'string' ? t([`حُفظ المستند ${r.number}`, `Document ${r.number} saved`]) : t(['حُفظت البيانات', 'Data was saved'])); queryClient.invalidateQueries(); onDone?.(r) },
    onError: (e) => say('E', e.message),
  })

/** Present only inside the Android app, whose WebView can neither download blobs nor print by itself. */
export const android = (window as any).SSERPAndroid as { saveFile(name: string, text: string): void; saveData?(name: string, mime: string, base64: string): void; print(): void; changeServer(): void; unlinked?(): void } | undefined
/** Hands a file to the user: a normal download, or the save dialog of the Android app. */
export async function saveFile(name: string, data: string | Blob, type = 'text/plain') {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data
  if (android?.saveData) {
    const url = await new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(r.result as string); r.onerror = fail; r.readAsDataURL(blob) })
    return android.saveData(name, blob.type || 'application/octet-stream', url.slice(url.indexOf(',') + 1))
  }
  if (android) return android.saveFile(name, await blob.text()) // app version 0.2 knows text only
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name })
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
/** Puts the cursor in a scan or search box, unless the cursor is already in another field, such as the one for the next code. */
export const claimFocus = (box: HTMLInputElement | null) => { const at = document.activeElement; if (at === box || !at?.matches('input, textarea, select')) box?.focus() }
export const printPage = () => (android ? android.print() : print())

export type User = { id: number; name: string; username: string; email: string; role: string; permissions: string[]; company_id: number; companies: { id: number; name: string }[] }
export const UserContext = createContext<User>(null!)
export function useCan() {
  const u = useContext(UserContext)
  return (p?: string) => !p || u.permissions.includes('*') || u.permissions.includes(p)
}

const nf = (min: number, max: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max })
const f2 = nf(2, 2), f4 = nf(0, 4), f0 = nf(0, 0)
export const money = (v: any) => (v === null || v === undefined || v === '' ? '—' : f2.format(Number(v)))
export const qty = (v: any) => (v === null || v === undefined || v === '' ? '—' : f4.format(Number(v)))
export const whole = (v: any) => f0.format(Number(v ?? 0))
export const today = () => new Intl.DateTimeFormat('en-CA').format(new Date())
export const query = (o: Row) => { const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString(); return s ? `?${s}` : '' }

export const STATUS: Record<string, [...Label, 'good' | 'warn' | 'bad' | 'mute' | 'brand']> = {
  draft: ['مسودة', 'Draft', 'mute'], pending: ['بانتظار الاعتماد', 'Awaiting approval', 'warn'], confirmed: ['مؤكد', 'Confirmed', 'brand'], done: ['مكتمل', 'Done', 'good'], cancelled: ['ملغى', 'Cancelled', 'mute'],
  paid: ['مدفوع', 'Paid', 'good'], partial: ['مدفوع جزئياً', 'Partly paid', 'warn'], open: ['مفتوح', 'Open', 'brand'], overdue: ['متأخر', 'Overdue', 'bad'], posted: ['مرحّل', 'Posted', 'brand'], void: ['ملغى', 'Void', 'bad'],
  issued: ['تحت التشغيل', 'In progress', 'warn'], active: ['نشط', 'Active', 'good'], left: ['منتهية خدمته', 'Left', 'mute'], disposed: ['مستبعد', 'Disposed', 'mute'], approved: ['معتمد', 'Approved', 'good'], rejected: ['مرفوض', 'Rejected', 'bad'],
  in_transit: ['بالطريق', 'In transit', 'warn'], ordered: ['صدر به أمر شراء', 'Ordered', 'good'], expired: ['منتهية', 'Expired', 'bad'], near: ['قاربت الانتهاء', 'Expiring soon', 'warn'], fresh: ['صالحة', 'Fresh', 'good'],
  planned: ['مخطط', 'Planned', 'mute'], todo: ['للتنفيذ', 'To do', 'mute'], doing: ['قيد التنفيذ', 'Doing', 'brand'], review: ['مراجعة', 'Review', 'warn'],
  closed: ['مغلق', 'Closed', 'mute'], awarded: ['تمت الترسية', 'Awarded', 'good'], accepted: ['مقبول', 'Accepted', 'good'], matched: ['مطابق', 'Matched', 'good'], packed: ['جاهز للشحن', 'Packed', 'mute'], shipped: ['مع الناقل', 'With carrier', 'warn'], delivered: ['سُلّم للعميل', 'Delivered', 'good'], returned: ['أعيد', 'Returned', 'bad'], queued: ['في الانتظار', 'Queued', 'warn'], sent: ['أُرسل', 'Sent', 'good'], failed: ['فشل', 'Failed', 'bad'],
  waiting: ['بانتظار العميل', 'Waiting for customer', 'warn'], solved: ['محلولة', 'Solved', 'good'], paused: ['موقوف مؤقتاً', 'Paused', 'warn'], ended: ['منتهٍ', 'Ended', 'mute'], urgent: ['عاجلة', 'Urgent', 'bad'], high: ['مرتفعة', 'High', 'warn'], normal: ['عادية', 'Normal', 'brand'], low: ['منخفضة', 'Low', 'mute'],
  loaded: ['محمّلة', 'Loaded', 'warn'],
  met: ['مستوفى', 'Met', 'good'], gap: ['غير مستوفى', 'Not met', 'bad'], na: ['لا ينطبق', 'Not applicable', 'mute'],
  effective: ['ثبتت فعاليته', 'Proved effective', 'good'], ineffective: ['لم يمنع المشكلة', 'Did not prevent it', 'bad'], sound: ['سليمة', 'In order', 'good'], attention: ['تحتاج انتباهاً', 'Needs attention', 'warn'], invalid: ['لا يُعتمد عليها', 'Not to be relied on', 'bad'], suspended: ['موقوفة', 'Suspended', 'warn'], withdrawn: ['مسحوبة', 'Withdrawn', 'bad'],
  person: ['تحتاج قرارك', 'Needs your decision', 'warn'], fixing: ['تحت التحقق', 'Being checked', 'brand'], resolved: ['حُلّت', 'Solved', 'good'], dismissed: ['ليست مشكلة', 'Not a problem', 'mute'],
  held: ['محجوز بالكامل', 'Fully held', 'good'], short: ['ناقص', 'Short', 'bad'], part_issued: ['صُرف جزء منه', 'Partly issued', 'warn'],
  new: ['جديدة', 'New', 'mute'], qualified: ['مؤهلة', 'Qualified', 'brand'], proposal: ['عرض سعر', 'Proposal', 'brand'], negotiation: ['تفاوض', 'Negotiation', 'warn'], won: ['مكسوبة', 'Won', 'good'], lost: ['خاسرة', 'Lost', 'bad'],
}
export const ENUM: Record<string, Label> = {
  phone: ['هاتف', 'Phone'], computer: ['كمبيوتر', 'Computer'], browser: ['متصفح', 'Browser'],
  error: ['خطأ', 'Error'], refused: ['مرفوض', 'Refused'], slow: ['بطيء', 'Slow'],
  SDG: ['جنيه سوداني (SDG)', 'Sudanese pound (SDG)'], USD: ['دولار أمريكي (USD)', 'US dollar (USD)'], EUR: ['يورو (EUR)', 'Euro (EUR)'], GBP: ['جنيه إسترليني (GBP)', 'Pound sterling (GBP)'], SAR: ['ريال سعودي (SAR)', 'Saudi riyal (SAR)'], AED: ['درهم إماراتي (AED)', 'UAE dirham (AED)'], QAR: ['ريال قطري (QAR)', 'Qatari riyal (QAR)'],
  KWD: ['دينار كويتي (KWD)', 'Kuwaiti dinar (KWD)'], BHD: ['دينار بحريني (BHD)', 'Bahraini dinar (BHD)'], OMR: ['ريال عماني (OMR)', 'Omani rial (OMR)'], JOD: ['دينار أردني (JOD)', 'Jordanian dinar (JOD)'], EGP: ['جنيه مصري (EGP)', 'Egyptian pound (EGP)'], TRY: ['ليرة تركية (TRY)', 'Turkish lira (TRY)'], JPY: ['ين ياباني (JPY)', 'Japanese yen (JPY)'], CNY: ['يوان صيني (CNY)', 'Chinese yuan (CNY)'], CHF: ['فرنك سويسري (CHF)', 'Swiss franc (CHF)'], CAD: ['دولار كندي (CAD)', 'Canadian dollar (CAD)'],
  goods: ['بضاعة', 'Goods'], raw: ['مادة خام', 'Raw material'], finished: ['منتج مصنّع', 'Finished good'], service: ['خدمة', 'Service'],
  asset: ['أصول', 'Asset'], liability: ['التزامات', 'Liability'], equity: ['حقوق ملكية', 'Equity'], income: ['إيرادات', 'Income'], expense: ['مصروفات', 'Expense'],
  annual: ['سنوية', 'Annual'], sick: ['مرضية', 'Sick'], unpaid: ['بدون راتب', 'Unpaid'], transfer: ['تحويل', 'Transfer'], cash: ['نقداً', 'Cash'], cheque: ['شيك', 'Cheque'], card: ['بطاقة', 'Card'],
  adjustment: ['تسوية', 'Adjustment'], count: ['جرد', 'Stock count'], opening: ['رصيد افتتاحي', 'Opening stock'], in: ['قبض', 'Receipt'], out: ['صرف', 'Payment'],
  manual: ['يدوي', 'Manual'], auto: ['آلي', 'Automatic'], reversal: ['عكسي', 'Reversal'], closing: ['إقفال', 'Closing'], invoice: ['فاتورة', 'Invoice'], credit: ['إشعار', 'Credit note'],
  buy: ['شراء', 'Buy'], make: ['تصنيع', 'Make'], insert: ['إضافة', 'Create'], update: ['تعديل', 'Update'], delete: ['حذف', 'Delete'],
  payment: ['مقبوضات ومدفوعات', 'Receipts and payments'], payroll: ['رواتب', 'Payroll'], delivery: ['تسليم', 'Delivery'], receipt: ['استلام', 'Receipt'], sale_return: ['مرتجع مبيعات', 'Sales return'], purchase_return: ['مرتجع للمورد (RTV)', 'Return to vendor (RTV)'],
  move: ['نقل', 'Transfer'], damage: ['تسجيل تالف', 'Report damage'], restore: ['إعادة للبيع', 'Restore to stock'], scrap: ['إتلاف', 'Scrap'], depot: ['مستودع رئيسي', 'Depot'], warehouse: ['مستودع', 'Warehouse'], store: ['فرع / معرض', 'Store'], transit: ['بالطريق', 'In transit'], blocked: ['معزول', 'Blocked'],
  bank: ['حساب بنكي', 'Bank account'], savings: ['ادخار', 'Savings'], lent: ['أقرضتُه (لي)', 'I lent (owed to me)'], borrowed: ['اقترضتُه (عليّ)', 'I borrowed (I owe)'], week: ['كل أسبوع', 'Every week'], month: ['كل شهر', 'Every month'], quarter: ['كل 3 أشهر', 'Every 3 months'], year: ['كل سنة', 'Every year'],
  goal_in: ['ادخار لهدف', 'Saved for a goal'], goal_out: ['سحب من هدف', 'Taken from a goal'], lend: ['إقراض', 'Lent'], borrow: ['اقتراض', 'Borrowed'], collect: ['استرداد دين لي', 'Debt collected'], repay: ['سداد دين عليّ', 'Debt repaid'], preventive: ['دورية', 'Preventive'], repair: ['إصلاح عطل', 'Repair'], maintenance: ['صيانة', 'Maintenance'], claim: ['مطالبة مصروفات', 'Expense claim'],
  value: ['حسب القيمة', 'By value'], by_qty: ['حسب الكمية', 'By quantity'], weight: ['حسب الوزن', 'By weight'], measure: ['قياس', 'Measurement'], pass: ['مطابق / معيب', 'Pass / fail'], production: ['إنتاج', 'Production'],
  fixed: ['عدد ثابت', 'Fixed number'], percent: ['نسبة مئوية', 'Percentage'], aql: ['جدول AQL', 'AQL table'], termination: ['إنهاء من صاحب العمل', 'Terminated by employer'], resignation: ['استقالة', 'Resignation'], end_of_contract: ['انتهاء العقد', 'End of contract'], cause: ['فصل لسبب مشروع (م 80)', 'Dismissed for cause (art. 80)'],
  order: ['من أمر', 'From an order'], direct: ['مباشر', 'Direct'], qty: ['حسب الكمية', 'By quantity'], provision: ['مخصص', 'Provision'], settlement: ['تصفية', 'Settlement'], sale: ['بيع', 'Sale'], purchase: ['شراء', 'Purchase'], journal: ['قيد', 'Journal entry'],
  issue: ['صرف داخلي', 'Goods issue'], issue_return: ['إرجاع صرف', 'Issue returned'], cost_center: ['مركز تكلفة', 'Cost center'], project: ['مشروع', 'Project'], reservation: ['حجز', 'Reservation'], print: ['طباعة', 'Print'], pdf: ['ملف PDF', 'PDF file'], xlsx: ['ملف Excel', 'Excel file'], ar: ['العربية', 'Arabic'], en: ['الإنجليزية', 'English'],
  planning: ['التخطيط', 'Planning'], allocation: ['التوزيع', 'Distribution'], assemble: ['تجميع طقم', 'Assemble'], disassemble: ['تفكيك طقم', 'Disassemble'], kit: ['طقم (KD)', 'Kit (KD)'],
  daily: ['شحن يومي', 'Daily route'], state: ['شحن للولايات', 'To the states'], van: ['شاحنة', 'Truck'], load: ['تحميل', 'Load out'], return: ['مرتجع', 'Return'], perished: ['منتهي الصلاحية', 'Perished'], arrival: ['وصول', 'Arrival'],
  ship_load: ['تحميل شاحنة', 'Load out'], ship_return: ['مرتجع شاحنة', 'Return from truck'], ship_damage: ['تالف من شاحنة', 'Damaged on truck'], ship_perished: ['منتهٍ من شاحنة', 'Perished on truck'], ship_arrival: ['وصول شحنة ولاية', 'Arrival in the state'], shipping: ['شحن', 'Shipping'],
  all: ['الكل', 'All'], sale_only: ['أوامر البيع', 'Sales orders'], transfer_only: ['أوامر النقل', 'Transfers'], priority: ['الأولوية أولاً', 'Priority first'], fair: ['حصص متناسبة', 'Fair share'], need: ['حسب الاحتياج', 'By need'], by_sales: ['حسب المبيعات', 'By sales'], equal: ['بالتساوي', 'Equally'],
}
