# Deploying SOLDOUT.ERA for Free + Enabling Google Sign-In

## 1. Enable Free Google Sign-In (Takes ~3 minutes, ₹0)
1. Go to [Google Cloud Console](https://console.cloud.google.com/) → create a free project (e.g. `SOLDOUT-ERA`).
2. Go to **APIs & Services → OAuth consent screen**:
   - Choose **External** → fill App Name (`SOLDOUT.ERA`), User Support Email, and Developer Contact Email → Save.
   - *(While testing, you can add test emails or click **Publish App** so any Gmail user can sign in without manual approval.)*
3. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Authorized JavaScript origins:
     - `http://localhost:3500` (for local testing)
     - `https://your-live-url.onrender.com` (or your Vercel URL)
   - Authorized redirect URIs:
     - `http://localhost:3500/api/auth/google/callback`
     - `https://your-live-url.onrender.com/api/auth/google/callback`
4. Copy the **Client ID** and **Client Secret**.

---

## 2. Create Your Free Persistent Database on Turso (₹0, 5 GB)
1. Sign up at [turso.tech](https://turso.tech) (no credit card required).
2. Create a database (e.g. `soldout-era`) → choose the region closest to India (e.g. Mumbai / Singapore if available).
3. Copy:
   - `TURSO_DATABASE_URL` (`libsql://...`)
   - `TURSO_AUTH_TOKEN` (create token with read/write access)

---

## 3. Deploy for Free on Render (₹0, No Credit Card)
1. Push this `clubpass` folder to a **GitHub** repo (`.gitignore` already excludes `.env` and `clubpass.db`).
2. On [render.com](https://render.com) → **New → Web Service** → connect your GitHub repo:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** `Free`
3. Add these **Environment Variables** in Render:
   - `NODE_ENV` = `production`
   - `DEMO_MODE` = `false` *(CRITICAL: hides the demo role switcher from public users!)*
   - `CLUBPASS_SECRET` = *(any random 32+ character string)*
   - `APP_BASE_URL` = `https://your-service-name.onrender.com`
   - `ADMIN_EMAILS` = `yourgmail@gmail.com,friendgmail@gmail.com` *(auto-grants Host Admin when you sign in with Google!)*
   - `GOOGLE_CLIENT_ID` = *(from step 1)*
   - `GOOGLE_CLIENT_SECRET` = *(from step 1)*
   - `TURSO_DATABASE_URL` = *(from step 2)*
   - `TURSO_AUTH_TOKEN` = *(from step 2)*

*(Optional: Use [uptimerobot.com](https://uptimerobot.com) free HTTP monitor to ping your URL every 10 minutes during evening hours so Render stays awake for guests.)*
