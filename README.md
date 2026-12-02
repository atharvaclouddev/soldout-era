# SOLDOUT.ERA — Nightlife Guestlist, VIP & Table Booking Platform

**Where Indore knows to look.**  
A dark-themed, role-based nightclub guestlist, cover pass, and VIP table booking platform built for **SOLDOUT.ERA** (`Indore Nightlife`). Replaces manual Instagram/WhatsApp promoter DMs with instant bookings, dynamic QR passes, 0%-fee UPI payments, and single-use gate check-in.

---

## Key Features

### Role-Based Access Control (RBAC)
- **Host / Admin (`admin`):**
  - Publish and manage club nights, cutoff times, cover charges, and VIP bottle tables.
  - Approve or cancel VIP table requests and verify UPI payments (`UTR` reference IDs).
  - Track live headcount KPIs, export guestlists to CSV, and assign `guest` / `door` / `admin` roles.
  - **Buyers CRM & Archive:** Automatically stores guest contacts across events and lets hosts archive/purge past event tickets while preserving the buyer list.
- **Guest (`guest` — default on all signups):**
  - One-tap **Continue with Google** (OAuth 2.0) or email registration.
  - Filter club nights by venue, join free cutoff guestlists, pay cover/table deposits via UPI QR/deep-link, and view digital **QR Passes** in **My QR Passes**.
- **Door / Gate Staff (`door`):**
  - Restricted to **Gate Check-In** only.
  - Live **Camera QR Scanner** (powered by `jsQR`) plus manual pass-code/name lookup.
  - **Atomic single-use check-in** prevents duplicate scans or reused screenshots (`409 Conflict` if already checked in).

---

## Tech Stack
- **Backend:** Node.js, Express 5, `qrcode`
- **Database:** Dual-driver async layer ([db.js](db.js)) — local `node:sqlite` (`clubpass.db`) for zero-config development, or **Turso (`@libsql/client`)** for persistent free cloud hosting
- **Auth:** `scrypt` password hashing, HMAC-SHA256 bearer tokens ([auth.js](auth.js)), and Google OAuth 2.0
- **Frontend:** Vanilla HTML/CSS/JS ([public/](public/)) with bundled [jsQR.js](public/vendor/jsQR.js)

---

## Local Setup

```bash
npm install
cp .env.example .env
npm start
```

Open **http://localhost:3500**.

When `NODE_ENV` is not `production` (or `DEMO_MODE=true`), a **Preview Role** switcher is available in the top bar for testing:
- **Host / Admin:** `admin@soldout.era` / `admin123`
- **Guest:** `guest@soldout.era` / `guest123`
- **Door Staff:** `door@soldout.era` / `door123`

---

## Deployment & Google OAuth Setup
See [DEPLOY_AND_GOOGLE_AUTH.md](DEPLOY_AND_GOOGLE_AUTH.md) for the step-by-step zero-cost guide using **Render / Vercel**, **Turso**, and **Google Cloud Console**.
