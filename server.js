import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import QRCode from 'qrcode';
import {
  initDb,
  queryAll,
  queryOne,
  execute,
  runInTransaction,
  getSettings,
  upsertBuyerCrm
} from './db.js';
import { hashPassword, verifyPassword, signToken, verifyToken } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3500;
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const GOOGLE_CLIENT_SECRET = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

function isDemoMode() {
  if (process.env.DEMO_MODE === 'true') return true;
  if (process.env.DEMO_MODE === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Ensure DB schema is initialized before any API request (serverless-safe)
app.use('/api', async (_req, res, next) => {
  try {
    await initDb();
    next();
  } catch (err) {
    console.error('DB init error:', err);
    res.status(500).json({ error: 'Database initialization failed.' });
  }
});

// --- Lightweight In-Memory Rate Limiter ---
const rateBuckets = new Map();
function createRateLimiter(maxHits, windowMs) {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${req.path}:${ip}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > maxHits) {
      return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
    }
    next();
  };
}

const authLimiter = createRateLimiter(25, 15 * 60 * 1000);
const bookingLimiter = createRateLimiter(20, 15 * 60 * 1000);

// --- Cookie & URL Helpers ---
function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const pair of raw.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function getBaseUrl(req) {
  if (process.env.APP_BASE_URL) return process.env.APP_BASE_URL.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto']?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = req.headers['x-forwarded-host']?.split(',')[0]?.trim() || req.get('host');
  return `${proto}://${host}`;
}

// --- Auth & RBAC Middleware ---
async function extractUser(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const payload = verifyToken(authHeader.slice(7).trim());
  if (!payload || !payload.id) return null;
  const user = await queryOne(
    'SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?',
    [payload.id]
  );
  return user || null;
}

