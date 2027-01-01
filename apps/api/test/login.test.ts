import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { client, db, start, type Client } from './helpers.ts'

let s: Awaited<ReturnType<typeof start>>, a: Client
before(async () => { s = await start(); a = s.admin })
after(() => s.stop())
const enter = (payload: any) => s.app.inject({ method: 'POST', url: '/api/auth/login', payload })
const P = 'password-123'

test('a user name opens the account of the company e-mail it stands for', async () => {
  await a.fails(400, 'POST', '/users', { name: 'سارة', username: 'sara', password: P, role_id: 2 })
  for (const bad of ['company', 'a b.com', 'x@y.com', '-a.com']) await a.fails(400, 'PUT', '/settings', { email_domain: bad })
  await a.put('/settings', { email_domain: '@Company.com' }); assert.equal((await a.get('/settings')).email_domain, 'company.com')
  const u = await a.post('/users', { name: 'سارة', username: ' Sara ', password: P, role_id: 2 }); assert.deepEqual([u.username, u.email], ['sara', 'sara@company.com'])
  for (const p of [{ username: 'sara' }, { username: ' SARA ' }, { username: 'sara@company.com' }, { email: 'sara@company.com' }]) assert.equal((await enter({ ...p, password: P })).statusCode, 200, JSON.stringify(p))
  const c = client(s.app, (await enter({ username: 'sara', password: P })).cookies[0]!.value), me = await c.get('/auth/me'); assert.deepEqual([me.username, me.email], ['sara', 'sara@company.com'])
  for (const p of [{ username: 'sara', password: 'wrong' }, { username: 'nobody', password: P }]) { const r = await enter(p); assert.equal(r.statusCode, 401); assert.equal(r.json().error.en, 'Wrong user name or password') }
  assert.equal((await enter({ password: P })).statusCode, 400)
})
test('names are unique, well formed, and made from the e-mail when none is given', async () => {
  await a.fails(409, 'POST', '/users', { name: 'x', username: 'SARA', email: 'other@company.com', password: P, role_id: 2 })
  for (const username of ['a', 'two words', 'سارة', 'x@y', '.dot']) await a.fails(400, 'POST', '/users', { name: 'x', username, email: 'z@company.com', password: P, role_id: 2 })
  assert.equal((await a.post('/users', { name: 'x', email: 'Sara@Else.com', password: P, role_id: 2 })).username, 'sara2')
  assert.equal((await a.post('/users', { name: 'x', email: 'o+Neil@else.com', password: P, role_id: 2 })).username, 'oneil')
})
test('a new name reaches every company, and the account stays one', async () => {
  const co = await a.post('/companies', { name: 'الثانية', base_currency: 'SDG' }), [{ schema }] = await db`select schema from public.companies where id = ${co.id}` as any
  await a.post('/auth/company', { id: co.id })
  const m = await a.post('/users', { name: 'سارة', username: 'sara', role_id: 2 }); assert.equal(m.email, 'sara@company.com')
  await a.fails(422, 'PUT', `/users/${m.id}`, { name: 'سارة', username: 'sara.m', role_id: 2 }); await a.put(`/users/${m.id}`, { name: 'سارة م', role_id: 2 })
  await a.fails(422, 'POST', '/users', { name: 'x', username: 'stranger', role_id: 2 }); await a.post('/auth/company', { id: 1 })
  const u = (await a.get('/users?q=sara@company')).rows[0]; await a.put(`/users/${u.id}`, { name: u.name, username: 'sara.m', email: 'sara.m@company.com', role_id: u.role_id })
  assert.equal((await enter({ username: 'sara', password: P })).statusCode, 401)
  const c = client(s.app, (await enter({ username: 'sara.m', password: P })).cookies[0]!.value); await c.post('/auth/company', { id: co.id }); assert.equal((await c.get('/auth/me')).company_id, co.id)
  assert.equal((await db`select username from ${db(`${schema}.users`)} where id = ${m.id}`)[0]!.username, 'sara.m')
})
