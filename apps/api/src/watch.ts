import { db, type Row, type Tx, useSchema } from './db.ts'

/**
 * Notes faults while people work: unexpected errors, refusals and slow answers. They are counted in memory and
 * written once a minute, so that watching costs the user nothing and a broken database does not make things worse.
 */
type Event = { schema: string; kind: 'error' | 'refused' | 'slow'; route: string; code?: string; ar?: string; en?: string; place?: string; user?: number | null; ms?: number }
const seen = new Map<string, Event & { count: number; users: Set<number>; at: Date; worst: number }>()
const plain = (s = '') => s.replace(/[\d\u0660-\u0669]+([.,:-][\d\u0660-\u0669]+)*/g, '#').replace(/\s+/g, ' ').trim().slice(0, 300) // the same fault on another document is the same fault

export function observe(e: Event) {
  const ar = plain(e.ar), en = plain(e.en), key = [e.schema, e.kind, e.route, e.code ?? '', en].join('|'), old = seen.get(key)
  if (!old && seen.size > 2000) return
  const x = old ?? { ...e, ar, en, count: 0, users: new Set<number>(), at: new Date(), worst: 0 }
  x.count++; x.at = new Date(); x.worst = Math.max(x.worst, Math.round(e.ms ?? 0)); if (e.user && x.users.size < 200) x.users.add(e.user)
  seen.set(key, x)
}
const traffic = new Map<string, { requests: number; errors: number }>()
/** Every answer counts, so that errors can be judged against the work done. */
export function answered(schema: string, failed: boolean) { const x = traffic.get(schema) ?? { requests: 0, errors: 0 }; x.requests++; if (failed) x.errors++; traffic.set(schema, x) }
const count = async (sql: Tx, schema: string) => {
  const x = traffic.get(schema); if (!x) return
  traffic.delete(schema) // answers that arrive while this is written start a new count
  await sql`insert into rca_traffic as t values (current_date, ${x.requests}, ${x.errors}) on conflict (day) do update set requests = t.requests + excluded.requests, errors = t.errors + excluded.errors`
}
/** Where in our own program an error came from: file and line, never data. */
export const placeOf = (e: any) => /((?:modules\/|src\/)[\w.-]+:\d+)/.exec(String(e?.stack ?? '').split('\n').filter((l) => !l.includes('node_modules')).join('\n'))?.[1] ?? ''

const save = async (sql: Tx, xs: (typeof seen extends Map<string, infer V> ? V : never)[]) => {
  for (const x of xs) await sql`insert into rca_events as e (day, kind, route, code, ar, en, place, count, users, worst_ms, last_at) values (current_date, ${x.kind}, ${x.route}, ${x.code ?? ''}, ${x.ar ?? ''}, ${x.en ?? ''}, ${x.place ?? ''}, ${x.count}, ${[...x.users]}, ${x.worst}, ${x.at})
    on conflict (day, kind, route, code, en) do update set count = e.count + excluded.count, users = (select coalesce(array_agg(distinct u), '{}') from unnest(e.users || excluded.users) u), worst_ms = greatest(e.worst_ms, excluded.worst_ms), last_at = excluded.last_at, place = excluded.place`
}
/** What was seen in one company, written in a transaction that is already open: the phone edition has a single connection. */
export async function writeEventsOf(sql: Tx, schema: string) {
  const mine = [...seen].filter(([, x]) => x.schema === schema)
  await save(sql, mine.map(([, x]) => x)); await count(sql, schema)
  for (const [k] of mine) seen.delete(k)
}
export async function writeEvents() {
  const list = [...seen.values()]; let bad: unknown; seen.clear()
  for (const schema of new Set([...list.map((x) => x.schema), ...traffic.keys()])) { const xs = list.filter((x) => x.schema === schema)
    try { await db.begin(async (s) => { const sql = s as unknown as Tx; await useSchema(sql, schema); await save(sql, xs); await count(sql, schema) }) }
    catch (e) { for (const x of xs) if (!seen.has(key(x))) seen.set(key(x), x); bad = e } // kept for the next minute
  }
  if (bad) throw bad
}
const key = (x: Row) => [x.schema, x.kind, x.route, x.code ?? '', x.en].join('|')
