import { useEffect, useState } from 'react'
import { english } from './system.ts'
import { ENUM, STATUS, api, inLang, lang, money, nameOf, qty, say, t, type Label, type Row } from './lib.tsx'
import { inWords } from './out/words.ts'
import type { Bill } from './out/bill.ts'
import { Output, OutputDialog, type Spec } from './output.tsx'
import type { Col } from './ui.tsx'

/** Every document that can be put on paper: its output code, where its data is, and what is written on it. */
export type Form = { code: string; title: Label; list: string; detail?: (r: Row) => string; perm: string; type: (r: Row) => string; id?: (r: Row) => number; spec: (r: Row) => Spec | Spec[]; cols: Col[]; plus?: Label }

const said = (v: string | null | undefined) => (v ? (ENUM[v] ? t(ENUM[v]!) : STATUS[v] ? t([STATUS[v]![0], STATUS[v]![1]]) : v) : '')
const D: Label = ['التاريخ', 'Date'], NO: Label = ['الرقم', 'Number'], NOTES: Label = ['ملاحظات', 'Notes'], QTY: Label = ['الكمية', 'Quantity'], SITE: Label = ['الموقع', 'Site'], TOTAL: Label = ['الإجمالي', 'Total']
const c = (key: string, label: Label, type?: Col['type'], more: Partial<Col> = {}): Col => ({ key, label, type, ...more })
const SKU = c('sku', ['الرمز', 'SKU']), ITEM = c('product', ['الصنف', 'Item']), UOM = c('uom', ['الوحدة', 'Unit']), Q = c('qty', QTY, 'qty'), PRICE = c('price', ['السعر', 'Price'], 'qty', { priced: true })
const LINE = c('n', ['م', 'No.'])
const numbered = (rows: Row[]) => rows.map((r, i) => ({ ...r, n: String(i + 1) }))
const party = (p: Row | undefined): (string | false)[] => [p?.name, !!p?.tax_number && `${t(['الرقم الضريبي', 'Tax no.'])}: ${p.tax_number}`, p?.address, p?.phone].filter(Boolean)
const total = (rows: Row[], k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0)
const S = { made: ['أعدّه', 'Prepared by'] as Label, checked: ['راجعه', 'Checked by'] as Label, approved: ['اعتمده', 'Approved by'] as Label, store: ['أمين المستودع', 'Storekeeper'] as Label, got: ['المستلم', 'Received by'] as Label, asked: ['الطالب', 'Requested by'] as Label, driver: ['السائق', 'Driver'] as Label }

