import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const USE_TURSO = Boolean(process.env.TURSO_DATABASE_URL);

let localDb = null;
let tursoClient = null;
let initPromise = null;

function getClient() {
  if (USE_TURSO) {
    if (!tursoClient) {
      tursoClient = createClient({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN || undefined
      });
    }
    return { mode: 'turso', client: tursoClient };
  }
  if (!localDb) {
    const dbPath = process.env.CLUBPASS_DB || path.join(__dirname, 'clubpass.db');
    localDb = new DatabaseSync(dbPath);
    localDb.exec('PRAGMA foreign_keys = ON;');
  }
  return { mode: 'local', client: localDb };
}

function normalizeRow(row) {
  if (!row) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'bigint' ? Number(v) : v;
  }
  return out;
}

export async function queryAll(sql, params = []) {
  const { mode, client } = getClient();
  if (mode === 'turso') {
    const res = await client.execute({ sql, args: params });
    return res.rows.map(normalizeRow);
  }
  return client.prepare(sql).all(...params).map(normalizeRow);
}

export async function queryOne(sql, params = []) {
  const rows = await queryAll(sql, params);
  return rows[0] || null;
}

export async function execute(sql, params = []) {
  const { mode, client } = getClient();
  if (mode === 'turso') {
    const res = await client.execute({ sql, args: params });
    return {
      changes: Number(res.rowsAffected || 0),
      lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : null
    };
  }
  const info = client.prepare(sql).run(...params);
  return {
    changes: Number(info.changes || 0),
    lastInsertRowid: info.lastInsertRowid != null ? Number(info.lastInsertRowid) : null
  };
}

