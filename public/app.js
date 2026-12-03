const state = {
  token: localStorage.getItem('soldout_token') || '',
  user: null,
  config: {
    googleEnabled: false,
    upiEnabled: false,
    upiId: '',
    upiName: 'SOLDOUT.ERA',
    whatsappUrl: 'https://chat.whatsapp.com/J6eEX65ZuInGVgOgJtkHe6'
  },
  events: [],
  adminBookings: null,
  adminBuyers: [],
  selectedVenue: 'All',
  searchQuery: '',
  currentView: 'events',
  pendingBookEventId: null,
  camStream: null,
  camRaf: null
};

const BANNER_THEMES = [
  { name: 'Blood Crimson', gradient: 'linear-gradient(145deg, #991b1b 0%, #3b0712 52%, #070709 100%)' },
  { name: 'Scarlet Smoke', gradient: 'linear-gradient(145deg, #be123c 0%, #27090f 55%, #070709 100%)' },
  { name: 'Obsidian Ember', gradient: 'linear-gradient(145deg, #7f1d1d 0%, #18181b 55%, #070709 100%)' },
  { name: 'Rose Noir', gradient: 'linear-gradient(145deg, #9f1239 0%, #1f0a10 55%, #070709 100%)' }
];

// --- Utilities ---
function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function initials(name) {
  return (
    String(name || 'G')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || 'G'
  );
}

function formatINR(amount) {
  if (!amount || Number(amount) === 0) return 'FREE';
  return `₹${Number(amount).toLocaleString('en-IN')}`;
}

function buildHostWhatsAppUrl(b) {
  const hostPhone = String(state.config.hostWhatsappPhone || '').replace(/\D/g, '');
  if (!hostPhone) return '';
  const statusLine =
    b.status === 'pending'
      ? 'My booking request has been submitted for approval:'
      : 'My booking is confirmed!';
  const lines = [
    `Hey SOLDOUT.ERA! ${statusLine}`,
    `Pass Code: ${b.booking_code}`,
    `Venue: ${b.club_name} — ${b.event_title}`,
    `Date: ${formatDatePretty(b.event_date)} · ${formatTime12h(b.start_time)}`,
    `Tier: ${b.tier_name} (${b.party_size} guest/s)`,
    `Guests: ${(b.guest_names || [b.primary_guest_name]).join(', ')}`,
    b.utr_number ? `UPI UTR: ${b.utr_number}` : null
  ].filter(Boolean);
  return `https://wa.me/${hostPhone}?text=${encodeURIComponent(lines.join('\n'))}`;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function ordinalSuffix(day) {
  if (day >= 11 && day <= 13) return 'th';
  const mod = day % 10;
  if (mod === 1) return 'st';
  if (mod === 2) return 'nd';
  if (mod === 3) return 'rd';
  return 'th';
}

function formatDatePretty(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(isoDate || '');
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const monthName = MONTHS[monthIdx] || m[2];
  const nowYear = new Date().getFullYear();
  return year === nowYear
    ? `${day}${ordinalSuffix(day)} ${monthName}`
    : `${day}${ordinalSuffix(day)} ${monthName} ${year}`;
}

function formatTime12h(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return String(hhmm || '');
  let h = Number(m[1]);
  const min = m[2];
  const period = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${min} ${period}`;
}

function formatDateTimeUtc(sqliteUtc) {
  if (!sqliteUtc) return '';
  const iso = String(sqliteUtc).includes('T') ? String(sqliteUtc) : `${String(sqliteUtc).replace(' ', 'T')}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(sqliteUtc);
  const day = d.getDate();
  const monthName = MONTHS[d.getMonth()];
  let h = d.getHours();
  const min = String(d.getMinutes()).padStart(2, '0');
  const period = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${day}${ordinalSuffix(day)} ${monthName}, ${h}:${min} ${period}`;
}

function getIstWallParts(ms = Date.now()) {
  const ist = new Date(ms + 5.5 * 3600 * 1000);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
    hours: ist.getUTCHours(),
    minutes: ist.getUTCMinutes()
  };
}

function istDateTimeToMs(dateStr, hhmm, addDays = 0) {
  const dm = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!dm || !tm) return null;
  const utcBase = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]) + addDays, Number(tm[1]), Number(tm[2]), 0);
  return utcBase - 5.5 * 3600 * 1000;
}

function getCutoffInfo(eventDate, startTime, cutoffTime) {
  if (!eventDate || !cutoffTime) return null;
  const startH = Number(String(startTime || '21:00').split(':')[0]);
  const cutH = Number(String(cutoffTime).split(':')[0]);
  const nextMorning = startH >= 17 && cutH < 12 ? 1 : 0;

  const cutoffMs = istDateTimeToMs(eventDate, cutoffTime, nextMorning);
  const startMs = istDateTimeToMs(eventDate, startTime || '21:00', 0);
  if (!cutoffMs) return null;

  const now = Date.now();
  const diffMs = cutoffMs - now;
  if (diffMs <= 0) {
    return { state: 'passed', label: 'CUTOFF PASSED', cls: 'cutoff-passed' };
  }
  const minsLeft = Math.ceil(diffMs / 60000);
  if (minsLeft <= 180) {
    const h = Math.floor(minsLeft / 60);
    const m = minsLeft % 60;
    return { state: 'soon', label: `CLOSES IN ${h ? `${h}h ` : ''}${m}m`, cls: 'cutoff-soon' };
  }
  if (startMs && now >= startMs && now < cutoffMs) {
    return { state: 'live', label: 'DOORS OPEN', cls: 'cutoff-live' };
  }
  return null;
}

function updateIstClocks() {
  const p = getIstWallParts();
  const h12 = p.hours % 12 || 12;
  const min = String(p.minutes).padStart(2, '0');
  const ampm = p.hours >= 12 ? 'PM' : 'AM';
  const label = `IST · ${h12}:${min} ${ampm}`;
  const el1 = document.getElementById('ist-clock-pill');
  const el2 = document.getElementById('door-ist-clock');
  if (el1) el1.textContent = label;
  if (el2) el2.textContent = label;
}

function getBannerAttrs(ev, baseClass) {
  if (ev.flyer_image) {
    return {
      cls: `${baseClass} has-flyer`,
      style: `background-image: url('${esc(ev.flyer_image)}'); background-color: #070709;`
    };
  }
  return {
    cls: baseClass,
    style: `background: ${esc(ev.cover_gradient)}`
  };
}

async function compressFlyerImage(file) {
  if (!file) throw new Error('No image selected.');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Invalid image file.'));
    image.src = dataUrl;
  });

  const maxSide = 960;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxSide || h > maxSide) {
    const scale = maxSide / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);

  let out = canvas.toDataURL('image/webp', 0.8);
  if (!out.startsWith('data:image/webp')) {
    out = canvas.toDataURL('image/jpeg', 0.82);
  }
  if (out.length > 380000) {
    out = canvas.toDataURL('image/jpeg', 0.65);
  }
  if (out.length > 440000) {
    throw new Error('Image is still too large after compression. Try a smaller image.');
  }
  return out;
}

