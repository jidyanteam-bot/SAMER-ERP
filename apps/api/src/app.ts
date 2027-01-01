import { createReadStream, existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import serveStatic from '@fastify/static'
import swagger from '@fastify/swagger'
import scalar from '@scalar/fastify-api-reference'
import { explainInput, explainKey } from './messages.ts'
import Fastify, { type FastifyInstance } from 'fastify'
import { hasZodFastifySchemaValidationErrors, jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'
import { AppError } from './core.ts'
import { db } from './db.ts'
import { PHONE_APP, adminRoutes, authRoutes } from './modules/admin.ts'
import { assetRoutes } from './modules/assets.ts'
import { commsRoutes } from './modules/comms.ts'
import { claimRoutes } from './modules/claims.ts'
import { companyRoutes } from './modules/companies.ts'
import { crmProjectRoutes } from './modules/crm-projects.ts'
import { einvoiceRoutes } from './modules/einvoice.ts'
import { eosRoutes } from './modules/eos.ts'
import { financeRoutes } from './modules/finance.ts'
import { hrRoutes } from './modules/hr.ts'
import { importRoutes } from './modules/import.ts'
import { insightRoutes } from './modules/insights.ts'
import { inventoryRoutes } from './modules/inventory.ts'
import { manufacturingRoutes } from './modules/manufacturing.ts'
import { masterRoutes } from './modules/master.ts'
import { personalRoutes } from './modules/personal.ts'
import { posRoutes } from './modules/pos.ts'
import { qualityRoutes } from './modules/quality.ts'
import { rateRoutes } from './modules/rates.ts'
import { recurringRoutes } from './modules/recurring.ts'
import { reportBuilderRoutes } from './modules/report-builder.ts'
import { reservationRoutes } from './modules/reservations.ts'
import { movementRoutes } from './modules/movements.ts'
import { outputRoutes } from './modules/output.ts'
import { reportRoutes } from './modules/reports.ts'
import { isoRoutes } from './modules/iso.ts'
import { performanceRoutes } from './modules/performance.ts'
import { rootCauseRoutes } from './modules/rootcause.ts'
import { linkRoutes } from './modules/link.ts'
import { liveRoutes } from './live.ts'
import { answered, observe, placeOf } from './watch.ts'
import { serviceRoutes } from './modules/service.ts'
import { shippingRoutes } from './modules/shipping.ts'
import { sourcingRoutes } from './modules/sourcing.ts'
import { supplyRoutes } from './modules/supply.ts'
import { deliveryRoutes, tradeRoutes } from './modules/trade.ts'
import { treasuryRoutes } from './modules/treasury.ts'
import { warehouseRoutes } from './modules/warehouse.ts'
import { trialRoutes } from './trial.ts'

const SLOW = 3000 // milliseconds a person should not have to wait
const MESSAGES: [RegExp, string, string][] = [
  [/ERP_PERIOD_CLOSED: (.*)/, 'الفترة المالية $1 مقفلة', 'Fiscal period $1 is closed'],
  [/ERP_ACCOUNT_NOT_POSTABLE: (.*)/, 'الحساب $1 لا يقبل الترحيل', 'Account $1 cannot be posted to'],
  [/ERP_IN_USE: (.*)/, 'لا يمكن تغيير الطبيعة بعد وجود حركات ($1)', 'Cannot change nature: $1'],
  [/ERP_SYSTEM_SITE: (.*)/, 'الموقع $1 يديره النظام ولا يُستخدم مباشرة', 'Site $1 is managed by the system and cannot be used directly'],
  [/ERP_SOURCE_LOOP: (.*)/, 'سلسلة التغذية تدور على نفسها عند $1', 'Supply chain loops back to $1'],
  [/ERP_BARCODE_USED: (.*)/, 'الباركود $1 مستخدم لصنف آخر', 'Barcode $1 already belongs to another item'],
  [/ERP_LOTS_IN_STOCK: (.*)/, 'لا يمكن تغيير تتبع التشغيلات والصنف $1 له رصيد', 'Batch tracking cannot change while $1 is in stock'],
  [/ERP_SERIAL_TWICE: (.*)/, 'الرقم التسلسلي $1 موجود في المخزون مسبقاً', 'Serial number $1 is already in stock'],
  [/ERP_BIN_IN_USE: (.*)/, 'الرف $1 فيه بضاعة أو له حركات', 'Bin $1 holds goods or has history'],
  [/ERP_IMMUTABLE.*/, 'السجلات المرحّلة لا تُعدّل', 'Posted records cannot be changed'],
  [/ERP_UNBALANCED.*/, 'القيد غير متوازن', 'Entry is out of balance'],
]

/** Database guard rails surface as readable messages; anything unexpected is logged and hidden. */
function describe(e: any): [number, string, string] {
  if (e instanceof AppError) return [e.status, e.ar, e.message]
  if (hasZodFastifySchemaValidationErrors(e)) { const x = explainInput(e.validation.map((v: any) => ({ ...v.params?.issue, code: v.keyword, ...v.params, message: v.message, path: v.instancePath.split('/').slice(1).map((k: string) => k.replaceAll('~1', '/')) }))); return [400, x.ar, x.en] }
  if (e?.name === 'ZodError' || e?.name === '$ZodError') { const x = explainInput(e.issues ?? []); return [400, x.ar, x.en] }
  if (e?.code === 'P0001') for (const [re, ar, en] of MESSAGES) { const m = re.exec(e.message); if (m) return [422, ar.replace('$1', m[1] ?? ''), en.replace('$1', m[1] ?? '')] }
  if (e?.code === '23505' || e?.code === '23503') { const x = explainKey(e, e.code); return [e.code === '23505' ? 409 : 422, x.ar, x.en] }
  if (e?.code === '23514') return [422, `قيمة مخالفة للقواعد (${e.constraint_name})`, `Rule violated (${e.constraint_name})`]
  if (e?.code === '22003') return [422, 'رقم خارج النطاق', 'Number out of range']
  if (e?.statusCode && e.statusCode < 500) return [e.statusCode, e.statusCode === 429 ? 'محاولات كثيرة، انتظر دقيقة' : 'طلب غير صالح', e.message]
  return [500, 'خطأ داخلي في الخادم', 'Internal server error']
}

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: process.env.TRUST_PROXY === 'true', routerOptions: { ignoreTrailingSlash: true } })
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler((e, req, reply) => {
    const [status, ar, en] = describe(e)
    if (status >= 500) req.log.error(e)
    const place = { schema: req.user?.company.schema ?? 'public', route: `${req.method} ${req.routeOptions.url ?? '?'}`, user: req.user?.id }
    if (status >= 500) observe({ ...place, kind: 'error', code: String((e as any)?.code ?? ''), en: String((e as any)?.message ?? e), place: placeOf(e) })
    else if (req.user && [400, 403, 409, 422].includes(status)) observe({ ...place, kind: 'refused', code: String(status), ar, en })
    reply.status(status).send({ error: { ar, en } })
  })
  app.decorateRequest('user', null)
  app.decorateRequest('device', null)
  app.decorateRequest('sessionHash', null)
  app.addHook('onSend', async (_req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' })
  })
  app.addHook('onResponse', async (req, reply) => {
    if (req.user) answered(req.user.company.schema, reply.statusCode >= 500)
    if (reply.elapsedTime > SLOW && req.user && reply.statusCode < 400) observe({ schema: req.user.company.schema, kind: 'slow', route: `${req.method} ${req.routeOptions.url ?? '?'}`, user: req.user.id, ms: reply.elapsedTime })
  })
  await app.register(cookie)
  await app.register(rateLimit, { global: false })
  await app.register(swagger, { openapi: { info: { title: 'SAMER ERP API', version: '0.8.8', license: { name: 'Apache-2.0' } } }, transform: jsonSchemaTransform })
  await app.register(scalar, { routePrefix: '/docs' })
  await app.register(async (api) => {
    for (const r of [authRoutes, adminRoutes, masterRoutes, tradeRoutes, deliveryRoutes, financeRoutes, inventoryRoutes, supplyRoutes, manufacturingRoutes, hrRoutes, assetRoutes, crmProjectRoutes, reportRoutes,
      sourcingRoutes, qualityRoutes, warehouseRoutes, posRoutes, treasuryRoutes, rateRoutes, eosRoutes, einvoiceRoutes, commsRoutes, companyRoutes, personalRoutes, recurringRoutes, serviceRoutes, claimRoutes, importRoutes, insightRoutes, reportBuilderRoutes, reservationRoutes, movementRoutes, shippingRoutes, outputRoutes, rootCauseRoutes, isoRoutes, performanceRoutes, linkRoutes, liveRoutes]) r(api)
    api.get('/api/health', { schema: { hide: true } }, async () => { await db`select 1`; return { ok: true } })
  })
  await app.register(trialRoutes)
  const web = process.env.WEB_DIR ?? fileURLToPath(new URL('../../web/dist', import.meta.url))
  if (existsSync(web)) await app.register(serveStatic, { root: web })
  // open to everyone on the network: a new phone has nobody signed in yet, and the program holds no data
  if (existsSync(PHONE_APP)) app.get('/phone', { schema: { hide: true } }, (_req, reply) => reply.headers({ 'content-type': 'application/vnd.android.package-archive', 'content-disposition': 'attachment; filename="SAMER-ERP.apk"', 'content-length': statSync(PHONE_APP).size }).send(createReadStream(PHONE_APP)))
  app.setNotFoundHandler((req, reply) => {
    if (existsSync(web) && req.method === 'GET' && !req.url.startsWith('/api')) return reply.sendFile('index.html') // SPA routes
    reply.status(404).send({ error: { ar: 'المسار غير موجود', en: 'Not found' } })
  })
  return app
}
