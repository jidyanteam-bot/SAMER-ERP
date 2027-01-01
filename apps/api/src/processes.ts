import { addDays, today } from './core.ts'
import type { Tx } from './db.ts'
import { drift, sigma, wilson, type Point } from './stats.ts'

type L = [ar: string, en: string]
/** Work that either goes right or wrong, counted day by day: the base of the sigma level and the control charts. */
export const PROCESSES: { key: string; name: L; bad: L; perm: string; link: string; rows: (sql: Tx, from: string, to: string) => any }[] = [
  { key: 'on_time', name: ['استلام المشتريات في الموعد', 'Receipts on time'], bad: ['استلام متأخر', 'late receipts'], perm: 'purchase:read', link: '/analysis/suppliers', rows: (q, a, b) => q`select s.date as day, count(*) filter (where s.date > o.expected_date) as bad, count(*) as n from shipments s join orders o on o.id = s.order_id where s.kind = 'receipt' and o.side = 'purchase' and o.expected_date is not null and s.date between ${a} and ${b} group by 1` },
  { key: 'intact', name: ['استلام بضاعة سليمة', 'Goods received intact'], bad: ['بند وصل به تالف', 'lines received with damage'], perm: 'purchase:read', link: '/analysis/suppliers', rows: (q, a, b) => q`select s.date as day, count(*) filter (where l.damaged_qty > 0) as bad, count(*) as n from shipments s join shipment_lines l on l.shipment_id = s.id where s.kind = 'receipt' and s.date between ${a} and ${b} group by 1` },
  { key: 'inspected', name: ['اجتياز فحص الجودة', 'Quality inspections passed'], bad: ['فحص مرفوض كلياً أو جزئياً', 'inspections rejected in full or part'], perm: 'inventory:read', link: '/quality/inspections', rows: (q, a, b) => q`select decided_at::date as day, count(*) filter (where status <> 'accepted') as bad, count(*) as n from inspections where status <> 'open' and decided_at::date between ${a} and ${b} group by 1` },
  { key: 'invoices', name: ['فواتير بيع دون تصحيح', 'Sales invoices without correction'], bad: ['فاتورة صدر لها إشعار دائن', 'invoices that needed a credit note'], perm: 'sales:read', link: '/sales/invoices', rows: (q, a, b) => q`select i.date as day, count(*) filter (where exists (select 1 from invoices c where c.credited_id = i.id)) as bad, count(*) as n from invoices i where i.side = 'sale' and i.kind = 'invoice' and i.date between ${a} and ${b} group by 1` },
  { key: 'trucks', name: ['بضاعة تصل سليمة على الشاحنات', 'Truck goods arriving in good order'], bad: ['وحدة تالفة أو منتهية', 'units damaged or perished'], perm: 'inventory:read', link: '/shipping/performance', rows: (q, a, b) => q`select b.date as day, least(round(sum(l.damage_qty + l.perished_qty)), round(sum(l.load_qty + l.carry_qty))) as bad, round(sum(l.load_qty + l.carry_qty)) as n from ship_bills b join ship_bill_lines l on l.bill_id = b.id where b.status = 'closed' and b.date between ${a} and ${b} group by 1` },
  { key: 'production', name: ['إنتاج بالكمية المخططة', 'Production at the planned quantity'], bad: ['أمر أنتج أقل من المخطط', 'orders that made less than planned'], perm: 'manufacturing:read', link: '/production', rows: (q, a, b) => q`select date as day, count(*) filter (where produced_qty < qty) as bad, count(*) as n from production_orders where status = 'done' and date between ${a} and ${b} group by 1` },
  { key: 'tickets', name: ['حل تذاكر العملاء في الموعد', 'Service tickets solved on time'], bad: ['تذكرة حُلت بعد موعدها', 'tickets solved late'], perm: 'crm:read', link: '/tickets', rows: (q, a, b) => q`select solved_at::date as day, count(*) filter (where solved_at > due_at) as bad, count(*) as n from tickets where solved_at::date between ${a} and ${b} and due_at is not null group by 1` },
  { key: 'entries', name: ['قيود يومية دون عكس', 'Manual entries never reversed'], bad: ['قيد عُكس لاحقاً', 'entries reversed later'], perm: 'finance:read', link: '/journal', rows: (q, a, b) => q`select e.date as day, count(*) filter (where exists (select 1 from journal_entries r where r.reverses_id = e.id)) as bad, count(*) as n from journal_entries e where e.source_type is null and e.reverses_id is null and e.date between ${a} and ${b} group by 1` },
  { key: 'mail', name: ['وصول البريد', 'E-mail delivered'], bad: ['رسالة لم تصل', 'messages not delivered'], perm: 'admin:read', link: '/emails', rows: (q, a, b) => q`select created_at::date as day, count(*) filter (where status = 'failed') as bad, count(*) as n from emails where status <> 'queued' and created_at::date between ${a} and ${b} group by 1` },
  { key: 'system', name: ['عمليات البرنامج دون خطأ', 'Program operations without error'], bad: ['عملية توقفت بخطأ غير متوقع', 'operations stopped by an unexpected error'], perm: 'admin:read', link: '/rca', rows: (q, a, b) => q`select day, errors as bad, requests as n from rca_traffic where day between ${a} and ${b}` },
]
export const ENOUGH = 30
export async function measure(sql: Tx, may: (perm: string) => boolean = () => true, from = addDays(today(), -120), to = today()) {
  const out = []
  for (const p of PROCESSES) {
    if (!may(p.perm)) continue
    const points: Point[] = (await p.rows(sql, from, to)).map((r: any) => ({ day: String(r.day), bad: Number(r.bad), n: Number(r.n) })).filter((r: Point) => r.n > 0).sort((a: Point, b: Point) => (a.day < b.day ? -1 : 1))
    const bad = points.reduce((s, x) => s + x.bad, 0), n = points.reduce((s, x) => s + x.n, 0), [lo, hi] = wilson(bad, n)
    out.push({ key: p.key, name: p.name, bad_name: p.bad, link: p.link, perm: p.perm, bad, n, enough: n >= ENOUGH, rate: n ? bad / n : null, low: lo, high: hi, dpmo: n ? Math.round((bad / n) * 1e6) : null, sigma: n ? Math.round(sigma(bad / n) * 100) / 100 : null, sigma_sure: n ? Math.round(sigma(hi) * 100) / 100 : null, drift: drift(points), points })
  }
  return out
}