function showToast(message, type = 'success') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast ${type}`;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 4200);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// --- Runtime Config & OAuth Hash Handling ---
function consumeAuthHash() {
  const hash = window.location.hash || '';
  if (!hash.includes('auth_token=') && !hash.includes('auth_error=')) return;
  const params = new URLSearchParams(hash.slice(1));
  const token = params.get('auth_token');
  const err = params.get('auth_error');
  history.replaceState(null, '', window.location.pathname + window.location.search);
  if (token) {
    state.token = token;
    localStorage.setItem('soldout_token', token);
    showToast('Signed in with Google!', 'success');
  } else if (err) {
    showToast(err, 'error');
  }
}

async function loadConfig() {
  try {
    state.config = await api('/api/config');
  } catch {
    // Keep defaults
  }

  if (state.config.whatsappUrl) {
    const heroWa = document.getElementById('hero-whatsapp-link');
    const footWa = document.getElementById('footer-whatsapp-link');
    if (heroWa) heroWa.href = state.config.whatsappUrl;
    if (footWa) footWa.href = state.config.whatsappUrl;
  }
}

// --- Auth & Navigation ---
async function initAuth() {
  if (!state.token) {
    state.user = null;
    renderAuthUI();
    return;
  }
  try {
    const { user } = await api('/api/auth/me');
    state.user = user;
    if (!user) {
      state.token = '';
      localStorage.removeItem('soldout_token');
    }
  } catch {
    state.token = '';
    state.user = null;
    localStorage.removeItem('soldout_token');
  }
  renderAuthUI();
}

function renderAuthUI() {
  const authArea = document.getElementById('auth-area');
  const navPasses = document.getElementById('nav-passes');
  const navAdmin = document.getElementById('nav-admin');
  const navDoor = document.getElementById('nav-door');

  if (!state.user) {
    authArea.innerHTML = `
      <button type="button" class="auth-text-link" id="open-login-btn">Log in</button>
      <button type="button" class="btn btn-primary btn-sm" id="open-register-btn">Get on the list</button>
    `;
    navPasses.classList.add('hidden');
    navAdmin.classList.add('hidden');
    navDoor.classList.add('hidden');
    document.getElementById('open-login-btn').onclick = () => openAuthModal('login');
    document.getElementById('open-register-btn').onclick = () => openAuthModal('register');
    if (['passes', 'admin', 'door'].includes(state.currentView)) switchView('events');
    return;
  }

  const role = state.user.role;
  const isHost = ['admin', 'root'].includes(role);
  const isStaff = ['root', 'admin', 'door'].includes(role);
  authArea.innerHTML = `
    <div class="user-chip">
      ${isStaff ? `<span class="role-badge role-${esc(role)}">${esc(role)}</span>` : ''}
      <span>${esc(state.user.name)}</span>
    </div>
    <button type="button" class="auth-text-link" id="logout-btn">Log out</button>
  `;
  document.getElementById('logout-btn').onclick = logout;

  navPasses.classList.remove('hidden');
  navAdmin.classList.toggle('hidden', !isHost);
  navDoor.classList.toggle('hidden', !['root', 'admin', 'door'].includes(role));

  const hints = {
    root: 'Root Owner active — full platform, host, admin promotion & gate control.',
    admin: 'Host Console active — list venues, verify UPI, manage CRM & gate staff.',
    guest: 'Guest mode — reserve guestlists, book VIP tables & access QR passes.',
    door: 'Gate Security mode — scan QR passes or search guestlist at the door.'
  };
  if (roleHint) roleHint.textContent = hints[role] || '';

  if (state.currentView === 'admin' && !isHost) switchView('events');
  if (state.currentView === 'door' && !['root', 'admin', 'door'].includes(role)) switchView('events');
}

function setSession(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem('soldout_token', token);
  renderAuthUI();
}

function logout() {
  stopDoorScanner();
  state.token = '';
  state.user = null;
  localStorage.removeItem('soldout_token');
  renderAuthUI();
  switchView('events');
  showToast('Logged out.');
}

async function switchView(viewName) {
  if (viewName !== 'door') stopDoorScanner();
  state.currentView = viewName;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${viewName}`)?.classList.add('active');
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });

  if (viewName === 'events') await loadEvents();
  if (viewName === 'passes') await loadMyPasses();
  if (viewName === 'admin') await loadAdminPanel();
  if (viewName === 'door') {
    await populateDoorVenueFilter();
    await loadDoorRecent();
  }
}

// --- Events Discovery ---
async function loadEvents() {
  const { events } = await api('/api/events');
  state.events = events;
  const countEl = document.getElementById('hero-venue-count');
  if (countEl) countEl.textContent = String(events.length);
  renderVenuePills();
  renderEventsGrid();
}

function getRowDateParts(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { day: '--', monthWeek: String(isoDate || '') };
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, monthIdx, day));
  const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const monthShort = (MONTHS[monthIdx] || m[2]).slice(0, 3).toUpperCase();
  const weekShort = weekdays[dt.getUTCDay()] || '';
  return {
    day: String(day).padStart(2, '0'),
    monthWeek: `${monthShort} · ${weekShort}`
  };
}

function renderVenuePills() {
  const venues = ['All', ...new Set(state.events.map((e) => e.club_name))];
  const container = document.getElementById('venue-pills');
  container.innerHTML = venues
    .map(
      (v) =>
        `<button type="button" role="tab" aria-selected="${state.selectedVenue === v ? 'true' : 'false'}" class="venue-tab ${state.selectedVenue === v ? 'active' : ''}" data-venue="${esc(v)}">${
          v === 'All' ? 'All Venues' : esc(v)
        }</button>`
    )
    .join('');
  container.querySelectorAll('.venue-tab').forEach((btn) => {
    btn.onclick = () => {
      state.selectedVenue = btn.dataset.venue;
      renderVenuePills();
      renderEventsGrid();
    };
  });
}

