# SOLDOUT.ERA — Nightlife Guestlist, VIP & Table Booking Platform

**Where Indore knows to look.**  
A dark-themed, role-based nightclub guestlist, cover pass, and VIP table booking platform built for **SOLDOUT.ERA** (`Indore Nightlife`). Ready for **Cloudflare Workers + D1** (₹0/month, zero cold sleep, unlimited bandwidth) as well as local Node development.

---

## Key Features

### Role-Based Access Control (RBAC)
- **Host / Admin (`admin`):**
  - Publish and manage club nights, cutoff times, cover charges, and VIP bottle tables.
  - Approve or cancel VIP table requests and verify 0%-fee UPI payments (`UTR` reference IDs).
  - Track live headcount KPIs, export guestlists to CSV, and assign `guest` / `door` / `admin` roles.
  - **Buyers CRM & Archive:** Preserves unique guest contacts in `buyers_crm` and lets hosts purge past event tickets.
- **Guest (`guest` — default on all signups):**
  - One-tap **Continue with Google** (OAuth 2.0) or email registration.
  - Filter club nights by venue, join free cutoff guestlists, pay cover/table deposits via UPI QR/deep-link, and access digital **QR Passes**.
- **Door / Gate Staff (`door`):**
  - Restricted to **Gate Check-In** only.
  - Live **Camera QR Scanner** ([jsQR.js](public/vendor/jsQR.js)) plus manual pass-code/name lookup.
  - **Atomic single-use check-in** blocks duplicate scans or reused screenshots (`409 Conflict`).

---

## Tech Stack
- **Edge Runtime:** Cloudflare Workers (`src/worker.js`) + Workers Static Assets ([wrangler.jsonc](wrangler.jsonc))
- **Database:** Cloudflare **D1** ([schema.sql](schema.sql), [src/db-core.js](src/db-core.js)) in production, or local `node:sqlite` (`clubpass.db`) for local development
- **Crypto & QR:** WebCrypto `PBKDF2` + `HMAC-SHA256` ([auth.js](auth.js)) and sub-millisecond SVG QR generation (`src/api-handler.js`)
- **Frontend:** Vanilla HTML/CSS/JS ([public/](public/))

---

## Local Setup

```bash
npm install
cp .env.example .env
npm start
```

Open **http://localhost:3500**.

When `NODE_ENV` is not `production` (or `DEMO_MODE=true`), a **Preview Role** switcher appears in the top bar:
- **Host / Admin:** `admin@soldout.era` / `admin123`
- **Guest:** `guest@soldout.era` / `guest123`
- **Door Staff:** `door@soldout.era` / `door123`

---

## Deploy on Cloudflare Workers + D1
See [DEPLOY_AND_GOOGLE_AUTH.md](DEPLOY_AND_GOOGLE_AUTH.md) for the step-by-step free setup.