const orderSpec = (side: 'sale' | 'purchase') => (o: Row): Spec => ({
  title: side === 'purchase' ? ['أمر شراء', 'Purchase order'] : o.status === 'draft' || o.status === 'pending' ? ['عرض سعر', 'Quotation'] : ['تأكيد أمر بيع', 'Sales order confirmation'], number: o.number, doc: [`${side}_order`, o.id], status: o.status === 'draft' && side === 'sale' ? undefined : o.status, barcode: true,
  meta: [[D, o.date], [['موعد التسليم', 'Delivery date'], o.expected_date], [['العملة', 'Currency'], o.currency], [side === 'sale' ? ['يُصرف من', 'Ships from'] : ['التسليم إلى', 'Deliver to'], nameOf(o, 'warehouse')], [['طلب الشراء', 'Requisition'], o.requisition], [['أعدّه', 'Prepared by'], o.creator]],
  parties: [[side === 'sale' ? ['العميل', 'Customer'] : ['المورد', 'Supplier'], party(o.partner_info)]],
  tables: [{ cols: [LINE, SKU, c('product', ['الصنف', 'Item'], undefined, { text: (l) => l.description || nameOf(l, 'product') }), UOM, Q, PRICE, ...(o.lines.some((l: Row) => Number(l.discount)) ? [c('discount', ['خصم', 'Discount'], 'pct', { priced: true })] : []), c('net', ['الصافي', 'Net'], 'money'), c('tax', ['الضريبة', 'Tax'], 'money')], rows: numbered(o.lines) }],
  totals: [[['قبل الضريبة', 'Subtotal'], money(o.subtotal)], [['الضريبة', 'Tax'], money(o.tax_total)], [TOTAL, `${money(o.total)} ${o.currency}`, true]],
  notes: [[['المبلغ كتابةً', 'Amount in words'], inWords(o.total, o.currency, lang)], [NOTES, o.notes]], signs: side === 'sale' ? [S.made, S.approved, ['قبول العميل', 'Customer acceptance']] : [S.made, S.approved, ['المورد', 'Supplier']],
})
const invoiceSpec = (side: 'sale' | 'purchase') => (i: Row): Spec => ({
  title: i.kind === 'credit' ? (side === 'sale' ? ['إشعار دائن', 'Credit note'] : ['إشعار مدين للمورد', 'Debit note to supplier']) : side === 'sale' ? ['فاتورة ضريبية', 'Tax invoice'] : ['فاتورة مورد', 'Supplier invoice'], number: i.number, doc: [`${side}_invoice`, i.id], barcode: true, qr: i.qr ?? undefined,
  meta: [[D, i.date], [['تاريخ الاستحقاق', 'Due date'], i.due_date], [['الأمر', 'Order'], i.order_number], [side === 'sale' ? ['مرجع العميل', 'Customer reference'] : ['رقم فاتورة المورد', 'Supplier invoice no.'], i.external_ref], [['الفاتورة الإلكترونية', 'E-invoice no.'], i.einvoice?.icv]],
  parties: [[side === 'sale' ? ['العميل', 'Customer'] : ['المورد', 'Supplier'], party(i.partner_info)]],
  tables: [{ cols: [LINE, c('description', ['البيان', 'Description']), Q, PRICE, ...(i.lines.some((l: Row) => Number(l.discount)) ? [c('discount', ['خصم', 'Discount'], 'pct', { priced: true })] : []), c('net', ['الصافي', 'Net'], 'money'), c('tax_rate', ['الضريبة %', 'Tax %'], 'pct', { priced: true }), c('tax', ['الضريبة', 'Tax'], 'money')], rows: numbered(i.lines) }],
  totals: [[['قبل الضريبة', 'Subtotal'], money(i.subtotal)], [['الضريبة', 'Tax'], money(i.tax_total)], [TOTAL, `${money(i.total)} ${i.currency}`, true], ...(Number(i.settled) ? [[['المسدد', 'Settled'], money(i.settled)], [['المتبقي', 'Balance due'], `${money(i.open)} ${i.currency}`, true]] as [Label, string, boolean?][] : [])],
  notes: [[['المبلغ كتابةً', 'Amount in words'], inWords(i.total, i.currency, lang)], [NOTES, i.notes]], signs: [S.made, S.got],
})
const moveTitle = (k: string): Label => ({ delivery: ['سند تسليم', 'Delivery note'], reversal: ['سند عكس تسليم أو استلام', 'Reversal of delivery or receipt'], production: ['سند حركة إنتاج', 'Production movement note'], issue: ['سند صرف بضاعة', 'Goods issue note'], issue_return: ['سند إرجاع بضاعة', 'Goods return note'], transfer: ['سند نقل مخزني', 'Stock transfer note'], receipt: ['سند استلام بضاعة', 'Goods receipt note'], return_in: ['سند مرتجع من عميل', 'Customer return note'], return_out: ['سند إرجاع إلى مورد', 'Supplier return note'] } as Record<string, Label>)[k] ?? ENUM[k] ?? ['مستند مادي', 'Material document']
const shipmentSpec = (s: Row): Spec => ({
  title: moveTitle(s.kind), number: s.number, doc: ['shipment', s.id], barcode: true,
  meta: [[D, s.date], [['الأمر', 'Order'], s.order_number], [['المستودع', 'Warehouse'], nameOf(s, 'warehouse')], [["رقم سند المورد", "Supplier's delivery note"], s.delivery_note], [['الناقل', 'Carrier'], (s.parcels ?? []).map((p: Row) => [p.carrier, p.tracking_no].filter(Boolean).join(' ')).join(t(['، ', ', ']))], [['الوزن (كغ)', 'Weight (kg)'], total(s.lines, 'weight') ? qty(total(s.lines, 'weight')) : '']],
  parties: [[s.side === 'sale' ? ['يُسلَّم إلى', 'Deliver to'] : ['المورد', 'Supplier'], [s.partner, s.contact, s.address, s.phone]]],
  tables: [{ cols: [LINE, SKU, ITEM, UOM, Q, ...(s.lines.some((l: Row) => Number(l.damaged_qty)) ? [c('damaged_qty', ['منها تالف', 'Damaged'], 'qty')] : []), c('lots', ['التشغيلات / الأرقام التسلسلية', 'Batches / serial numbers'], undefined, { text: (l) => l.lots ?? '' })], rows: numbered(s.lines) }],
  notes: [[NOTES, s.notes]], signs: s.kind === 'delivery' ? [S.store, S.driver, S.got] : [S.store, S.checked, S.approved],
})
const deliverySpec = (d: Row): Spec => ({
  title: d.status === 'posted' ? ['سند تسليم', 'Delivery note'] : ['أمر تجهيز وتسليم', 'Picking and delivery order'], number: d.number, doc: ['delivery', d.id], status: d.status === 'cancelled' ? 'cancelled' : undefined, barcode: true,
  meta: [[['تاريخ التسليم', 'Delivery date'], d.date], [['أمر البيع', 'Sales order'], d.order_number], [['المستودع', 'Warehouse'], nameOf(d, 'warehouse')], [['الحالة', 'Status'], said(d.status)]], parties: [[['يُسلَّم إلى', 'Deliver to'], [d.partner, d.contact, d.ship_to ?? d.address, d.phone ?? d.to_phone]]],
  tables: [{ cols: [LINE, SKU, ITEM, UOM, c('ordered', ['المطلوب', 'Ordered'], 'qty'), c('qty', ['كمية التسليم', 'Delivery quantity'], 'qty'), c('picks', ['التشغيلات / الأرقام التسلسلية', 'Batches / serial numbers'], undefined, { text: (l) => (l.picks ?? []).map((p: Row) => p.code).join(t(['، ', ', '])) }), c('blank', ['الملتقط', 'Picked'], undefined, { text: () => '' })], rows: numbered(d.lines.filter((l: Row) => Number(l.qty) > 0)) }],
  notes: [[NOTES, d.notes]], signs: [S.store, S.driver, S.got],
})
const materialSpec = (d: Row): Spec => ({
  title: moveTitle(d.kind), number: d.number, doc: [`material_${d.source}`, d.id], barcode: true,
  meta: [[D, d.date], [['نوع الحركة', 'Movement type'], said(d.kind)], [['المستودع', 'Warehouse'], nameOf(d, 'warehouse')], [['إلى المستودع', 'To warehouse'], nameOf(d, 'to_warehouse')], [['المرجع', 'Reference'], d.reference], [['سجّله', 'Posted by'], d.creator]], parties: d.party ? [[['الجهة', 'Party'], [d.party]]] : [],
  tables: [{ cols: [LINE, SKU, ITEM, c('warehouse', SITE), Q, UOM, c('lots', ['التشغيلات', 'Batches']), c('value', ['القيمة', 'Value'], 'money')], rows: numbered(d.moves), foot: { sku: t(['المجموع', 'Total']), value: total(d.moves, 'value') } }],
  notes: [[NOTES, d.note]], signs: [S.store, S.got, S.approved],
})
export const reservationSpec = (r: Row): Spec => ({
  title: ['سند حجز مواد', 'Material reservation'], number: r.number, doc: ['reservation', r.id], status: r.state, barcode: true,
  meta: [[D, r.date], [['مطلوب في', 'Needed on'], r.need_date], [['المستودع', 'Warehouse'], nameOf(r, 'warehouse')], [['الغرض', 'Purpose'], said(r.purpose)], [['لصالح', 'For'], r.target], [['المستلم', 'Recipient'], r.recipient], [['الأولوية', 'Priority'], r.priority], [['أنشأه', 'Created by'], r.creator]],
  tables: [{ cols: [LINE, SKU, ITEM, c('bin', ['الموضع', 'Bin'], undefined, { text: (l) => l.bin ?? '' }), UOM, c('qty', ['المطلوب', 'Required'], 'qty'), c('issued_qty', ['المصروف', 'Issued'], 'qty'), c('allocated', ['المحجوز', 'Held'], 'qty'), c('open', ['المتبقي', 'Open'], 'qty'), c('picked', ['صُرف فعلياً', 'Picked'], undefined, { text: () => '' }), c('note', NOTES, undefined, { text: (l) => l.note ?? '' })], rows: numbered(r.lines.map((l: Row) => ({ ...l, picked: '' }))) }],
  notes: [[NOTES, r.notes]], signs: [S.asked, S.approved, S.store, S.got],
})
const transferSpec = (s: Row): Spec => ({
  title: ['أمر نقل مخزون', 'Stock transfer order'], number: s.number, doc: ['transfer', s.id], status: s.status, barcode: true,
  meta: [[D, s.date], [['موعد الوصول', 'Expected'], s.expected_date], [['الحالة', 'Status'], said(s.state)], [['أنشأه', 'Created by'], s.creator]], parties: [[['من', 'From'], [nameOf(s, 'from_site')]], [['إلى', 'To'], [nameOf(s, 'to_site')]]],
  tables: [{ cols: [LINE, SKU, ITEM, UOM, Q, c('shipped_qty', ['المشحون', 'Shipped'], 'qty'), c('received_qty', ['المستلم', 'Received'], 'qty'), ...(s.lines.some((l: Row) => Number(l.damaged_qty) || Number(l.lost_qty)) ? [c('damaged_qty', ['تالف', 'Damaged'], 'qty'), c('lost_qty', ['مفقود', 'Lost'], 'qty')] : []), c('lots', ['التشغيلات', 'Batches'], undefined, { text: (l) => l.lots ?? '' })], rows: numbered(s.lines) }],
  notes: [[NOTES, s.notes]], signs: [['سلّمه', 'Handed over by'], S.driver, S.got],
})
const waveSpec = (w: Row): Spec => ({
  title: ['قائمة التقاط', 'Pick list'], number: w.number, doc: ['wave', w.id], status: w.status, barcode: true, meta: [[D, w.date], [['المستودع', 'Warehouse'], nameOf(w, 'warehouse')], [['عدد البنود', 'Lines'], w.lines.length]],
  tables: [{ cols: [LINE, c('bin', ['الموضع', 'Bin'], undefined, { text: (l) => l.bin ?? '' }), SKU, ITEM, c('lot', ['التشغيلة', 'Batch'], undefined, { text: (l) => [l.lot, l.expiry_date].filter(Boolean).join(' · ') }), UOM, Q, c('picked_qty', ['الملتقط', 'Picked'], undefined, { text: (l) => (l.picked_qty === null ? '' : qty(l.picked_qty)) }), c('document', ['المستند', 'Document']), c('party', ['الجهة', 'Party'])], rows: numbered(w.lines) }], signs: [['الملتقط', 'Picker'], S.checked],
})
const prSpec = (r: Row): Spec => ({
  title: ['طلب شراء', 'Purchase requisition'], number: r.number, doc: ['requisition', r.id], status: r.status, barcode: true, meta: [[D, r.date], [['مطلوب في', 'Needed on'], r.required_date], [['المستودع', 'Warehouse'], nameOf(r, 'warehouse')], [['القسم', 'Department'], r.department], [['الطالب', 'Requested by'], r.creator], [['اعتمده', 'Approved by'], r.approver]],
  tables: [{ cols: [LINE, SKU, ITEM, UOM, Q, c('supplier', ['المورد المقترح', 'Suggested supplier']), c('price', ['السعر المتوقع', 'Expected price'], 'qty', { priced: true }), c('ordered_qty', ['المطلوب من المورد', 'Ordered'], 'qty')], rows: numbered(r.lines) }], notes: [[['السبب', 'Reason'], r.reason]], signs: [S.asked, ['مدير القسم', 'Department head'], S.approved],
})
const rfqSpec = (r: Row): Spec[] => (r.suppliers.length ? r.suppliers : [{}]).map((s: Row): Spec => ({ // one sheet for each supplier, without the others' prices
  title: ['طلب عرض سعر', 'Request for quotation'], number: r.number, doc: ['rfq', r.id], barcode: true, meta: [[D, r.date], [['آخر موعد للرد', 'Reply by'], r.due_date], [['التسليم إلى', 'Deliver to'], nameOf(r, 'warehouse')]], parties: s.name ? [[['المورد', 'Supplier'], [s.name, s.email]]] : [],
  tables: [{ cols: [LINE, SKU, ITEM, UOM, Q, c('blank1', ['سعر الوحدة', 'Unit price'], undefined, { text: () => '' }), c('blank2', ['الإجمالي', 'Total'], undefined, { text: () => '' })], rows: numbered(r.lines) }], notes: [[NOTES, r.notes], [['يُرجى ذكر', 'Please state'], t(['العملة ومدة التوريد ومدة سريان العرض وشروط الدفع.', 'currency, lead time, how long the offer is valid, and payment terms.'])]], signs: [['ختم المورد وتوقيعه', 'Supplier stamp and signature']],
}))
/** The form drivers sign, always in English: boxes for what comes back stay empty until something is recorded. */
const day = (d: string) => `${d.slice(8)}/${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}/${d.slice(0, 4)}`
const SHORT: Record<string, string> = { carton: 'CTN', pcs: 'PCS', piece: 'PCS' }
export const unit = (s: string) => { const e = english(s ?? ''); return SHORT[e.toLowerCase()] ?? e.toUpperCase() }
export const shippingSpec = (b: Row, final?: boolean): Spec => inLang('en', () => {
  const load = (l: Row) => (b.status === 'draft' ? Number(l.request_qty) + Number(l.carry_qty) : Number(l.load_qty)), lines: Row[] = b.lines.map((l: Row) => ({ ...l, load: load(l), uom: unit(l.uom), uom_en: null })).filter((l: Row) => l.load > 0)
  const sum = total(lines, 'load') + b.crates_out, row = (cells: string[]) => ({ cells, n: cells.map((x, i) => (i > 1 && x && Number.isFinite(Number(x)) ? Number(x) : null)) })
  const sheet = (done: boolean): Bill => {
    const back = (v: any) => (done ? String(Number(v)) : ''), all = (k: string, crates: number) => String(Math.round((total(lines, k) + crates) * 1e4) / 1e4)
    return {
      title: ['فاتورة شحن', 'Shipping Bill'], mid: b.truck ?? '', left: [['Division', b.division ?? (b.kind === 'state' ? 'ST' : 'DD')], ['Sales Code', b.sales_code ?? ''], ['Sales Man', b.salesperson ?? ''], ['Route', b.trip > 1 ? `${b.route}/${b.trip}` : b.route]],
      right: [['Serial NO.', b.number], ['Track NO', b.track_no ?? '', true], ['Delivery Date', day(b.date)], ['Document status', said(b.status).toUpperCase()]],
      heads: ['Code', 'Description', 'Load', 'Unit', 'Damage', 'Perished', 'Return'], under: ['Route', b.route],
      rows: [...(b.crates_out ? [row(['CRATES', 'CRATES', String(b.crates_out), 'PIECE', back(b.crates_damaged), back(0), back(b.crates_back)])] : []), ...lines.map((l) => row([l.sku, nameOf(l, 'product'), String(l.load), l.uom, back(l.damage_qty), back(l.perished_qty), back(l.return_qty)]))],
      note: [...lines.filter((l) => Number(l.free_qty)).map((l) => `${qty(l.free_qty)} Free ${nameOf(l, 'product')}`), b.note, b.seal_no && `Seal NO ${b.seal_no}`].filter(Boolean).join(' · '), total: ['TOTAL', String(Math.round(sum * 1e4) / 1e4)], ...(done && { ended: [all('damage_qty', b.crates_damaged), all('perished_qty', 0), all('return_qty', b.crates_back)] }),
      out: 'Load Out', back: 'Load IN', signs: [['Checker', b.checker ?? ''], ['Salesman', ''], ['Security', '']],
    }
  }
  const over = final ?? (b.status === 'closed' || b.lines.some((l: Row) => Number(l.return_qty) || Number(l.damage_qty) || Number(l.perished_qty)) || b.crates_back + b.crates_damaged > 0)
  return {
    title: ['فاتورة شحن', 'Shipping bill'], number: b.number, doc: ['shipping', b.id], status: b.status, meta: [[D, b.date], [['الخط', 'Route'], `${b.route} ${nameOf(b, 'route_name')}`], [['المندوب', 'Salesperson'], b.salesperson], [['السائق', 'Driver'], b.driver], [['رقم الشاحنة', 'Truck number'], b.track_no], [['الصناديق', 'Crates'], b.crates_out || ''], [['الحالة', 'Status'], said(b.status)]],
    tables: [{ cols: [SKU, ITEM, c('load', ['المحمّل', 'Load'], 'qty'), UOM, c('damage_qty', ['التالف', 'Damage'], 'qty'), c('perished_qty', ['المنتهي', 'Perished'], 'qty'), c('return_qty', ['المرتجع', 'Return'], 'qty')], rows: lines, foot: { sku: 'Total', load: total(lines, 'load') } }], notes: [[NOTES, b.note]],
    bill: sheet(over), form: final ? 1 : undefined, forms: [[['نسخة التحميل: خانات فارغة', 'Load-out copy: empty boxes'], sheet(false)], [['النسخة النهائية: المرتجع والتالف والمنتهي', 'Final copy: return, damage and perished'], sheet(true)]],
  }
})
const contractSpec = (r: Row): Spec => ({
  title: ['عقد توريد', 'Supply contract'], number: r.number, doc: ['contract', r.id], status: r.status, barcode: true, meta: [[D, r.date], [['من', 'From'], r.start_date], [['إلى', 'To'], r.end_date], [['العملة', 'Currency'], r.currency]], parties: [[['المورد', 'Supplier'], [r.partner]]],
  tables: [{ cols: [LINE, ITEM, PRICE, c('min_qty', ['من كمية', 'From quantity'], 'qty'), c('committed_qty', ['الكمية المتعاقد عليها', 'Agreed quantity'], 'qty')], rows: numbered(r.lines) }], notes: [[NOTES, r.notes]], signs: [['الطرف الأول', 'First party'], ['الطرف الثاني', 'Second party']],
})
const productionSpec = (m: Row): Spec => ({
  title: ['أمر إنتاج', 'Production order'], number: m.number, doc: ['production', m.id], status: m.status, barcode: true,
  meta: [[['المنتج', 'Product'], `${m.sku} · ${nameOf(m, 'product')}`], [QTY, `${qty(m.qty)} ${nameOf(m, 'uom')}`], [['المنتَج فعلياً', 'Produced'], Number(m.produced_qty) ? `${qty(m.produced_qty)} ${nameOf(m, 'uom')}` : ''], [D, m.date], [['تاريخ الاستحقاق', 'Due date'], m.due_date], [['المستودع', 'Warehouse'], nameOf(m, 'warehouse')], [['الحالة', 'Status'], said(m.status)]],
  tables: [{ title: ['المواد المطلوبة', 'Materials'], cols: [LINE, SKU, ITEM, UOM, Q, c('value', ['التكلفة', 'Cost'], 'money'), c('blank', ['المصروف فعلياً', 'Actually used'], undefined, { text: () => '' })], rows: numbered(m.components) }], signs: [S.store, ['مشرف الإنتاج', 'Production supervisor'], ['الجودة', 'Quality']],
})
const workSpec = (w: Row): Spec => ({
  title: ['أمر صيانة', 'Maintenance order'], number: w.number, doc: ['work_order', w.id], status: w.status, barcode: true, meta: [[D, w.date], [['المعدة', 'Equipment'], `${w.equipment_code} · ${w.equipment}`], [['النوع', 'Type'], said(w.kind)], [['الفني', 'Technician'], w.employee], [['أُنجز في', 'Done on'], w.done_on], [['ساعات العمل', 'Labour hours'], Number(w.hours) ? qty(w.hours) : ''], [['ساعات التوقف', 'Downtime hours'], Number(w.downtime) ? qty(w.downtime) : '']],
  tables: w.parts.length ? [{ title: ['القطع المستخدمة', 'Parts used'], cols: [LINE, SKU, ITEM, UOM, Q, c('value', ['القيمة', 'Value'], 'money')], rows: numbered(w.parts) }] : [], notes: [[['العمل المطلوب', 'Work to do'], w.description], [NOTES, w.notes]], signs: [['الفني', 'Technician'], ['مستلم المعدة', 'Equipment owner'], S.approved],
})
const claimSpec = (r: Row): Spec => ({
  title: ['مطالبة مصروفات', 'Expense claim'], number: r.number, doc: ['claim', r.id], status: r.status, barcode: true, meta: [[D, r.date], [['الموظف', 'Employee'], r.employee], [['الحالة', 'Status'], said(r.status)], [['بتّ فيه', 'Decided by'], r.decided_by_name]],
  tables: [{ cols: [LINE, c('date', D), c('description', ['البيان', 'Description']), c('account', ['الحساب', 'Account']), c('amount', ['المبلغ', 'Amount'], 'money'), c('tax', ['منه ضريبة', 'Tax in it'], 'money')], rows: numbered(r.lines) }], totals: [[TOTAL, money(r.total), true]], notes: [[['الغرض', 'Purpose'], r.purpose]], signs: [['الموظف', 'Employee'], S.approved, ['المحاسب', 'Accountant']],
})
const voucherSpec = (p: Row): Spec => ({
  title: p.direction === 'in' ? ['سند قبض', 'Receipt voucher'] : ['سند صرف', 'Payment voucher'], number: p.number, doc: ['payment', p.id], status: p.status, barcode: true, meta: [[D, p.date], [['طريقة الدفع', 'Method'], said(p.method)], [['الحساب', 'Account'], nameOf(p, 'bank')], [['المرجع', 'Reference'], p.reference]],
  parties: [[p.direction === 'in' ? ['استلمنا من', 'Received from'] : ['صُرف إلى', 'Paid to'], [p.partner]]], totals: [[['المبلغ', 'Amount'], `${money(p.amount)} ${p.currency}`, true]],
  tables: p.allocations.length ? [{ title: ['سداداً للفواتير', 'For invoices'], cols: [LINE, c('number', ['الفاتورة', 'Invoice']), c('date', D), c('amount', ['المبلغ', 'Amount'], 'money')], rows: numbered(p.allocations) }] : [], notes: [[['المبلغ كتابةً', 'Amount in words'], inWords(p.amount, p.currency, lang)], [['دفعة مقدمة', 'Advance'], Number(p.unallocated) ? `${money(p.unallocated)} ${p.currency}` : '']], signs: [['المحاسب', 'Accountant'], S.approved, p.direction === 'in' ? ['الدافع', 'Payer'] : S.got],
})
const journalSpec = (e: Row): Spec => ({
  title: ['سند قيد', 'Journal voucher'], number: e.number, doc: ['journal', e.id], barcode: true, meta: [[D, e.date], [['النوع', 'Type'], said(e.kind)], [['سجّله', 'Posted by'], e.creator], [['معكوس بالقيد', 'Reversed by'], e.reversed_by]],
  tables: [{ cols: [c('code', ['الرمز', 'Code']), c('account', ['الحساب', 'Account']), c('partner', ['الطرف', 'Partner'], undefined, { text: (l) => l.partner ?? '' }), c('cost_center', ['مركز التكلفة', 'Cost center'], undefined, { text: (l) => [l.cost_center, l.project].filter(Boolean).join(' · ') }), c('debit', ['مدين', 'Debit'], 'money'), c('credit', ['دائن', 'Credit'], 'money')], rows: e.lines, foot: { code: t(['المجموع', 'Total']), debit: e.total, credit: e.total } }], notes: [[['البيان', 'Memo'], nameOf(e, 'memo')]], signs: [S.made, S.checked, S.approved],
})
const slipSpec = (r: Row): Spec[] => r.lines.map((l: Row): Spec => ({
  title: ['قسيمة راتب', 'Payslip'], number: `${r.number}-${l.code}`, doc: ['payslip', l.id], status: r.status, meta: [[['الشهر', 'Month'], `${String(r.month).padStart(2, '0')}/${r.year}`], [['الموظف', 'Employee'], l.employee], [['الرقم الوظيفي', 'Employee no.'], l.code], [['مركز التكلفة', 'Cost center'], l.cost_center], [['الآيبان', 'IBAN'], l.iban]],
  tables: [{ cols: [c('what', ['البيان', 'Description']), c('plus', ['استحقاق', 'Earnings'], 'money'), c('minus', ['استقطاع', 'Deductions'], 'money')], rows: ([[['الراتب والبدلات', 'Salary and allowances'], l.salary, null], [['عمل إضافي', 'Overtime'], l.overtime, null], [['إجازة بدون راتب', 'Unpaid leave'], null, l.unpaid_leave], [['التأمينات الاجتماعية', 'Social insurance'], null, l.insurance]] as [Label, any, any][]).filter(([, a, b]) => Number(a ?? 0) || Number(b ?? 0)).map(([k, plus, minus]) => ({ what: t(k), plus, minus })) }],
  totals: [[['صافي الراتب', 'Net pay'], money(l.net), true]], signs: [['شؤون الموظفين', 'HR'], ['الموظف', 'Employee']],
}))
const inspectionSpec = (i: Row): Spec => ({
  title: ['تقرير فحص جودة', 'Quality inspection report'], number: i.number, doc: ['inspection', i.id], barcode: true, meta: [[D, i.date], [['المرحلة', 'Stage'], said(i.stage)], [['الصنف', 'Item'], `${i.sku} · ${nameOf(i, 'product')}`], [['التشغيلة', 'Batch'], i.lot], [['المستند', 'Document'], i.document], [['المورد', 'Supplier'], i.partner], [QTY, `${qty(i.qty)} ${nameOf(i, 'uom')}`], [['حجم العينة', 'Sample size'], qty(i.sample_size)], [['حد القبول', 'Acceptance number'], i.accept_number], [['العيوب', 'Defects'], i.status === 'open' ? '' : i.defects], [['المقبول', 'Accepted'], i.status === 'open' ? '' : `${qty(i.accepted_qty)} ${nameOf(i, 'uom')}`], [['النتيجة', 'Result'], said(i.status)], [['الفاحص', 'Inspector'], i.inspector]],
  tables: i.results?.length ? [{ cols: [LINE, c('name', ['الفحص', 'Check'], undefined, { text: (x) => x.name ?? x.check_name ?? x.label }), c('min', ['الأدنى', 'Min'], 'qty'), c('max', ['الأعلى', 'Max'], 'qty'), c('low', ['أقل قراءة', 'Lowest'], 'qty'), c('high', ['أعلى قراءة', 'Highest'], 'qty'), c('failed', ['غير مطابق', 'Failed'], 'int')], rows: numbered(i.results) }] : [], notes: [[NOTES, i.notes]], signs: [['الفاحص', 'Inspector'], S.approved],
})

