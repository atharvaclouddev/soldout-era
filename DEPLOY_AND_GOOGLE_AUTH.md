# Step-by-Step Guide: Host SOLDOUT.ERA Free on Cloudflare + Google Sign-In

## Step 1: Create Your Free Cloudflare D1 Database
1. Log in / sign up at **[dash.cloudflare.com](https://dash.cloudflare.com)** *(no credit card required)*.
2. In the left sidebar, click **Storage & Databases → D1 SQL Database → Create Database**.
3. Name it **`soldout-era-db`** → click **Create**.
4. Copy the **Database ID** (looks like `a1b2c3d4-...`).
5. Open **[wrangler.jsonc](https://github.com/atharvaclouddev/soldout-era/blob/main/wrangler.jsonc)** in your GitHub repo (`atharvaclouddev/soldout-era`), replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with your copied Database ID, and commit the change.

*(Tables, indexes, and the initial 4 role accounts are automatically created on the very first request to `/api/*`.)*

---

## Step 2: Deploy the Website from GitHub to Cloudflare Workers
1. In Cloudflare Dashboard, go to **Compute (Workers) → Workers & Pages → Create**.
2. Choose **Import a repository / Continue with GitHub** and select **`atharvaclouddev/soldout-era`**.
3. Set:
   - **Build command:** `npm install`
   - **Deploy command:** `npx wrangler deploy`
4. Click **Save and Deploy**.
5. Once complete, copy your live URL:  
   `https://soldout-era.<your-subdomain>.workers.dev`

---

## Step 3: Set Up Free Google Account Login (~3 minutes)
1. Go to **[console.cloud.google.com](https://console.cloud.google.com/)** → create a project (e.g. `SOLDOUT-ERA`).
2. Left menu → **APIs & Services → OAuth consent screen**:
   - Choose **External** → click **Create**.
   - App Name: `SOLDOUT.ERA`
   - User Support Email & Developer Contact Email: your Gmail → **Save and Continue** through Scopes/Test Users → click **Back to Dashboard**.
   - Click **Publish App** (so any guest with a Gmail account can sign in).
3. Left menu → **APIs & Services → Credentials → + Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - **Authorized JavaScript origins:**
     - `https://soldout-era.<your-subdomain>.workers.dev`
     - `http://localhost:3500` *(optional for local testing)*
   - **Authorized redirect URIs:**
     - `https://soldout-era.<your-subdomain>.workers.dev/api/auth/google/callback`
     - `http://localhost:3500/api/auth/google/callback` *(optional for local testing)*
4. Click **Create** and copy the **Client ID** and **Client Secret**.

---

## Step 4: Add Variables & Secrets in Cloudflare Worker
In Cloudflare Dashboard → **Workers & Pages → `soldout-era` → Settings → Variables and Secrets**, add:

| Type | Name | Value |
| :--- | :--- | :--- |
| **Secret** | `CLUBPASS_SECRET` | Any random 32+ character string |
| **Variable** | `APP_BASE_URL` | `https://soldout-era.<your-subdomain>.workers.dev` |
| **Variable** | `ROOT_EMAILS` | `yourgmail@gmail.com` *(auto-gets `root` role on Google login)* |
| **Variable** | `ADMIN_EMAILS` | `friendgmail@gmail.com` *(auto-gets `admin` role on Google login)* |
| **Secret** | `GOOGLE_CLIENT_ID` | *(from Step 3)* |
| **Secret** | `GOOGLE_CLIENT_SECRET` | *(from Step 3)* |

*(Optional: you can also set `ROOT_PASSWORD`, `ADMIN_PASSWORD`, `DOOR_PASSWORD`, `GUEST_PASSWORD` before first boot, or change passwords / roles after.)*

---

## Step 5: Go Live & Configure UPI
1. Open your live `.workers.dev` URL.
2. Click **Sign In → Continue with Google** using your `ROOT_EMAILS` Gmail (or use the `root` credentials).
3. Open **Host Console → UPI & Settings**, enter your UPI ID (`yourid@okaxis`), and click **Save Settings**.
4. Share your live link in `@soldout.era`’s Instagram bio!
