# SOLDOUT.ERA — Nightlife Guestlist, VIP & Table Booking Platform

**Where Indore knows to look.**  
A role-based nightclub guestlist, cover pass, and VIP table booking platform built for **SOLDOUT.ERA** (`Indore Nightlife`), engineered for **Cloudflare Workers + D1** (₹0/month, zero cold sleep, unlimited bandwidth) and local Node development.

---

## Role-Based Access Control (4 Roles)
- **Root Owner (`root`):** Full control over the platform, Host Console, Gate Check-In, and the exclusive ability to promote/demote `admin` and `root` accounts.
- **Host / Admin (`admin`):** Create and manage club nights, guestlist cutoffs, cover charges, and VIP tables; verify 0%-fee UPI payments (`UTR`); view Buyers CRM; archive past events; and assign `door` / `guest` roles.
- **Gate Worker (`door`):** Restricted to **Gate Check-In** only—camera QR scanning ([jsQR.js](public/vendor/jsQR.js)), pass lookup, and atomic single-use check-in (`409 Conflict` if a pass is already used).
- **Guest (`guest`):** Default role on all public Google & email signups. Browse drops, join guestlists, pay via UPI QR/deep-link, and view digital QR passes.

---

## Tech Stack
- **Edge Runtime:** Cloudflare Workers ([src/worker.js](src/worker.js)) + Workers Static Assets ([wrangler.jsonc](wrangler.jsonc))
- **Database:** Cloudflare **D1** ([schema.sql](schema.sql), [src/db-core.js](src/db-core.js)) in production, or local `node:sqlite` (`clubpass.db`) for local development
- **Auth & QR:** WebCrypto `PBKDF2` + `HMAC-SHA256` ([auth.js](auth.js)), Google OAuth 2.0, and sub-millisecond SVG QR generation ([src/api-handler.js](src/api-handler.js))
- **Frontend:** Vanilla HTML/CSS/JS ([public/](public/))

---

## Local Setup

```bash
npm install
cp .env.example .env
npm start
```

Open **http://localhost:3500**.

---

## Deployment & Google OAuth Setup
See [DEPLOY_AND_GOOGLE_AUTH.md](DEPLOY_AND_GOOGLE_AUTH.md) for the complete step-by-step guide on Cloudflare Workers + D1 and Google Cloud Console OAuth.
