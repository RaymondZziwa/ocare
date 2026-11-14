# Setup: callback signing, staff permissions, stock alerts, close-out, refill reminders

## 1. Database migration (required)

The schema has 3 new tables: `audit_logs`, `daily_close_outs` and `refill_reminders`.

```bash
cd ocare-bkd
npx prisma migrate dev --name operations_round   # on your machine
npx prisma migrate deploy                        # on the server
npx prisma generate
```

## 2. Marz callback signing

1. In the Marz dashboard, go to **Webhooks / Callbacks** and turn on **callback signing**. Copy the signing secret.
2. Add this line to `.env` on the server, then restart the API:
   ```
   MARZ_WEBHOOK_SECRET=<the signing secret>
   ```
3. From then on, every call to `POST /api/payments/marz/callback` needs a valid
   `X-MarzPay-Signature` (HMAC-SHA256 of `"<timestamp>.<raw body>"`) that is less than 5 minutes old.
   Anything else gets a 401 and changes nothing.
   - If the secret isn't set, callbacks are still accepted and the log shows a warning.

## 3. Staff permissions on sensitive actions

On startup the API creates these permissions under **Sensitive Actions**:

| Permission                   | Protects                                          |
|------------------------------|---------------------------------------------------|
| Issue Refunds                | Pharmacy Desk → Refund                            |
| Adjust Stock Quantities      | Inventory → Adjustments → Adjust Stock            |
| Edit Recorded Sales          | Sales History → Edit                              |
| Delete Sales                 | Sales History → Delete                            |
| Approve/Reject Prescriptions | Pharmacy Desk → review; prescription-only flag    |
| Daily Close-out              | Saving the end-of-day cash count                  |
| View Audit Log               | System Configuration → Audit Log                  |

Who gets them automatically:
- The **Administrator** role gets all of them.
- Roles that already had *Access Sales Module* get **Approve/Reject Prescriptions**, so pharmacists aren't blocked.
- Every other role needs them granted in **System Configuration → Roles**.

Menus and buttons update on the next page load. The server enforces every one of these checks.

Every protected action is written to the **Audit Log**: who did it, when, and what changed, including the sale before and after an edit.

Order status changes are logged too.

## 4. Refill reminders

- A job runs hourly, between 8am and 8pm Kampala time.
- It sends a push notification and an email 2 days before a refill is due.
- It sends one follow-up push 3 days after the due date.
- When the customer orders that medicine again, the reminder resets itself.
- To turn the job off on a server, set `REFILL_REMINDERS_DISABLED=true`.

## 5. New Portal pages

- **Inventory → Stock Alerts** (also under Reports → Stock Alerts). The dashboard shows a card when something needs attention.
- **Sales → Daily Close-out** (also under Reports → Daily Close-out)
- **System Configuration → Audit Log**

## 6. Offline POS sales (Portal offline mode / Windows app)

- `ShopSale.offlineRef` (unique) — run `npx prisma migrate dev --name offline_sales`. The same sale sent twice is recorded once.
- CORS allows `app://portal` (the Windows app).
