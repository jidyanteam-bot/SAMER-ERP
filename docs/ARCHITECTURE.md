# Architecture

A modular monolith on one PostgreSQL database. That is deliberate: the hard part of an ERP is keeping departments consistent, and a single ACID transaction does that better than any message bus.

**Stack:** Node 22 running TypeScript natively (no build step) · Fastify 5 · Zod 4 (validation and OpenAPI from one schema) · PostgreSQL · React 19 · Vite 8 · Tailwind 4 · TanStack Query.

```
apps/api/migrations   schema, constraints and guard-rail triggers
apps/api/src
  core.ts             request pipeline: permission → validation → one transaction; money helpers; numbering
  ledger.ts           post(): the only way into the general ledger
  stock.ts            stockIn()/stockOut(): the only way to change stock
  modules/            one file per department
apps/web/src
  resources.tsx       screens described as data (columns, fields, actions)
  ui.tsx              table, form and action components that render them
  pages/              documents, reports and dashboard
packaging/windows     installer with Node, PostgreSQL and a launcher that owns their lifetime
packaging/android     WebView client for a running server
```

## Rules to keep when extending

1. **Post through `post()`** with account *keys* (`'receivable'`, `'cogs'`), never codes. `account_map` resolves them.
2. **A sub-ledger change and its journal entry share one transaction.** If you add a control account, add a line to `integrity()` in `reports.ts`.
3. **Money is `Decimal`/`NUMERIC`, never a float.** Use `prorate()` for partial quantities: taking the last part returns the exact remainder, so no cents are stranded.
4. **Lock order:** partner → order → invoice → stock (sorted) → number sequence. Use `FOR NO KEY UPDATE`; plain `FOR UPDATE` conflicts with foreign-key checks and causes deadlocks.
5. **Corrections are new documents** (return, void, reversal). Posted rows are immutable.
6. **Migrations are append-only:** add `002_*.sql`; never edit one that has been released.

## Automatic postings

| Event | Debit | Credit |
|---|---|---|
| Goods receipt | Inventory | GR/IR |
| Supplier invoice | GR/IR, input VAT (± price variance) | Payables |
| Delivery | COGS | Inventory |
| Customer invoice | Receivables | Revenue, output VAT |
| Receipt / payment | Bank / payables (± exchange difference) | Receivables / bank |
| Material issue | WIP | Inventory |
| Production completed | Finished goods | WIP, absorbed manufacturing cost |
| Payroll | Salaries, employer insurance (by cost center) | Net pay, insurance payable |
| Asset purchase | Fixed assets, input VAT | Payables |
| Depreciation | Depreciation expense | Accumulated depreciation |
| Approved hours | Project labour | Labour charged to projects |

Revenue is recognised at invoice and cost at delivery, so bill promptly around period ends. Returned goods go back to stock at the cost they left with; purchase returns leave at current average cost and the difference goes to price variance.
