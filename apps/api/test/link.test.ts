import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { db, login, start, user, type Client } from './helpers.ts'
process.env.LINK_RATE_LIMIT = '10000'
const { find, join, proofOf, readInvite, relay } = await import('../src/linkclient.ts')
type Link = import('../src/linkclient.ts').Link

let s: Awaited<ReturnType<typeof start>>, a: Client, base = ''
before(async () => { s = await start(); a = s.admin; await s.app.listen({ port: 0, host: '127.0.0.1' }); base = `http://127.0.0.1:${(s.app.server.address() as any).port}`; await a.put('/link/settings', { address: base }) })
after(async () => { await s.stop() })
const wait = async (ok: () => unknown, ms = 4000) => { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) assert.fail(`waited too long: ${ok}`); await new Promise((r) => setTimeout(r, 20)) } }
const invite = async (c: Client, b: any = {}) => (await c.post('/link/invite', b)).link as string
const body = async (r: Response) => (await r.json()) as any
const cookies = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]!)
/** Listens the way a browser does. */
async function listen(url: string, cookie: string) {
  const stop = new AbortController(), got: { event: string; data: any }[] = [], r = await fetch(`${url}/api/live`, { headers: { cookie }, signal: stop.signal }); assert.equal(r.status, 200)
  const state = { got, done: false, stop: () => stop.abort(), has: (e: string) => got.some((x) => x.event === e) }
  void (async () => { let b = ''; try { for await (const c of r.body!.pipeThrough(new TextDecoderStream())) { b += c; for (let i; (i = b.indexOf('\n\n')) >= 0; b = b.slice(i + 2)) { const [e, d] = b.slice(0, i).split('\n'); got.push({ event: e!.slice(7), data: JSON.parse(d!.slice(6)) }) } } } catch { /* stopped */ } state.done = true })()
  await wait(() => state.has('hello')); return state
}

test('an invitation survives being sent as text, and nonsense is refused', async () => {
  const link = await invite(a), i = readInvite(`اضغط الرابط: ${link}\nشكراً`)!
  assert.equal(i.addresses[0], base); assert.ok(i.host && i.token && i.name)
  for (const x of ['', 'http://x/link', 'http://192.168.1.2/link#t=short&h=abcdefgh', link.replace('/link#', '/other#'), 'javascript:alert(1)/link#t=aaaaaaaaaaaaaaaaaaaaaaaa&h=abcdefgh']) assert.equal(readInvite(x), null)
  assert.deepEqual(readInvite(`${link}&a=ftp://bad,http://u:p@evil,http://10.0.0.9:3939`)!.addresses, [base, 'http://10.0.0.9:3939'])
})

test('a code works once, several devices link, and a stale one is refused', async () => {
  const one = readInvite(await invite(a))!, first = await join(one, { name: 'جوال 1', kind: 'phone' })
  await assert.rejects(join(one, { name: 'x', kind: 'phone' }), /expired or was used/)
  const many = readInvite(await invite(a, { uses: 3, minutes: 60 }))!, got = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => join(many, { name: `جهاز ${n}`, kind: 'phone' })))
  assert.equal(got.filter((x) => x.status === 'fulfilled').length, 3) // also when they all come at once
  const late = readInvite(await invite(a))!; await db`update link_invites set expires_at = now() - interval '1 second'`; await assert.rejects(join(late, { name: 'x', kind: 'phone' }), /expired/)
  const other = readInvite(await invite(a))!; await assert.rejects(join({ ...other, host: 'another-system' }, { name: 'x', kind: 'phone' }), /Cannot reach/)
  const d = await a.get('/link/devices'); assert.equal(d.rows.length, 4); assert.ok(d.rows.some((x: any) => x.id === first.device)); assert.ok(!JSON.stringify(d).includes('key'))
})

