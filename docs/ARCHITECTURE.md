# Architecture

A modular monolith on one PostgreSQL database. That is deliberate: the hard part of an ERP is keeping departments consistent, and a single ACID transaction does that better than any message bus.

**Stack:** Node 22 running TypeScript natively (no build step) · Fastify 5 · Zod 4 (validation and OpenAPI from one schema) · PostgreSQL · React 19 · Vite 8 · Tailwind 4 · TanStack Query.

```
apps/api/migrations   schema, constraints and guard-rail triggers
apps/api/src
  core.ts             request pipeline: permission → validation → one transaction; money helpers; numbering
  ledger.ts           post(): the only way into the general ledger
  stock.ts            stockIn()/issue()/relocate(): the only way to change stock and batches
  barcode.ts          UPC/EAN/GTIN check digits and GS1 parsing
  modules/            one file per department
apps/web/src
  tx.ts               every transaction code: where it leads, who may use it, which button it starts
  shell.tsx           logon, menus, command field, status bar, easy access, initial screens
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
6. **Migrations are append-only:** add the next number; never edit one that has been released. Each one runs in every company's schema.
7. **Issue through `issue()`**, passing `own` when serving an allocated line. It enforces allocations, open waves, expiry and first-expired-first-out in one place.
8. **Every operation has a transaction code** in `tx.ts`; `apps/web/test` fails when a screen has none. A code never posts by itself: it opens the form or asks first. The server still checks every permission. Then run `node scripts/transactions.ts > docs/TRANSACTIONS.md`.
9. **Every text has both languages.** Write `t([ar, en])` in the web, `fail(ar, en)` in the API, and return `name_en` next to every `name`. `apps/web/test/i18n.test.ts` fails on a text written in one language only.

## Goods movements and reservations

`MIGO` posts through one engine (`modules/movements.ts`), which calls the same functions as the order, production and transfer screens, so a movement has one meaning wherever it starts. "Check" runs the real posting and rolls it back; there is no second set of rules to drift. A held document is only a saved form: it moves nothing and reserves nothing.

A reservation (`modules/reservations.ts`) lowers what is *available* but not what is *on hand*, and posts no journal entry. Sales, allocation, replenishment and MRP all read availability net of open reservations. Issuing against it goes through the same goods issue as everything else.

## Shipping bills

A route (`ship_routes`) owns a warehouse of kind `van`. `modules/shipping.ts` moves goods between the loading warehouse, the van and the blocked site: `ship_docs` is one posted document per kind (load, return, damage, perished, arrival), and `ship_bill_lines` holds the running totals. Loading and returning post no journal entry, because the company still owns the goods. Settling a customer route creates an order, a delivery from the van, an invoice and a payment through the same functions as any other sale; settling a route to our own site posts an arrival there. Triggers in `007_shipping.sql` keep every other module away from vans, `stock_position.loaded` shows what is on trucks, and two integrity checks compare vans with open bills and bills with their documents.

The printed bill (`apps/web/src/out/bill.ts`) has its own layout for paper, PDF and Excel and always runs from left to right.

## Printed output

`forms.tsx` turns a record into a neutral description (`Spec`), `out/paper.ts` lays it out once, and the preview, the printer and the PDF draw that same layout. The Excel file is written from the same description with real numbers and dates. Fonts and libraries come with the program, so it works offline. `print_log` records who printed what; from the second time on, the copy is marked.

## Supply chain

- **System sites.** Goods on the road and goods set aside are ordinary stock in warehouses of kind `transit` and `blocked` (one per physical site, created on demand). Value and GL rules therefore apply unchanged. A trigger rejects any order or document raised against them directly.
- **Allocation** promises quantity to one order or transfer line. A **wave** freezes allocations, assigns batches and posts every shipment in one transaction; short picks return to free stock.
- **Requisition progress is derived** from live purchase orders (`requisition_progress`), so cancelling an order reopens the requisition.
- **Planning** walks sites from stores up to depots, so a depot sees the demand its sites are about to place. It shares an advisory lock with MRP.

- **Serial numbers** are batches of quantity one, so tracing, expiry and recall work the same way. **Quality** holds goods in the blocked site until a decision releases or rejects them. **Bins** only say where stock lies inside a site; they never change quantity or value.

## Companies

Every company is its own PostgreSQL schema with the same tables; `public` holds the first company, the company list and the sessions. A request runs with the search path of the session's company, so no query needs a company filter and none can forget it. Consolidation reads each schema, translates it and drops partners marked as group companies.

## E-invoices

Issued inside the invoice's transaction: UBL XML, TLV QR and a hash that includes the previous invoice's hash. The counter is locked, so the chain has no gaps. Signing and submission to the authority's platform are not implemented.

## Recurring work, service and personal finance

- **Recurring work** (`recurring.ts`): subscriptions, journal templates and maintenance plans each hold `next_date`. Issuing one advances the date in the same transaction, so nothing is issued twice.
- **Work orders** (`service.ts`) take parts through `issue()` and post them to the cost centre of the equipment; hours and downtime are recorded, not posted. Tickets never post. **Expense claims** (`claims.ts`) post on approval and settle on payment.
- **Personal finance** (`personal.ts`) lives only in `public.me_*`, keyed by the account (`user.home_id`), never by company. Every query filters by the signed-in user; no permission opens another person's rows and none of it posts to the ledger.
- **Report builder** accepts only names from its own whitelist of datasets and columns; user text never becomes SQL.

## Embedded database

`embedded.ts` runs PostgreSQL compiled to WebAssembly (PGlite) inside the server process, with the same migrations and triggers. The Android app uses it: `Engine.java` starts Node.js from the app's library folder, bound to 127.0.0.1. It serves one connection at a time, so it suits one person or a small shop. The engine versions and checksums are pinned in `packaging/android/engine.txt`.

## Sample company

"Try with sample data" never shares anything with the real books. On the desktop `trial.ts` creates a second database (`<name>_demo`), fills it with `demo.ts` and serves it from a child process on the loopback address; the child ends when its stdin closes. On the phone the app stops the real engine and starts `embedded.ts` with `DEMO=1` on another folder. A filling that was cut short is thrown away and started again.

## Automatic postings

| Event | Debit | Credit |
|---|---|---|
| Goods receipt | Inventory | GR/IR |
| Supplier invoice | GR/IR, input VAT (± price variance) | Payables |
| Delivery | COGS | Inventory |
| Goods issue reversed | Inventory | Cost of goods sold (at the cost it left with) |
| Customer invoice | Receivables | Revenue, output VAT |
| Receipt / payment | Bank / payables (± exchange difference) | Receivables / bank |
| Material issue | WIP | Inventory |
| Scrap | Damaged goods / expired goods | Inventory |
| Transfer shortage written off | Goods lost in transit | Inventory |
| Kit assembled / opened | Inventory of the result | Inventory of the source |
| Production completed | Finished goods | WIP, absorbed manufacturing cost |
| Payroll | Salaries, employer insurance (by cost center) | Net pay, insurance payable |
| Asset purchase | Fixed assets, input VAT | Payables |
| Depreciation | Depreciation expense | Accumulated depreciation |
| Landed cost | Inventory, or cost of sales for the part already sold | Import costs to distribute |
| Advance received / paid | Bank / payables | Receivables / bank |
| Currency revaluation | Unrealised loss, or the balance | The balance, or unrealised gain (reversed the next day) |
| End-of-service provision | End-of-service expense | End-of-service provision |
| Till closed | Cash over/short, or cash | Cash, or cash over/short |
| Approved hours | Project labour | Labour charged to projects |

An outbound delivery (`deliveries`) is a plan until goods issue is posted: it holds order quantities but moves neither stock nor ledger, so it can be changed freely. Posting creates the immutable `shipments` row. A confirmed order can be amended, but never below what was moved, invoiced or put on a delivery.

Revenue is recognised at invoice and cost at delivery, so bill promptly around period ends. Returned goods go back to stock at the cost they left with; purchase returns leave at current average cost and the difference goes to price variance.