function renderEventsGrid() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.events.filter((ev) => {
    const venueOk = state.selectedVenue === 'All' || ev.club_name === state.selectedVenue;
    const textOk =
      !q ||
      ev.club_name.toLowerCase().includes(q) ||
      ev.title.toLowerCase().includes(q) ||
      ev.genre.toLowerCase().includes(q) ||
      ev.venue_address.toLowerCase().includes(q) ||
      ev.city.toLowerCase().includes(q);
    return venueOk && textOk;
  });

  const grid = document.getElementById('events-grid');
  if (!filtered.length) {
    grid.innerHTML = `<div class="empty-state">No nights match your filter. Try All Venues.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((ev) => {
      const dateParts = getRowDateParts(ev.event_date);
      const tiers = ev.tiers || [];
      const hasGuestTiers = tiers.some((t) => t.category !== 'table');
      const hasTableTiers = tiers.some((t) => t.category === 'table');
      const genres = String(ev.genre || '')
        .split(/[·/,]/)
        .map((g) => g.trim())
        .filter(Boolean)
        .slice(0, 3);

      const firstCutoffTier = tiers.find((t) => t.cutoff_time);
      const cutInfo = firstCutoffTier ? getCutoffInfo(ev.event_date, ev.start_time, firstCutoffTier.cutoff_time) : null;

      const tiersSummary = tiers
        .map(
          (t) =>
            `<span class="tier-summary-item"><strong>${esc(t.name)}</strong> <span>${formatINR(t.price)}</span>${
              t.cutoff_time ? ` <span>(${esc(formatTime12h(t.cutoff_time))})</span>` : ''
            }</span>`
        )
        .join('');

      const thumbHtml = ev.flyer_image
        ? `<img src="${esc(ev.flyer_image)}" alt="${esc(ev.title)} flyer" loading="lazy" />`
        : `<div class="event-thumb-fallback">
             <span class="event-thumb-tag">${esc(dateParts.monthWeek)}</span>
             <span class="event-thumb-club">${esc(ev.club_name)}</span>
             <span class="event-thumb-tag">${esc(ev.city)}</span>
           </div>`;

      return `
        <article class="event-row">
          <div class="event-date-col">
            <span class="event-day-num">${esc(dateParts.day)}</span>
            <span class="event-date-meta">${esc(dateParts.monthWeek)}</span>
            <span class="event-doors-mono">Doors ${esc(formatTime12h(ev.start_time))}</span>
          </div>

          <div class="event-thumb">
            ${thumbHtml}
          </div>

          <div class="event-info">
            <div class="event-topline">
              <span class="club-badge">${esc(ev.club_name)}</span>
              ${genres.map((g) => `<span class="genre-tag">${esc(g)}</span>`).join('')}
              ${cutInfo ? `<span class="cutoff-pill ${cutInfo.cls}">${esc(cutInfo.label)}</span>` : ''}
            </div>
            <h3 class="event-title">${esc(ev.title)}</h3>
            <div class="event-meta">
              <span>${esc(ev.venue_address)}</span>
              <span>·</span>
              <span>${esc(ev.age_limit)}</span>
              <span>·</span>
              <span>${esc(ev.dress_code)}</span>
            </div>
            <div class="tier-summary-line">${tiersSummary}</div>
          </div>

          <div class="event-cta-col">
            ${
              hasGuestTiers || !hasTableTiers
                ? `<button type="button" class="btn btn-primary book-event-btn" data-event-id="${ev.id}" data-group="guestlist">Get on the list</button>`
                : ''
            }
            ${
              hasTableTiers
                ? `<button type="button" class="btn btn-secondary book-event-btn" data-event-id="${ev.id}" data-group="table">Book a table</button>`
                : ''
            }
          </div>
        </article>`;
    })
    .join('');

  grid.querySelectorAll('.book-event-btn').forEach((btn) => {
    btn.onclick = () => openBookingModal(Number(btn.dataset.eventId), btn.dataset.group || 'guestlist');
  });
}

// --- Booking Modal (with Flyer Header, Guestlist / Table Mode Switch & UPI QR) ---
function openBookingModal(eventId, initialGroup = 'guestlist') {
  const ev = state.events.find((e) => e.id === eventId);
  if (!ev) return;

  if (!state.user) {
    state.pendingBookEventId = eventId;
    showToast('Log in first to get on the list or lock a table.', 'error');
    openAuthModal('login');
    return;
  }

  const allTiers = ev.tiers || [];
  const guestTiers = allTiers.filter((t) => t.category !== 'table');
  const tableTiers = allTiers.filter((t) => t.category === 'table');

  let activeGroup =
    initialGroup === 'table' && tableTiers.length
      ? 'table'
      : guestTiers.length
      ? 'guestlist'
      : 'table';

  const pickDefaultTier = (group) => {
    const pool = group === 'table' ? tableTiers : guestTiers;
    const list = pool.length ? pool : allTiers;
    return list.find((t) => t.remaining > 0) || list[0];
  };

  let selectedTier = pickDefaultTier(activeGroup);
  let partySize = Math.min(2, selectedTier?.max_party_size || 1);
  let draftNames = [state.user.name || ''];
  let payMode = state.config.upiEnabled ? 'upi_utr' : 'pay_at_gate';

  const modal = document.getElementById('booking-modal');
  const body = document.getElementById('booking-modal-body');

  const renderModalContent = async () => {
    const maxParty = selectedTier ? selectedTier.max_party_size : 1;
    partySize = Math.max(1, Math.min(maxParty, partySize));

    const visibleTiers =
      activeGroup === 'table' && tableTiers.length
        ? tableTiers
        : guestTiers.length
        ? guestTiers
        : allTiers;

    const tiersList = visibleTiers
      .map((t) => {
        const soldOut = t.remaining <= 0;
        const isSel = selectedTier && selectedTier.id === t.id;
        const cutInfo = t.cutoff_time ? getCutoffInfo(ev.event_date, ev.start_time, t.cutoff_time) : null;
        return `
          <div class="tier-option ${isSel ? 'selected' : ''}" data-tier-id="${t.id}" style="${soldOut ? 'opacity:0.42;pointer-events:none;' : ''}">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong>${esc(t.name)}</strong>
                ${cutInfo ? `<span class="cutoff-pill ${cutInfo.cls}">${esc(cutInfo.label)}</span>` : ''}
              </div>
              <div class="muted" style="margin-top:4px;">${esc(t.description)} ${t.cutoff_time ? `· Cutoff ${esc(formatTime12h(t.cutoff_time))}` : ''}</div>
              <div class="muted">${t.remaining} ${t.category === 'table' ? 'table(s)' : 'spot(s)'} left · Max ${t.max_party_size}</div>
            </div>
            <div class="tier-price ${t.price === 0 ? 'free' : ''}">${soldOut ? 'FULL' : formatINR(t.price)}</div>
          </div>`;
      })
      .join('');

    const totalEstimate = selectedTier
      ? selectedTier.category === 'table'
        ? selectedTier.price
        : selectedTier.price * (selectedTier.name.toLowerCase().includes('couple') ? 1 : partySize)
      : 0;

    const isPaid = totalEstimate > 0;
    const showUpiSection = isPaid && state.config.upiEnabled;

    const modalHeaderHtml = `
      <div class="modal-banner ${ev.flyer_image ? 'has-flyer' : ''}">
        ${
          ev.flyer_image
            ? `<img src="${esc(ev.flyer_image)}" alt="${esc(ev.title)} flyer" class="modal-flyer-hero" />`
            : ''
        }
        <div class="${ev.flyer_image ? 'modal-banner-copy' : ''}">
          <span class="club-badge">${esc(ev.club_name)} · ${esc(ev.city)}</span>
          <h2 style="margin-top:8px;">${esc(ev.title)}</h2>
          <div class="event-meta" style="margin-top:8px;">
            <span>${esc(formatDatePretty(ev.event_date))} · Doors ${esc(formatTime12h(ev.start_time))}</span>
            <span>·</span>
            <span>${esc(ev.venue_address)}</span>
            <span>·</span>
            <span>${esc(ev.age_limit)}</span>
            <span>·</span>
            <span>${esc(ev.dress_code)}</span>
          </div>
          ${ev.description ? `<p class="muted" style="margin:8px 0 0;">${esc(ev.description)}</p>` : ''}
        </div>
      </div>`;

    const modeSwitcherHtml =
      guestTiers.length && tableTiers.length
        ? `
        <div>
          <span class="field-label" style="margin-bottom:8px;display:block;">01 · Entry Type</span>
          <div class="mode-switch">
            <button type="button" class="mode-btn ${activeGroup === 'guestlist' ? 'active' : ''}" data-group="guestlist">Guestlist</button>
            <button type="button" class="mode-btn ${activeGroup === 'table' ? 'active' : ''}" data-group="table">VIP Table</button>
          </div>
        </div>`
        : '';

    body.innerHTML = `
      ${modalHeaderHtml}

      <div class="modal-body-pad">
        ${modeSwitcherHtml}

        <div>
          <span class="field-label" style="margin-bottom:8px;display:block;">${guestTiers.length && tableTiers.length ? '02' : '01'} · Choose Tier</span>
          <div>
            ${tiersList}
          </div>
        </div>

        <form id="confirm-booking-form" class="stack-md">
          <span class="field-label">${guestTiers.length && tableTiers.length ? '03' : '02'} · Names &amp; Phone</span>

          <div class="form-grid">
            <div class="field">
              <span class="field-label">Party Size (Max ${maxParty})</span>
              <div class="stepper">
                <button type="button" class="stepper-btn" id="party-dec" ${partySize <= 1 ? 'disabled' : ''}>−</button>
                <span class="stepper-val">${partySize} ${partySize === 1 ? 'Guest' : 'Guests'}</span>
                <button type="button" class="stepper-btn" id="party-inc" ${partySize >= maxParty ? 'disabled' : ''}>+</button>
              </div>
            </div>

            <label class="field">
              <span class="field-label">WhatsApp Phone <span class="req">*</span></span>
              <div class="input-group">
                <span class="input-prefix">+91</span>
                <input type="tel" id="book-phone" value="${esc((state.user.phone || '').replace(/^\+91\s*/, ''))}" placeholder="10-digit WhatsApp number" required />
              </div>
            </label>
          </div>

          <div id="guest-names-inputs" style="display:flex;flex-direction:column;gap:0.55rem;"></div>

          <label class="field">
            <span class="field-label">Promoter / Referral Code</span>
            <div class="input-group">
              <span class="input-prefix">CODE</span>
              <input type="text" id="book-promo" placeholder="Optional (e.g. SOLDOUT)" />
            </div>
          </label>

          ${
            showUpiSection
              ? `
              <div style="display:flex;flex-direction:column;gap:0.7rem;">
                <span class="field-label">03 · Payment Method (0% Gateway Fee)</span>
                <div class="segmented">
                  <button type="button" class="seg-btn ${payMode === 'upi_utr' ? 'active' : ''}" data-pay="upi_utr">Pay via UPI Now</button>
                  <button type="button" class="seg-btn ${payMode === 'pay_at_gate' ? 'active' : ''}" data-pay="pay_at_gate">Pay at Gate / Request</button>
                </div>
                <div id="upi-payment-panel" class="${payMode === 'upi_utr' ? '' : 'hidden'}">
                  <div class="upi-box" id="upi-qr-box"><span class="muted">Generating UPI QR...</span></div>
                  <label class="field" style="margin-top:0.75rem;">
                    <span class="field-label">12-Digit UPI Ref / UTR Number <span class="req">*</span></span>
                    <input type="text" id="book-utr" placeholder="e.g. 432198765432" ${payMode === 'upi_utr' ? 'required' : ''} />
                  </label>
                </div>
              </div>`
              : ''
          }

          <div class="booking-summary-bar">
            <div>
              <div class="muted" style="font-size:0.75rem;">${esc(selectedTier?.name || '')} · ${partySize} ${partySize === 1 ? 'Guest' : 'Guests'}</div>
              <div style="font-weight:800;font-size:1.05rem;">
                ${selectedTier?.requires_approval || (isPaid && payMode === 'upi_utr') ? 'Host Verification' : 'Instant QR Pass'} ·
                <span style="color:${totalEstimate === 0 ? '#34d399' : '#fda4af'}">${formatINR(totalEstimate)}</span>
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-lg" ${!selectedTier || selectedTier.remaining <= 0 ? 'disabled' : ''}>
              ${selectedTier?.requires_approval ? 'Submit Request' : isPaid && payMode === 'upi_utr' ? 'Submit Payment' : 'Confirm & Get QR'}
            </button>
          </div>
        </form>
      </div>
    `;

    const renderGuestInputs = () => {
      const wrap = document.getElementById('guest-names-inputs');
      wrap.innerHTML = Array.from({ length: partySize }, (_, idx) => `
        <div class="guest-name-row">
          <span class="guest-index-pill">${String(idx + 1).padStart(2, '0')} ${idx === 0 ? 'PRIMARY' : 'GUEST'}</span>
          <div class="field" style="flex:1;">
            <input type="text" class="guest-name-field" data-idx="${idx}" required value="${esc(draftNames[idx] ?? (idx === 0 ? state.user.name : ''))}" placeholder="Full name as per Gov ID" />
          </div>
        </div>
      `).join('');
      wrap.querySelectorAll('.guest-name-field').forEach((inp) => {
        inp.oninput = () => { draftNames[Number(inp.dataset.idx)] = inp.value; };
      });
    };
    renderGuestInputs();

    if (showUpiSection && payMode === 'upi_utr') {
      try {
        const upi = await api(`/api/payments/upi-qr?amount=${encodeURIComponent(totalEstimate)}&note=${encodeURIComponent(ev.club_name)}`);
        const box = document.getElementById('upi-qr-box');
        if (box) {
          box.innerHTML = `
            <img src="${upi.qr_data_url}" alt="UPI QR" />
            <div style="display:flex;flex-direction:column;gap:0.4rem;flex:1;">
              <div><strong>Pay ${formatINR(totalEstimate)} to ${esc(upi.upi_name)}</strong></div>
              <div class="muted">UPI ID: <code>${esc(upi.upi_id)}</code></div>
              <a href="${esc(upi.upi_uri)}" class="btn btn-secondary btn-sm" style="width:fit-content;">Open GPay / PhonePe / Paytm ↗</a>
            </div>
          `;
        }
      } catch {
        // Ignore if UPI disabled
      }
    }

    body.querySelectorAll('[data-pay]').forEach((btn) => {
      btn.onclick = () => {
        payMode = btn.dataset.pay;
        renderModalContent();
      };
    });

    document.getElementById('party-dec').onclick = () => {
      if (partySize > 1) {
        partySize--;
        renderModalContent();
      }
    };
    document.getElementById('party-inc').onclick = () => {
      if (partySize < maxParty) {
        partySize++;
        renderModalContent();
      }
    };

    body.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.onclick = () => {
        activeGroup = btn.dataset.group;
        selectedTier = pickDefaultTier(activeGroup);
        partySize = Math.min(partySize, selectedTier?.max_party_size || 1);
        renderModalContent();
      };
    });

    body.querySelectorAll('.tier-option').forEach((opt) => {
      opt.onclick = () => {
        const t = ev.tiers.find((x) => x.id === Number(opt.dataset.tierId));
        if (t && t.remaining > 0) {
          selectedTier = t;
          partySize = Math.min(partySize, t.max_party_size);
          renderModalContent();
        }
      };
    });

    document.getElementById('confirm-booking-form').onsubmit = async (e) => {
      e.preventDefault();
      const guestNames = [...body.querySelectorAll('.guest-name-field')].map((i) => i.value.trim()).filter(Boolean);
      const rawPhone = document.getElementById('book-phone').value.trim();
      const phone = rawPhone.startsWith('+') ? rawPhone : `+91 ${rawPhone}`;
      const utrInput = document.getElementById('book-utr');

      try {
        const { booking } = await api('/api/bookings', {
          method: 'POST',
          body: JSON.stringify({
            event_id: ev.id,
            tier_id: selectedTier.id,
            primary_guest_name: guestNames[0],
            guest_names: guestNames,
            phone,
            promo_code: document.getElementById('book-promo').value,
            payment_method: isPaid && state.config.upiEnabled ? payMode : isPaid ? 'pay_at_gate' : 'free',
            utr_number: utrInput ? utrInput.value : ''
          })
        });
        showToast(
          booking.status === 'pending'
            ? `Submitted (${booking.booking_code})! Host will confirm shortly.`
            : `Confirmed! Pass ${booking.booking_code} generated.`,
          'success'
        );
        await loadEvents();

        const waUrl = buildHostWhatsAppUrl(booking);
        const validForLine = `VALID FOR ${booking.party_size} ${booking.party_size === 1 ? 'GUEST' : 'GUESTS'} · ${esc(booking.tier_name)} · ${booking.cutoff_time ? `BEFORE ${esc(formatTime12h(booking.cutoff_time))}` : 'ALL NIGHT'}`;
        body.innerHTML = `
          <div class="modal-banner">
            <span class="status-badge status-${esc(booking.status)}">${booking.status === 'pending' ? 'Request Submitted' : 'Confirmed Pass'}</span>
            <h2 style="margin-top:8px;">${esc(booking.club_name)} — ${esc(booking.event_title)}</h2>
            <div class="muted" style="margin-top:4px;">${esc(formatDatePretty(booking.event_date))} · Doors ${esc(formatTime12h(booking.start_time))}</div>
          </div>
          <div class="modal-body-pad">
            <div class="ticket-valid-for">${validForLine}</div>
            <div style="display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:center;padding:8px 0;">
              <div class="pass-qr-wrap">
                <img src="${booking.qr_data_url}" alt="QR Pass ${esc(booking.booking_code)}" />
              </div>
              <div style="display:flex;flex-direction:column;gap:6px;min-width:190px;">
                <div><span class="ticket-meta-label">Pass Code</span><code class="ticket-code">${esc(booking.booking_code)}</code></div>
                <div><span class="ticket-meta-label">Names</span><span>${esc((booking.guest_names || []).join(', '))}</span></div>
              </div>
            </div>
            ${
              waUrl
                ? `<a href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-whatsapp btn-lg full-w">
                     Send Confirmation to Host on WhatsApp ↗
                   </a>`
                : ''
            }
            <button type="button" id="go-my-passes-btn" class="btn btn-secondary full-w">Open My QR Passes</button>
          </div>
        `;
        document.getElementById('go-my-passes-btn').onclick = async () => {
          closeModal('booking-modal');
          await switchView('passes');
        };
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  };

  renderModalContent();
  modal.classList.remove('hidden');
}

// --- My Passes ---
async function loadMyPasses() {
  if (!state.user) return;
  const { bookings } = await api('/api/bookings/mine');
  const grid = document.getElementById('passes-grid');
  if (!bookings.length) {
    grid.innerHTML = `<div class="empty-state">You haven't joined any guestlists yet. Pick a night from Drops & Clubs!</div>`;
    return;
  }

  grid.innerHTML = bookings
    .map((b) => {
      const waUrl = ['confirmed', 'pending'].includes(b.status) ? buildHostWhatsAppUrl(b) : '';
      const validForLine = `VALID FOR ${b.party_size} ${b.party_size === 1 ? 'GUEST' : 'GUESTS'} · ${esc(b.tier_name)} · ${
        b.cutoff_time ? `BEFORE ${esc(formatTime12h(b.cutoff_time))}` : 'ALL NIGHT'
      }`;
      return `
      <article class="ticket">
        <div class="ticket-main">
          <div>
            <div class="ticket-head">
              <div class="ticket-club">${esc(b.club_name)}</div>
              <span class="status-badge status-${esc(b.status)}">${esc(b.status.replace('_', ' '))}</span>
            </div>
            <div class="ticket-event-title">${esc(b.event_title)}</div>
          </div>

          <div class="ticket-valid-for">${validForLine}</div>

          <div class="ticket-meta-grid">
            <div>
              <span class="ticket-meta-label">Date &amp; Doors</span>
              <span class="ticket-meta-val">${esc(formatDatePretty(b.event_date))} · ${esc(formatTime12h(b.start_time))}</span>
            </div>
            <div>
              <span class="ticket-meta-label">Names on Door</span>
              <span class="ticket-meta-val">${esc((b.guest_names || []).join(', '))}</span>
            </div>
            <div>
              <span class="ticket-meta-label">Venue</span>
              <span class="ticket-meta-val">${esc(b.venue_address)}</span>
            </div>
            <div>
              <span class="ticket-meta-label">${b.utr_number ? 'UTR Ref' : 'Tariff'}</span>
              <span class="ticket-meta-val">${b.utr_number ? esc(b.utr_number) : formatINR(b.price)}</span>
            </div>
          </div>

          <div class="ticket-actions">
            ${waUrl ? `<a href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-whatsapp btn-sm">WhatsApp Host ↗</a>` : ''}
            ${
              ['confirmed', 'pending'].includes(b.status)
                ? `<button type="button" class="btn btn-danger btn-sm cancel-pass-btn" data-id="${b.id}">Cancel Pass</button>`
                : ''
            }
          </div>
        </div>

        <div class="ticket-stub">
          <div class="pass-qr-wrap">
            <img src="${b.qr_data_url}" alt="QR Code for ${esc(b.booking_code)}" />
          </div>
          <code class="ticket-code">${esc(b.booking_code)}</code>
          <span class="muted">${b.checked_in_at ? `In: ${esc(formatDateTimeUtc(b.checked_in_at))}` : 'Show at gate'}</span>
        </div>
      </article>`;
    })
    .join('');

  grid.querySelectorAll('.cancel-pass-btn').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/bookings/${btn.dataset.id}/cancel`, { method: 'POST' });
        showToast('Booking cancelled.');
        loadMyPasses();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

// --- Admin Studio ---
async function loadAdminPanel() {
  if (!['admin', 'root'].includes(state.user?.role)) return;
  const [{ events }, { bookings, stats }, { users }, { buyers }, { settings }] = await Promise.all([
    api('/api/events?all=1'),
    api('/api/admin/bookings'),
    api('/api/admin/users'),
    api('/api/admin/buyers'),
    api('/api/admin/settings')
  ]);

  document.getElementById('admin-kpis').innerHTML = `
    <div class="kpi-card"><div class="muted">Live Drops</div><div class="kpi-val">${events.length}</div></div>
    <div class="kpi-card"><div class="muted">Total Bookings</div><div class="kpi-val">${stats.total_bookings}</div></div>
    <div class="kpi-card"><div class="muted">Expected Guests</div><div class="kpi-val">${stats.total_guests}</div></div>
    <div class="kpi-card"><div class="muted">Pending Approval / UTR</div><div class="kpi-val" style="color:var(--amber)">${stats.pending_approvals}</div></div>
    <div class="kpi-card"><div class="muted">Checked In</div><div class="kpi-val" style="color:var(--crimson-bright)">${stats.checked_in_guests}</div></div>
  `;

  const eventSelect = document.getElementById('admin-filter-event');
  const prevVal = eventSelect.value;
  eventSelect.innerHTML =
    `<option value="">All Venues / Drops</option>` +
    events.map((e) => `<option value="${e.id}">${esc(e.club_name)} — ${esc(e.title)}</option>`).join('');
  eventSelect.value = prevVal;

  state.adminBookings = bookings;
  state.adminBuyers = buyers;
  renderAdminBookingsTable(bookings);
  renderAdminFlyersGrid(events);
  renderAdminEventsList(events);
  renderAdminBuyersTable(buyers);
  renderAdminUsersTable(users);

  // Hydrate Settings form
  const sForm = document.getElementById('settings-form');
  if (sForm && settings) {
    sForm.querySelector('[name="upi_id"]').value = settings.upi_id || '';
    sForm.querySelector('[name="upi_name"]').value = settings.upi_name || 'SOLDOUT.ERA';
    sForm.querySelector('[name="whatsapp_url"]').value = settings.whatsapp_url || '';
    sForm.querySelector('[name="host_whatsapp_phone"]').value = (settings.host_whatsapp_phone || '').replace(/^91(\d{10})$/, '$1');
    sForm.querySelector('[name="callmebot_apikey"]').value = settings.callmebot_apikey || '';
    sForm.querySelector('[name="brand_city"]').value = settings.brand_city || 'Indore';
  }
}

function renderAdminBookingsTable(bookings) {
  const eventFilter = document.getElementById('admin-filter-event').value;
  const statusFilter = document.getElementById('admin-filter-status').value;
  const q = document.getElementById('admin-filter-search').value.trim().toLowerCase();

  const filtered = bookings.filter((b) => {
    if (eventFilter && String(b.event_id) !== eventFilter) return false;
    if (statusFilter && b.status !== statusFilter) return false;
    if (q) {
      const hay = `${b.booking_code} ${b.primary_guest_name} ${b.phone} ${b.promo_code} ${b.utr_number || ''} ${(b.guest_names || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tbody = document.getElementById('admin-bookings-body');
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center;padding:1.75rem;">No bookings match your filters.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(
      (b) => `
      <tr>
        <td><code>${esc(b.booking_code)}</code></td>
        <td>
          <div class="avatar-cell">
            <span class="avatar-dot">${esc(initials(b.primary_guest_name))}</span>
            <div>
              <strong>${esc(b.primary_guest_name)}</strong>
              <div class="muted">${esc(b.phone)} ${b.promo_code ? `· Code: ${esc(b.promo_code)}` : ''}</div>
            </div>
          </div>
        </td>
        <td><strong>${esc(b.club_name)}</strong><div class="muted">${esc(b.event_title)}</div></td>
        <td>
          <div>${esc(b.tier_name)}</div>
          ${b.utr_number ? `<div class="muted">UTR: <code>${esc(b.utr_number)}</code></div>` : `<div class="muted">${formatINR(b.price)} · ${esc(b.payment_method)}</div>`}
        </td>
        <td>${b.party_size}</td>
        <td><span class="status-badge status-${esc(b.status)}">${esc(b.status.replace('_', ' '))}</span></td>
        <td style="display:flex;gap:0.35rem;flex-wrap:wrap;">
          ${b.status === 'pending' ? `<button class="btn btn-success btn-sm adm-status-btn" data-id="${b.id}" data-status="confirmed">Approve</button>` : ''}
          ${b.status === 'confirmed' ? `<button class="btn btn-primary btn-sm adm-status-btn" data-id="${b.id}" data-status="checked_in">Check In</button>` : ''}
          ${b.status !== 'cancelled' && b.status !== 'checked_in' ? `<button class="btn btn-danger btn-sm adm-status-btn" data-id="${b.id}" data-status="cancelled">Cancel</button>` : ''}
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('.adm-status-btn').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/admin/bookings/${btn.dataset.id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: btn.dataset.status })
        });
        showToast(`Booking updated to ${btn.dataset.status}.`);
        loadAdminPanel();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  window.__lastAdminBookings = filtered;
}

function renderAdminFlyersGrid(events) {
  const grid = document.getElementById('admin-flyers-grid');
  if (!grid) return;
  if (!events.length) {
    grid.innerHTML = `<div class="empty-state">No events created yet.</div>`;
    return;
  }

  grid.innerHTML = events
    .map((ev) => {
      const bgStyle = ev.flyer_image
        ? `background-image: url('${esc(ev.flyer_image)}'); background-color: #070709;`
        : `background: ${esc(ev.cover_gradient)};`;
      return `
        <div class="flyer-admin-card">
          <div class="flyer-admin-thumb" style="${bgStyle}">
            <div>
              <span class="club-badge">${esc(ev.club_name)}</span>
              <h4 style="margin-top:0.4rem;">${esc(ev.title)}</h4>
              <div class="muted">${esc(formatDatePretty(ev.event_date))}</div>
            </div>
          </div>
          <div class="flyer-admin-body">
            <input type="file" id="flyer-up-${ev.id}" class="hidden flyer-file-input" data-event-id="${ev.id}" accept="image/png,image/jpeg,image/webp" />
            <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
              <label for="flyer-up-${ev.id}" class="btn btn-primary btn-sm" style="flex:1;">
                ${ev.flyer_image ? 'Replace Flyer' : 'Upload Flyer'}
              </label>
              ${
                ev.flyer_image
                  ? `<button type="button" class="btn btn-danger btn-sm clear-flyer-btn" data-event-id="${ev.id}">Remove</button>`
                  : ''
              }
            </div>
            <div style="display:flex;gap:0.4rem;">
              <input type="url" class="input flyer-url-input" data-event-id="${ev.id}" value="${ev.flyer_image && ev.flyer_image.startsWith('http') ? esc(ev.flyer_image) : ''}" placeholder="Or paste poster URL (https://...)" />
              <button type="button" class="btn btn-secondary btn-sm save-flyer-url-btn" data-event-id="${ev.id}">Save</button>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('.flyer-file-input').forEach((inp) => {
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (!file) return;
      try {
        showToast('Compressing & uploading flyer...');
        const dataUrl = await compressFlyerImage(file);
        await api(`/api/admin/events/${inp.dataset.eventId}`, {
          method: 'PATCH',
          body: JSON.stringify({ flyer_image: dataUrl })
        });
        showToast('Event flyer updated!', 'success');
        await loadAdminPanel();
        await loadEvents();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  grid.querySelectorAll('.clear-flyer-btn').forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/admin/events/${btn.dataset.eventId}`, {
        method: 'PATCH',
        body: JSON.stringify({ flyer_image: '' })
      });
      showToast('Flyer removed.');
      await loadAdminPanel();
      await loadEvents();
    };
  });

  grid.querySelectorAll('.save-flyer-url-btn').forEach((btn) => {
    btn.onclick = async () => {
      const input = grid.querySelector(`.flyer-url-input[data-event-id="${btn.dataset.eventId}"]`);
      const urlVal = input?.value?.trim() || '';
      try {
        await api(`/api/admin/events/${btn.dataset.eventId}`, {
          method: 'PATCH',
          body: JSON.stringify({ flyer_image: urlVal })
        });
        showToast('Flyer URL saved!', 'success');
        await loadAdminPanel();
        await loadEvents();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

function renderAdminEventsList(events) {
  const wrap = document.getElementById('admin-events-list');
  wrap.innerHTML = events
    .map(
      (ev) => `
      <div class="admin-event-row">
        <div>
          <strong>${esc(ev.club_name)} — ${esc(ev.title)}</strong>
          <div class="muted">${esc(formatDatePretty(ev.event_date))} · ${esc(ev.city)} · ${ev.tiers.length} tier(s)</div>
        </div>
        <div style="display:flex;gap:0.5rem;align-items:center;">
          <span class="status-badge ${ev.is_published ? 'status-confirmed' : 'status-cancelled'}">
            ${ev.is_published ? 'Published' : 'Hidden'}
          </span>
          <button class="btn btn-secondary btn-sm toggle-pub-btn" data-id="${ev.id}" data-pub="${ev.is_published ? 0 : 1}">
            ${ev.is_published ? 'Hide' : 'Publish'}
          </button>
          <button class="btn btn-danger btn-sm del-ev-btn" data-id="${ev.id}">Delete</button>
        </div>
      </div>`
    )
    .join('');

  wrap.querySelectorAll('.toggle-pub-btn').forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/admin/events/${btn.dataset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_published: Number(btn.dataset.pub) === 1 })
      });
      showToast('Event visibility updated.');
      loadAdminPanel();
    };
  });

  wrap.querySelectorAll('.del-ev-btn').forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/admin/events/${btn.dataset.id}`, { method: 'DELETE' });
      showToast('Event deleted.');
      loadAdminPanel();
    };
  });
}

function renderAdminBuyersTable(buyers) {
  const tbody = document.getElementById('admin-buyers-body');
  if (!buyers.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:1.5rem;">No buyer records yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = buyers
    .map(
      (b) => `
      <tr>
        <td>
          <div class="avatar-cell">
            <span class="avatar-dot">${esc(initials(b.name))}</span>
            <strong>${esc(b.name)}</strong>
          </div>
        </td>
        <td>${esc(b.phone || '—')}</td>
        <td>${esc(b.email)}</td>
        <td>${b.total_bookings}</td>
        <td>${b.total_checked_in}</td>
        <td class="muted">${esc(b.last_event || '—')}</td>
      </tr>`
    )
    .join('');
}

function renderAdminUsersTable(users) {
  const tbody = document.getElementById('admin-users-body');
  const isRoot = state.user?.role === 'root';
  tbody.innerHTML = users
    .map((u) => {
      const locked = !isRoot && ['root', 'admin'].includes(u.role);
      const options = isRoot
        ? `
            <option value="guest" ${u.role === 'guest' ? 'selected' : ''}>guest</option>
            <option value="door" ${u.role === 'door' ? 'selected' : ''}>door</option>
            <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>admin</option>
            <option value="root" ${u.role === 'root' ? 'selected' : ''}>root</option>
          `
        : `
            <option value="guest" ${u.role === 'guest' ? 'selected' : ''}>guest</option>
            <option value="door" ${u.role === 'door' ? 'selected' : ''}>door</option>
            ${u.role === 'admin' ? '<option value="admin" selected>admin</option>' : ''}
            ${u.role === 'root' ? '<option value="root" selected>root</option>' : ''}
          `;
      return `
      <tr>
        <td>
          <div class="avatar-cell">
            <span class="avatar-dot">${esc(initials(u.name))}</span>
            <strong>${esc(u.name)}</strong>
          </div>
        </td>
        <td>${esc(u.email)}</td>
        <td><span class="muted">${esc(u.auth_provider || 'local')}</span></td>
        <td><span class="role-badge role-${esc(u.role)}">${esc(u.role)}</span></td>
        <td>
          <select class="input user-role-select" data-user-id="${u.id}" style="max-width:140px;" ${locked ? 'disabled' : ''}>
            ${options}
          </select>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('.user-role-select').forEach((sel) => {
    sel.onchange = async () => {
      try {
        await api(`/api/admin/users/${sel.dataset.userId}/role`, {
          method: 'PATCH',
          body: JSON.stringify({ role: sel.value })
        });
        showToast(`User role updated to ${sel.value}.`);
        loadAdminPanel();
      } catch (err) {
        showToast(err.message, 'error');
        loadAdminPanel();
      }
    };
  });
}

