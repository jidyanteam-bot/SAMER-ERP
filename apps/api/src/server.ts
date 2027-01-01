import { buildApp } from './app.ts'
import { db } from './db.ts'
import { migrate } from './migrate.ts'
import { startMailer } from './modules/comms.ts'
import { startRootCause } from './modules/rootcause.ts'
import { startRates } from './modules/rates.ts'

await migrate()
const app = await buildApp({ logger: true })
await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '0.0.0.0' })
const stopMailer = startMailer((e) => app.log.error(e)), stopRates = startRates((e) => app.log.error(e)), stopCauses = startRootCause((e) => app.log.error(e))
export const stop = async () => { stopMailer(); stopRates(); stopCauses(); await app.close(); await db.end() }
if (!process.env.DB_SOCKET) for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, async () => { await stop(); process.exit(0) })
