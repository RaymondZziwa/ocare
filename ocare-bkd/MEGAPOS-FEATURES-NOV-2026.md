# New: reconciliation, profit, sweeps, transfer fee, expiry, stock counts, assistant

## 1. Database update (run once)

```bash
npx prisma migrate dev --name reconciliation_profit_expiry_counts_assistant
# server: npx prisma migrate deploy
```

Adds tables `marz_reconciliations`, `supplier_returns`, `supplier_return_items`, `stock_counts`,
`stock_count_lines`, `assistant_usage`; columns on Company (sweep settings, assistant switch),
WithdrawHistory (`platformFee`, `scheduled`) and Batch (`preClearancePrice`, `clearanceSetAt`).

## 2. .env

| Variable | Default | What |
|---|---|---|
| `PLATFORM_CHARGE_SHARE` | `0.3` | Share of Marz's bank charge MegaPOS pays (the business pays the rest) |
| `PLATFORM_SHARE_UP_TO` | `500000` | MegaPOS only shares the charge on transfers up to this amount |
| `MARZ_BANK_TRANSFER_TIERS` | standard table | JSON, e.g. `[{"max":250000,"charge":5000},…]` |
| `PLATFORM_BANK_TRANSFER_FEE` | `0` | Optional extra MegaPOS fee per bank transfer |
| `ANTHROPIC_API_KEY` | — | needed for the assistant (console.anthropic.com → API keys) |
| `ASSISTANT_MODEL` | `claude-sonnet-5-5` | `claude-haiku-5-5` is cheaper |
| `ASSISTANT_DAILY_LIMIT` | `40` | questions per person per day |
| `MARZ_RECON_TIME` | `06:00` | when the daily Marz check runs (Kampala) |
| `SWEEPS_DISABLED` / `MARZ_RECON_DISABLED` | — | `true` turns the background job off (e.g. on a second server) |

## 3. What's where

**Finance → Marz Reconciliation.** Every morning it checks yesterday's mobile money transactions
(till, app, refunds, withdrawals, bank transfers, bills) one by one against Marz, using our own
references. Only our transactions are checked, so other businesses on the shared Marz account are
never involved. Pending ones that Marz has finished are closed automatically, the same way a late
callback would close them. Real mismatches are listed with what to do, and appear in the owner's
evening email. "Check now" runs it for any dates, up to 31 days.

**Settings → Automatic Withdrawals.** Choose the wallet, a verified channel and one or more times of
day, plus a minimum and an amount to always leave in the wallet. At each time the wallet's own
balance is sent, after fees. It never uses the Marz account balance. "Run now" sends straight away.
Manual withdrawals still work any time.

**Bank transfer charges.** Minimum transfer UGX 50,000 (`BANK_MIN_AMOUNT`). The business pays the
whole charge from the wallet, shown to it as one "bank charges" line:

| Transfer | Marz | MegaPOS | Bank charges (wallet) |
|---|---|---|---|
| 50,000 – 100,000 | 5,000 | 2,500 | 7,500 |
| 100,001 – 200,000 | 5,000 | 3,500 | 8,500 |
| 200,001 – 250,000 | 5,000 | 4,000 | 9,000 |
| 250,001 – 300,000 | 6,000 | 4,000 | 10,000 |
| 300,001 – 500,000 | 6,000 | 5,000 | 11,000 |
| 500,001 – 1,000,000 | 9,000 | 6,000 | 15,000 |
| 1,000,001 – 2,000,000 | 13,500 | 8,000 | 21,500 |
| 2,000,001 – 50,000,000 | 16,500 | 9,000 | 25,500 |

Change MegaPOS's part with `PLATFORM_BANK_FEE_TIERS` (JSON `[{"max":100000,"charge":2500},…,{"max":null,"charge":9000}]`).
**Till mobile money:** customer pays the cart + about 4% (MegaPOS 1% + 3% for the payment service).
`POS_MOMO_FEE_TIERS` / `POS_MOMO_MIN_FEE` change MegaPOS's part.

**Reports → Profit & Dead Stock.** Revenue, cost, gross profit and margin from till sales, by
product, category, cashier, store, hour and day. Also lists low-margin products and dead stock
(in stock, no sale in 30/60/90/180 days, valued at cost). CSV download. App orders aren't included:
their lines aren't stored per batch.

**Inventory → Expiry & Returns.** Batches expiring within 30/60/90/180 days, plus expired stock still
on the shelf. For each it shows the selling pace, how much won't sell in time, and a suggestion: OK,
discount (with a price that doesn't go below cost unless it's under 14 days), return to supplier, or
remove. "Clearance price" changes that batch's price at the till (the normal price is remembered;
"Restore" puts it back). Tick batches to make a supplier return: save it as a draft, then "Stock sent"
deducts the stock and "Record credit" records the supplier's credit note.

**Inventory → Stock Count (phone).** Open it on a phone: scan with the camera (Chrome on Android), use
a Bluetooth scanner, or type. Pick the batch and enter the count; "quick mode" adds 1 per scan.
Counting is blind. A manager (Adjust Stock permission) opens Review to see counted vs system and
value differences. "Full count" sets batches nobody counted to 0. "Apply to stock" records each
change as a stock adjustment ("Stock Count").
iPhone Safari has no built-in barcode reader: type the code or use a Bluetooth scanner there.

**Assistant ("Ask" in the top bar).** Answers from live data using read-only lookups: sales, top
products, profit, product/stock lookup, low stock, expiring, dead stock, mobile money and wallet
balances. It also answers "how do I…" questions. Each person only gets what their role's permissions
allow. It can't change anything. It can be switched off in Branding & Settings. Questions are
limited per person per day, and token usage is recorded in `assistant_usage`.

## 4. Permissions used

- Profit report: View Sales Reports (or Finance access).
- Expiry list: inventory access. Clearance prices, returns, applying counts: **Adjust Stock**.
- Automatic withdrawals: viewing needs Finance access; changing needs **Withdraw Funds & Pay Bills**.
- Reconciliation: Finance access.