function initGradientSwatches() {
  const wrap = document.getElementById('gradient-swatches');
  const hidden = document.getElementById('cover-gradient-input');
  if (!wrap || !hidden) return;
  wrap.innerHTML = BANNER_THEMES.map(
    (t, idx) => `
      <button type="button" class="swatch-btn ${idx === 0 ? 'active' : ''}" data-grad="${esc(t.gradient)}" title="${esc(t.name)}" style="background:${esc(t.gradient)}"></button>
    `
  ).join('');
  wrap.querySelectorAll('.swatch-btn').forEach((btn) => {
    btn.onclick = () => {
      wrap.querySelectorAll('.swatch-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      hidden.value = btn.dataset.grad;
    };
  });
}

function addTierRow(defaults = {}) {
  const wrap = document.getElementById('tier-rows');
  const cat = defaults.category || 'guestlist';
  const row = document.createElement('div');
  row.className = 'tier-builder-card';
  row.dataset.category = cat;
  row.innerHTML = `
    <div class="tier-builder-top">
      <div class="segmented" style="max-width:340px;width:100%;">
        <button type="button" class="seg-btn ${cat === 'guestlist' ? 'active' : ''}" data-cat="guestlist">Guestlist</button>
        <button type="button" class="seg-btn ${cat === 'pass' ? 'active' : ''}" data-cat="pass">Cover Pass</button>
        <button type="button" class="seg-btn ${cat === 'table' ? 'active' : ''}" data-cat="table">VIP Table</button>
      </div>
      <button type="button" class="btn btn-danger btn-sm remove-tier-btn">Remove Tier</button>
    </div>

    <div class="tier-builder-grid">
      <label class="field">
        <span class="field-label">Tier Name <span class="req">*</span></span>
        <input type="text" class="t-name" required value="${esc(defaults.name || 'Ladies Guestlist')}" placeholder="e.g. Couple Guestlist" />
      </label>
      <label class="field">
        <span class="field-label">Price (₹)</span>
        <div class="input-group">
          <span class="input-prefix">₹</span>
          <input type="number" class="t-price" min="0" value="${defaults.price ?? 0}" />
        </div>
      </label>
      <label class="field">
        <span class="field-label">Cutoff Time</span>
        <input type="time" class="t-cutoff" value="${esc(defaults.cutoff_time || '22:30')}" />
      </label>
      <label class="field">
        <span class="field-label">Approval Mode</span>
        <select class="t-approval">
          <option value="0">Instant QR</option>
          <option value="1" ${defaults.requires_approval ? 'selected' : ''}>Host Approval</option>
        </select>
      </label>
    </div>

    <div class="tier-builder-grid-2">
      <label class="field">
        <span class="field-label">Capacity (Spots / Tables)</span>
        <input type="number" class="t-cap" min="1" value="${defaults.capacity ?? 60}" />
      </label>
      <label class="field">
        <span class="field-label">Max Guests Per Booking</span>
        <input type="number" class="t-max" min="1" value="${defaults.max_party_size ?? 2}" />
      </label>
      <label class="field">
        <span class="field-label">Short Rule / Note</span>
        <input type="text" class="t-desc" value="${esc(defaults.description || '')}" placeholder="e.g. Free before 10:30 PM" />
      </label>
    </div>
  `;

  row.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.onclick = () => {
      row.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      row.dataset.category = btn.dataset.cat;
    };
  });
  row.querySelector('.remove-tier-btn').onclick = () => row.remove();
  wrap.appendChild(row);
}

