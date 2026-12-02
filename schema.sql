CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT DEFAULT '',
  password_hash TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK(role IN ('root', 'admin', 'guest', 'door')),
  google_sub TEXT DEFAULT '',
  avatar_url TEXT DEFAULT '',
  auth_provider TEXT NOT NULL DEFAULT 'local',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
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
  flyer_image TEXT DEFAULT '',
  is_published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pass_tiers (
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
);

CREATE TABLE IF NOT EXISTS bookings (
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
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS buyers_crm (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  total_bookings INTEGER NOT NULL DEFAULT 0,
  total_checked_in INTEGER NOT NULL DEFAULT 0,
  last_event TEXT DEFAULT '',
  last_promo_code TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_events_pub_date ON events(is_published, event_date);
CREATE INDEX IF NOT EXISTS idx_tiers_event ON pass_tiers(event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_event ON bookings(event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_tier_status ON bookings(tier_id, status);
CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_code ON bookings(booking_code);