test('each links devices to their own account; only an administrator sees and links others', async () => {
  const sara = await user(s.app, a, 'sara', 'Sales representative'), me = (await sara.get('/link/devices')); assert.equal(me.rows.length, 0); assert.equal(me.users.length, 0)
  const admin = (await a.get('/auth/me')).id; await sara.fails(403, 'POST', '/link/invite', { user_id: admin }); await sara.fails(403, 'PUT', '/link/settings', { address: '' })
  const l = await join(readInvite(await invite(a, { user_id: me.home_id }))!, { name: 'جوال سارة', kind: 'phone' }), r = await fetch(`${base}/api/link/enter`, { method: 'POST', headers: { cookie: `dev=${l.key}` } }), sid = cookies(r).find((c) => c.startsWith('sid='))!
  assert.equal((await body(await fetch(`${base}/api/auth/me`, { headers: { cookie: sid } }))).name, 'sara')
  const adminDevice = (await a.get('/link/devices')).rows.find((x: any) => x.name === 'جوال 1'); await sara.fails(403, 'POST', `/link/devices/${adminDevice.id}/unlink`)
  await sara.post(`/link/devices/${l.device}/unlink`); assert.equal((await fetch(`${base}/api/auth/me`, { headers: { cookie: sid } })).status, 401)
})

