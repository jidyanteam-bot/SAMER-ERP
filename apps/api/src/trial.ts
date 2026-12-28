/**
 * "Try with sample data": a second company in a database of its own, served by a process of its own on this computer only.
 * Nothing in it can reach the real data. The desktop launcher turns the offer on with TRIAL=1; the phone app starts
 * embedded.ts with DEMO=1 instead, because one phone should not run two databases at once.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { fail } from './core.ts'
import { DATABASE_URL, db } from './db.ts'

/** Not a secret: the sample company answers only on the device it runs on. */
export const DEMO_PASSWORD = 'demo-password'
const NAME = `${decodeURIComponent(new URL(DATABASE_URL).pathname.slice(1)) || 'postgres'}_demo`, QUOTED = `"${NAME.replaceAll('"', '""')}"`
const local = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'

let child: ChildProcess | null = null, url = '', busy: Promise<string> | null = null

/** The usual port keeps the address, and with it the chosen language; any other will do when it is taken. */
const port = () => new Promise<number>((ok, no) => {
  const tryOn = (p: number) => { const s = createServer().once('error', (e) => (p ? tryOn(0) : no(e))).listen(p, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)) }) }
  tryOn(Number(process.env.PORT ?? 3000) + 1)
})
const ready = async () => (await db`select shobj_description(oid, 'pg_database') as note from pg_database where datname = ${NAME}`)[0]?.note === 'ready'
const quit = async () => {
  const c = child
  if (!c || c.exitCode !== null) return
  const gone = new Promise((ok) => c.once('exit', ok))
  c.stdin!.end() // it ends when this side goes away, also when this process is killed
  const h = setTimeout(() => c.kill('SIGKILL'), 8000)
  await gone; clearTimeout(h)
}

async function start(fresh: boolean) {
  if (!fresh && child && child.exitCode === null) return url
  await quit()
  if (fresh || !(await ready())) { // a filling that was cut short starts again from nothing
    await db.unsafe(`drop database if exists ${QUOTED} with (force)`)
    await db.unsafe(`create database ${QUOTED}`)
  }
  const at = await port(), { TRIAL: _, SHOW_LAN: __, ADMIN_EMAIL: ___, ...env } = process.env
  const c = spawn(process.execPath, [fileURLToPath(new URL('./trial-server.ts', import.meta.url))], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, env: { ...env, DEMO: '1', ADMIN_PASSWORD: DEMO_PASSWORD, TRIAL_HOME: `http://localhost:${process.env.PORT ?? 3000}`, DATABASE_URL: Object.assign(new URL(DATABASE_URL), { pathname: `/${encodeURIComponent(NAME)}` }).href, PORT: String(at), HOST: '127.0.0.1' },
  })
  child = c
  await new Promise<void>((ok, no) => {
    c.once('error', no).once('exit', () => no(new Error('The sample company did not start')))
    c.stdout!.on('data', (d) => { if (String(d).includes('DEMO READY')) ok(); else process.stdout.write(d) }) // an unread pipe would stop it
  })
  // 127.0.0.1, not localhost: browsers share sign-ins between ports of one name, and this must not end the real one
  return (url = `http://127.0.0.1:${at}`)
}

export async function trialRoutes(app: FastifyInstance) {
  const demo = !!process.env.DEMO, offer = !!process.env.TRIAL && !demo
  app.get('/api/demo', { schema: { hide: true } }, async (req) => {
    if (demo) return { mode: 'demo', home: process.env.TRIAL_HOME ?? null, password: DEMO_PASSWORD, users: await db`select u.email, u.name, r.name as role, r.name_en as role_en from users u join roles r on r.id = u.role_id where u.email <> 'admin@example.com' and u.active order by u.id` }
    return offer && local(req.ip) ? { mode: 'offer', exists: await ready() } : { mode: 'none' }
  })
  if (!offer) return
  app.post('/api/demo', { schema: { hide: true, body: z.object({ fresh: z.boolean().default(false) }) } }, async (req) => {
    if (!local(req.ip)) fail('التجربة متاحة على جهاز الكمبيوتر نفسه فقط', 'The sample company opens only on the computer itself', 403)
    busy ??= start((req.body as { fresh: boolean }).fresh).finally(() => { busy = null })
    return { url: await busy }
  })
  app.addHook('onClose', quit)
}
