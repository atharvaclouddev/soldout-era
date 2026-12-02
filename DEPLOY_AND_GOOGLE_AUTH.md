# Deploying SOLDOUT.ERA on Cloudflare Workers + D1 (₹0/month)

## 1. Create Your Free Cloudflare D1 Database (500 MB/DB, 5M reads/day)
1. Sign up / log in at [dash.cloudflare.com](https://dash.cloudflare.com) (no credit card needed).
2. Go to **Storage & Databases → D1 SQL Database → Create Database**:
   - Name: `soldout-era-db`
   - Copy the **Database ID** (UUID).
3. Open [wrangler.jsonc](wrangler.jsonc) in your GitHub repo (`atharvaclouddev/soldout-era`) and replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with your actual D1 Database ID, then commit/push.

*(Tip: The app automatically initializes all tables and indexes on the first request, or you can paste `schema.sql` into D1 Console.)*

---

## 2. Connect GitHub to Cloudflare Workers (Auto-Deploys on Every Push)
1. In Cloudflare Dashboard → **Workers & Pages → Create → Continue with GitHub**.
2. Select repository **`atharvaclouddev/soldout-era`**.
3. Build settings:
   - **Build command:** `npm install` *(or leave empty if no build step needed)*
   - **Deploy command:** `npx wrangler deploy`
4. Click **Deploy**.
5. Once deployed, copy your live `https://soldout-era.<your-subdomain>.workers.dev` URL.

---

## 3. Set Secrets & Environment Variables in Cloudflare
Go to your Worker → **Settings → Variables and Secrets** and add:
- **Secret:** `CLUBPASS_SECRET` = *(any long random 32+ character string)*
- **Variable:** `APP_BASE_URL` = `https://soldout-era.<your-subdomain>.workers.dev`
- **Variable:** `ADMIN_EMAILS` = `yourgmail@gmail.com,friendgmail@gmail.com` *(auto-grants Host Admin on Google Sign-In)*
- **Secret:** `GOOGLE_CLIENT_ID` = *(from Step 4 below)*
- **Secret:** `GOOGLE_CLIENT_SECRET` = *(from Step 4 below)*

*(Note: `NODE_ENV=production` and `DEMO_MODE=false` are already set in `wrangler.jsonc` so strangers never see demo role switchers.)*

---

## 4. Enable Free Google Sign-In (~3 minutes)
1. Go to [Google Cloud Console](https://console.cloud.google.com/) → create a free project (`SOLDOUT-ERA`).
2. **APIs & Services → OAuth consent screen**:
   - Choose **External** → fill App Name (`SOLDOUT.ERA`) & your Gmail → Save → click **Publish App**.
3. **Credentials → Create Credentials → OAuth client ID → Web application**:
   - **Authorized JavaScript origins:**
     - `http://localhost:3500`
     - `https://soldout-era.<your-subdomain>.workers.dev`
   - **Authorized redirect URIs:**
     - `http://localhost:3500/api/auth/google/callback`
     - `https://soldout-era.<your-subdomain>.workers.dev/api/auth/google/callback`
4. Copy the **Client ID** and **Client Secret** into Cloudflare Worker **Variables and Secrets**.

Sign in with Google using an email listed in `ADMIN_EMAILS` → open **Host Console → UPI & Settings** to enter your UPI ID and start taking passes!