test('a linked computer: changes show at once both ways, the link outlives a new password and a new address, and either side ends it', async () => {
  const l: Link = await join(readInvite(await invite(a))!, { name: 'PC-2', kind: 'computer' }), ended: string[] = [], moved: string[] = []
  l.addresses.unshift('http://127.0.0.1:9') // the address it had yesterday
  const r = await relay(l, 0, { onEnd: () => ended.push('x'), onMoved: (x) => moved.push(x.addresses[0]!) }), at = `http://localhost:${r.port}`
  try {
    const me = await body(await fetch(`${at}/api/link/me`)); assert.equal(me.linked, true); assert.equal(me.name, 'PC-2'); assert.deepEqual(moved, [base])
    const enter = async () => cookies(await fetch(`${at}/api/link/enter`, { method: 'POST' })).find((c) => c.startsWith('sid='))!
    let sid = await enter(); assert.ok(sid)
    const there = await listen(at, sid), here = await listen(base, `sid=${await login(s.app, 'admin@example.com', 'admin-password')}`)
    // from the linked computer to the main one and back
    await fetch(`${at}/api/partners`, { method: 'POST', headers: { cookie: sid, 'content-type': 'application/json', 'x-tab': 'tab-2' }, body: JSON.stringify({ code: 'C77', name: 'من الجهاز الثاني', is_customer: true, currency: 'SAR' }) }).then((x) => assert.equal(x.status, 200))
    await wait(() => here.has('changed')); assert.deepEqual(here.got.find((x) => x.event === 'changed')!.data.tabs, ['tab-2']); assert.ok((await a.get('/partners?q=C77')).rows.length)
    there.got.length = 0; const t0 = Date.now(); await a.post('/partners', { code: 'C78', name: 'من الرئيسي', is_customer: true, currency: 'SAR' }); await wait(() => there.has('changed')); assert.ok(Date.now() - t0 < 1500)
    assert.ok((await body(await fetch(`${at}/api/partners?q=C78`, { headers: { cookie: sid } }))).rows.length)
    // a check, a refusal and a read change nothing
    await new Promise((x) => setTimeout(x, 200)); there.got.length = 0
    await fetch(`${base}/api/partners`, { method: 'POST', headers: { cookie: sid, 'content-type': 'application/json', 'x-rehearse': '1' }, body: JSON.stringify({ code: 'C79', name: 'x', is_customer: true, currency: 'SAR' }) }); await a.call('POST', '/partners', {}); await a.get('/partners')
    await new Promise((x) => setTimeout(x, 300)); assert.equal(there.has('changed'), false)
    assert.equal((await a.get('/link/devices')).rows.find((x: any) => x.id === l.device).online, true)
    // a new password signs everyone out, yet the device stays linked
    await a.post('/auth/password', { current: 'admin-password', next: 'another-password' }); a = (await import('./helpers.ts')).client(s.app, await login(s.app, 'admin@example.com', 'another-password'))
    assert.equal((await fetch(`${at}/api/auth/me`, { headers: { cookie: sid } })).status, 401); sid = await enter(); assert.equal((await fetch(`${at}/api/auth/me`, { headers: { cookie: sid } })).status, 200)
    // the key stays inside the relay, and other names for this computer are refused
    const page = await fetch(`${at}/api/link/me`); assert.ok(!(await page.text()).includes(l.key)); assert.equal(page.headers.getSetCookie().length, 0)
    const { request } = await import('node:http'); assert.equal(await new Promise((ok) => request({ port: r.port, host: '127.0.0.1', path: '/api/link/me', headers: { host: 'evil.example' } }, (x) => { x.resume(); ok(x.statusCode) }).end()), 403)
    // signed in there with a password instead: ending the link ends that too
    const typed = cookies(await fetch(`${at}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'another-password' }) }))[0]!
    const live = await listen(at, sid); await a.post(`/link/devices/${l.device}/unlink`); await wait(() => live.has('unlinked') && live.done)
    for (const c of [sid, typed]) assert.equal((await fetch(`${at}/api/auth/me`, { headers: { cookie: c } })).status, 401)
    assert.equal(ended.length, 0); assert.equal((await body(await fetch(`${at}/api/link/me`))).ended, true); await wait(() => ended.length === 1)
    assert.equal(await find(l), 'ended'); here.stop(); there.stop()
  } finally { await r.stop() }
})

test('the device ends it itself, also while the main computer is away', async () => {
  const l = await join(readInvite(await invite(a))!, { name: 'PC-3', kind: 'computer' }); let ended = 0
  const r = await relay(l, 0, { onEnd: () => ended++ }), at = `http://localhost:${r.port}`
  assert.equal((await fetch(`${at}/_link/leave`, { method: 'POST' })).status, 415) // what a form on another page could send
  await fetch(`${at}/_link/leave`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); await wait(() => ended === 1); await r.stop()
  const d = (await a.get('/link/devices')).rows.find((x: any) => x.id === l.device); assert.equal(d.ended_by, 'device'); assert.ok(d.ended_at)
  const gone: Link = { addresses: ['http://127.0.0.1:9'], device: 1, key: 'k', host: 'h', name: 'الرئيسي <b>' }, r2 = await relay(gone, 0, { onEnd: () => ended++ }), at2 = `http://localhost:${r2.port}`
  const page = await fetch(at2, { headers: { accept: 'text/html' } }), text = await page.text(); assert.equal(page.status, 503); assert.ok(text.includes('غير متاح') && !text.includes('<b>الرئيسي <b>')); assert.equal((await fetch(`${at2}/api/auth/me`)).status, 502); assert.equal((await fetch(`${at2}/api/health`)).status, 200)
  await fetch(`${at2}/_link/leave`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); await wait(() => ended === 2); await r2.stop()
})

test('an impostor at the same address is not believed', async () => {
  const { createServer } = await import('node:http'), l = await join(readInvite(await invite(a))!, { name: 'PC-4', kind: 'computer' }), seen: string[] = []
  const fake = createServer((q, x) => { seen.push(q.url! + (q.headers.cookie ?? '')); x.setHeader('content-type', 'application/json'); x.end(JSON.stringify({ host: l.host, ended: true, proof: proofOf('guess', 'n', true) })) }); await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok))
  const spot = `http://127.0.0.1:${(fake.address() as any).port}`
  assert.deepEqual(await find({ ...l, addresses: [spot, base] }), { address: base }); assert.equal(await find({ ...l, addresses: [spot] }, false), null); assert.ok(!seen.join().includes(l.key)); fake.close()
})

test('a browser links without ever holding the key, and adopting needs the desktop edition', async () => {
  const i = readInvite(await invite(a))!, r = await fetch(`${base}/api/link/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: i.token, name: 'iPhone', kind: 'browser' }) }), b = await body(r), dev = cookies(r)[0]!
  assert.equal(b.key, undefined); assert.match(r.headers.getSetCookie()[0]!, /^dev=.*HttpOnly.*SameSite=Strict/i)
  assert.equal((await body(await fetch(`${base}/api/link/me`, { headers: { cookie: dev } }))).linked, true)
  await fetch(`${base}/api/link/leave`, { method: 'POST', headers: { cookie: dev } }); assert.equal((await fetch(`${base}/api/link/enter`, { method: 'POST', headers: { cookie: dev } })).status, 401)
  await a.fails(403, 'POST', '/link/adopt', { link: 'x' }); await a.fails(403, 'POST', '/link/open-network')
})
