-- One Sudanese pound is a very small part of a dollar: six decimals would lose real money when the books are kept in dollars.
alter table currencies alter column rate type numeric(24,12);
alter table orders alter column rate type numeric(24,12);
alter table invoices alter column rate type numeric(24,12);
alter table payments alter column rate type numeric(24,12);
alter table rfq_suppliers alter column rate type numeric(24,12);
