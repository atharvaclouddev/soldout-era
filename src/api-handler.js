import QRCore from 'qrcode/lib/core/qrcode.js';
import SvgTag from 'qrcode/lib/renderer/svg-tag.js';
import { hashPassword, verifyPassword, signToken, verifyToken, randomHex } from '../auth.js';
import { ensureSchemaAndSeed, getSettings, upsertBuyerCrm } from './db-core.js';

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }
  });
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 302, headers: { Location: location, ...headers } });
}

function makeQrDataUrl(text) {
  const qr = QRCore.create(String(text));
  const svg = SvgTag.render(qr, {
    margin: 1,
    width: 240,
    color: { dark: '#0f172a', light: '#ffffff' }
  });
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function parseCookies(cookieHeader) {
  const out = {};
  for (const pair of String(cookieHeader || '').split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function getBaseUrl(request, env) {
  if (env.APP_BASE_URL) return String(env.APP_BASE_URL).replace(/\/+$/, '');
  const u = new URL(request.url);
  const fwdProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const fwdHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  return `${fwdProto || u.protocol.replace(':', '')}://${fwdHost || u.host}`;
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

// Lightweight per-isolate rate limiter
const rateBuckets = new Map();
function checkRateLimit(request, keyPrefix, maxHits, windowMs) {
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'local';
  const key = `${keyPrefix}:${ip}`;
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  bucket.count += 1;
  if (bucket.count > maxHits) {
    return json({ error: 'Too many requests. Please try again in a few minutes.' }, 429);
  }
  return null;
}

function generateBookingCode(clubName) {
  const prefix =
    (clubName || 'SLD')
      .replace(/[^A-Za-z]/g, '')
      .slice(0, 3)
      .toUpperCase() || 'SLD';
  return `${prefix}-${randomHex(3).toUpperCase()}`;
}

function buildUpiUri({ upiId, upiName, amount, note }) {
  const params = new URLSearchParams({
    pa: upiId,
    pn: upiName || 'SOLDOUT.ERA',
    am: String(Number(amount).toFixed(2)),
    cu: 'INR',
    tn: note || 'SOLDOUT.ERA Booking'
  });
  return `upi://pay?${params.toString()}`;
}

async function getTierUsage(db, tierId, category) {
  if (category === 'table') {
    const row = await db.queryOne(
      `SELECT COUNT(*) AS used FROM bookings WHERE tier_id = ? AND status IN ('confirmed', 'pending', 'checked_in')`,
      [tierId]
    );
    return Number(row?.used || 0);
  }
  const row = await db.queryOne(
    `SELECT COALESCE(SUM(party_size), 0) AS used FROM bookings WHERE tier_id = ? AND status IN ('confirmed', 'pending', 'checked_in')`,
    [tierId]
  );
  return Number(row?.used || 0);
}

async function hydrateEvent(db, eventRow) {
  const tiers = await db.queryAll('SELECT * FROM pass_tiers WHERE event_id = ? ORDER BY price ASC, id ASC', [eventRow.id]);
  const enrichedTiers = await Promise.all(
    tiers.map(async (t) => {
      const used = await getTierUsage(db, t.id, t.category);
      return { ...t, used, remaining: Math.max(0, t.capacity - used) };
    })
  );
  return { ...eventRow, tiers: enrichedTiers };
}

function hydrateBooking(b) {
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
  return {
    ...b,
    guest_names: guestNames,
    qr_data_url: makeQrDataUrl(qrPayload)
  };
}

function sanitizeFlyerImage(val) {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  if (!s) return '';
  if (s.length > 450000) {
    throw new Error('Flyer image is too large after compression. Please choose a smaller image.');
  }
  const okData = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s);
  const okUrl = /^https?:\/\/.+$/i.test(s);
  if (!okData && !okUrl) {
    throw new Error('Flyer must be a PNG/JPG/WebP image upload or an http(s) image URL.');
  }
  return s;
}

function normalizeWaDigits(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.length === 10 ? `91${digits}` : digits;
}

async function notifyHostViaCallMeBot(settings, booking) {
  const phone = normalizeWaDigits(settings.host_whatsapp_phone);
  const apikey = String(settings.callmebot_apikey || '').trim();
  if (!phone || !apikey) return;
  const text = [
    `SOLDOUT.ERA New Booking`,
    `Code: ${booking.booking_code}`,
    `Event: ${booking.club_name} - ${booking.event_title} (${booking.event_date})`,
    `Tier: ${booking.tier_name} (${booking.party_size} guest/s)`,
    `Guest: ${booking.primary_guest_name} | ${booking.phone}`,
    booking.utr_number ? `UTR: ${booking.utr_number}` : `Status: ${booking.status.toUpperCase()}`
  ].join('\n');
  const endpoint = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(apikey)}`;
  await fetch(endpoint).catch(() => {});
}

export async function handleApiRequest(request, env, db, ctx = null) {
  await ensureSchemaAndSeed(db, env);

  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const secret = env.CLUBPASS_SECRET || 'clubpass-local-dev-secret-change-in-prod';
  const googleClientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const adminEmails = new Set(
    String(env.ADMIN_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
  const rootEmails = new Set(
    String(env.ROOT_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );

  // Attach authenticated user if Bearer token present
  let user = null;
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const payload = await verifyToken(authHeader.slice(7).trim(), secret);
    if (payload?.id) {
      user = await db.queryOne(
        'SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?',
        [payload.id]
      );
    }
  }

  const requireAuth = () => (user ? null : json({ error: 'Authentication required. Please sign in.' }, 401));
  const requireRole = (...roles) => {
    if (!user) return json({ error: 'Authentication required.' }, 401);
    if (!roles.includes(user.role)) {
      return json(
        { error: `Access denied. Requires role: ${roles.join(' or ')}. Your role is '${user.role}'.` },
        403
      );
    }
    return null;
  };

  // --- Config ---
  if (method === 'GET' && path === '/api/config') {
    const settings = await getSettings(db);
    return json({
      googleEnabled: Boolean(googleClientId && googleClientSecret),
      upiEnabled: Boolean(settings.upi_id),
      upiId: settings.upi_id || '',
      upiName: settings.upi_name || 'SOLDOUT.ERA',
      whatsappUrl: settings.whatsapp_url || '',
      hostWhatsappPhone: normalizeWaDigits(settings.host_whatsapp_phone || ''),
      brandCity: settings.brand_city || 'Indore'
    });
  }

  // --- Google OAuth 2.0 ---
  if (method === 'GET' && path === '/api/auth/google') {
    if (!googleClientId || !googleClientSecret) {
      return redirect('/#auth_error=' + encodeURIComponent('Google login is not configured on the server yet.'));
    }
    const stateToken = randomHex(24);
    const signedState = await signToken({ oauthState: stateToken }, secret);
    const baseUrl = getBaseUrl(request, env);
    const isHttps = baseUrl.startsWith('https://');
    const params = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: `${baseUrl}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state: stateToken,
      prompt: 'select_account'
    });
    return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`, {
      'Set-Cookie': `soldout_oauth_state=${encodeURIComponent(signedState)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? '; Secure' : ''}`
    });
  }

  if (method === 'GET' && path === '/api/auth/google/callback') {
    const clearCookie = 'soldout_oauth_state=; Path=/; HttpOnly; Max-Age=0';
    if (!googleClientId || !googleClientSecret) {
      return redirect('/#auth_error=' + encodeURIComponent('Google OAuth is not configured.'), { 'Set-Cookie': clearCookie });
    }
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const error = url.searchParams.get('error');
    if (error) {
      return redirect('/#auth_error=' + encodeURIComponent(`Google login cancelled (${error}).`), { 'Set-Cookie': clearCookie });
    }
    const cookies = parseCookies(request.headers.get('cookie'));
    const verifiedCookie = await verifyToken(cookies.soldout_oauth_state || '', secret);
    if (!code || !state || !verifiedCookie?.oauthState || verifiedCookie.oauthState !== state) {
      return redirect('/#auth_error=' + encodeURIComponent('Invalid OAuth state. Please try signing in again.'), {
        'Set-Cookie': clearCookie
      });
    }

    const baseUrl = getBaseUrl(request, env);
    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: googleClientId,
        client_secret: googleClientSecret,
        redirect_uri: `${baseUrl}/api/auth/google/callback`,
        grant_type: 'authorization_code'
      })
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      return redirect('/#auth_error=' + encodeURIComponent('Failed to exchange Google auth code.'), { 'Set-Cookie': clearCookie });
    }

    const profileResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await profileResp.json();
    if (!profileResp.ok || !profile.email || profile.email_verified === false) {
      return redirect('/#auth_error=' + encodeURIComponent('Google account email is not verified.'), { 'Set-Cookie': clearCookie });
    }

    const email = String(profile.email).trim().toLowerCase();
    const googleSub = String(profile.sub || '');
    const name = String(profile.name || email.split('@')[0]).trim();
    const avatarUrl = String(profile.picture || '');
    const isRootEmail = rootEmails.has(email);
    const isAdminEmail = adminEmails.has(email);

    let dbUser = await db.queryOne('SELECT * FROM users WHERE google_sub = ? OR email = ?', [googleSub, email]);
    if (!dbUser) {
      const role = isRootEmail ? 'root' : isAdminEmail ? 'admin' : 'guest';
      const ins = await db.execute(
        `INSERT INTO users (name, email, phone, password_hash, role, google_sub, avatar_url, auth_provider)
         VALUES (?, ?, '', '', ?, ?, ?, 'google')`,
        [name, email, role, googleSub, avatarUrl]
      );
      dbUser = await db.queryOne(
        'SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?',
        [ins.lastInsertRowid]
      );
    } else {
      const nextRole = isRootEmail ? 'root' : isAdminEmail && dbUser.role !== 'root' ? 'admin' : dbUser.role;
      await db.execute(
        `UPDATE users
         SET google_sub = COALESCE(NULLIF(?, ''), google_sub),
             avatar_url = COALESCE(NULLIF(?, ''), avatar_url),
             name = COALESCE(NULLIF(?, ''), name),
             role = ?
         WHERE id = ?`,
        [googleSub, avatarUrl, name, nextRole, dbUser.id]
      );
      dbUser = await db.queryOne(
        'SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?',
        [dbUser.id]
      );
    }

    const jwt = await signToken({ id: dbUser.id, role: dbUser.role }, secret);
    return redirect('/#auth_token=' + encodeURIComponent(jwt), { 'Set-Cookie': clearCookie });
  }

  // --- Local Auth ---
  if (method === 'POST' && path === '/api/auth/register') {
    const limited = checkRateLimit(request, 'reg', 25, 15 * 60 * 1000);
    if (limited) return limited;

    const { name, email, phone, password } = await readJsonBody(request);
    if (!name?.trim() || !email?.trim() || !password || password.length < 6) {
      return json({ error: 'Name, valid email, and password (min 6 chars) are required.' }, 400);
    }
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await db.queryOne('SELECT id FROM users WHERE email = ?', [normalizedEmail]);
    if (existing) return json({ error: 'An account with this email already exists.' }, 409);

    const passwordHash = await hashPassword(password);
    const ins = await db.execute(
      'INSERT INTO users (name, email, phone, password_hash, role, auth_provider) VALUES (?, ?, ?, ?, ?, ?)',
      [name.trim(), normalizedEmail, (phone || '').trim(), passwordHash, 'guest', 'local']
    );
    const createdUser = await db.queryOne(
      'SELECT id, name, email, phone, role, avatar_url, auth_provider, created_at FROM users WHERE id = ?',
      [ins.lastInsertRowid]
    );
    const token = await signToken({ id: createdUser.id, role: createdUser.role }, secret);
    return json({ token, user: createdUser }, 201);
  }

  if (method === 'POST' && path === '/api/auth/login') {
    const limited = checkRateLimit(request, 'login', 25, 15 * 60 * 1000);
    if (limited) return limited;

    const { email, password } = await readJsonBody(request);
    if (!email?.trim() || !password) {
      return json({ error: 'Email and password are required.' }, 400);
    }
    const userRow = await db.queryOne('SELECT * FROM users WHERE email = ?', [email.trim().toLowerCase()]);
    if (!userRow) return json({ error: 'Invalid email or password.' }, 401);
    if (userRow.auth_provider === 'google' && !userRow.password_hash) {
      return json({ error: 'This account uses Google Sign-In. Click "Continue with Google" above.' }, 400);
    }
    if (!(await verifyPassword(password, userRow.password_hash))) {
      return json({ error: 'Invalid email or password.' }, 401);
    }
    const publicUser = {
      id: userRow.id,
      name: userRow.name,
      email: userRow.email,
      phone: userRow.phone,
      role: userRow.role,
      avatar_url: userRow.avatar_url,
      auth_provider: userRow.auth_provider,
      created_at: userRow.created_at
    };
    const token = await signToken({ id: publicUser.id, role: publicUser.role }, secret);
    return json({ token, user: publicUser });
  }

  if (method === 'GET' && path === '/api/auth/me') {
    return json({ user });
  }

  // --- Events ---
  if (method === 'GET' && path === '/api/events') {
    const includeDrafts = url.searchParams.get('all') === '1' && ['admin', 'root'].includes(user?.role);
    const rows = includeDrafts
      ? await db.queryAll('SELECT * FROM events ORDER BY event_date ASC, id DESC')
      : await db.queryAll('SELECT * FROM events WHERE is_published = 1 ORDER BY event_date ASC, id DESC');
    const events = await Promise.all(rows.map((r) => hydrateEvent(db, r)));
    return json({ events });
  }

  const singleEventMatch = path.match(/^\/api\/events\/(\d+)$/);
  if (method === 'GET' && singleEventMatch) {
    const row = await db.queryOne('SELECT * FROM events WHERE id = ?', [Number(singleEventMatch[1])]);
    if (!row || (!row.is_published && !['admin', 'root'].includes(user?.role))) {
      return json({ error: 'Event not found.' }, 404);
    }
    return json({ event: await hydrateEvent(db, row) });
  }

  // --- UPI QR ---
  if (method === 'GET' && path === '/api/payments/upi-qr') {
    const authErr = requireAuth();
    if (authErr) return authErr;
    const amount = Number(url.searchParams.get('amount') || 0);
    const note = String(url.searchParams.get('note') || 'SOLDOUT.ERA').slice(0, 40);
    const settings = await getSettings(db);
    if (!settings.upi_id) return json({ error: 'Host UPI ID is not configured yet.' }, 404);
    if (!Number.isFinite(amount) || amount <= 0) return json({ error: 'Valid positive amount required.' }, 400);

    const upi_uri = buildUpiUri({
      upiId: settings.upi_id,
      upiName: settings.upi_name || 'SOLDOUT.ERA',
      amount,
      note
    });
    return json({
      upi_id: settings.upi_id,
      upi_name: settings.upi_name,
      upi_uri,
      qr_data_url: makeQrDataUrl(upi_uri)
    });
  }

  // --- Bookings (Authenticated) ---
  if (method === 'POST' && path === '/api/bookings') {
    const authErr = requireAuth();
    if (authErr) return authErr;
    const limited = checkRateLimit(request, 'book', 20, 15 * 60 * 1000);
    if (limited) return limited;

    const body = await readJsonBody(request);
    const { event_id, tier_id, primary_guest_name, guest_names, phone, promo_code, payment_method, utr_number } = body;

    const event = await db.queryOne('SELECT * FROM events WHERE id = ? AND is_published = 1', [Number(event_id)]);
    if (!event) return json({ error: 'Event not found or not open for booking.' }, 404);

    const tier = await db.queryOne('SELECT * FROM pass_tiers WHERE id = ? AND event_id = ?', [Number(tier_id), event.id]);
    if (!tier) return json({ error: 'Pass tier not found for this event.' }, 404);

    const cleanPhone = String(phone || user.phone || '').trim();
    if (cleanPhone.replace(/\D/g, '').length < 10) {
      return json({ error: 'Please enter a valid 10-digit WhatsApp/mobile number.' }, 400);
    }

    const cleanNames = Array.isArray(guest_names) ? guest_names.map((n) => String(n).trim()).filter(Boolean) : [];
    const primaryName = (primary_guest_name || cleanNames[0] || user.name || '').trim();
    if (!primaryName) return json({ error: 'Primary guest name is required.' }, 400);

    const partySize = Math.max(1, cleanNames.length || Number(body.party_size) || 1);
    if (partySize > tier.max_party_size) {
      return json({ error: `Max ${tier.max_party_size} guest(s) allowed for '${tier.name}'.` }, 400);
    }

    if (tier.category === 'guestlist') {
      const existingActive = await db.queryOne(
        `SELECT booking_code FROM bookings WHERE user_id = ? AND event_id = ? AND tier_id = ? AND status IN ('confirmed', 'pending', 'checked_in')`,
        [user.id, event.id, tier.id]
      );
      if (existingActive) {
        return json({ error: `You already hold pass ${existingActive.booking_code} for this guestlist. Check "My QR Passes".` }, 409);
      }
    }

    const used = await getTierUsage(db, tier.id, tier.category);
    const neededUnits = tier.category === 'table' ? 1 : partySize;
    if (used + neededUnits > tier.capacity) {
      return json({ error: `Not enough spots remaining in '${tier.name}'.` }, 409);
    }

    let finalPayMethod = 'free';
    let finalPayStatus = 'none';
    let cleanUtr = '';
    let status = tier.requires_approval ? 'pending' : 'confirmed';

    if (tier.price > 0) {
      if (payment_method === 'upi_utr') {
        cleanUtr = String(utr_number || '').trim().toUpperCase();
        if (!/^[A-Z0-9]{8,24}$/.test(cleanUtr)) {
          return json({ error: 'Enter a valid 12-digit UPI UTR / Transaction Reference ID.' }, 400);
        }
        finalPayMethod = 'upi_utr';
        finalPayStatus = 'utr_submitted';
        status = 'pending';
      } else {
        finalPayMethod = 'pay_at_gate';
        finalPayStatus = 'due_at_gate';
      }
    }

    const finalGuestNames = cleanNames.length ? cleanNames : [primaryName];
    const bookingCode = generateBookingCode(event.club_name);
    const cleanPromo = (promo_code || '').trim().toUpperCase();

    const result = await db.execute(
      `INSERT INTO bookings (booking_code, event_id, tier_id, user_id, primary_guest_name, guest_names_json, party_size, phone, promo_code, utr_number, payment_method, payment_status, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        bookingCode,
        event.id,
        tier.id,
        user.id,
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

    if (!user.phone) {
      await db.execute('UPDATE users SET phone = ? WHERE id = ?', [cleanPhone, user.id]);
    }
    await upsertBuyerCrm(db, {
      email: user.email,
      name: primaryName,
      phone: cleanPhone,
      eventLabel: `${event.club_name} · ${event.title}`,
      promoCode: cleanPromo,
      bookingsDelta: 1
    });

    const created = await db.queryOne(
      `SELECT b.*, e.club_name, e.title AS event_title, e.event_date, e.start_time, e.city, e.venue_address,
              t.name AS tier_name, t.category AS tier_category, t.price, t.cover_redeemable, t.cutoff_time
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       JOIN pass_tiers t ON t.id = b.tier_id
       WHERE b.id = ?`,
      [result.lastInsertRowid]
    );

    const hydrated = hydrateBooking(created);
    const settings = await getSettings(db);
    if (settings.host_whatsapp_phone && settings.callmebot_apikey) {
      const notifyPromise = notifyHostViaCallMeBot(settings, hydrated);
      if (ctx?.waitUntil) ctx.waitUntil(notifyPromise);
      else notifyPromise.catch(() => {});
    }

    return json({ booking: hydrated }, 201);
  }

  if (method === 'GET' && path === '/api/bookings/mine') {
    const authErr = requireAuth();
    if (authErr) return authErr;
    const rows = await db.queryAll(
      `SELECT b.*, e.club_name, e.title AS event_title, e.event_date, e.start_time, e.city, e.venue_address,
              t.name AS tier_name, t.category AS tier_category, t.price, t.cover_redeemable, t.cutoff_time
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       JOIN pass_tiers t ON t.id = b.tier_id
       WHERE b.user_id = ?
       ORDER BY b.created_at DESC, b.id DESC`,
      [user.id]
    );
    return json({ bookings: rows.map(hydrateBooking) });
  }

  const cancelMatch = path.match(/^\/api\/bookings\/(\d+)\/cancel$/);
  if (method === 'POST' && cancelMatch) {
    const authErr = requireAuth();
    if (authErr) return authErr;
    const booking = await db.queryOne('SELECT * FROM bookings WHERE id = ?', [Number(cancelMatch[1])]);
    if (!booking) return json({ error: 'Booking not found.' }, 404);
    if (booking.user_id !== user.id && !['admin', 'root'].includes(user.role)) {
      return json({ error: 'You can only cancel your own booking.' }, 403);
    }
    if (booking.status === 'checked_in') {
      return json({ error: 'Cannot cancel a pass that is already checked in.' }, 400);
    }
    await db.execute(`UPDATE bookings SET status = 'cancelled' WHERE id = ?`, [booking.id]);
    return json({ ok: true });
  }

  // --- Admin / Root Routes ---
  if (path.startsWith('/api/admin/')) {
    const roleErr = requireRole('admin', 'root');
    if (roleErr) return roleErr;

    if (method === 'POST' && path === '/api/admin/events') {
      const body = await readJsonBody(request);
      const { club_name, title, city, venue_address, event_date, start_time, genre, dress_code, age_limit, description, cover_gradient, flyer_image, tiers } = body;
      if (!club_name?.trim() || !title?.trim() || !city?.trim() || !event_date?.trim()) {
        return json({ error: 'Club name, event title, city, and date are required.' }, 400);
      }
      if (!Array.isArray(tiers) || tiers.length === 0) {
        return json({ error: 'Add at least one guestlist, pass, or table tier.' }, 400);
      }
      let cleanFlyer = '';
      try {
        cleanFlyer = sanitizeFlyerImage(flyer_image) || '';
      } catch (err) {
        return json({ error: err.message }, 400);
      }

      const evRes = await db.execute(
        `INSERT INTO events (admin_id, club_name, title, city, venue_address, event_date, start_time, genre, dress_code, age_limit, description, cover_gradient, flyer_image, is_published)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
          user.id,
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
          cover_gradient || 'linear-gradient(145deg, #991b1b 0%, #3b0712 52%, #070709 100%)',
          cleanFlyer
        ]
      );
      const eventId = evRes.lastInsertRowid;

      for (const t of tiers) {
        const cat = ['guestlist', 'pass', 'table'].includes(t.category) ? t.category : 'guestlist';
        await db.execute(
          `INSERT INTO pass_tiers (event_id, name, category, price, cover_redeemable, cutoff_time, capacity, max_party_size, requires_approval, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            eventId,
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

      const created = await db.queryOne('SELECT * FROM events WHERE id = ?', [eventId]);
      return json({ event: await hydrateEvent(db, created) }, 201);
    }

    const admEvMatch = path.match(/^\/api\/admin\/events\/(\d+)$/);
    if (admEvMatch && method === 'PATCH') {
      const eventId = Number(admEvMatch[1]);
      const existing = await db.queryOne('SELECT * FROM events WHERE id = ?', [eventId]);
      if (!existing) return json({ error: 'Event not found.' }, 404);
      const body = await readJsonBody(request);
      const isPublished = body?.is_published !== undefined ? (body.is_published ? 1 : 0) : existing.is_published;
      let nextFlyer = existing.flyer_image || '';
      if (body?.flyer_image !== undefined) {
        try {
          nextFlyer = sanitizeFlyerImage(body.flyer_image);
        } catch (err) {
          return json({ error: err.message }, 400);
        }
      }
      await db.execute('UPDATE events SET is_published = ?, flyer_image = ? WHERE id = ?', [isPublished, nextFlyer, eventId]);
      const updated = await db.queryOne('SELECT * FROM events WHERE id = ?', [eventId]);
      return json({ event: await hydrateEvent(db, updated) });
    }

    if (admEvMatch && method === 'DELETE') {
      const info = await db.execute('DELETE FROM events WHERE id = ?', [Number(admEvMatch[1])]);
      if (info.changes === 0) return json({ error: 'Event not found.' }, 404);
      return json({ ok: true });
    }

    if (method === 'GET' && path === '/api/admin/bookings') {
      const event_id = url.searchParams.get('event_id');
      const status = url.searchParams.get('status');
      const q = url.searchParams.get('q');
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

      const rows = (await db.queryAll(sql, params)).map((r) => {
        let guest_names = [];
        try { guest_names = JSON.parse(r.guest_names_json || '[]'); } catch {}
        return { ...r, guest_names };
      });

      const stats = await db.queryOne(`
        SELECT
          COUNT(*) AS total_bookings,
          COALESCE(SUM(CASE WHEN status != 'cancelled' THEN party_size ELSE 0 END), 0) AS total_guests,
          COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_approvals,
          COALESCE(SUM(CASE WHEN status = 'checked_in' THEN party_size ELSE 0 END), 0) AS checked_in_guests
        FROM bookings
      `);
      return json({ bookings: rows, stats });
    }

    const admBookMatch = path.match(/^\/api\/admin\/bookings\/(\d+)\/status$/);
    if (method === 'PATCH' && admBookMatch) {
      const bookingId = Number(admBookMatch[1]);
      const { status } = await readJsonBody(request);
      if (!['confirmed', 'pending', 'checked_in', 'cancelled'].includes(status)) {
        return json({ error: 'Invalid status.' }, 400);
      }
      const existing = await db.queryOne(
        `SELECT b.*, u.email AS user_email FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.id = ?`,
        [bookingId]
      );
      if (!existing) return json({ error: 'Booking not found.' }, 404);
      if (existing.status === 'checked_in' && status !== 'checked_in') {
        return json({ error: 'Checked-in passes cannot be reverted or reused.' }, 400);
      }

      if (status === 'checked_in') {
        const upd = await db.execute(
          `UPDATE bookings SET status = 'checked_in', checked_in_at = datetime('now'), checked_in_by = ? WHERE id = ? AND status = 'confirmed'`,
          [user.id, bookingId]
        );
        if (upd.changes === 0) {
          return json({ error: 'Only confirmed passes can be checked in (or pass was already used).' }, 409);
        }
        await upsertBuyerCrm(db, { email: existing.user_email, checkedInDelta: 1 });
      } else if (status === 'confirmed') {
        const nextPayStatus = existing.payment_method === 'upi_utr' ? 'verified' : existing.payment_status;
        await db.execute('UPDATE bookings SET status = ?, payment_status = ? WHERE id = ?', [status, nextPayStatus, bookingId]);
      } else {
        await db.execute('UPDATE bookings SET status = ? WHERE id = ?', [status, bookingId]);
      }
      const updated = await db.queryOne('SELECT * FROM bookings WHERE id = ?', [bookingId]);
      return json({ booking: updated });
    }

    if (method === 'GET' && path === '/api/admin/users') {
      const users = await db.queryAll(
        'SELECT id, name, email, phone, role, auth_provider, created_at FROM users ORDER BY id ASC'
      );
      return json({ users });
    }

    const admUserRoleMatch = path.match(/^\/api\/admin\/users\/(\d+)\/role$/);
    if (method === 'PATCH' && admUserRoleMatch) {
      const targetId = Number(admUserRoleMatch[1]);
      const { role } = await readJsonBody(request);
      if (!['root', 'admin', 'guest', 'door'].includes(role)) {
        return json({ error: 'Role must be root, admin, door, or guest.' }, 400);
      }
      const targetUser = await db.queryOne('SELECT id, role FROM users WHERE id = ?', [targetId]);
      if (!targetUser) return json({ error: 'User not found.' }, 404);

      if (targetUser.role === 'root' && user.role !== 'root') {
        return json({ error: 'Only a Root user can modify a Root account.' }, 403);
      }
      if ((role === 'root' || role === 'admin') && user.role !== 'root') {
        return json({ error: 'Only Root can promote users to admin or root.' }, 403);
      }
      if (targetId === user.id && !['admin', 'root'].includes(role)) {
        return json({ error: 'You cannot remove your own elevated role while logged in.' }, 400);
      }
      await db.execute('UPDATE users SET role = ? WHERE id = ?', [role, targetId]);
      const updated = await db.queryOne(
        'SELECT id, name, email, phone, role, auth_provider, created_at FROM users WHERE id = ?',
        [targetId]
      );
      return json({ user: updated });
    }

    if (method === 'GET' && path === '/api/admin/buyers') {
      const buyers = await db.queryAll('SELECT * FROM buyers_crm ORDER BY updated_at DESC, id DESC');
      return json({ buyers });
    }

    if (method === 'POST' && path === '/api/admin/archive-past') {
      const today = new Date().toISOString().slice(0, 10);
      const pastEvents = await db.queryAll('SELECT id, club_name, title FROM events WHERE event_date < ?', [today]);
      if (!pastEvents.length) return json({ archived_events: 0, purged_bookings: 0 });

      let purgedBookings = 0;
      for (const ev of pastEvents) {
        const evBookings = await db.queryAll(
          `SELECT b.*, u.email AS user_email FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.event_id = ?`,
          [ev.id]
        );
        for (const b of evBookings) {
          await upsertBuyerCrm(db, {
            email: b.user_email,
            name: b.primary_guest_name,
            phone: b.phone,
            eventLabel: `${ev.club_name} · ${ev.title}`,
            promoCode: b.promo_code
          });
          purgedBookings += 1;
        }
        await db.execute('DELETE FROM events WHERE id = ?', [ev.id]);
      }
      return json({ archived_events: pastEvents.length, purged_bookings: purgedBookings });
    }

    if (method === 'GET' && path === '/api/admin/settings') {
      return json({ settings: await getSettings(db) });
    }

    if (method === 'PUT' && path === '/api/admin/settings') {
      const body = await readJsonBody(request);
      for (const key of ['upi_id', 'upi_name', 'whatsapp_url', 'host_whatsapp_phone', 'callmebot_apikey', 'brand_city']) {
        if (body?.[key] !== undefined) {
          const val = key === 'host_whatsapp_phone' ? normalizeWaDigits(body[key]) : String(body[key]).trim();
          await db.execute(
            'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
            [key, val]
          );
        }
      }
      return json({ settings: await getSettings(db) });
    }
  }

  // --- Door Routes ---
  if (path.startsWith('/api/door/')) {
    const roleErr = requireRole('root', 'admin', 'door');
    if (roleErr) return roleErr;

    if (method === 'GET' && path === '/api/door/lookup') {
      const q = String(url.searchParams.get('q') || '').trim();
      if (!q) return json({ error: 'Enter a booking code or guest name.' }, 400);

      let searchTerm = q;
      if (q.startsWith('{')) {
        try {
          const parsed = JSON.parse(q);
          if (parsed.code) searchTerm = String(parsed.code);
        } catch {}
      }

      const rows = (
        await db.queryAll(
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
      return json({ results: rows });
    }

    if (method === 'POST' && path === '/api/door/checkin') {
      const { booking_code } = await readJsonBody(request);
      if (!booking_code?.trim()) return json({ error: 'Booking code is required.' }, 400);

      const booking = await db.queryOne(
        `SELECT b.*, e.club_name, e.title AS event_title, t.name AS tier_name, t.cutoff_time, u.email AS user_email
         FROM bookings b
         JOIN events e ON e.id = b.event_id
         JOIN pass_tiers t ON t.id = b.tier_id
         JOIN users u ON u.id = b.user_id
         WHERE UPPER(b.booking_code) = UPPER(?)`,
        [booking_code.trim()]
      );

      if (!booking) return json({ error: `No pass found for code '${booking_code.trim()}'.` }, 404);
      if (booking.status === 'cancelled') return json({ error: 'This pass was cancelled and is NOT valid for entry.' }, 400);
      if (booking.status === 'pending') return json({ error: 'This pass is still pending Host/Admin approval.' }, 400);
      if (booking.status === 'checked_in') {
        return json({ error: `Already checked in at ${booking.checked_in_at}.`, booking }, 409);
      }

      const upd = await db.execute(
        `UPDATE bookings SET status = 'checked_in', checked_in_at = datetime('now'), checked_in_by = ? WHERE id = ? AND status = 'confirmed'`,
        [user.id, booking.id]
      );
      if (upd.changes === 0) {
        const latest = await db.queryOne('SELECT * FROM bookings WHERE id = ?', [booking.id]);
        return json(
          { error: `Pass already used / checked in${latest?.checked_in_at ? ` at ${latest.checked_in_at}` : ''}.`, booking: latest },
          409
        );
      }
      await upsertBuyerCrm(db, { email: booking.user_email, checkedInDelta: 1 });

      const updated = await db.queryOne(
        `SELECT b.*, e.club_name, e.title AS event_title, t.name AS tier_name, t.cutoff_time
         FROM bookings b
         JOIN events e ON e.id = b.event_id
         JOIN pass_tiers t ON t.id = b.tier_id
         WHERE b.id = ?`,
        [booking.id]
      );
      return json({ ok: true, booking: updated });
    }

    if (method === 'GET' && path === '/api/door/recent') {
      const club = String(url.searchParams.get('club') || '').trim();
      const eventId = url.searchParams.get('event_id');
      let sql = `
        SELECT b.*, e.club_name, e.title AS event_title, e.event_date, t.name AS tier_name, t.cutoff_time
        FROM bookings b
        JOIN events e ON e.id = b.event_id
        JOIN pass_tiers t ON t.id = b.tier_id
        WHERE b.status IN ('confirmed', 'checked_in')
      `;
      const params = [];
      if (club) {
        sql += ' AND UPPER(e.club_name) = UPPER(?)';
        params.push(club);
      }
      if (eventId) {
        sql += ' AND b.event_id = ?';
        params.push(Number(eventId));
      }
      sql += ` ORDER BY CASE WHEN b.status = 'checked_in' THEN 0 ELSE 1 END, b.checked_in_at DESC, b.id DESC LIMIT 40`;
      const rows = await db.queryAll(sql, params);
      return json({ bookings: rows });
    }
  }

  return json({ error: 'API route not found.' }, 404);
}