// --- Door Check-In & Live Camera Scanner ---
async function startDoorScanner() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast('Camera access requires HTTPS or localhost.', 'error');
    return;
  }
  const box = document.getElementById('door-scanner-box');
  const video = document.getElementById('door-video');
  const canvas = document.getElementById('door-canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  try {
    state.camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = state.camStream;
    await video.play();
    box.classList.remove('hidden');

    const scanFrame = () => {
      if (!state.camStream) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA && typeof window.jsQR === 'function') {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (decoded?.data) {
          stopDoorScanner();
          document.getElementById('door-query').value = decoded.data;
          showToast('QR Code scanned!', 'success');
          document.getElementById('door-lookup-form').dispatchEvent(new Event('submit'));
          return;
        }
      }
      state.camRaf = requestAnimationFrame(scanFrame);
    };
    state.camRaf = requestAnimationFrame(scanFrame);
  } catch (err) {
    showToast('Could not access camera: ' + err.message, 'error');
  }
}

function stopDoorScanner() {
  if (state.camRaf) {
    cancelAnimationFrame(state.camRaf);
    state.camRaf = null;
  }
  if (state.camStream) {
    state.camStream.getTracks().forEach((t) => t.stop());
    state.camStream = null;
  }
  document.getElementById('door-scanner-box')?.classList.add('hidden');
}

