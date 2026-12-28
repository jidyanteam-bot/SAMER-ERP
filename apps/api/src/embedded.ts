/**
 * The phone edition: PostgreSQL itself, compiled to WebAssembly (PGlite), runs inside this process, so the whole system
 * works on one device without a server or a network. Start with: DATA_DIR=<folder> node src/embedded.ts
 */
import { existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

const answers = (path: string) => new Promise<boolean>((done) => { const c = connect(path).on('connect', () => { c.destroy(); done(true) }).on('error', () => done(false)) })

/** Serves the database on a socket file in a private folder: no port, so no other app can reach it. */
export async function startDatabase(dir: string, data: string | undefined) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, '.s.PGSQL.5432')
  // two processes writing to the same files would destroy them
  for (let i = 0; await answers(path); i++) { if (i > 40) throw new Error('This database is already open'); await new Promise((r) => setTimeout(r, 250)) }
  if (existsSync(path)) unlinkSync(path) // left over when the system stopped the app
  const pg = await PGlite.create({ dataDir: data })
  const server = new PGLiteSocketServer({ db: pg, path })
  await server.start()
  process.env.DB_SOCKET = path
  process.env.DB_POOL = '1' // one connection: this edition serves one device
  return { pg, stop: async () => { await server.stop(); await pg.close() } }
}

const free = (port: number) => new Promise<boolean>((done) => { const s = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => s.close(() => done(true))) })

if (import.meta.main) {
  // the app shows the last lines: the reason, not the minified source line Node.js would print
  for (const e of ['uncaughtException', 'unhandledRejection'] as const) process.on(e, (x: any) => { console.log(String(x?.stack ?? x).split('\n').slice(0, 8).map((l) => l.slice(0, 200)).join('\n')); process.exit(1) })
  const dir = process.env.DATA_DIR ?? './data'
  const base = await startDatabase(dir, join(dir, 'database'))
  let port = Number(process.env.PORT ?? 3939)
  while (!(await free(port))) port++
  Object.assign(process.env, { PORT: String(port), HOST: '127.0.0.1' })
  // the sample company of the phone app, in a folder of its own; the app deletes the folder when the first start is cut short
  if (process.env.DEMO && !existsSync(join(dir, 'ready'))) await (await import('./demo.ts')).fill((await import('./trial.ts')).DEMO_PASSWORD)
  const server = await import('./server.ts')
  let stopping = false
  const stop = async () => { if (stopping) return; stopping = true; await server.stop(); await base.stop(); process.exit(0) }
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, stop)
  if (process.env.WITH_PARENT) process.stdin.on('end', stop).resume() // the app that started this one is gone
  console.log(`READY ${port}`) // read by the app: only the process it started can say which port is the real one
}
