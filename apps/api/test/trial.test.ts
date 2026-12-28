import assert from 'node:assert/strict'
import { test } from 'node:test'

process.env.TRIAL = '1'
const { db, start } = await import('./helpers.ts')
const json = async (url: string, o: RequestInit = {}) => { const r = await fetch(url, { ...o, headers: { 'content-type': 'application/json', ...o.headers } }); return { status: r.status, body: await r.json() as any, sid: r.headers.get('set-cookie')?.split(';')[0] ?? '' } }

test('the sample company is complete, separate from the real one, and closed to the network', { skip: !!process.env.EMBEDDED && 'one database only' }, async () => {
  const { app, admin, stop } = await start()
  const ask = (remoteAddress: string, method: any = 'GET', payload?: any) => app.inject({ method, url: '/api/demo', remoteAddress, ...(payload && { payload }) })
  try {
    assert.deepEqual((await ask('192.168.1.7')).json(), { mode: 'none' })
    assert.equal((await ask('192.168.1.7', 'POST', {})).statusCode, 403)
    assert.deepEqual((await ask('127.0.0.1')).json(), { mode: 'offer', exists: false })
    const [one, two] = await Promise.all([ask('127.0.0.1', 'POST', {}), ask('127.0.0.1', 'POST', {})]) // a double click
    assert.equal(one!.statusCode, 200, one!.body); assert.equal(one!.json().url, two!.json().url)
    const at = `${one!.json().url}/api`, demo = (await json(`${at}/demo`)).body
    assert.equal(demo.mode, 'demo'); assert.equal(demo.users.length, 9)
    const { sid } = await json(`${at}/auth/login`, { method: 'POST', body: JSON.stringify({ email: demo.users[0].email, password: demo.password }) })
    assert.ok((await json(`${at}/sales/orders`, { headers: { cookie: sid } })).body.total > 10)
    assert.equal((await admin.get('/sales/orders')).total, 0)
    assert.ok((await ask('127.0.0.1')).json().exists)
  } finally {
    const [d] = await db`select current_database() as name`
    await app.close()
    await db.unsafe(`drop database if exists "${d!.name}_demo" with (force)`)
    await stop()
  }
})
