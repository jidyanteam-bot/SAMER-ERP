// The sample company of the desktop edition as its own process; started by trial.ts.
import { db } from './db.ts'
import { DEMO_PASSWORD } from './trial.ts'

process.stdin.on('end', () => process.exit(0)).resume() // the server that started this one is gone
const [d] = await db`select current_database() as name, shobj_description((select oid from pg_database where datname = current_database()), 'pg_database') as note`
if (d!.note !== 'ready') {
  await (await import('./demo.ts')).fill(DEMO_PASSWORD)
  await db.unsafe(`comment on database "${d!.name.replaceAll('"', '""')}" is 'ready'`)
}
await import('./server.ts')
console.log('\nDEMO READY')