app.use(async (req, _res, next) => {
  if (req.path.startsWith('/api/')) {
    try {
      req.user = await extractUser(req);
    } catch {
      req.user = null;
    }
  }
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  next();
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Access denied. Requires role: ${allowedRoles.join(' or ')}. Your role is '${req.user.role}'.`
      });
    }
    next();
  };
}

// --- Helpers ---
async function getTierUsage(tierId, category) {
  if (category === 'table') {
    const row = await queryOne(
      `SELECT COUNT(*) AS used FROM bookings WHERE tier_id = ? AND status IN ('confirmed', 'pending', 'checked_in')`,
      [tierId]
    );
    return Number(row?.used || 0);
  }
  const row = await queryOne(
    `SELECT COALESCE(SUM(party_size), 0) AS used FROM bookings WHERE tier_id = ? AND status IN ('confirmed', 'pending', 'checked_in')`,
    [tierId]
  );
  return Number(row?.used || 0);
}

async function hydrateEvent(eventRow) {
  const tiers = await queryAll('SELECT * FROM pass_tiers WHERE event_id = ? ORDER BY price ASC, id ASC', [eventRow.id]);
  const enrichedTiers = await Promise.all(
    tiers.map(async (t) => {
      const used = await getTierUsage(t.id, t.category);
      return {
        ...t,
        used,
        remaining: Math.max(0, t.capacity - used)
      };
    })
  );
  return { ...eventRow, tiers: enrichedTiers };
}

function generateBookingCode(clubName) {
  const prefix =
    (clubName || 'SLD')
      .replace(/[^A-Za-z]/g, '')
      .slice(0, 3)
      .toUpperCase() || 'SLD';
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${suffix}`;
}

function buildUpiUri({ upiId, upiName, amount, note }) {
  const params = new URLSearchParams({
    pa: upiId,
    pn: upiName || 'SOLDOUT.ERA',
    am: String(Number(amount).toFixed(2)),
    cu: 'INR',
    tn: note || 'ClubPass Booking'
  });
  return `upi://pay?${params.toString()}`;
}

async function hydrateBooking(b) {
  let guestNames = [];
  try {
    guestNames = JSON.parse(b.guest_names_json || '[]');
  } catch {
    guestNames = [];
  }
  const qrPayload = JSON.stringify({
    code: b.booking_code,
    eventId: b.event_id,
    partySize: b.party_size
  });
  const qr_data_url = await QRCode.toDataURL(qrPayload, {
    margin: 1,
    width: 240,
    color: { dark: '#0f172a', light: '#ffffff' }
  });
  return {
    ...b,
    guest_names: guestNames,
    qr_data_url
  };
}

// --- Public Runtime Config ---
app.get('/api/config', async (_req, res) => {
  const settings = await getSettings();
  res.json({
    googleEnabled: Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
    demoMode: isDemoMode(),
    upiEnabled: Boolean(settings.upi_id),
    upiId: settings.upi_id || '',
    upiName: settings.upi_name || 'SOLDOUT.ERA',
    whatsappUrl: settings.whatsapp_url || '',
    brandCity: settings.brand_city || 'Indore'
  });
});

// --- Google OAuth 2.0 Routes ---
app.get('/api/auth/google', (req, res) => {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    return res.redirect('/#auth_error=' + encodeURIComponent('Google login is not configured on the server yet.'));
  }
  const stateToken = crypto.randomBytes(24).toString('hex');
  const signedState = signToken({ oauthState: stateToken });
  const isHttps = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';

  res.setHeader(
    'Set-Cookie',
    `soldout_oauth_state=${encodeURIComponent(signedState)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? '; Secure' : ''}`
  );

  const redirectUri = `${getBaseUrl(req)}/api/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: stateToken,
    prompt: 'select_account'
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

app.get('/api/auth/google/callback', async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      return res.redirect('/#auth_error=' + encodeURIComponent('Google OAuth is not configured.'));
    }

    const { code, state, error } = req.query;
    if (error) {
      return res.redirect('/#auth_error=' + encodeURIComponent(`Google login cancelled (${error}).`));
    }

    const cookies = parseCookies(req);
    const verifiedCookie = verifyToken(cookies.soldout_oauth_state || '');
    res.setHeader('Set-Cookie', 'soldout_oauth_state=; Path=/; HttpOnly; Max-Age=0');

    if (!code || !state || !verifiedCookie?.oauthState || verifiedCookie.oauthState !== state) {
      return res.redirect('/#auth_error=' + encodeURIComponent('Invalid OAuth state. Please try signing in again.'));
    }

    const redirectUri = `${getBaseUrl(req)}/api/auth/google/callback`;
    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      })
    });

    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      return res.redirect('/#auth_error=' + encodeURIComponent('Failed to exchange Google auth code.'));
    }

    const profileResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await profileResp.json();
    if (!profileResp.ok || !profile.email || profile.email_verified === false) {
      return res.redirect('/#auth_error=' + encodeURIComponent('Google account email is not verified.'));
    }

    const email = String(profile.email).trim().toLowerCase();
    const googleSub = String(profile.sub || '');
    const name = String(profile.name || email.split('@')[0]).trim();
    const avatarUrl = String(profile.picture || '');
    const isConfiguredAdmin = ADMIN_EMAILS.has(email);

    let user = await queryOne('SELECT * FROM users WHERE google_sub = ? OR email = ?', [googleSub, email]);
    if (!user) {
      const assignedRole = isConfiguredAdmin ? 'admin' : 'guest';
      const ins = await execute(
        `INSERT INTO users (name, email, phone, password_hash, role, google_sub, avatar_url, auth_provider)
         VALUES (?, ?, '', '', ?, ?, ?, 'google')`,
        [name, email, assignedRole, googleSub, avatarUrl]
      );
      user = await queryOne('SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?', [
        ins.lastInsertRowid
      ]);
    } else {
      const nextRole = isConfiguredAdmin ? 'admin' : user.role;
      await execute(
        `UPDATE users
         SET google_sub = COALESCE(NULLIF(?, ''), google_sub),
             avatar_url = COALESCE(NULLIF(?, ''), avatar_url),
             name = COALESCE(NULLIF(?, ''), name),
             role = ?
         WHERE id = ?`,
        [googleSub, avatarUrl, name, nextRole, user.id]
      );
      user = await queryOne('SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?', [
        user.id
      ]);
    }

    const jwt = signToken({ id: user.id, role: user.role });
    res.redirect('/#auth_token=' + encodeURIComponent(jwt));
  } catch (err) {
    console.error('Google OAuth callback error:', err);
    res.redirect('/#auth_error=' + encodeURIComponent('Google sign-in failed. Please try again.'));
  }
});

// --- Local Auth Routes ---
app.post('/api/auth/register', authLimiter, async (req, res) => {
  const { name, email, phone, password } = req.body || {};
  if (!name?.trim() || !email?.trim() || !password || password.length < 6) {
    return res.status(400).json({ error: 'Name, valid email, and password (min 6 chars) are required.' });
  }
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await queryOne('SELECT id FROM users WHERE email = ?', [normalizedEmail]);
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  // Public signup ALWAYS assigns 'guest' role
  const resInsert = await execute(
    'INSERT INTO users (name, email, phone, password_hash, role, auth_provider) VALUES (?, ?, ?, ?, ?, ?)',
    [name.trim(), normalizedEmail, (phone || '').trim(), hashPassword(password), 'guest', 'local']
  );

  const user = await queryOne(
    'SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?',
    [resInsert.lastInsertRowid]
  );
  const token = signToken({ id: user.id, role: user.role });
  res.status(201).json({ token, user });
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email?.trim() || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }
  const userRow = await queryOne('SELECT * FROM users WHERE email = ?', [email.trim().toLowerCase()]);
  if (!userRow) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  if (userRow.auth_provider === 'google' && !userRow.password_hash) {
    return res.status(400).json({ error: 'This account uses Google Sign-In. Click "Continue with Google" above.' });
  }
  if (!verifyPassword(password, userRow.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  const user = {
    id: userRow.id,
    name: userRow.name,
    email: userRow.email,
    phone: userRow.phone,
    role: userRow.role,
    avatar_url: userRow.avatar_url,
    auth_provider: userRow.auth_provider,
    created_at: userRow.created_at
  };
  const token = signToken({ id: user.id, role: user.role });
  res.json({ token, user });
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.user });
});

// --- Public Events & UPI Preview ---
app.get('/api/events', async (req, res) => {
  const includeDrafts = req.query.all === '1' && req.user?.role === 'admin';
  const rows = includeDrafts
    ? await queryAll('SELECT * FROM events ORDER BY event_date ASC, id DESC')
    : await queryAll('SELECT * FROM events WHERE is_published = 1 ORDER BY event_date ASC, id DESC');
  const events = await Promise.all(rows.map(hydrateEvent));
  res.json({ events });
});

app.get('/api/events/:id', async (req, res) => {
  const row = await queryOne('SELECT * FROM events WHERE id = ?', [Number(req.params.id)]);
  if (!row || (!row.is_published && req.user?.role !== 'admin')) {
    return res.status(404).json({ error: 'Event not found.' });
  }
  res.json({ event: await hydrateEvent(row) });
});

app.get('/api/payments/upi-qr', requireAuth, async (req, res) => {
  const amount = Number(req.query.amount || 0);
  const note = String(req.query.note || 'SOLDOUT.ERA').slice(0, 40);
  const settings = await getSettings();
  if (!settings.upi_id) {
    return res.status(404).json({ error: 'Host UPI ID is not configured yet.' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Valid positive amount required.' });
  }
  const upi_uri = buildUpiUri({
    upiId: settings.upi_id,
    upiName: settings.upi_name || 'SOLDOUT.ERA',
    amount,
    note
  });
  const qr_data_url = await QRCode.toDataURL(upi_uri, {
    margin: 1,
    width: 240,
    color: { dark: '#0f172a', light: '#ffffff' }
  });
  res.json({ upi_id: settings.upi_id, upi_name: settings.upi_name, upi_uri, qr_data_url });
});

// --- Guest / Authenticated Bookings ---
app.post('/api/bookings', requireAuth, bookingLimiter, async (req, res) => {
  const { event_id, tier_id, primary_guest_name, guest_names, phone, promo_code, payment_method, utr_number } = req.body || {};

  const event = await queryOne('SELECT * FROM events WHERE id = ? AND is_published = 1', [Number(event_id)]);
  if (!event) return res.status(404).json({ error: 'Event not found or not open for booking.' });

  const tier = await queryOne('SELECT * FROM pass_tiers WHERE id = ? AND event_id = ?', [Number(tier_id), event.id]);
  if (!tier) return res.status(404).json({ error: 'Pass tier not found for this event.' });

  const cleanPhone = String(phone || req.user.phone || '').trim();
  const phoneDigits = cleanPhone.replace(/\D/g, '');
  if (phoneDigits.length < 10) {
    return res.status(400).json({ error: 'Please enter a valid 10-digit WhatsApp/mobile number.' });
  }

  const cleanNames = Array.isArray(guest_names)
    ? guest_names.map((n) => String(n).trim()).filter(Boolean)
    : [];
  const primaryName = (primary_guest_name || cleanNames[0] || req.user.name || '').trim();
  if (!primaryName) return res.status(400).json({ error: 'Primary guest name is required.' });

  const partySize = Math.max(1, cleanNames.length || Number(req.body.party_size) || 1);
  if (partySize > tier.max_party_size) {
    return res.status(400).json({ error: `Max ${tier.max_party_size} guest(s) allowed for '${tier.name}'.` });
  }

  // Prevent hoarding multiple active free guestlist bookings by the same user for the same tier
  if (tier.category === 'guestlist') {
    const existingActive = await queryOne(
      `SELECT booking_code FROM bookings WHERE user_id = ? AND event_id = ? AND tier_id = ? AND status IN ('confirmed', 'pending', 'checked_in')`,
      [req.user.id, event.id, tier.id]
    );
    if (existingActive) {
      return res.status(409).json({
        error: `You already hold pass ${existingActive.booking_code} for this guestlist. Check "My QR Passes".`
      });
    }
  }

  const used = await getTierUsage(tier.id, tier.category);
  const neededUnits = tier.category === 'table' ? 1 : partySize;
  if (used + neededUnits > tier.capacity) {
    return res.status(409).json({ error: `Not enough spots remaining in '${tier.name}'.` });
  }

  let finalPayMethod = 'free';
  let finalPayStatus = 'none';
  let cleanUtr = '';
  let status = tier.requires_approval ? 'pending' : 'confirmed';

  if (tier.price > 0) {
    if (payment_method === 'upi_utr') {
      cleanUtr = String(utr_number || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{8,24}$/.test(cleanUtr)) {
        return res.status(400).json({ error: 'Enter a valid 12-digit UPI UTR / Transaction Reference ID.' });
      }
      finalPayMethod = 'upi_utr';
      finalPayStatus = 'utr_submitted';
      status = 'pending'; // Host verifies UTR before confirming
    } else {
      finalPayMethod = 'pay_at_gate';
      finalPayStatus = 'due_at_gate';
    }
  }

  const finalGuestNames = cleanNames.length ? cleanNames : [primaryName];
  const bookingCode = generateBookingCode(event.club_name);
  const cleanPromo = (promo_code || '').trim().toUpperCase();

  const result = await execute(
    `INSERT INTO bookings (booking_code, event_id, tier_id, user_id, primary_guest_name, guest_names_json, party_size, phone, promo_code, utr_number, payment_method, payment_status, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      bookingCode,
      event.id,
      tier.id,
      req.user.id,
      primaryName,
      JSON.stringify(finalGuestNames),
      partySize,
      cleanPhone,
      cleanPromo,
      cleanUtr,
      finalPayMethod,
      finalPayStatus,
      status
    ]
  );

  // Sync user's phone if empty & update Buyers CRM
  if (!req.user.phone) {
    await execute('UPDATE users SET phone = ? WHERE id = ?', [cleanPhone, req.user.id]);
  }
  await upsertBuyerCrm({
    email: req.user.email,
    name: primaryName,
    phone: cleanPhone,
    eventLabel: `${event.club_name} · ${event.title}`,
    promoCode: cleanPromo,
    bookingsDelta: 1
  });

  const created = await queryOne(
    `SELECT b.*, e.club_name, e.title AS event_title, e.event_date, e.start_time, e.city, e.venue_address,
            t.name AS tier_name, t.category AS tier_category, t.price, t.cover_redeemable, t.cutoff_time
     FROM bookings b
     JOIN events e ON e.id = b.event_id
     JOIN pass_tiers t ON t.id = b.tier_id
     WHERE b.id = ?`,
    [result.lastInsertRowid]
  );

  res.status(201).json({ booking: await hydrateBooking(created) });
});

