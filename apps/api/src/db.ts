import postgres from 'postgres'

export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://nasaq:nasaq@localhost:5432/nasaq'

export const db = postgres(DATABASE_URL, {
  ...(process.env.DB_SOCKET && { path: process.env.DB_SOCKET }), // the phone edition, see embedded.ts
  max: Number(process.env.DB_POOL ?? 10),
  onnotice: () => {},
  // Keep DATE as 'YYYY-MM-DD' (no timezone shifts). NUMERIC already arrives as string: never a float.
  types: { date: { to: 1082, from: [1082], serialize: (v: string) => v, parse: (v: string) => v } },
})
export type Tx = postgres.TransactionSql<{ date: string }>
export type Row = Record<string, any>

/** Every company keeps its books in a PostgreSQL schema of its own; the first one lives in `public`. */
export const companySchemas = async (): Promise<string[]> => (await db`select schema from public.companies order by id`).map((r) => r.schema)
/** Unqualified table names in this transaction now mean the tables of that company, and nothing else. */
export const useSchema = (sql: Tx, schema: string) => sql`select set_config('search_path', ${schema}, true)`
