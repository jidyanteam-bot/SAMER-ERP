import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { D, fail, list, one, r2, route, setting, zList, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'

/** ZATCA QR: tag, length and UTF-8 value for seller, VAT number, time, total with VAT and VAT, in base64. */
export function qrTlv(fields: string[]): string {
  return Buffer.concat(fields.map((v, i) => {
    const b = Buffer.from(v, 'utf8')
    if (b.length > 255) fail('اسم الشركة أطول من المسموح في رمز QR', 'Company name is too long for the QR code')
    return Buffer.concat([Buffer.from([i + 1, b.length]), b])
  })).toString('base64')
}
export const validVatNumber = (n: string) => /^3\d{13}3$/.test(n)
const stamp = (d: Date) => new Date(d).toISOString().slice(0, 19) + 'Z'

/** Phase-1 QR for the printed invoice; null until the company has a tax number. */
export async function invoiceQr(sql: Tx, inv: Row): Promise<string | null> {
  const [e] = await sql`select qr from einvoices where invoice_id = ${inv.id}`
  if (e) return e.qr
  const c = await setting(sql, 'company')
  return c?.tax_number ? qrTlv([c.name, c.tax_number, stamp(inv.issued_at), D(inv.base_total).toFixed(2), D(inv.base_tax).toFixed(2)]) : null
}

const x = (v: unknown) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;')
const el = (name: string, v: unknown, attrs = '') => (v === '' || v == null ? '' : `<${name}${attrs}>${x(v)}</${name}>`)
const FIRST_HASH = Buffer.from(createHash('sha256').update('0').digest('hex')).toString('base64') // prescribed for the first invoice of a chain

function party(tag: string, p: Row) {
  const address = p.street || p.city || p.address ? `<cac:PostalAddress>${el('cbc:StreetName', p.street || p.address)}${el('cbc:BuildingNumber', p.building)}${el('cbc:CitySubdivisionName', p.district)}${el('cbc:CityName', p.city)}${el('cbc:PostalZone', p.postal)}<cac:Country><cbc:IdentificationCode>SA</cbc:IdentificationCode></cac:Country></cac:PostalAddress>` : ''
  return `<cac:${tag}><cac:Party>${p.cr_number ? `<cac:PartyIdentification><cbc:ID schemeID="CRN">${x(p.cr_number)}</cbc:ID></cac:PartyIdentification>` : ''}${address}<cac:PartyTaxScheme>${el('cbc:CompanyID', p.tax_number)}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity>${el('cbc:RegistrationName', p.name)}</cac:PartyLegalEntity></cac:Party></cac:${tag}>`
}

/** The invoice as UBL 2.1 in the ZATCA profile. `qr` is left out of the text that is hashed, as the specification requires. */
export function ubl(i: Row, lines: readonly Row[], e: { uuid: string; icv: number; pih: string; qr?: string }, seller: Row, buyer: Row, original: string | null, base: string): string {
  const cur = i.currency, m = (tag: string, v: unknown, c = cur) => `<cbc:${tag} currencyID="${x(c)}">${D(v as string).toFixed(2)}</cbc:${tag}>`
  const standard = Boolean(buyer.tax_number), at = stamp(i.issued_at)
  const category = (rate: string) => (D(rate).gt(0) ? 'S' : 'Z')
  const scheme = '<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>'
  const rates = [...Map.groupBy(lines, (l) => D(l.tax_rate).toString())]
  const ref = (id: string, body: string) => `<cac:AdditionalDocumentReference><cbc:ID>${id}</cbc:ID>${body}</cac:AdditionalDocumentReference>`
  const embed = (v: string) => `<cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${v}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>`
  const total = (list: readonly Row[], k: string) => list.reduce((s, l) => s.plus(l[k]), D(0))
  return `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">`
    + `<cbc:ProfileID>reporting:1.0</cbc:ProfileID><cbc:ID>${x(i.number)}</cbc:ID><cbc:UUID>${e.uuid}</cbc:UUID><cbc:IssueDate>${at.slice(0, 10)}</cbc:IssueDate><cbc:IssueTime>${at.slice(11)}</cbc:IssueTime>`
    + `<cbc:InvoiceTypeCode name="${standard ? '0100000' : '0200000'}">${i.kind === 'credit' ? 381 : 388}</cbc:InvoiceTypeCode>${el('cbc:Note', i.notes)}<cbc:DocumentCurrencyCode>${x(cur)}</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>${x(base)}</cbc:TaxCurrencyCode>`
    + (original ? `<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${x(original)}</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>` : '')
    + ref('ICV', `<cbc:UUID>${e.icv}</cbc:UUID>`) + ref('PIH', embed(e.pih)) + (e.qr ? ref('QR', embed(e.qr)) : '')
    + party('AccountingSupplierParty', seller) + party('AccountingCustomerParty', buyer)
    + `<cac:Delivery><cbc:ActualDeliveryDate>${i.date}</cbc:ActualDeliveryDate></cac:Delivery>`
    + `<cac:PaymentMeans><cbc:PaymentMeansCode>1</cbc:PaymentMeansCode>${i.kind === 'credit' ? el('cbc:InstructionNote', i.notes || 'Return') : ''}</cac:PaymentMeans>`
    + `<cac:TaxTotal>${m('TaxAmount', i.tax_total)}${rates.map(([r, ls]) => `<cac:TaxSubtotal>${m('TaxableAmount', total(ls, 'net'))}${m('TaxAmount', total(ls, 'tax'))}<cac:TaxCategory><cbc:ID>${category(r)}</cbc:ID><cbc:Percent>${D(r).toFixed(2)}</cbc:Percent>${category(r) === 'Z' ? el('cbc:TaxExemptionReasonCode', seller.zero_code) + el('cbc:TaxExemptionReason', seller.zero_reason) : ''}${scheme}</cac:TaxCategory></cac:TaxSubtotal>`).join('')}</cac:TaxTotal>`
    + `<cac:TaxTotal>${m('TaxAmount', i.base_tax, base)}</cac:TaxTotal>`
    + `<cac:LegalMonetaryTotal>${m('LineExtensionAmount', i.subtotal)}${m('TaxExclusiveAmount', i.subtotal)}${m('TaxInclusiveAmount', i.total)}${m('AllowanceTotalAmount', 0)}${m('PrepaidAmount', 0)}${m('PayableAmount', i.total)}</cac:LegalMonetaryTotal>`
    + lines.map((l, n) => `<cac:InvoiceLine><cbc:ID>${n + 1}</cbc:ID><cbc:InvoicedQuantity unitCode="PCE">${D(l.qty)}</cbc:InvoicedQuantity>${m('LineExtensionAmount', l.net)}<cac:TaxTotal>${m('TaxAmount', l.tax)}${m('RoundingAmount', D(l.net).plus(l.tax))}</cac:TaxTotal>`
      + `<cac:Item><cbc:Name>${x(l.description)}</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>${category(l.tax_rate)}</cbc:ID><cbc:Percent>${D(l.tax_rate).toFixed(2)}</cbc:Percent>${scheme}</cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="${x(cur)}">${r2(l.net).div(l.qty).toDecimalPlaces(6)}</cbc:PriceAmount></cac:Price></cac:InvoiceLine>`).join('')
    + '</Invoice>'
}

/** Numbers the invoice in an unbroken chain: each one carries the hash of the one before it. */
export async function issueEInvoice({ sql }: Ctx, inv: Row) {
  if (!(await setting(sql, 'einvoicing'))) return
  const seller = await setting(sql, 'company')
  const [c] = await sql`insert into sequences values ('ICV', 0, 1) on conflict (prefix, year) do update set last = sequences.last + 1 returning last` // held until commit, so the chain has one end
  const [prev] = await sql`select hash from einvoices order by icv desc limit 1`
  const buyer = await one(sql, sql`select name, tax_number, address from partners where id = ${inv.partner_id}`)
  const lines = await sql`select * from invoice_lines where invoice_id = ${inv.id} order by id`
  const original = inv.credited_id ? (await one(sql, sql`select number from invoices where id = ${inv.credited_id}`)).number as string : null
  const [{ uuid }] = await sql`select gen_random_uuid()::text as uuid` as any
  const e = { uuid, icv: c!.last as number, pih: (prev?.hash as string) ?? FIRST_HASH }
  const base = await setting(sql, 'base_currency') as string
  const hash = createHash('sha256').update(ubl(inv, lines, e, seller, buyer, original, base)).digest('base64')
  const qr = qrTlv([seller.name, seller.tax_number, stamp(inv.issued_at), D(inv.base_total).toFixed(2), D(inv.base_tax).toFixed(2)])
  await sql`insert into einvoices ${sql({ invoice_id: inv.id, icv: e.icv, uuid, previous_hash: e.pih, hash, qr, xml: '<?xml version="1.0" encoding="UTF-8"?>\n' + ubl(inv, lines, { ...e, qr }, seller, buyer, original, base) })}`
}

export function einvoiceRoutes(app: FastifyInstance) {
  const tag = 'E-invoicing'
  route(app, { method: 'GET', url: '/einvoices', perm: 'finance:read', tag, summary: 'Electronic invoices in chain order', query: zList }, ({ sql, query }) =>
    list(sql, sql`select e.invoice_id as id, e.icv, e.uuid, e.hash, e.previous_hash, i.number, i.kind, i.date, i.issued_at, i.total, i.tax_total, i.currency, p.name as partner, coalesce(lag(e.hash) over (order by e.icv), ${FIRST_HASH}) = e.previous_hash as linked
      from einvoices e join invoices i on i.id = e.invoice_id join partners p on p.id = i.partner_id`, query, { search: ['number', 'partner', 'uuid'], order: 'x.icv desc' }))
  route(app, { method: 'GET', url: '/einvoices/:id/xml', perm: 'sales:read', tag, summary: 'UBL file of an invoice' }, async ({ sql, id }) => {
    const e = await one(sql, sql`select e.xml, i.number from einvoices e join invoices i on i.id = e.invoice_id where invoice_id = ${id}`)
    return { name: `${e.number}.xml`, content: e.xml }
  })
}