app.get('/api/bookings/mine', requireAuth, async (req, res) => {
  const rows = await queryAll(
    `SELECT b.*, e.club_name, e.title AS event_title, e.event_date, e.start_time, e.city, e.venue_address,
            t.name AS tier_name, t.category AS tier_category, t.price, t.cover_redeemable, t.cutoff_time
     FROM bookings b
     JOIN events e ON e.id = b.event_id
     JOIN pass_tiers t ON t.id = b.tier_id
     WHERE b.user_id = ?
     ORDER BY b.created_at DESC, b.id DESC`,
    [req.user.id]
  );

  const bookings = await Promise.all(rows.map(hydrateBooking));
  res.json({ bookings });
});

app.post('/api/bookings/:id/cancel', requireAuth, async (req, res) => {
  const booking = await queryOne('SELECT * FROM bookings WHERE id = ?', [Number(req.params.id)]);
  if (!booking) return res.status(404).json({ error: 'Booking not found.' });
  if (booking.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'You can only cancel your own booking.' });
  }
  if (booking.status === 'checked_in') {
    return res.status(400).json({ error: 'Cannot cancel a pass that is already checked in.' });
  }
  await execute(`UPDATE bookings SET status = 'cancelled' WHERE id = ?`, [booking.id]);
  res.json({ ok: true });
});

