import postgres from 'postgres'

export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://nasaq:nasaq@localhost:5432/nasaq'

export const db = postgres(DATABASE_URL, {
  max: Number(process.env.DB_POOL ?? 10),
  onnotice: () => {},
  // Keep DATE as 'YYYY-MM-DD' (no timezone shifts). NUMERIC already arrives as string: never a float.
  types: { date: { to: 1082, from: [1082], serialize: (v: string) => v, parse: (v: string) => v } },
})
export type Tx = postgres.TransactionSql<{ date: string }>
export type Row = Record<string, any>
