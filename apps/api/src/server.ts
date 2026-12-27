import { buildApp } from './app.ts'
import { db } from './db.ts'
import { migrate } from './migrate.ts'
import { startMailer } from './modules/comms.ts'

await migrate()
const app = await buildApp({ logger: true })
await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '0.0.0.0' })
const stopMailer = startMailer((e) => app.log.error(e))
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, async () => { stopMailer(); await app.close(); await db.end(); process.exit(0) })