// --- Admin Routes ---
app.post('/api/admin/events', requireRole('admin'), async (req, res) => {
  const {
    club_name,
    title,
    city,
    venue_address,
    event_date,
    start_time,
    genre,
    dress_code,
    age_limit,
    description,
    cover_gradient,
    tiers
  } = req.body || {};

  if (!club_name?.trim() || !title?.trim() || !city?.trim() || !event_date?.trim()) {
    return res.status(400).json({ error: 'Club name, event title, city, and date are required.' });
  }
  if (!Array.isArray(tiers) || tiers.length === 0) {
    return res.status(400).json({ error: 'Add at least one guestlist, pass, or table tier.' });
  }

  const eventId = await runInTransaction(async (tx) => {
    const evRes = await tx.execute(
      `INSERT INTO events (admin_id, club_name, title, city, venue_address, event_date, start_time, genre, dress_code, age_limit, description, cover_gradient, is_published)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        req.user.id,
        club_name.trim().toUpperCase(),
        title.trim(),
        city.trim(),
        (venue_address || city).trim(),
        event_date.trim(),
        (start_time || '21:30').trim(),
        (genre || 'Techno / Commercial').trim(),
        (dress_code || 'Smart Clubwear').trim(),
        (age_limit || '21+').trim(),
        (description || '').trim(),
        cover_gradient || 'linear-gradient(145deg, #991b1b 0%, #3b0712 52%, #070709 100%)'
      ]
    );
    const id = evRes.lastInsertRowid;

    for (const t of tiers) {
      const cat = ['guestlist', 'pass', 'table'].includes(t.category) ? t.category : 'guestlist';
      await tx.execute(
        `INSERT INTO pass_tiers (event_id, name, category, price, cover_redeemable, cutoff_time, capacity, max_party_size, requires_approval, description)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          String(t.name || 'General Guestlist').trim(),
          cat,
          Math.max(0, Number(t.price) || 0),
          Math.max(0, Number(t.cover_redeemable) || 0),
          String(t.cutoff_time || '22:30').trim(),
          Math.max(1, Number(t.capacity) || 50),
          Math.max(1, Number(t.max_party_size) || (cat === 'table' ? 6 : 2)),
          t.requires_approval ? 1 : 0,
          String(t.description || '').trim()
        ]
      );
    }
    return id;
  });

  const created = await queryOne('SELECT * FROM events WHERE id = ?', [eventId]);
  res.status(201).json({ event: await hydrateEvent(created) });
});