export async function runInTransaction(fn) {
  const { mode, client } = getClient();
  if (mode === 'turso') {
    const tx = await client.transaction('write');
    try {
      const txApi = {
        queryAll: async (sql, params = []) => (await tx.execute({ sql, args: params })).rows.map(normalizeRow),
        queryOne: async (sql, params = []) => (await tx.execute({ sql, args: params })).rows.map(normalizeRow)[0] || null,
        execute: async (sql, params = []) => {
          const r = await tx.execute({ sql, args: params });
          return {
            changes: Number(r.rowsAffected || 0),
            lastInsertRowid: r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null
          };
        }
      };
      const result = await fn(txApi);
      await tx.commit();
      return result;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  }

  client.exec('BEGIN');
  try {
    const txApi = { queryAll, queryOne, execute };
    const result = await fn(txApi);
    client.exec('COMMIT');
    return result;
  } catch (err) {
    client.exec('ROLLBACK');
    throw err;
  }
}

async function addColumnIfMissing(table, colDef) {
  try {
    await execute(`ALTER TABLE ${table} ADD COLUMN ${colDef}`);
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (!msg.includes('duplicate column')) throw err;
  }
}

export async function initDb() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const statements = [
      `CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        phone TEXT DEFAULT '',
        password_hash TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL CHECK(role IN ('admin', 'guest', 'door')),
        google_sub TEXT DEFAULT '',
        avatar_url TEXT DEFAULT '',
        auth_provider TEXT NOT NULL DEFAULT 'local',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        admin_id INTEGER NOT NULL REFERENCES users(id),
        club_name TEXT NOT NULL,
        title TEXT NOT NULL,
        city TEXT NOT NULL,
        venue_address TEXT NOT NULL,
        event_date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        genre TEXT NOT NULL,
        dress_code TEXT NOT NULL DEFAULT 'Smart Clubwear / All Black',
        age_limit TEXT NOT NULL DEFAULT '21+',
        description TEXT DEFAULT '',
        cover_gradient TEXT NOT NULL DEFAULT 'linear-gradient(145deg, #991b1b 0%, #3b0712 52%, #070709 100%)',
        is_published INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS pass_tiers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        category TEXT NOT NULL CHECK(category IN ('guestlist', 'pass', 'table')),
        price INTEGER NOT NULL DEFAULT 0,
        cover_redeemable INTEGER NOT NULL DEFAULT 0,
        cutoff_time TEXT DEFAULT '',
        capacity INTEGER NOT NULL DEFAULT 50,
        max_party_size INTEGER NOT NULL DEFAULT 2,
        requires_approval INTEGER NOT NULL DEFAULT 0,
        description TEXT DEFAULT ''
      )`,
      `CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        booking_code TEXT NOT NULL UNIQUE,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        tier_id INTEGER NOT NULL REFERENCES pass_tiers(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id),
        primary_guest_name TEXT NOT NULL,
        guest_names_json TEXT NOT NULL DEFAULT '[]',
        party_size INTEGER NOT NULL DEFAULT 1,
        phone TEXT NOT NULL DEFAULT '',
        promo_code TEXT DEFAULT '',
        utr_number TEXT DEFAULT '',
        payment_method TEXT NOT NULL DEFAULT 'free',
        payment_status TEXT NOT NULL DEFAULT 'none',
        status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed', 'pending', 'checked_in', 'cancelled')),
        checked_in_at TEXT DEFAULT NULL,
        checked_in_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS buyers_crm (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        total_bookings INTEGER NOT NULL DEFAULT 0,
        total_checked_in INTEGER NOT NULL DEFAULT 0,
        last_event TEXT DEFAULT '',
        last_promo_code TEXT DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ];

    for (const stmt of statements) {
      await execute(stmt);
    }

    // Safe upgrades if upgrading an existing local DB
    await addColumnIfMissing('users', "google_sub TEXT DEFAULT ''");
    await addColumnIfMissing('users', "avatar_url TEXT DEFAULT ''");
    await addColumnIfMissing('users', "auth_provider TEXT NOT NULL DEFAULT 'local'");
    await addColumnIfMissing('bookings', "utr_number TEXT DEFAULT ''");
    await addColumnIfMissing('bookings', "payment_method TEXT NOT NULL DEFAULT 'free'");
    await addColumnIfMissing('bookings', "payment_status TEXT NOT NULL DEFAULT 'none'");

    await seedSettingsDefaults();
    await seedIfEmpty();
  })();
  return initPromise;
}

async function seedSettingsDefaults() {
  const defaults = {
    upi_id: process.env.DEFAULT_UPI_ID || '',
    upi_name: 'SOLDOUT.ERA',
    whatsapp_url: 'https://chat.whatsapp.com/J6eEX65ZulnGVgOgJtkHe6',
    brand_city: 'Indore'
  };
  for (const [k, v] of Object.entries(defaults)) {
    await execute('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', [k, v]);
  }
}

export async function getSettings() {
  const rows = await queryAll('SELECT key, value FROM settings');
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function upsertBuyerCrm({ email, name, phone, eventLabel, promoCode, bookingsDelta = 0, checkedInDelta = 0 }) {
  if (!email) return;
  const cleanEmail = email.trim().toLowerCase();
  const existing = await queryOne('SELECT * FROM buyers_crm WHERE email = ?', [cleanEmail]);
  if (!existing) {
    await execute(
      `INSERT INTO buyers_crm (email, name, phone, total_bookings, total_checked_in, last_event, last_promo_code, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      [
        cleanEmail,
        name || cleanEmail,
        phone || '',
        Math.max(0, bookingsDelta),
        Math.max(0, checkedInDelta),
        eventLabel || '',
        promoCode || ''
      ]
    );
  } else {
    await execute(
      `UPDATE buyers_crm
       SET name = COALESCE(NULLIF(?, ''), name),
           phone = COALESCE(NULLIF(?, ''), phone),
           total_bookings = MAX(0, total_bookings + ?),
           total_checked_in = MAX(0, total_checked_in + ?),
           last_event = COALESCE(NULLIF(?, ''), last_event),
           last_promo_code = COALESCE(NULLIF(?, ''), last_promo_code),
           updated_at = datetime('now')
       WHERE email = ?`,
      [name || '', phone || '', bookingsDelta, checkedInDelta, eventLabel || '', promoCode || '', cleanEmail]
    );
  }
}

