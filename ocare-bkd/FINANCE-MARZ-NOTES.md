# Finance & Marz: withdrawals, bill payments, transactions, till mobile money

## 1. Database update (run once)

```bash
npx prisma migrate dev --name finance_marz     # on the server: npx prisma migrate deploy
npx prisma generate
```

Adds: `bill_payments`, `bill_accounts`, `mobile_money_names`, extra columns on `WithdrawHistory`
(type, charge, providerUuid, providerRef, failureReason, rawResponse, initiatedBy) and on
`WithdrawChannel` (accountName, verifiedAt). Nothing existing is removed.

## 2. .env

| Variable | Needed | What |
|---|---|---|
| `MARZ_AUTH_HEADER` | yes (already set) | base64 of `api_key:api_secret` |
| `MARZ_APP_CALLBACK_URL` | yes | `https://<api-domain>/api/payments/marz/callback` |
| `MARZ_WEBHOOK_SECRET` | recommended | signing secret from the Marz dashboard (callbacks are checked) |
| `MARZ_API_BASE` | optional | defaults to `https://wallet.wearemarz.com/api/v1` |
| `MARZ_SANDBOX_IS_PAID` | testing only | `true` = a sandbox account's dummy "sandbox" status counts as paid. Leave unset in production. |
| `SMS_URL`, `SMS_SECRET` | for mobile-money channel codes | existing SMS gateway |

The old `/api/transactions/marz-callback` address still works (same handler), so an old
callback setting in the Marz dashboard doesn't lose payments.

## 3. In the Marz dashboard

- Turn on **Bank transfers** and **Bill payments** for the account (Marz answers 403 until they are on).
- **Webhook signing secret** (`MARZ_WEBHOOK_SECRET`): Business Settings → **Webhooks & Security** →
  turn on **Sign outgoing webhooks** → **Reveal** → **Copy**. Paste it into `.env` and restart the API.
  Once signing is on, Marz adds `X-MarzPay-Timestamp` / `X-MarzPay-Signature` to every callback and the API rejects unsigned or tampered ones.
- Register a dashboard webhook `https://<api-domain>/api/payments/marz/callback` too (for bank transfers,
  which don't carry a callback address in the request). Collections, send-money and bill payments also send it per request.
- Keep enough balance in the Marz account: withdrawals and bills are paid from it.

## 4. What changed

**Till mobile money (Marz)**
- Marz only accepts a plain UUID as the reference. The till was sending `POS-<uuid>`, so Marz
  refused every request. It now sends a plain UUID.
- Requests are JSON (per the Marz docs), with Marz's own error message shown at the till.
- Callbacks are matched on reference, provider_reference or the Marz uuid (payouts put our
  reference in provider_reference). A failed callback answers 500 so Marz retries.
- "sandbox" status is no longer treated as unknown (see MARZ_SANDBOX_IS_PAID).

**Withdraw channels** (`/api/channels/*`, now requires sign-in + Finance access; changes need *Withdraw Funds & Pay Bills*)
- Bank accounts are confirmed with Marz (`/bank-transfer/validate`); the holder's name is saved.
- Mobile money numbers: SMS code + the registered mobile money name from Marz.
- Changing the number/account clears the verification. Errors now come back as real errors.

**Withdrawals** `POST /api/finance/withdraw {walletId, channelId, amount, description}`
- Only to verified channels; mobile money UGX 500–10,000,000, bank from UGX 2,500; one bank transfer at a time (Marz rule).
- Checks the Marz balance first. The wallet is debited with a statement line; if Marz reports a
  failure, the money (and any charge) goes back automatically.

**Bill payments** `/api/finance/bills/*` — UEDCL Yaka, NWSC, DSTV, GOtv
- Check account (name/balance) → pay from a wallet → Yaka token shown and SMSed to the phone.
- Saved meters/accounts. Failed payments are refunded to the wallet.

**Transactions** `GET /api/finance/transactions`
- One list: till mobile money, app payments, refunds, mobile money withdrawals, bank transfers, bill
  payments, with totals (in, out, service charges, Marz fees, pending).
- "Check pending with Marz" (`POST /api/finance/transactions/refresh`) asks Marz about anything
  whose callback is late.
- Each mobile money row shows the phone number, network (MTN/Airtel) and the registered name
  (looked up once per number with Marz phone verification and kept in `mobile_money_names`).
- The Marz account balance is not shown anywhere: the account is shared with other apps. Wallets shows
  the total of all wallets instead.

**Permissions**: new *Withdraw Funds & Pay Bills* (`withdraw_funds`). On first start it is given to
roles that already have Finance access; change it in System Configuration → Roles.

**Portal**: new Transactions page, new Bill Payments page (Finance menu), withdraw modal uses the
new endpoint, Wallets page shows the total of all wallets, channel pages show the registered name.