app.patch('/api/admin/events/:id', requireRole('admin'), async (req, res) => {
  const eventId = Number(req.params.id);
  const existing = await queryOne('SELECT * FROM events WHERE id = ?', [eventId]);
  if (!existing) return res.status(404).json({ error: 'Event not found.' });

  const isPublished = req.body?.is_published !== undefined ? (req.body.is_published ? 1 : 0) : existing.is_published;
  await execute('UPDATE events SET is_published = ? WHERE id = ?', [isPublished, eventId]);
  const updated = await queryOne('SELECT * FROM events WHERE id = ?', [eventId]);
  res.json({ event: await hydrateEvent(updated) });
});

app.delete('/api/admin/events/:id', requireRole('admin'), async (req, res) => {
  const eventId = Number(req.params.id);
  const info = await execute('DELETE FROM events WHERE id = ?', [eventId]);
  if (info.changes === 0) return res.status(404).json({ error: 'Event not found.' });
  res.json({ ok: true });
});

app.get('/api/admin/bookings', requireRole('admin'), async (req, res) => {
  const { event_id, status, q } = req.query;
  let sql = `
    SELECT b.*, e.club_name, e.title AS event_title, e.event_date,
           t.name AS tier_name, t.category AS tier_category, t.price, t.cutoff_time,
           u.email AS user_email
    FROM bookings b
    JOIN events e ON e.id = b.event_id
    JOIN pass_tiers t ON t.id = b.tier_id
    JOIN users u ON u.id = b.user_id
    WHERE 1=1
  `;
  const params = [];
  if (event_id) {
    sql += ' AND b.event_id = ?';
    params.push(Number(event_id));
  }
  if (status) {
    sql += ' AND b.status = ?';
    params.push(String(status));
  }
  if (q) {
    sql += ' AND (b.primary_guest_name LIKE ? OR b.booking_code LIKE ? OR b.phone LIKE ? OR b.promo_code LIKE ? OR b.utr_number LIKE ?)';
    const like = `%${String(q).trim()}%`;
    params.push(like, like, like, like, like);
  }
  sql += ' ORDER BY b.created_at DESC, b.id DESC';

  const rows = (await queryAll(sql, params)).map((r) => {
    let guest_names = [];
    try { guest_names = JSON.parse(r.guest_names_json || '[]'); } catch {}
    return { ...r, guest_names };
  });

  const stats = await queryOne(`
    SELECT
      COUNT(*) AS total_bookings,
      COALESCE(SUM(CASE WHEN status != 'cancelled' THEN party_size ELSE 0 END), 0) AS total_guests,
      COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_approvals,
      COALESCE(SUM(CASE WHEN status = 'checked_in' THEN party_size ELSE 0 END), 0) AS checked_in_guests
    FROM bookings
  `);

  res.json({ bookings: rows, stats });
});