async function populateDoorVenueFilter() {
  const sel = document.getElementById('door-venue-filter');
  if (!sel) return;
  try {
    const { events } = await api('/api/events');
    const prev = sel.value;
    const clubs = [...new Set(events.map((e) => e.club_name))];
    sel.innerHTML =
      `<option value="">All Venues / Gates</option>` +
      clubs.map((c) => `<option value="${esc(c)}">${esc(c)} Gate Only</option>`).join('');
    if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  } catch {
    // ignore
  }
}

async function loadDoorRecent() {
  if (!['root', 'admin', 'door'].includes(state.user?.role)) return;
  const clubFilter = document.getElementById('door-venue-filter')?.value || '';
  const qs = clubFilter ? `?club=${encodeURIComponent(clubFilter)}` : '';
  const { bookings } = await api(`/api/door/recent${qs}`);
  const wrap = document.getElementById('door-recent-list');
  if (!bookings.length) {
    wrap.innerHTML = `<div class="muted">No active passes${clubFilter ? ` for ${esc(clubFilter)}` : ''}.</div>`;
    return;
  }
  wrap.innerHTML = bookings
    .map(
      (b) => `
      <div class="door-recent-row">
        <div>
          <code>${esc(b.booking_code)}</code> · <strong>${esc(b.primary_guest_name)}</strong> (${b.party_size})
          <span class="muted">· ${esc(b.club_name)} — ${esc(b.tier_name)}</span>
        </div>
        <div style="display:flex;gap:0.5rem;align-items:center;">
          <span class="status-badge status-${esc(b.status)}">${esc(b.status.replace('_', ' '))}</span>
          ${
            b.status === 'confirmed'
              ? `<button class="btn btn-primary btn-sm door-quick-in" data-code="${esc(b.booking_code)}">Check In</button>`
              : ''
          }
        </div>
      </div>`
    )
    .join('');

  wrap.querySelectorAll('.door-quick-in').forEach((btn) => {
    btn.onclick = () => performDoorCheckin(btn.dataset.code);
  });
}