async function seedIfEmpty() {
  const row = await queryOne('SELECT COUNT(*) AS c FROM users');
  if ((row?.c || 0) > 0) return;

  const adminPass = process.env.ADMIN_PASSWORD || 'admin123';
  const adminRes = await execute(
    'INSERT INTO users (name, email, phone, password_hash, role, auth_provider) VALUES (?, ?, ?, ?, ?, ?)',
    ['SoldOut Host (Admin)', 'admin@soldout.era', '+91 98765 43210', hashPassword(adminPass), 'admin', 'local']
  );
  const guestRes = await execute(
    'INSERT INTO users (name, email, phone, password_hash, role, auth_provider) VALUES (?, ?, ?, ?, ?, ?)',
    ['Aarav Sharma', 'guest@soldout.era', '+91 98111 22334', hashPassword('guest123'), 'guest', 'local']
  );
  await execute(
    'INSERT INTO users (name, email, phone, password_hash, role, auth_provider) VALUES (?, ?, ?, ?, ?, ?)',
    ['Gate Security', 'door@soldout.era', '+91 99000 11223', hashPassword('door123'), 'door', 'local']
  );

  const adminId = adminRes.lastInsertRowid;
  const guestId = guestRes.lastInsertRowid;

  const today = new Date();
  const fmt = (offsetDays) => new Date(today.getTime() + offsetDays * 86400000).toISOString().slice(0, 10);

  const insertEventSql = `
    INSERT INTO events (admin_id, club_name, title, city, venue_address, event_date, start_time, genre, dress_code, age_limit, description, cover_gradient)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const insertTierSql = `
    INSERT INTO pass_tiers (event_id, name, category, price, cover_redeemable, cutoff_time, capacity, max_party_size, requires_approval, description)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const ev1 = await execute(insertEventSql, [
    adminId, 'ATHOS', 'SoldOut Saturday · Midnight Edition', 'Indore',
    'Vijay Nagar, Scheme No. 54, Indore', fmt(0), '21:30',
    'Bollywood · Commercial · Tech House', 'Smart Clubwear (No open footwear)', '21+',
    'Where Indore knows to look. Priority guestlist before cutoff & VIP bottle tables.',
    'linear-gradient(145deg, #991b1b 0%, #3b0712 52%, #070709 100%)'
  ]);
  await execute(insertTierSql, [ev1.lastInsertRowid, 'Ladies Guestlist', 'guestlist', 0, 0, '22:45', 80, 2, 0, 'Complimentary entry for ladies before 10:45 PM.']);
  await execute(insertTierSql, [ev1.lastInsertRowid, 'Couple Guestlist', 'guestlist', 0, 0, '22:30', 60, 2, 0, 'Free couple entry before 10:30 PM. Cover applies post-cutoff.']);
  await execute(insertTierSql, [ev1.lastInsertRowid, 'Stag Full Cover Pass', 'pass', 2000, 1500, '00:30', 40, 1, 0, 'Guaranteed entry all night. ₹1,500 redeemable on F&B.']);
  await execute(insertTierSql, [ev1.lastInsertRowid, 'VIP Table (Up to 6 Guests)', 'table', 15000, 15000, '23:59', 6, 6, 1, 'Reserved VIP booth with bottle service minimum spend. Host approval.']);

  const ev2 = await execute(insertEventSql, [
    adminId, 'XIREX', 'Tej Music Live · Afterhours Session', 'Indore',
    'AB Road, Near C21 Mall, Indore', fmt(1), '21:30',
    'Techno · Afro · House', 'All Black / Street Luxe', '21+',
    'Immersive sound & laser production at XIREX. Limited early-bird guestlist spots open.',
    'linear-gradient(145deg, #be123c 0%, #27090f 55%, #070709 100%)'
  ]);
  await execute(insertTierSql, [ev2.lastInsertRowid, 'Early Bird Couple Guestlist', 'guestlist', 0, 0, '22:15', 50, 2, 0, 'Limited complimentary couple guestlist before 10:15 PM.']);
  await execute(insertTierSql, [ev2.lastInsertRowid, 'Couple Cover Pass', 'pass', 1500, 1000, '00:30', 70, 2, 0, 'Anytime couple entry with ₹1,000 redeemable bar voucher.']);
  await execute(insertTierSql, [ev2.lastInsertRowid, 'Console VIP Table (Up to 8)', 'table', 22000, 22000, '23:30', 4, 8, 1, 'Front-row DJ console table with dedicated host service.']);

  const ev3 = await execute(insertEventSql, [
    adminId, 'STUDIO XO', 'Abhay B2B Echon · Feat. V Trix', 'Indore',
    '3rd Floor, High Street Apollo, Indore', fmt(2), '21:00',
    'Underground · Tech · Bass', 'Dark Casual / Clubwear', '21+',
    'SoldOut Era x Campus United presents an extended B2B showcase at Studio XO.',
    'linear-gradient(145deg, #7f1d1d 0%, #18181b 55%, #070709 100%)'
  ]);
  await execute(insertTierSql, [ev3.lastInsertRowid, 'Campus United Guestlist', 'guestlist', 0, 0, '22:30', 90, 2, 0, 'Complimentary guestlist before 10:30 PM with valid pass.']);
  await execute(insertTierSql, [ev3.lastInsertRowid, 'General Entry + Cover', 'pass', 1000, 700, '01:00', 100, 2, 0, 'Anytime entry pass with ₹700 F&B cover.']);
  await execute(insertTierSql, [ev3.lastInsertRowid, 'Lounge Table (Up to 5)', 'table', 12000, 12000, '23:30', 5, 5, 1, 'High-street lounge table with full redeemable spend.']);

  const ev4 = await execute(insertEventSql, [
    adminId, 'ONEPLUSONE', 'DJ Daisy · Freshers 2K26 Mixer', 'Indore',
    'Scheme 78, Vijay Nagar, Indore', fmt(3), '20:30',
    'Commercial · Hip-Hop · Punjabi', 'Smart Casual', '18+',
    'Curated student & young-crowd mixer night featuring DJ Daisy on decks.',
    'linear-gradient(145deg, #9f1239 0%, #1f0a10 55%, #070709 100%)'
  ]);
  await execute(insertTierSql, [ev4.lastInsertRowid, 'Student Guestlist', 'guestlist', 0, 0, '22:00', 100, 2, 0, 'Free entry before 10:00 PM.']);
  await execute(insertTierSql, [ev4.lastInsertRowid, 'All-Night Entry Pass', 'pass', 800, 500, '00:00', 120, 4, 0, 'Priority all-night entry with ₹500 redeemable.']);

  const firstTier = await queryOne('SELECT id FROM pass_tiers WHERE event_id = ? AND name = ?', [ev1.lastInsertRowid, 'Couple Guestlist']);
  const secondTier = await queryOne('SELECT id FROM pass_tiers WHERE event_id = ? AND name = ?', [ev2.lastInsertRowid, 'Early Bird Couple Guestlist']);
  const tableTier = await queryOne('SELECT id FROM pass_tiers WHERE event_id = ? AND category = ?', [ev1.lastInsertRowid, 'table']);

  await execute(
    `INSERT INTO bookings (booking_code, event_id, tier_id, user_id, primary_guest_name, guest_names_json, party_size, phone, promo_code, payment_method, payment_status, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['ATH-9042A', ev1.lastInsertRowid, firstTier.id, guestId, 'Aarav Sharma', JSON.stringify(['Aarav Sharma', 'Riya Patel']), 2, '+91 98111 22334', 'SOLDOUT', 'free', 'none', 'confirmed']
  );
  await execute(
    `INSERT INTO bookings (booking_code, event_id, tier_id, user_id, primary_guest_name, guest_names_json, party_size, phone, promo_code, payment_method, payment_status, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['XIR-5518B', ev2.lastInsertRowid, secondTier.id, guestId, 'Aarav Sharma', JSON.stringify(['Aarav Sharma', 'Riya Patel']), 2, '+91 98111 22334', '', 'free', 'none', 'confirmed']
  );
  await execute(
    `INSERT INTO bookings (booking_code, event_id, tier_id, user_id, primary_guest_name, guest_names_json, party_size, phone, promo_code, payment_method, payment_status, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['ATH-7721C', ev1.lastInsertRowid, tableTier.id, guestId, 'Kabir Malhotra', JSON.stringify(['Kabir Malhotra', 'Dev', 'Zoya', 'Meera']), 4, '+91 98222 44556', 'VIPERA', 'pay_at_gate', 'pending', 'pending']
  );

  await upsertBuyerCrm({
    email: 'guest@soldout.era',
    name: 'Aarav Sharma',
    phone: '+91 98111 22334',
    eventLabel: 'ATHOS · SoldOut Saturday',
    promoCode: 'SOLDOUT',
    bookingsDelta: 2
  });
}