app.patch('/api/admin/bookings/:id/status', requireRole('admin'), async (req, res) => {
  const bookingId = Number(req.params.id);
  const { status } = req.body || {};
  if (!['confirmed', 'pending', 'checked_in', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  const existing = await queryOne(
    `SELECT b.*, u.email AS user_email FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.id = ?`,
    [bookingId]
  );
  if (!existing) return res.status(404).json({ error: 'Booking not found.' });

  if (existing.status === 'checked_in' && status !== 'checked_in') {
    return res.status(400).json({ error: 'Checked-in passes cannot be reverted or reused.' });
  }

  if (status === 'checked_in') {
    const upd = await execute(
      `UPDATE bookings SET status = 'checked_in', checked_in_at = datetime('now'), checked_in_by = ? WHERE id = ? AND status = 'confirmed'`,
      [req.user.id, bookingId]
    );
    if (upd.changes === 0) {
      return res.status(409).json({ error: 'Only confirmed passes can be checked in (or pass was already used).' });
    }
    await upsertBuyerCrm({ email: existing.user_email, checkedInDelta: 1 });
  } else if (status === 'confirmed') {
    const nextPayStatus = existing.payment_method === 'upi_utr' ? 'verified' : existing.payment_status;
    await execute('UPDATE bookings SET status = ?, payment_status = ? WHERE id = ?', [status, nextPayStatus, bookingId]);
  } else {
    await execute('UPDATE bookings SET status = ? WHERE id = ?', [status, bookingId]);
  }
  const updated = await queryOne('SELECT * FROM bookings WHERE id = ?', [bookingId]);
  res.json({ booking: updated });
});

app.get('/api/admin/users', requireRole('admin'), async (_req, res) => {
  const users = await queryAll(
    'SELECT id, name, email, phone, role, auth_provider, created_at FROM users ORDER BY id ASC'
  );
  res.json({ users });
});

app.patch('/api/admin/users/:id/role', requireRole('admin'), async (req, res) => {
  const targetId = Number(req.params.id);
  const { role } = req.body || {};
  if (!['admin', 'guest', 'door'].includes(role)) {
    return res.status(400).json({ error: 'Role must be admin, guest, or door.' });
  }
  if (targetId === req.user.id && role !== 'admin') {
    return res.status(400).json({ error: 'You cannot remove your own admin role while logged in.' });
  }
  const info = await execute('UPDATE users SET role = ? WHERE id = ?', [role, targetId]);
  if (info.changes === 0) return res.status(404).json({ error: 'User not found.' });
  const updated = await queryOne('SELECT id, name, email, phone, role, auth_provider, created_at FROM users WHERE id = ?', [
    targetId
  ]);
  res.json({ user: updated });
});

app.get('/api/admin/buyers', requireRole('admin'), async (_req, res) => {
  const buyers = await queryAll('SELECT * FROM buyers_crm ORDER BY updated_at DESC, id DESC');
  res.json({ buyers });
});

app.post('/api/admin/archive-past', requireRole('admin'), async (_req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const pastEvents = await queryAll('SELECT id, club_name, title FROM events WHERE event_date < ?', [today]);
  if (!pastEvents.length) {
    return res.json({ archived_events: 0, purged_bookings: 0 });
  }

  let purgedBookings = 0;
  for (const ev of pastEvents) {
    const evBookings = await queryAll(
      `SELECT b.*, u.email AS user_email FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.event_id = ?`,
      [ev.id]
    );
    for (const b of evBookings) {
      await upsertBuyerCrm({
        email: b.user_email,
        name: b.primary_guest_name,
        phone: b.phone,
        eventLabel: `${ev.club_name} · ${ev.title}`,
        promoCode: b.promo_code
      });
      purgedBookings += 1;
    }
    await execute('DELETE FROM events WHERE id = ?', [ev.id]);
  }

  res.json({ archived_events: pastEvents.length, purged_bookings: purgedBookings });
});

app.get('/api/admin/settings', requireRole('admin'), async (_req, res) => {
  res.json({ settings: await getSettings() });
});

app.put('/api/admin/settings', requireRole('admin'), async (req, res) => {
  const allowed = ['upi_id', 'upi_name', 'whatsapp_url', 'brand_city'];
  for (const key of allowed) {
    if (req.body?.[key] !== undefined) {
      await execute(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [key, String(req.body[key]).trim()]
      );
    }
  }
  res.json({ settings: await getSettings() });
});

// --- Door Staff & Admin Check-In Routes ---
app.get('/api/door/lookup', requireRole('admin', 'door'), async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'Enter a booking code or guest name.' });

  let searchTerm = q;
  if (q.startsWith('{')) {
    try {
      const parsed = JSON.parse(q);
      if (parsed.code) searchTerm = String(parsed.code);
    } catch {}
  }

  const rows = (
    await queryAll(
      `SELECT b.*, e.club_name, e.title AS event_title, e.event_date, e.start_time, e.dress_code,
              t.name AS tier_name, t.category AS tier_category, t.price, t.cutoff_time
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       JOIN pass_tiers t ON t.id = b.tier_id
       WHERE UPPER(b.booking_code) = UPPER(?)
          OR b.primary_guest_name LIKE ?
          OR b.phone LIKE ?
       ORDER BY b.id DESC
       LIMIT 15`,
      [searchTerm, `%${searchTerm}%`, `%${searchTerm}%`]
    )
  ).map((r) => {
    let guest_names = [];
    try { guest_names = JSON.parse(r.guest_names_json || '[]'); } catch {}
    return { ...r, guest_names };
  });

  res.json({ results: rows });
});

