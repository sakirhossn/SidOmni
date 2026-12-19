# SidOmni — Final Owner User Acceptance Checklist (Phase 10.5.3)

**Status:** Ready for Final Owner Confirmation *(Do NOT mark complete without explicit owner confirmation)*

---

## 1. Overview & Dashboard (`/overview`)
- [ ] Confirm organization name is not duplicated in the Overview subtitle and header actions align cleanly at desktop widths.
- [ ] Confirm clickable **Marketplace & Channel Distribution** and **Order Status Breakdown** segments/legends drill down into `/orders` with preserved filters.
- [ ] Confirm dark-mode chart axes, distinguishable channel series colors, singular/plural wording, and single-day chart presentation.

## 2. Retail POS Payment Integrity (`/pos`)
- [ ] Add an item to cart and select **Exact UPI**: confirm the reference field is blank (no fabricated `'UPI'` string) and **Complete Sale & Issue Receipt** remains disabled until a valid UTR/RRN (4+ chars, non-placeholder) is entered.
- [ ] Test split payment (Cash + UPI) and confirm server + UI reject mismatched totals and invalid references while completing valid split payments and issuing GST receipts.

## 3. Marketplace Lifecycle & Settlement Templates (`/channels`, `/finance?tab=settlements`)
- [ ] On `/channels`, confirm **Rotate Key** and **Revoke** are hidden for accounts without configured credentials.
- [ ] On `/channels` Meesho hub, click **Settlement Reconciliation →** and confirm `/finance?tab=settlements&channelCode=MEESHO` opens with **Meesho** selected.
- [ ] Download **Amazon**, **Flipkart**, and **Meesho** CSV/XLSX settlement templates and confirm platform-specific sample order/transaction IDs (Meesho uses `MSH-SUB-9001001`, not Amazon IDs).

## 4. Security & Navigation
- [ ] Confirm Supabase ES256/JWKS + TOTP MFA sign-in through the Cloudflare tunnel, responsive light/dark themes, and reduced sidebar scrolling.