async function performDoorCheckin(code) {
  try {
    const { booking } = await api('/api/door/checkin', {
      method: 'POST',
      body: JSON.stringify({ booking_code: code })
    });
    showToast(`Checked in ${booking.primary_guest_name} (${booking.party_size})!`, 'success');
    loadDoorRecent();
    const queryEl = document.getElementById('door-query');
    if (queryEl.value.trim()) {
      document.getElementById('door-lookup-form').dispatchEvent(new Event('submit'));
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// --- Modals ---
function openAuthModal(tab = 'login') {
  const modal = document.getElementById('auth-modal');
  modal.querySelectorAll('.auth-tab').forEach((t) => t.classList.toggle('active', t.dataset.authtab === tab));
  document.getElementById('login-form').classList.toggle('active', tab === 'login');
  document.getElementById('register-form').classList.toggle('active', tab === 'register');
  modal.classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

// --- Event Listeners ---
document.addEventListener('DOMContentLoaded', async () => {
  consumeAuthHash();
  await loadConfig();

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.onclick = () => switchView(btn.dataset.view);
  });
  document.getElementById('brand-home').onclick = () => switchView('events');

  // Google Login button
  document.getElementById('google-login-btn').onclick = () => {
    if (!state.config.googleEnabled) {
      showToast('Google Sign-In is not configured on the server yet.', 'error');
      return;
    }
    window.location.href = '/api/auth/google';
  };

  document.getElementById('search-events').oninput = (e) => {
    state.searchQuery = e.target.value;
    renderEventsGrid();
  };

  document.querySelectorAll('[data-close]').forEach((el) => {
    el.onclick = () => closeModal(el.dataset.close);
  });
  document.querySelectorAll('.auth-tab').forEach((tab) => {
    tab.onclick = () => openAuthModal(tab.dataset.authtab);
  });

  document.getElementById('login-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const { token, user } = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') })
      });
      setSession(token, user);
      closeModal('auth-modal');
      showToast(`Welcome back, ${user.name}!`);
      if (state.pendingBookEventId) {
        const id = state.pendingBookEventId;
        state.pendingBookEventId = null;
        openBookingModal(id);
      } else if (['admin', 'root'].includes(user.role)) {
        switchView('admin');
      } else if (user.role === 'door') {
        switchView('door');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('register-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const rawPhone = String(fd.get('phone') || '').trim();
    const phone = rawPhone ? (rawPhone.startsWith('+') ? rawPhone : `+91 ${rawPhone}`) : '';
    try {
      const { token, user } = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: fd.get('name'),
          email: fd.get('email'),
          phone,
          password: fd.get('password')
        })
      });
      setSession(token, user);
      closeModal('auth-modal');
      showToast(`Registered as Guest (${user.name})!`);
      if (state.pendingBookEventId) {
        const id = state.pendingBookEventId;
        state.pendingBookEventId = null;
        openBookingModal(id);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.querySelectorAll('.subtab-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.subtab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.admintab').forEach((t) => t.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`admintab-${btn.dataset.admintab}`).classList.add('active');
    };
  });

  ['admin-filter-event', 'admin-filter-status', 'admin-filter-search'].forEach((id) => {
    document.getElementById(id).oninput = () => {
      if (state.adminBookings) renderAdminBookingsTable(state.adminBookings);
    };
  });

  document.getElementById('export-csv-btn').onclick = () => {
    const rows = window.__lastAdminBookings || [];
    const header = ['Code', 'Primary Guest', 'All Guests', 'Phone', 'Club', 'Event', 'Tier', 'UTR', 'Party Size', 'Status'];
    const lines = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.booking_code,
          r.primary_guest_name,
          (r.guest_names || []).join(' | '),
          r.phone,
          r.club_name,
          r.event_title,
          r.tier_name,
          r.utr_number || '',
          r.party_size,
          r.status
        ]
          .map((v) => `"${String(v ?? '').replaceAll('"', '""')}"`)
          .join(',')
      )
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'soldout-era-guestlist.csv';
    a.click();
  };

  document.getElementById('export-buyers-btn').onclick = () => {
    const rows = state.adminBuyers || [];
    const header = ['Name', 'Phone', 'Email', 'Total Bookings', 'Checked In', 'Last Event', 'Promo'];
    const lines = [
      header.join(','),
      ...rows.map((b) =>
        [b.name, b.phone, b.email, b.total_bookings, b.total_checked_in, b.last_event, b.last_promo_code]
          .map((v) => `"${String(v ?? '').replaceAll('"', '""')}"`)
          .join(',')
      )
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'soldout-era-buyers-crm.csv';
    a.click();
  };

  document.getElementById('archive-past-btn').onclick = async () => {
    try {
      const res = await api('/api/admin/archive-past', { method: 'POST' });
      showToast(`Archived ${res.archived_events} past event(s) & purged ${res.purged_bookings} old ticket(s). Buyers kept in CRM!`, 'success');
      loadAdminPanel();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('settings-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          upi_id: fd.get('upi_id'),
          upi_name: fd.get('upi_name'),
          whatsapp_url: fd.get('whatsapp_url'),
          host_whatsapp_phone: fd.get('host_whatsapp_phone'),
          callmebot_apikey: fd.get('callmebot_apikey'),
          brand_city: fd.get('brand_city')
        })
      });
      await loadConfig();
      showToast('Settings saved!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  initGradientSwatches();
  const flyerFileInp = document.getElementById('create-flyer-file');
  const flyerDataInp = document.getElementById('create-flyer-data');
  const flyerPreview = document.getElementById('create-flyer-preview');
  const flyerClearBtn = document.getElementById('create-flyer-clear');
  const flyerStatus = document.getElementById('create-flyer-status');

  const resetCreateFlyer = () => {
    if (flyerFileInp) flyerFileInp.value = '';
    if (flyerDataInp) flyerDataInp.value = '';
    if (flyerPreview) {
      flyerPreview.innerHTML = '';
      flyerPreview.classList.add('hidden');
    }
    if (flyerClearBtn) flyerClearBtn.classList.add('hidden');
    if (flyerStatus) flyerStatus.textContent = 'Auto-compressed for fast loading';
  };

  if (flyerFileInp) {
    flyerFileInp.onchange = async () => {
      const file = flyerFileInp.files?.[0];
      if (!file) return;
      try {
        if (flyerStatus) flyerStatus.textContent = 'Compressing...';
        const dataUrl = await compressFlyerImage(file);
        flyerDataInp.value = dataUrl;
        flyerPreview.innerHTML = `<img src="${dataUrl}" alt="Flyer preview" />`;
        flyerPreview.classList.remove('hidden');
        flyerClearBtn.classList.remove('hidden');
        if (flyerStatus) flyerStatus.textContent = `Ready (${Math.round(dataUrl.length / 1024)} KB)`;
      } catch (err) {
        resetCreateFlyer();
        showToast(err.message, 'error');
      }
    };
  }
  if (flyerClearBtn) flyerClearBtn.onclick = resetCreateFlyer;

  const dateInput = document.querySelector('#create-event-form input[name="event_date"]');
  dateInput.value = new Date().toISOString().slice(0, 10);
  addTierRow({ name: 'Couple Guestlist', category: 'guestlist', price: 0, cutoff_time: '22:30', capacity: 60, max_party_size: 2, description: 'Free couple entry before cutoff.' });
  addTierRow({ name: 'VIP Table (Up to 6)', category: 'table', price: 15000, cutoff_time: '23:59', capacity: 5, max_party_size: 6, requires_approval: 1, description: 'Bottle service table with host approval.' });
  document.getElementById('add-tier-btn').onclick = () => addTierRow();

  document.getElementById('create-event-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const tiers = [...document.querySelectorAll('#tier-rows .tier-builder-card')].map((row) => ({
      name: row.querySelector('.t-name').value,
      category: row.dataset.category || 'guestlist',
      price: Number(row.querySelector('.t-price').value),
      cutoff_time: row.querySelector('.t-cutoff').value,
      capacity: Number(row.querySelector('.t-cap').value),
      max_party_size: Number(row.querySelector('.t-max').value),
      requires_approval: row.querySelector('.t-approval').value === '1',
      description: row.querySelector('.t-desc').value
    }));

    try {
      await api('/api/admin/events', {
        method: 'POST',
        body: JSON.stringify({
          club_name: fd.get('club_name'),
          title: fd.get('title'),
          city: fd.get('city'),
          venue_address: fd.get('venue_address'),
          event_date: fd.get('event_date'),
          start_time: fd.get('start_time'),
          genre: fd.get('genre'),
          dress_code: fd.get('dress_code'),
          cover_gradient: fd.get('cover_gradient'),
          flyer_image: fd.get('flyer_image'),
          description: fd.get('description'),
          tiers
        })
      });
      showToast('Club drop published to SOLDOUT.ERA!');
      e.target.reset();
      resetCreateFlyer();
      dateInput.value = new Date().toISOString().slice(0, 10);
      await loadAdminPanel();
      document.querySelector('.subtab-btn[data-admintab="manage"]').click();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('door-cam-btn').onclick = startDoorScanner;
  document.getElementById('door-cam-stop').onclick = stopDoorScanner;
  document.getElementById('door-venue-filter').onchange = () => {
    loadDoorRecent();
    const q = document.getElementById('door-query').value.trim();
    if (q) document.getElementById('door-lookup-form').dispatchEvent(new Event('submit'));
  };

  document.getElementById('door-lookup-form').onsubmit = async (e) => {
    e.preventDefault();
    const q = document.getElementById('door-query').value.trim();
    if (!q) return;
    try {
      const { results } = await api(`/api/door/lookup?q=${encodeURIComponent(q)}`);
      const wrap = document.getElementById('door-results');
      const gateClub = document.getElementById('door-venue-filter')?.value || '';
      if (!results.length) {
        wrap.innerHTML = `<div class="muted">No passes matched "${esc(q)}".</div>`;
        return;
      }
      wrap.innerHTML = results
        .map((b) => {
          const wrongVenue = gateClub && b.club_name.toUpperCase() !== gateClub.toUpperCase();
          const verdict = wrongVenue
            ? { text: `WRONG VENUE · THIS PASS IS FOR ${b.club_name}`, color: '#fcd34d', border: '#f59e0b' }
            : b.status === 'confirmed'
            ? { text: 'VALID FOR ENTRY', color: '#6ee7b7', border: '#10b981' }
            : b.status === 'checked_in'
            ? { text: `ALREADY USED · CHECKED IN ${b.checked_in_at ? formatDateTimeUtc(b.checked_in_at) : 'AT GATE'}`, color: '#fca5a5', border: '#ef4444' }
            : b.status === 'pending'
            ? { text: 'PENDING HOST APPROVAL', color: '#fcd34d', border: '#f59e0b' }
            : { text: 'CANCELLED · DO NOT ADMIT', color: '#fca5a5', border: '#ef4444' };

          return `
          <div class="door-result-card" style="border-left-color:${verdict.border};">
            <div>
              <div style="font-size:0.75rem;font-weight:800;letter-spacing:0.06em;color:${verdict.color};margin-bottom:0.25rem;">
                ${esc(verdict.text)}
              </div>
              <code>${esc(b.booking_code)}</code> · <strong>${esc(b.primary_guest_name)}</strong> (${b.party_size} guest/s)
              <div class="muted">${esc(b.club_name)} (${esc(formatDatePretty(b.event_date))}) — ${esc(b.tier_name)} · Cutoff: ${esc(b.cutoff_time ? formatTime12h(b.cutoff_time) : 'None')}</div>
              <div class="muted">Guests: ${esc((b.guest_names || []).join(', '))}</div>
            </div>
            <div style="display:flex;gap:0.5rem;align-items:center;">
              <span class="status-badge status-${esc(b.status)}">${esc(b.status.replace('_', ' '))}</span>
              ${
                b.status === 'confirmed' && !wrongVenue
                  ? `<button class="btn btn-primary btn-sm door-checkin-btn" data-code="${esc(b.booking_code)}">Check In Now</button>`
                  : ''
              }
            </div>
          </div>`;
        })
        .join('');

      wrap.querySelectorAll('.door-checkin-btn').forEach((btn) => {
        btn.onclick = () => performDoorCheckin(btn.dataset.code);
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('refresh-passes-btn').onclick = loadMyPasses;
  document.getElementById('refresh-door-btn').onclick = loadDoorRecent;

  updateIstClocks();
  setInterval(() => {
    updateIstClocks();
    if (state.currentView === 'events' && state.events.length) renderEventsGrid();
  }, 30000);

  await initAuth();
  await loadEvents();
});