app.post('/api/door/checkin', requireRole('admin', 'door'), async (req, res) => {
  const { booking_code } = req.body || {};
  if (!booking_code?.trim()) {
    return res.status(400).json({ error: 'Booking code is required.' });
  }
  const booking = await queryOne(
    `SELECT b.*, e.club_name, e.title AS event_title, t.name AS tier_name, t.cutoff_time, u.email AS user_email
     FROM bookings b
     JOIN events e ON e.id = b.event_id
     JOIN pass_tiers t ON t.id = b.tier_id
     JOIN users u ON u.id = b.user_id
     WHERE UPPER(b.booking_code) = UPPER(?)`,
    [booking_code.trim()]
  );

  if (!booking) {
    return res.status(404).json({ error: `No pass found for code '${booking_code.trim()}'.` });
  }
  if (booking.status === 'cancelled') {
    return res.status(400).json({ error: 'This pass was cancelled and is NOT valid for entry.' });
  }
  if (booking.status === 'pending') {
    return res.status(400).json({ error: 'This pass is still pending Host/Admin approval.' });
  }
  if (booking.status === 'checked_in') {
    return res.status(409).json({
      error: `Already checked in at ${booking.checked_in_at}.`,
      booking
    });
  }

  const upd = await execute(
    `UPDATE bookings SET status = 'checked_in', checked_in_at = datetime('now'), checked_in_by = ? WHERE id = ? AND status = 'confirmed'`,
    [req.user.id, booking.id]
  );
  if (upd.changes === 0) {
    const latest = await queryOne('SELECT * FROM bookings WHERE id = ?', [booking.id]);
    return res.status(409).json({
      error: `Pass already used / checked in${latest?.checked_in_at ? ` at ${latest.checked_in_at}` : ''}.`,
      booking: latest
    });
  }
  await upsertBuyerCrm({ email: booking.user_email, checkedInDelta: 1 });

  const updated = await queryOne(
    `SELECT b.*, e.club_name, e.title AS event_title, t.name AS tier_name, t.cutoff_time
     FROM bookings b
     JOIN events e ON e.id = b.event_id
     JOIN pass_tiers t ON t.id = b.tier_id
     WHERE b.id = ?`,
    [booking.id]
  );

  res.json({ ok: true, booking: updated });
});

app.get('/api/door/recent', requireRole('admin', 'door'), async (_req, res) => {
  const rows = await queryAll(
    `SELECT b.*, e.club_name, e.title AS event_title, t.name AS tier_name, t.cutoff_time
     FROM bookings b
     JOIN events e ON e.id = b.event_id
     JOIN pass_tiers t ON t.id = b.tier_id
     WHERE b.status IN ('confirmed', 'checked_in')
     ORDER BY CASE WHEN b.status = 'checked_in' THEN 0 ELSE 1 END, b.checked_in_at DESC, b.id DESC
     LIMIT 25`
  );
  res.json({ bookings: rows });
});

// SPA fallback
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (!process.env.VERCEL && process.env.DISABLE_AUTO_LISTEN !== '1') {
  initDb()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`SOLDOUT.ERA server listening on http://localhost:${PORT} (demoMode=${isDemoMode()})`);
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

export default app;
