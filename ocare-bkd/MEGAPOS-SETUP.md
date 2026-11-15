# MegaPOS features — setup

This round adds: branding/customisation, Excel import, faster selling (quick keys, keyboard,
held sales, barcode scanning), cash shifts, the owner's evening email, till safety checks
(interactions, duplicates, prescription register, batch recall), split payments and change,
mobile money at the till with a wallet, receipt printer / cash drawer / labels in the desktop
app, and a 30-minute screen lock.

## 1. Backend (ocare-bkd)

```bash
npm install                                   # no new packages; refreshes the lock if needed
npx prisma migrate dev --name megapos_features # dev — creates the new tables/columns
# production:
npx prisma migrate deploy
npm run build && pm2 restart <app>            # or however you restart the API
```

New/changed environment variables (`.env`):

| Variable | What it is |
|---|---|
| `RESEND_API_KEY` | Resend key — needed for the owner's evening email |
| `FROM_EMAIL` | Sender, e.g. `reports@megacode.ug` (must be a domain verified in Resend) |
| `OWNER_REPORT_DISABLED` | `true` to stop the evening email on this server (e.g. a staging copy) |
| `MARZ_APP_CALLBACK_URL` / `MARZ_CALLBACK_URL` | Already set. POS mobile money uses the same callback (`POST /api/payments/marz/callback`) |

On first start the server:
- creates the permissions **Branding, Settings & Owner Report** (`manage_settings`),
  **Import Stock/Customers from Excel** (`import_data`) and **View Prescription & Controlled
  Register** (`view_rx_register`). Administrators have them; roles that could edit the company
  profile get `manage_settings`; roles with sales access get `view_rx_register`.
- loads a starter list of drug interactions (only if the table is empty). Ask the pharmacist to
  review it in **System Configuration → Drug Interactions**.
- creates the **Mobile Money Sales** wallet the first time a till mobile-money payment succeeds.

### Mobile money at the till
- The customer approves *cart share + UGX 800* (`Company.momoServiceCharge`, default 800).
- Only the cart share is credited to the Mobile Money Sales wallet (ledger table `wallet_ledger`,
  one entry per payment, idempotent). The 800 is stored on the payment and the sale
  (`serviceCharge`) but never credited.
- The sale is recorded only after Marz confirms (callback, or the till polling every 3 s).
  If stock ran out in between, the payment is kept as *Paid, not recorded* and shown on the
  wallet page so a manager can record or refund it.
- To change the charge for one pharmacy: `UPDATE Company SET momoServiceCharge = 800;`
  (deliberately not editable in the Portal).

### Owner's evening email
Set the recipients and time in **System Configuration → Branding & Settings**. The server
checks every 5 minutes and sends once per day after that time (Kampala). "Send it now" and
"Preview" are on the same page.

## 2. Portal (web)
```bash
npm install
npm run build      # deploy dist/ as before
```

## 3. Desktop app (MegaPOS)
The app is now called **MegaPOS** (version 1.1.0). The app id is unchanged, so installed copies
update in place.

```bash
cd desktop
npm install
npm run dist:win:mac     # Windows installer from a Mac  → release/MegaPOS-Setup-1.1.0.exe
npm run dist:mac         # Mac .dmg
```

Then on each till: **System Configuration → Till Hardware** — choose the receipt printer
(58/80 mm), how the cash drawer is connected, and the label printer. Print a test receipt.

Notes:
- The drawer opens through the receipt printer (RJ11 cable) with the standard ESC/POS pulse, or
  through a network printer on port 9100.
- Barcode scanners need no setup (they type like a keyboard and press Enter).
- After 30 minutes without use the screen locks (desktop and web). The password unlocks it,
  online or offline. On the web the person is still signed out after 60 minutes.

## 4. Importing a pharmacy's data
**Inventory → Import from Excel** → download the template → fill it → *Check file* (saves
nothing) → *Import*. Rows with problems are skipped and listed by row number; fix and re-import
(existing items and batches are updated, not duplicated).

## 5. Pack sizes and purchase orders (second round)

```bash
npx prisma migrate dev --name packs_and_purchase_orders   # production: npx prisma migrate deploy
```

**Pack sizes.** Stock stays counted in the item's own unit (e.g. Box). Add smaller (or bigger)
packs per item in Inventory → Items → open the item → *Pack sizes*, or in the import template's
"Smaller packs" column (`Strip=10; Tablet=100`). The till then offers "Sell as Box / Strip /
Tablet"; a strip of a 10-strip box takes 0.1 Box off the batch. Pack prices are the box price ÷
count, rounded up to the nearest UGX 50, unless a price is set on the pack. Sales keep the base
quantity (reports unchanged) plus the pack name and count (`SaleItem.packName`, `packQty`).

**Purchase orders.** New permission *Purchase Orders & Goods Received* (`manage_purchase_orders`),
given automatically to roles with inventory access. Inventory → Purchase Orders, or Stock Alerts →
*Create purchase orders*: suggestions are grouped by the supplier each item was last bought from.
Send by WhatsApp (opens a chat with the order text), email (Resend, same `FROM_EMAIL`) or print.
*Receive delivery* records the supplier invoice as a Purchase linked to the order, creates/updates
each batch (number, expiry, cost, prices) in the order's store, and marks the order part or fully
received.
