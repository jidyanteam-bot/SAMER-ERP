// Desktop edition: starts a private PostgreSQL and the SAMER ERP server, opens a window, and shuts both down with it.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
// ProgramData, not the user profile: PostgreSQL is unreliable under paths with Arabic user names
/** The product was called SS ERP before 0.4.1 and SAM ERP before 0.7.2; folders made then are still used. The installer looks in the same order. */
const folder = (base) => join(base, ['SS ERP', 'SAM ERP'].find((n) => existsSync(join(base, n))) ?? 'SAMER ERP')
const data = process.env.SSERP_DATA ?? folder(process.env.ProgramData)
const PORT = 3939, URL_ = `http://localhost:${PORT}`
const bin = (n) => join(root, 'pgsql', 'bin', `${n}.exe`)
const pgdata = join(data, 'database'), log = join(data, 'samer-erp.log'), conf = join(data, 'config.json')
const lan = existsSync(join(root, 'lan.enabled'))
mkdirSync(data, { recursive: true })
const say = (m) => appendFileSync(log, `${new Date().toISOString()} ${m}\n`)
const notepad = (f) => spawn('notepad.exe', [f], { detached: true, stdio: 'ignore' }).unref()
const healthy = () => new Promise((ok) => {
  const q = get(`http://127.0.0.1:${PORT}/api/health`, (r) => { let b = ''; r.on('data', (d) => { b += d }).on('end', () => ok(r.statusCode === 200 && b === '{"ok":true}')) })
  q.on('error', () => ok(false)).setTimeout(2000, () => q.destroy())
})
// output goes to the log file, never to a pipe: postgres would inherit the pipe and the call would never return
const out = openSync(log, 'a')
const pg = (exe, args) => { const r = spawnSync(bin(exe), args, { stdio: ['ignore', out, out], windowsHide: true, timeout: 120_000 }); if (r.error) throw r.error; return r.status }

function window_() {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean).map((p) => join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync)
  if (!edge) { spawn('cmd', ['/c', 'start', '', URL_], { stdio: 'ignore', windowsHide: true }); return new Promise(() => {}) }
  // its own profile, so this process lives exactly as long as the window
  const profile = join(folder(process.env.LOCALAPPDATA ?? data), 'window')
  return new Promise((done) => spawn(edge, [`--app=${URL_}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-features=msStartupBoost'], { stdio: 'ignore' }).on('exit', done).on('error', done))
}
const freePort = () => new Promise((ok, no) => { const s = createServer().once('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })

let server
const stop = () => { server?.kill(); if (existsSync(join(pgdata, 'postmaster.pid'))) pg('pg_ctl', ['stop', '-D', pgdata, '-m', 'fast', '-w']) }

async function main() {
  if (await healthy()) return window_() // already running: just show another window
  let c = existsSync(conf) ? JSON.parse(readFileSync(conf, 'utf8')) : null
  if (!c || !existsSync(join(pgdata, 'PG_VERSION'))) {
    if (existsSync(pgdata) && !c) throw new Error(`${pgdata} exists but ${conf} is missing; refusing to touch it`)
    c = { db: randomBytes(18).toString('hex'), admin: randomBytes(8).toString('base64url') }
    const pw = join(data, 'pw.tmp')
    writeFileSync(pw, c.db)
    let code
    try { code = pg('initdb', ['-D', pgdata, '-U', 'sserp', '-A', 'scram-sha-256', `--pwfile=${pw}`, '-E', 'UTF8', '--locale=C']) } finally { rmSync(pw) }
    if (code !== 0) { rmSync(pgdata, { recursive: true, force: true }); throw new Error(`initdb failed (${code})`) }
    writeFileSync(conf, JSON.stringify(c))
  }
  if (existsSync(join(pgdata, 'postmaster.pid'))) pg('pg_ctl', ['stop', '-D', pgdata, '-m', 'fast', '-w']) // left over from a crash
  const port = await freePort()
  if (pg('pg_ctl', ['start', '-D', pgdata, '-w', '-l', join(data, 'postgres.log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1`]) !== 0) throw new Error('PostgreSQL did not start; see postgres.log')
  server = spawn(process.execPath, [join(root, 'app', 'apps', 'api', 'src', 'server.ts')], {
    cwd: join(root, 'app'), stdio: ['ignore', out, out], windowsHide: true,
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: `postgres://sserp:${c.db}@127.0.0.1:${port}/postgres`, PORT: String(PORT), HOST: lan ? '0.0.0.0' : '127.0.0.1', SHOW_LAN: String(lan), TRIAL: '1', ...(c.admin && { ADMIN_PASSWORD: c.admin }) },
  })
  let dead = false
  server.on('exit', () => { dead = true })
  for (let i = 0; !(await healthy()); i++) { if (dead || i > 240) throw new Error('The server did not start'); await new Promise((r) => setTimeout(r, 250)) }
  if (c.admin) {
    const f = join(data, 'login.txt')
    writeFileSync(f, `\ufeffSAM ERP\r\n\r\nبيانات الدخول الأولى:\r\nالبريد: admin@example.com\r\nكلمة المرور: ${c.admin}\r\n\r\nغيّر كلمة المرور من: الإدارة ← المستخدمون والصلاحيات، ثم احذف هذا الملف.\r\n\r\nYour first sign-in:\r\nE-mail: admin@example.com\r\nPassword: ${c.admin}\r\n\r\nChange the password under Admin > Users, then delete this file.\r\n\r\n${f}\r\n`)
    writeFileSync(conf, JSON.stringify({ db: c.db }))
    notepad(f)
  }
  say('ready')
  await window_()
}
try { await main() } catch (e) { say(`FAILED ${e.stack}`); notepad(log); process.exitCode = 1 }
if (server) { stop(); say('stopped') }
process.exit()
