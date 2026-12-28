import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { can, fail, list, one, route, zId, zList } from '../core.ts'

/** What was printed or sent as a file, how often and by whom. A second print of an invoice is a copy, and says so. */
export function outputRoutes(app: FastifyInstance) {
  const tag = 'Output', zDoc = z.object({ doc_type: z.string().min(1).max(40), doc_id: zId })
  route(app, { method: 'GET', url: '/outputs', perm: null, tag, summary: 'How often a document was put out', query: zDoc }, async ({ sql, query: q }) =>
    one(sql, sql`select count(*)::int as times, max(at) as last, (array_agg(u.name order by p.id desc))[1] as by from print_log p left join users u on u.id = p.user_id where doc_type = ${q.doc_type} and doc_id = ${q.doc_id}` as any))
  route(app, { method: 'POST', url: '/outputs', perm: null, tag, summary: 'Record that a document was put out', body: zDoc.extend({ output: z.string().min(1).max(20), number: z.string().max(60).nullish(), format: z.enum(['print', 'pdf', 'xlsx']), copies: z.coerce.number().int().min(1).max(20).default(1), lang: z.enum(['ar', 'en']) }) },
    async ({ sql, user, body }) => { await sql`insert into print_log ${sql({ ...body, number: body.number ?? null, user_id: user.id })}` })
  route(app, { method: 'GET', url: '/outputs/log', perm: null, tag, summary: 'Output log: mine, or everybody’s for administrators', query: zList }, ({ sql, user, query }) => {
    if (!user) fail('يرجى تسجيل الدخول', 'Please sign in', 401)
    return list(sql, sql`select p.*, u.name as user_name from print_log p left join users u on u.id = p.user_id where ${can(user, 'admin:read') ? sql`true` : sql`p.user_id = ${user.id}`}`, query, { search: ['number', 'user_name', 'output'], filters: ['doc_type', 'format', 'lang'] })
  })
}