const base: Col[] = [c('number', NO), c('date', D)], STATUSC = c('status', ['الحالة', 'Status'], 'status'), PARTNER = c('partner', ['الطرف', 'Partner']), KIND = c('kind', ['النوع', 'Type'], 'enum'), WH = c('warehouse', ['المستودع', 'Warehouse']), SUM = c('total', TOTAL, 'money')
const f = (code: string, title: Label, list: string, perm: string, type: string | ((r: Row) => string), spec: Form['spec'], cols: Col[], more: Partial<Form> = {}): Form => ({ code, title, list, perm, type: typeof type === 'string' ? () => type : type, spec, cols: [...base, ...cols], ...more })
export const FORMS: Record<string, Form> = {
  sale_order: f('ZPVA', ['عروض الأسعار وأوامر البيع', 'Quotations and sales orders'], '/sales/orders', 'sales:read', 'sale_order', orderSpec('sale'), [PARTNER, SUM, STATUSC]),
  sale_invoice: f('VF31', ['فواتير العملاء', 'Customer invoices'], '/sales/invoices', 'sales:read', 'sale_invoice', invoiceSpec('sale'), [PARTNER, KIND, SUM, STATUSC]),
  shipment: f('VL71', ['سندات التسليم والاستلام', 'Delivery and receipt notes'], '/shipments', 'inventory:read', 'shipment', shipmentSpec, [PARTNER, KIND, WH]),
  delivery: f('VL74', ['التسليمات', 'Outbound deliveries'], '/deliveries', 'inventory:read', 'delivery', deliverySpec, [PARTNER, c('order_number', ['أمر البيع', 'Sales order']), STATUSC]),
  purchase_order: f('ME9F', ['أوامر الشراء', 'Purchase orders'], '/purchases/orders', 'purchase:read', 'purchase_order', orderSpec('purchase'), [PARTNER, SUM, STATUSC]),
  purchase_invoice: f('ZPMR', ['فواتير الموردين', 'Supplier invoices'], '/purchases/invoices', 'purchase:read', 'purchase_invoice', invoiceSpec('purchase'), [PARTNER, KIND, SUM, STATUSC]),
  rfq: f('ME9A', ['طلبات عروض الأسعار', 'Requests for quotation'], '/rfqs', 'purchase:read', 'rfq', rfqSpec, [WH, STATUSC]),
  contract: f('ME9K', ['عقود التوريد', 'Supply contracts'], '/contracts', 'purchase:read', 'contract', contractSpec, [PARTNER, STATUSC]),
  requisition: f('ZPPR', ['طلبات الشراء', 'Purchase requisitions'], '/requisitions', 'purchase:read', 'requisition', prSpec, [WH, STATUSC]),
  material: f('MB90', ['المستندات المادية', 'Material documents'], '/material-docs', 'inventory:read', (r) => `material_${r.source}`, materialSpec, [KIND, WH, c('party', ['الجهة', 'Party'])], { id: (r) => Number(String(r.id).split('/').pop()) }),
  reservation: f('ZPRS', ['سندات الحجز', 'Reservations'], '/reservations', 'inventory:read', 'reservation', reservationSpec, [WH, c('target', ['لصالح', 'For']), c('state', ['الحالة', 'Status'], 'status')]),
  transfer: f('ZPST', ['أوامر النقل', 'Stock transfers'], '/transfers', 'inventory:read', 'transfer', transferSpec, [c('from_site', ['من', 'From']), c('to_site', ['إلى', 'To']), c('state', ['الحالة', 'Status'], 'status')]),
  shipping: f('ZVSPRINT', ['فواتير الشحن', 'Van sales dispatch print'], '/ship-bills', 'inventory:read', 'shipping', shippingSpec, [c('route', ['الخط', 'Route']), c('salesperson', ['المندوب', 'Salesperson']), KIND, STATUSC]),
  shipping_final: f('ZVSFINAL', ['فواتير الشحن النهائية', 'Final shipping bills'], '/ship-bills', 'inventory:read', 'shipping', (b) => shippingSpec(b, true), [c('route', ['الخط', 'Route']), c('salesperson', ['المندوب', 'Salesperson']), KIND, STATUSC]),
  wave: f('LT31', ['قوائم الالتقاط', 'Pick lists'], '/waves', 'inventory:read', 'wave', waveSpec, [WH, STATUSC]),
  inspection: f('ZPQA', ['تقارير الفحص', 'Inspection reports'], '/quality/inspections', 'inventory:read', 'inspection', inspectionSpec, [c('product', ['الصنف', 'Item']), STATUSC]),
  production: f('CO04', ['أوامر الإنتاج', 'Production orders'], '/production', 'manufacturing:read', 'production', productionSpec, [c('product', ['المنتج', 'Product']), STATUSC]),
  work_order: f('IW3D', ['أوامر الصيانة', 'Maintenance orders'], '/work-orders', 'assets:read', 'work_order', workSpec, [c('equipment', ['المعدة', 'Equipment']), STATUSC]),
  payment: f('FBZ5', ['سندات القبض والصرف', 'Receipt and payment vouchers'], '/payments', 'finance:read', 'payment', voucherSpec, [PARTNER, c('direction', ['الاتجاه', 'Direction'], 'enum'), c('amount', ['المبلغ', 'Amount'], 'money'), STATUSC]),
  journal: f('ZPFB', ['سندات القيد', 'Journal vouchers'], '/journal', 'finance:read', 'journal', journalSpec, [c('memo', ['البيان', 'Memo']), SUM]),
  payslip: { code: 'ZPPY', title: ['قسائم الرواتب', 'Payslips'], list: '/payroll', perm: 'hr:read', type: () => 'payroll', spec: slipSpec, cols: [c('number', NO), c('month', ['الشهر', 'Month'], undefined, { text: (r) => `${r.month}/${r.year}`, render: (r) => <span className="num">{r.month}/{r.year}</span> }), c('net', ['الصافي', 'Net'], 'money'), STATUSC] },
  claim: f('ZPEX', ['مطالبات المصروفات', 'Expense claims'], '/claims', '', 'claim', claimSpec, [c('employee', ['الموظف', 'Employee']), SUM, STATUSC]),
}
/** The full record behind a list row. */
export const detail = (kind: string, r: Row) => api<Row>(`${FORMS[kind]!.list}/${r.id}`)
/** "Print / export" on the screen of one document; `load` when the screen has only the list row. */
export function PrintDoc({ kind, row, load }: { kind: string; row: Row; load?: boolean }) {
  const x = FORMS[kind]!, [full, setFull] = useState<Row | null>(load ? null : row)
  useEffect(() => { if (load) detail(kind, row).then(setFull, (e) => say('E', e.message)); else setFull(row) }, [row, load])
  return full && <Output code={x.code} title={x.title} build={() => x.spec(full)} />
}

/** The print window of one document, opened straight from a list. */
export function DocPrint({ kind, row, onClose }: { kind: string; row: Row; onClose: () => void }) {
  const x = FORMS[kind]!, [build, setBuild] = useState<(() => Spec[]) | null>(null)
  useEffect(() => { detail(kind, row).then((full) => setBuild(() => () => [x.spec(full)].flat()), (e) => say('E', e.message)) }, [kind, row, x])
  return build && <OutputDialog code={x.code} title={x.title} build={build} name={x.code} onClose={onClose} />
}
