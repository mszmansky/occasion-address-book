import { createAuth } from './auth.js';
import {
  addressLines, addressProblem, envelopeName, isMailable, sortKey, LABEL_SHEETS, ENVELOPES, ENVELOPE_GROUPS, INVITE_MEDIA, invitePages, inviteLayout, usedEnvelopes, LABEL_GROUPS, usedLabels,
} from './print-core.js';
import { activeCount, emptyFilter, filterChips, filterOptions, matchesFilter } from './filter-core.js';
import {
  parseCsv, FIELDS, guessMapping, looksLikeHeader, buildHouseholds, householdsToCsv, splitFirstNames, splitMembers,
  defaultFormalName, householdLastName, effectiveFormalName, peopleWithHouseholdContact, formatPhone, findExistingHousehold, mergeHousehold,
} from './csv-core.js';
import { LABEL_CSS, LABEL_FONT_LINK, LABEL_STYLES, LABEL_THEMES, fitLabel, labelStyle, loadLabelFonts, renderReturnLabel } from './label-styles.js';
import { envelopesHtml, labelSheetsHtml } from './print-sheets.js';
import { addressBookReport, addressChecklist, paginateReport } from './report.js';
import { householdToVcard, fileBaseName, parseVcards, contactsToHouseholds } from './vcard-core.js';
import { FLOURISHES, drawFlourish, flourishByLabel } from './ornaments.js';
import {
  BORDERS, FONTS, FIELDS as DESIGN_FIELDS, DESIGN_DEFAULTS, borderByKey, fieldValues, fontByKey, fontLink, isFreeDesign, renderDesign, starterHtml,
} from './design-core.js';
import { ROW_LAYOUTS, cqwToPt, ptToCqw, freeHtml, cardShape } from './layout-core.js';
import { createRowsEditor, LAYOUT_ICON } from './designer-rows.js';
import { createFreeEditor } from './designer-free.js';
import { TEMPLATES, TEMPLATE_THEMES, artFile, artSize, artSvg, templateById, templateDesign } from './invite-templates.js';
import { CARD_MEDIA, CARD_TEMPLATES, CARD_THEMES, cardArtSize, cardArtSvg, cardDesign, cardSideLayout, cardTemplateById } from './card-templates.js';

const cfg = window.APP_CONFIG ?? {};
const root = document.getElementById('root');
const modal = document.getElementById('modal');
const toastEl = document.getElementById('toast');
const confirmEl = document.getElementById('confirm-modal'); // the app's own confirmation dialog (opens on top of other dialogs)
const APP_NAME = 'Occasions Address Book';

if (!cfg.apiUrl || !cfg.region || !cfg.userPoolId || !cfg.userPoolClientId) {
  root.innerHTML = '<p class="boot">Missing config.js. Run scripts/deploy.sh, or copy config.example.js to config.js for local testing.</p>';
  throw new Error('APP_CONFIG missing');
}

// Amazon Cognito, called straight from the browser (auth.js); accounts are by invitation.
const auth = createAuth(cfg);

const REMEMBER_KEY = 'oab.email';
const rememberedEmail = () => { try { return localStorage.getItem(REMEMBER_KEY) || ''; } catch { return ''; } };
function rememberEmail(email) {
  try { if (email) localStorage.setItem(REMEMBER_KEY, email); else localStorage.removeItem(REMEMBER_KEY); } catch { /* storage blocked */ }
}

// Cards or Labels: print and track who was mailed. Invitations: the same, plus a designed invitation
// to print. Emails: a designed email sent to chosen people. ("other" from earlier versions = cards.)
const KIND_LABEL = { card: 'Cards or Labels', invite: 'Invitations', email: 'Emails' };
const KIND_PILL = { card: 'due-soon', invite: 'ok', email: 'info' };
const kindOf = (o) => (KIND_LABEL[o?.kind] ? o.kind : 'card');
const isEmailKind = (o) => kindOf(o) === 'email';
const INVITE_BATCH = 25;

const state = {
  session: null, pendingEmail: null, books: [], bookId: '', authMode: 'signin', showLanding: true, authMsg: '', authErr: '', authEmail: rememberedEmail(),
  me: null, households: [], occasions: [], loading: true,
  selecting: false, selected: new Set(), // the Address book's select mode and the households picked in it
  view: 'people',                 // 'people' | 'occasions' | 'admin'
  occasionId: null, occ: null,    // open occasion: { occasion, tags }
  search: '',
  filters: { people: emptyFilter(), occ: emptyFilter() }, // the Filter panel, per screen
  occFilter: 'all', occSearch: '',
};

// Links in the account emails (the invitation with its temporary password, and "shared their address
// book") end in #signin=<email>: the app opens straight to Sign in with that email filled in. It's in
// the # part, which browsers never send to a server, so it stays out of logs; the link is removed
// from the address bar right away.
const linkEmail = (() => {
  const m = /^#signin=(.+)$/.exec(window.location.hash);
  if (!m) return '';
  let email = '';
  try { email = decodeURIComponent(m[1]).trim().toLowerCase(); } catch { /* malformed */ }
  try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch { /* leave it */ }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '';
  state.authEmail = email;
  state.showLanding = false;
  return email;
})();

// ---------- utils ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const val = (v) => (v === undefined || v === null ? '' : esc(v));
const fmtDate = (iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => (iso
  ? new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-US', { ...opts, ...(iso.length === 10 ? { timeZone: 'UTC' } : {}) }) : '');
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const hhById = () => new Map(state.households.map((h) => [h.id, h]));
const allEmails = (h) => [...new Set([...(h.emails ?? []), ...(h.members ?? []).map((m) => m.email)].filter(Boolean))];
const allGroups = () => [...new Set(state.households.flatMap((h) => h.groups ?? []))].sort((a, b) => a.localeCompare(b));
const peopleNames = (h) => (h.members ?? []).map((m) => [m.firstName, m.lastName].filter(Boolean).join(' ')).join(', ');
const PENCIL = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M10.6 2.6a1.6 1.6 0 0 1 2.3 0l.5.5a1.6 1.6 0 0 1 0 2.3L6 12.8l-3.3.8.8-3.3 7.1-7.7zM9.5 3.8l2.7 2.7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const MAIL = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="m2.5 4.5 5.5 4 5.5-4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
// Admin account buttons (the same icons as the other apps).
const REFRESH_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M12.25 1.75v2.9h-2.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BAN_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3.8 12.2l8.4-8.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const ENABLE_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.4 8.2l1.8 1.8 3.4-3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// A bigger trash can for the Delete buttons (red: .del-btn).
const TRASH_BTN = '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true"><path d="M2.5 4h11M6.5 4V2.75c0-.4.3-.75.75-.75h1.5c.4 0 .75.35.75.75V4M4 4l.6 9.1c.05.5.45.9 1 .9h4.8c.55 0 .95-.4 1-.9L12 4M6.75 6.75v4.5M9.25 6.75v4.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TRASH = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M2.5 4h11M6.5 4V2.75c0-.4.3-.75.75-.75h1.5c.4 0 .75.35.75.75V4M4 4l.6 9.1c.05.5.45.9 1 .9h4.8c.55 0 .95-.4 1-.9L12 4M6.75 6.75v4.5M9.25 6.75v4.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BOOK_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 2.75A1.75 1.75 0 0 1 4.75 1h7.5c.41 0 .75.34.75.75v10.5a.75.75 0 0 1-.75.75H4.75a.75.75 0 0 0 0 1.5H13M3 2.75v10.5A1.75 1.75 0 0 0 4.75 15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 4.5h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const REQUIRED = '<span class="req" aria-hidden="true" title="Required">*</span>';
// The standard share icon: a box with an arrow coming up out of it.
const SHARE_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 1.75v8.5M5.25 4.5 8 1.75l2.75 2.75M5.5 6.5H4.25c-.7 0-1.25.55-1.25 1.25v5.5c0 .7.55 1.25 1.25 1.25h7.5c.7 0 1.25-.55 1.25-1.25v-5.5c0-.7-.55-1.25-1.25-1.25H10.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Duplicate: a page with a copy behind it and an arrow over the top (thin lines).
const DUPLICATE_ICON = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">'
  + '<rect x="8.6" y="8.8" width="8.4" height="9.2" rx=".9"/><path d="M12.4 12.2h2.6M12.4 14.2h2.6M12.4 16.2h2.6"/>'
  + '<rect x="2.6" y="5.6" width="8.4" height="9.2" rx=".9" fill="var(--surface, #fff)"/><path d="M4.6 8.6h4.4M4.6 10.6h4.4M4.6 12.6h4.4"/>'
  + '<path d="M5.8 4.2C7 1.6 12.6 1.3 14.4 6.4"/><path d="M12.6 5.4l1.9 1.7 1.3-2.2"/></svg>';
const PRINT_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4.5 6V1.75h7V6M4.5 11.5H3A1.25 1.25 0 0 1 1.75 10.25V7.25C1.75 6.56 2.31 6 3 6h10c.69 0 1.25.56 1.25 1.25v3c0 .69-.56 1.25-1.25 1.25h-1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M4.5 9.25h7v5h-7z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="12" cy="8" r=".75" fill="currentColor"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BRUSH = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M13.6 2.4a1.4 1.4 0 0 0-2 0L6.8 7.2l2 2 4.8-4.8a1.4 1.4 0 0 0 0-2zM6 8.4c-1.4 0-2.4 1-2.4 2.4 0 .9-.5 1.6-1.6 2 .7.6 1.6.8 2.4.8 2 0 3.2-1.3 3.2-3.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const CHEVRON = '<svg class="chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const LOGO = '<img class="logo" src="icon-192.png" width="64" height="64" alt="">';

// Access to the address book in use: your own, or one shared with you (edit or view only).
const canEdit = () => state.me?.book?.canEdit !== false;
const isOwner = () => !state.me?.book || state.me.book.role === 'owner';
const ROLE_LABEL = { edit: 'Can edit', view: 'View only' };

// ----- address books: your own, plus any shared with you; the open one is remembered on this device -----
const BOOK_KEY = 'oab.book';
const storedBook = () => { try { return localStorage.getItem(BOOK_KEY) || ''; } catch { return ''; } };
function storeBook(id) { try { if (id) localStorage.setItem(BOOK_KEY, id); else localStorage.removeItem(BOOK_KEY); } catch { /* storage blocked */ } }
const ownBookId = () => state.session?.user?.sub ?? '';
const bookLabel = (b) => (b.own ? 'My address book' : `${b.ownerName || b.ownerEmail}'s`);
const currentBook = () => state.books.find((b) => b.id === (state.bookId || ownBookId())) ?? state.books[0];
state.bookId = storedBook();

function bookSwitcher() {
  if (state.books.length < 2) return '';
  const cur = currentBook();
  return `<div class="book-menu">
    <button type="button" class="book-chip" data-action="toggle-book-menu" aria-haspopup="menu" aria-expanded="false" aria-controls="book-menu-list" title="Switch address book">
      ${BOOK_ICON}<span class="book-name">${esc(bookLabel(cur))}</span>${cur.own ? '' : `<span class="pill ${cur.role === 'edit' ? 'ok' : 'unknown'}">${ROLE_LABEL[cur.role]}</span>`}${CHEVRON}
    </button>
    <div class="menu" id="book-menu-list" role="menu" hidden>
      <div class="menu-label">Address books</div>
      ${state.books.map((b) => `<button type="button" role="menuitemradio" aria-checked="${b.id === cur.id}" data-action="switch-book" data-id="${b.own ? '' : esc(b.id)}">
        <span class="check-mark">${b.id === cur.id ? '✓' : ''}</span>
        <span class="book-item"><span>${esc(bookLabel(b))}</span><span class="small muted">${b.own ? 'Only you, plus anyone you share it with' : `${ROLE_LABEL[b.role]} · shared by ${esc(b.ownerEmail)}`}</span></span>
      </button>`).join('')}
    </div>
  </div>`;
}

function setBookMenu(open) {
  const btn = document.querySelector('.book-chip');
  const menu = document.getElementById('book-menu-list');
  if (!btn || !menu) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}

async function switchBook(id) {
  setBookMenu(false);
  if ((id || '') === (state.bookId || '')) return;
  state.bookId = id || '';
  storeBook(state.bookId);
  Object.assign(state, { occasionId: null, occ: null, households: [], occasions: [], search: '', filters: { people: emptyFilter(), occ: emptyFilter() } });
  closeFilterPanel();
  await loadAll();
  window.scrollTo(0, 0);
}

/**
 * Asks before doing something, in the app's own style. Resolves true for the confirm button, false
 * for Cancel, Escape or a click outside.
 *   askConfirm({ title, text, ok: 'Move to Trash', danger: true })
 */
function askConfirm({ title, text = '', ok = 'OK', cancel = 'Cancel', danger = false, strict = false }) {
  return new Promise((resolve) => {
    confirmEl.innerHTML = `<form method="dialog" class="confirm-box">
      <h2 id="confirm-title">${esc(title)}</h2>
      ${text ? `<p id="confirm-text">${esc(text)}</p>` : ''}
      <div class="confirm-buttons">
        <button type="submit" value="no" class="btn">${esc(cancel)}</button>
        <button type="submit" value="yes" class="btn ${danger ? 'danger-solid' : 'primary'}" data-confirm-ok>${esc(ok)}</button>
      </div>
    </form>`;
    const done = (yes) => { confirmEl.onclose = null; if (confirmEl.open) confirmEl.close(); resolve(yes); };
    confirmEl.onclose = () => done(confirmEl.returnValue === 'yes');
    confirmEl.onclick = (e) => { if (e.target === confirmEl && !strict) done(false); }; // the backdrop
    confirmEl.oncancel = (e) => { if (strict) e.preventDefault(); }; // strict: only the buttons answer
    confirmEl.returnValue = '';
    confirmEl.showModal();
    confirmEl.querySelector('[data-confirm-ok]').focus();
  });
}

function toast(msg, isErr = false) {
  toastEl.textContent = msg;
  toastEl.className = `show${isErr ? ' err' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { toastEl.className = ''; }, isErr ? 7000 : 3000);
}

async function api(path, { method = 'GET', body } = {}) {
  const session = await auth.getSession();
  if (!session) throw new Error('Please sign in again');
  const token = session.idToken; // the API checks Cognito ID tokens (they carry the email)
  let res;
  try {
    res = await fetch(`${cfg.apiUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(state.bookId && state.bookId !== session.user?.sub ? { 'x-book': state.bookId } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // The browser's own wording ("Load failed", "Failed to fetch") means no answer came back at all.
    throw new Error(navigator.onLine === false ? "You're offline. Check your connection and try again." : "Couldn't reach the server. Try again in a moment.");
  }
  const json = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (res.status === 401) {
    await auth.signOut();
    throw new Error(json?.error ?? 'Please sign in again');
  }
  if (res.status === 403 && json?.code === 'book_gone') {
    // That book was unshared (or never was): back to your own.
    state.bookId = ''; storeBook('');
    setTimeout(() => { toast(json.error, true); loadAll(); }, 0);
  }
  if (!res.ok) throw Object.assign(new Error(json?.error ?? `Request failed (${res.status})`), { status: res.status, data: json });
  return json;
}

// Disables a button while its work runs; aria-busy gives it the "working" cursor until it's done.
async function withBusy(btn, fn) {
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  try { return await fn(); } catch (e) { modalError(e.message) || toast(e.message, true); return undefined; } finally {
    if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
  }
}

// ---------- auth ----------
const AUTH_TITLES = {
  signin: ['Sign in', 'Keep addresses up to date and print labels and envelopes for every occasion.'],
  mfa: ['Two-step verification', 'Enter the 6-digit code from your authenticator app.'],
  newpassword: ['Choose your password', 'Welcome! Choose the password you\'ll use from now on (at least 8 characters).'],
  reset: ['Reset password', 'We\'ll email you a code to set a new password.'],
  resetcode: ['Enter your code', 'Check your email for a 6-digit code, then choose a new password.'],
};

// ---------- landing page (signed out) ----------
// What visitors see before signing in: what the app does, and the way in. Accounts are by
// invitation, so the only action is Sign in.
function renderLanding() {
  root.innerHTML = `
  <div class="landing">
    <header class="ld-top">
      <div class="brand">${LOGO}<span>${APP_NAME}</span></div>
      <nav class="ld-nav"><a class="ld-link" href="help.html">Help</a><button class="btn" data-action="show-signin">Sign in</button></nav>
    </header>

    <section class="ld-hero">
      <div class="ld-hero-text">
        <h1>Every card and invitation, addressed and on its way.</h1>
        <p class="ld-lede">Keep all your addresses in one place, choose who you would like to include for each occasion, then print labels and envelopes or email a designed invitation.</p>
        <div class="ld-cta"><button class="btn primary lg" data-action="show-signin">Sign in</button>
          <span class="ld-note">Accounts are by invitation. Your invitation email has a temporary password.</span></div>
      </div>
      <div class="ld-envelope" aria-hidden="true">
        <div class="env">
          <div class="env-return">The Bennett Family<br>14 Cherry Lane<br>Evergreen Falls, MI 49001</div>
          <div class="env-stamp"><span>★</span></div>
          <svg class="env-postmark" viewBox="0 0 160 70"><circle cx="35" cy="35" r="27" fill="none" stroke="currentColor" stroke-width="2"/><text x="35" y="27" text-anchor="middle" font-size="6.4" fill="currentColor" font-family="IBM Plex Sans, sans-serif" font-weight="600">EVERGREEN</text><text x="35" y="36" text-anchor="middle" font-size="6.4" fill="currentColor" font-family="IBM Plex Sans, sans-serif" font-weight="600">FALLS MI</text><text x="35" y="47" text-anchor="middle" font-size="7" fill="currentColor" font-family="IBM Plex Sans, sans-serif">DEC 12</text><path d="M70 22c10-6 20 6 30 0s20 6 30 0 20 6 28 0M70 35c10-6 20 6 30 0s20 6 30 0 20 6 28 0M70 48c10-6 20 6 30 0s20 6 30 0 20 6 28 0" fill="none" stroke="currentColor" stroke-width="2"/></svg>
          <div class="env-to">Mr. and Mrs. John Smith<br>123 Maple Street<br>Willow Bend, MI 49002-1234</div>
        </div>
      </div>
    </section>

    <section class="ld-features" aria-label="What it does">
      <article class="ld-feature">
        <div class="ld-text"><h2>One address book for the whole family</h2>
          <p>Each household is one entry in the address book including its greetings, mailing address, the people in it with their email and phone, groups like Family or Neighbors, and notes. Bring in your old list from a spreadsheet, and search or filter it by group, city, state or ZIP.</p></div>
        <div class="ld-visual ld-hh">
          <div class="mini-card"><span class="mini-verified" title="Address verified"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6.2 10.3l2.5 2.5 5.1-5.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span><b>The Smith Family</b><span>Mr. and Mrs. John Smith</span><span>123 Maple Street<br>Willow Bend, MI 49002</span><span class="mini-chips"><i>Family</i><i>Christmas</i></span></div>
          <div class="mini-card"><b>The Jones Family</b><span>Bob and Carol</span><span>9 Elm Court<br>Cedar Hollow, MI 49003</span><span class="mini-chips"><i>Neighbors</i></span></div>
        </div>
      </article>
      <article class="ld-feature">
        <div class="ld-text"><h2>Pick who each occasion is for</h2>
          <p>Create an occasion, like Christmas cards 2026 or a graduation party, and tick the households it's for: one at a time, or everyone in a group or a town at once. Start next year's list from this year's, and see at a glance who has been mailed or emailed.</p></div>
        <div class="ld-visual"><div class="mini-occ">
          <div class="mo-head"><b>Christmas cards 2026</b><span>3 on the list · 1 mailed</span></div>
          ${[['The Smith Family', true, 'Mailed'], ['The Jones Family', true, ''], ['Grandma Rose', true, ''], ['The Lee Family', false, '']].map(([n, on, st]) => `<div class="mo-row${on ? ' on' : ''}"><span class="mo-box">${on ? '✓' : ''}</span><span>${n}</span>${st ? `<span class="mo-pill">${st}</span>` : ''}</div>`).join('')}
        </div></div>
      </article>
      <article class="ld-feature">
        <div class="ld-text"><h2>Labels and envelopes, ready to print</h2>
          <p>Choose who is part of an occasion and print various address labels, or envelope sizes with your return address. Start partway through a used label sheet so you don't waste labels. Also, mark everyone as mailed in case you add more households to the occasion later.</p></div>
        <div class="ld-visual"><div class="label-sheet">${Array.from({ length: 15 }, (_, i) => `<span class="lbl${i < 5 ? ' used' : ''}">${i < 5 ? '' : ['The Smith Family<br>123 Maple Street<br>Willow Bend, MI 49002', 'The Jones Family<br>9 Elm Court<br>Cedar Hollow, MI 49003', 'Grandma Rose<br>40 Lake Drive<br>Juniper Ridge, MI 49004'][i % 3]}</span>`).join('')}</div></div>
      </article>
      <article class="ld-feature">
        <div class="ld-text"><h2>Invitations and emails you design yourself</h2>
          <p>Choose fonts and colors, add your own pictures, borders and flourishes, and drop in each guest's greeting and the date, time and place. Print them on cards or on Avery 8387 postcards with each address on the back, or email them to just the people you pick.</p></div>
        <div class="ld-visual"><div class="mini-invite"><span class="mi-script">You're invited</span><span class="mi-flourish"></span><span>Dear John and Mary,</span><span>Holiday open house<br>Saturday, December 19 at 7:00 PM</span></div></div>
      </article>
      <article class="ld-feature">
        <div class="ld-text"><h2>Every address checked with the Post Office</h2>
          <p><b>Check address</b> looks an address up in the Post Office's own address data. It tidies the spelling, adds the ZIP+4, and catches a missing apartment number. Once an address is verified, its household gets a green check, and a filter shows you the ones still to check.</p></div>
        <div class="ld-visual"><div class="mini-verify">
          <div class="mv-head">${CHECK_ICON} <b>Confirmed: mail is delivered here.</b></div>
          <div class="mv-compare"><div><span>You entered</span>123 maple st<br>willow bend mi</div><div><span>Suggested</span>123 Maple St<br>Willow Bend, MI <span class="nw">49002-1234</span></div></div>
          <span class="mini-btns"><i class="yes">Use suggested address</i><i>Keep mine</i></span>
        </div></div>
      </article>
      <article class="ld-feature">
        <div class="ld-text"><h2>Addresses that stay up to date</h2>
          <p>Send a household a private link to confirm or correct their address. What they send back waits for you to accept, so nothing changes without you seeing it first.</p></div>
        <div class="ld-visual"><div class="mini-check"><b>Is this the right address for the Smith Family?</b><span>123 Maple Street<br>Willow Bend, MI 49002</span><span class="mini-btns"><i class="yes">Yes, that's right</i><i>No, update it</i></span></div></div>
      </article>
    </section>

    <section class="ld-more" aria-label="Also">
      <div><h3>Share your address book and occasions with others</h3><p>You choose who edits and who views and then everyone keeps their own book too.</p></div>
      <div><h3>The right person, the right greeting</h3><p>Email Mary alone with an invitation that still reads "Dear John and Mary".</p></div>
      <div><h3>Nothing lost by accident</h3><p>Deleted households and occasions wait in the Trash for 30 days.</p></div>
      <div><h3>Private by default</h3><p>Sign-in with an optional authenticator code, and automatic sign-out after 30 minutes away.</p></div>
    </section>

    <footer class="ld-foot"><span>${APP_NAME}</span><a class="ld-link" href="help.html">Help</a><a class="ld-link" href="privacy.html">Privacy</a><button class="link" data-action="show-signin">Sign in</button></footer>
  </div>`;
}

function renderAuth() {
  // Visitors who aren't signing in yet see the landing page first.
  if (state.showLanding && state.authMode === 'signin') return renderLanding();
  const m = AUTH_TITLES[state.authMode] ? state.authMode : 'signin';
  const field = {
    email: `<label>Email<input type="email" name="email" autocomplete="username" value="${val(state.authEmail)}" required></label>`,
    password: '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>',
    newPassword: '<label>New password<input type="password" name="password" minlength="8" autocomplete="new-password" required></label>'
      + '<label>Confirm new password<input type="password" name="confirmPassword" minlength="8" autocomplete="new-password" required></label>',
    code: '<label>Code<input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required class="mono code-input"></label>',
  };
  const fields = {
    signin: field.email + field.password
      + `<label class="check"><input type="checkbox" name="remember" ${rememberedEmail() ? 'checked' : ''}> Remember my email on this device</label>`,
    mfa: field.code,
    newpassword: '<div class="grid-2"><label>First name<input name="firstName" maxlength="60" autocomplete="given-name" required></label>'
      + '<label>Last name<input name="lastName" maxlength="60" autocomplete="family-name" required></label></div>' + field.newPassword,
    reset: field.email,
    resetcode: field.code + field.newPassword,
  }[m];
  const button = { signin: 'Sign in', mfa: 'Verify', newpassword: 'Save password', reset: 'Email me a code', resetcode: 'Save new password' }[m];
  const links = m === 'signin'
    ? '<button class="link" data-action="auth-mode" data-mode="reset">Forgot password?</button><a class="link" href="help.html">Help</a>'
    : '<button class="link" data-action="auth-mode" data-mode="signin">Back to sign in</button>';
  root.innerHTML = `
  <main class="auth"><div class="auth-card">
    <div class="brand">${LOGO}<span>${APP_NAME}</span></div>
    <h1>${AUTH_TITLES[m][0]}</h1>
    <p class="muted small" style="margin:0">${AUTH_TITLES[m][1]}</p>
    <form data-form="auth" data-mode="${m}" class="stack">
      ${fields}
      ${state.authErr ? `<p class="error">${esc(state.authErr)}</p>` : ''}
      ${state.authMsg ? `<p class="small" style="color:var(--ok)">${esc(state.authMsg)}</p>` : ''}
      <button class="btn primary" type="submit">${button}</button>
    </form>
    <div class="auth-links">${links}</div>
    ${m === 'signin' ? '<p class="small muted" style="margin:14px 0 0">Accounts are by invitation. Got an invitation email? Sign in with your email and the temporary password in it.</p>' : ''}
  </div></main>`;
  const first = root.querySelector('form input');
  (m === 'signin' && first?.value ? root.querySelector('[name=password]') : first)?.focus();
}

async function submitAuth(form) {
  const d = Object.fromEntries([...form.elements].filter((el) => el.name && el.type !== 'checkbox').map((el) => [el.name, el.value.trim()]));
  const mode = form.dataset.mode;
  state.authErr = ''; state.authMsg = '';
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  const go = (res) => {
    if (res?.step === 'mfa') state.authMode = 'mfa';
    if (res?.step === 'new_password') state.authMode = 'newpassword';
    return res?.done; // signed in: auth.onChange takes over
  };
  try {
    if ((mode === 'newpassword' || mode === 'resetcode') && d.password !== d.confirmPassword) {
      throw new Error("The passwords don't match. Type them again.");
    }
    if (mode === 'signin') {
      state.authEmail = d.email;
      rememberEmail(form.elements.remember?.checked ? d.email : '');
      if (go(await auth.signIn(d.email, form.elements.password.value))) return;
    } else if (mode === 'mfa') {
      if (go(await auth.answerMfa(d.code.replace(/\s/g, '')))) return;
    } else if (mode === 'newpassword') {
      const [firstName, lastName] = [d.firstName.trim(), d.lastName.trim()];
      if (!firstName || !lastName) throw new Error('Enter your first and last name.');
      state.newName = { firstName, lastName }; // saved to your profile once you're signed in
      if (go(await auth.setNewPassword(form.elements.password.value))) return;
    } else if (mode === 'reset') {
      state.authEmail = d.email;
      await auth.forgotPassword(d.email);
      state.authMode = 'resetcode';
      state.authMsg = `If ${d.email} has an account, a code is on its way.`;
    } else if (mode === 'resetcode') {
      await auth.confirmForgotPassword(state.authEmail, d.code.replace(/\s/g, ''), form.elements.password.value);
      state.authMode = 'signin';
      state.authMsg = 'Password changed. Sign in with your new password.';
    }
  } catch (e) {
    state.authErr = e.message;
    if (/sign in again/i.test(e.message)) state.authMode = 'signin';
  } finally {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
  }
  if (!state.session) renderAuth();
}

// ---------- data ----------
async function loadAll() {
  state.loading = true;
  render();
  try {
    state.books = (await api('/books')).books;
    if (state.bookId && !state.books.some((b) => b.id === state.bookId)) { state.bookId = ''; storeBook(''); }
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* unknown */ }
    const [me, hh, occ] = await Promise.all([api(`/me${tz ? `?tz=${encodeURIComponent(tz)}` : ''}`), api('/households'), api('/occasions')]);
    state.me = me;
    if (state.newName) { // from Choose your password, the first time you sign in
      try { state.me = await api('/me', { method: 'PUT', body: state.newName }); } catch (e) { toast(e.message, true); }
      state.newName = null;
    }
    if (me.settings?.idleMinutes) { try { localStorage.setItem(IDLE_KEY, String(me.settings.idleMinutes)); } catch { /* this visit only */ } }
    state.households = hh.households;
    state.occasions = occ.occasions;
    if (state.occasionId) await openOccasion(state.occasionId, { quiet: true });
  } catch (e) {
    toast(e.message, true);
  } finally {
    state.loading = false;
    render();
  }
}

async function refreshHouseholds() { state.households = (await api('/households')).households; }
async function refreshOccasions() { state.occasions = (await api('/occasions')).occasions; }

// ---------- keeping up with the other person ----------
// With a shared book, the other person's changes show up without reloading: the lists are fetched
// again when this window comes back into view and once a minute while it's open. The screen is
// redrawn only if something changed, and never while you're typing in a box or using a menu or the
// Filter panel (the change then shows on the next check). Open edit windows aren't touched; saving
// one that someone else changed meanwhile asks which version to keep.
let refreshing = false;
let lastRefresh = 0;
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function safeToRedraw() {
  const a = document.activeElement;
  const typing = a && a !== document.body && root.contains(a) && a.matches('input, textarea, select');
  const menuOpen = document.querySelector('.menu:not([hidden])');
  return !typing && !menuOpen && !filterPanelScope;
}
async function refreshQuietly({ force = false } = {}) {
  if (refreshing || !state.session || !state.me || document.hidden) return;
  if (!force && Date.now() - lastRefresh < 15_000) return;
  refreshing = true;
  lastRefresh = Date.now();
  try {
    const openId = state.view === 'occasions' ? state.occasionId : null;
    const [hh, occs, occ] = await Promise.all([
      api('/households'), api('/occasions'), openId ? api(`/occasions/${openId}`).catch(() => null) : null,
    ]);
    if (!state.session || state.occasionId !== openId && openId) return; // moved on meanwhile
    const changed = !sameJson(hh.households, state.households) || !sameJson(occs.occasions, state.occasions)
      || (openId && occ && !sameJson(occ, state.occ));
    if (!changed) return;
    if (!safeToRedraw()) { lastRefresh = 0; return; } // try again on the next check
    state.households = hh.households;
    state.occasions = occs.occasions;
    if (openId && occ) state.occ = occ;
    render();
  } catch { /* offline for a moment: the next check tries again */ } finally {
    refreshing = false;
  }
}
setInterval(() => refreshQuietly({ force: true }), 60_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshQuietly(); });
window.addEventListener('focus', () => refreshQuietly());

function upsertHousehold(h) {
  const i = state.households.findIndex((x) => x.id === h.id);
  if (i >= 0) state.households[i] = h; else state.households.push(h);
}

// ---------- layout ----------
function render() {
  if (!state.session) return renderAuth();
  const email = state.session.user?.email ?? '';
  const pending = state.households.filter((h) => h.pendingUpdate).length;
  filterPanelScope = null; // a full redraw removes an open Filter panel
  root.innerHTML = `
  <header class="topbar">
    <div class="brand">${LOGO}<span>${APP_NAME}</span></div>
    ${bookSwitcher()}
    <nav class="nav" aria-label="Sections">
      <button class="nav-tab" data-action="view" data-view="people" aria-current="${state.view === 'people'}">Address book${pending ? ` <span class="dot" title="${plural(pending, 'address update')} to review">${pending}</span>` : ''}</button>
      <button class="nav-tab" data-action="view" data-view="occasions" aria-current="${state.view === 'occasions'}">Occasions</button>
    </nav>
    <div class="actions">${userChip(email)}</div>
  </header>
  <main class="page">${state.loading && !state.me ? '<p class="boot">Loading your address book…</p>'
    : state.view === 'admin' ? renderAdmin() : state.view === 'people' ? renderPeople() : state.occasionId && state.occ ? renderOccasion() : renderOccasions()}</main>`;
  document.title = currentBook() && !currentBook().own ? `${bookLabel(currentBook())} · ${APP_NAME}` : APP_NAME;
  if (state.view === 'people') renderHouseholdList();
  if (state.view === 'occasions' && state.occasionId && state.occ) renderRecipientRows();
}

function initials(p, email) {
  const fromName = [p?.firstName, p?.lastName].filter(Boolean).map((x) => x[0]).join('');
  return (fromName || (email || '?')[0]).toUpperCase();
}

// The profile photo in a circle, or initials when there's no photo (same as Vehicle Maintenance).
// An uploaded photo wins; otherwise the person's Gravatar, and initials if they have none
// (Gravatar answers "not found", the picture removes itself and the initials show).
function avatarHtml(p, email, size) {
  const letters = `<span class="avatar avatar-initials" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px" aria-hidden="true">${esc(initials(p, email))}</span>`;
  if (p?.avatarUrl) return `<img class="avatar" src="${esc(p.avatarUrl)}" alt="" width="${size}" height="${size}">`;
  if (p?.gravatarUrl) {
    return `<span class="avatar-stack" style="width:${size}px;height:${size}px">${letters}<img class="avatar" src="${esc(p.gravatarUrl)}" alt="" width="${size}" height="${size}" referrerpolicy="no-referrer" onerror="this.remove()"></span>`;
  }
  return letters;
}

function userChip(email) {
  const p = state.me?.profile;
  const name = [p?.firstName, p?.lastName].filter(Boolean).join(' ');
  return `<div class="user-menu">
    <button type="button" class="user-chip" data-action="toggle-user-menu" aria-haspopup="menu" aria-expanded="false" aria-controls="user-menu-list">
      ${avatarHtml(p, email, 32)}
      <span class="user-text">${name ? `<span class="user-name">${esc(name)}</span>` : ''}<span class="user-email">${esc(email)}</span></span>
      ${CHEVRON}
    </button>
    <div class="menu" id="user-menu-list" role="menu" hidden>
      <button type="button" role="menuitem" data-action="settings">Settings</button>
      <button type="button" role="menuitem" data-action="trash">Trash</button>
      ${state.me?.isAdmin ? '<button type="button" role="menuitem" data-action="admin">Admin</button>' : ''}
      <hr>
      ${canEdit() ? '<button type="button" role="menuitem" data-action="import">Import…</button>' : ''}
      <button type="button" role="menuitem" data-action="export">Export…</button>
      <a role="menuitem" href="help.html" target="_blank" rel="noopener">Help</a>
      <a role="menuitem" href="privacy.html" target="_blank" rel="noopener">Privacy</a>
      <hr>
      <button type="button" role="menuitem" data-action="signout">Sign out</button>
    </div>
  </div>`;
}

function setUserMenu(open) {
  const btn = document.querySelector('.user-chip');
  const menu = document.getElementById('user-menu-list');
  if (!btn || !menu) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}

// ---------- address book ----------
function renderPeople() {
  const pending = state.households.filter((h) => h.pendingUpdate).length;
  if (!state.households.length && !isOwner()) {
    const b = state.me.book;
    return `<div class="panel empty"><h2>No households yet</h2>
      <p>${esc(b.ownerName || b.ownerEmail)}'s address book is empty so far.${canEdit() ? ' You can add the first household.' : ''}</p>
      ${canEdit() ? '<button class="btn primary" data-action="add-household">New Household</button>' : ''}</div>`;
  }
  if (!state.households.length) {
    return `<div class="panel empty">
      <h2>Start your address book</h2>
      <p>Add a household for each envelope you send: a family at one address, a couple, or one person. Then tag them for occasions like Christmas cards or a party, and print labels or envelopes.</p>
      ${canEdit() ? '<div class="row-gap"><button class="btn primary" data-action="add-household" title="New household (N)" aria-keyshortcuts="n">New Household</button><button class="btn" data-action="import">Import…</button></div>' : ''}
    </div>`;
  }
  return `
  <div class="page-head">
    <h1>Address book <span class="muted count">${plural(state.households.length, 'household')}</span></h1>
    <div class="actions">
      ${state.selecting ? `<span class="muted small" data-select-count>${state.selected.size} selected</span>` : ''}
      <button class="btn${state.selecting ? ' on' : ''}" data-action="select-mode" aria-pressed="${Boolean(state.selecting)}" title="${state.selecting ? 'Leave select mode' : 'Select households'}">${state.selecting ? 'Done' : 'Select'}</button>
      ${state.selecting && isOwner() ? selShareMenu() : ''}
      <button class="btn icon-only" data-action="print-book" title="Print the households shown" aria-label="Print the households shown" ${state.selecting ? 'disabled' : ''}>${PRINT_ICON}</button>
      ${canEdit() ? '<button class="btn primary" data-action="add-household" title="New household (N)" aria-keyshortcuts="n">New Household</button>' : ''}
    </div>
  </div>
  ${pending ? `<div class="notice"><span><b>${plural(pending, 'household')}</b> sent back ${pending === 1 ? 'an address' : 'addresses'} to review.</span>
    <button class="btn sm" data-action="pending-only">${state.filters.people.review ? 'Show everyone' : (pending === 1 ? 'Show it' : 'Show them')}</button></div>` : ''}
  <div class="filters">
    <input type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-input="search" placeholder="Search names, streets, cities, emails…" value="${val(state.search)}" aria-label="Search">
    ${filterButton('people')}
  </div>
  <div class="filter-chips" id="fchips-people">${filterChipsHtml('people')}</div>
  <div id="hh-list" class="hh-grid"></div>`;
}

function matchesSearch(h, q) {
  if (!q) return true;
  const a = h.address ?? {};
  const hay = [h.labelName, h.formalName, h.greeting, a.line1, a.line2, a.city, a.state, a.zip, h.phone, h.notes,
    ...(h.groups ?? []), ...allEmails(h), peopleNames(h)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

const byName = (a, b) => sortKey(a).localeCompare(sortKey(b)) || a.labelName.localeCompare(b.labelName);

// ---------- Filter (funnel button, panel, and chips for what's on) ----------
const FUNNEL = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2 3h12l-4.6 5.4v4.1L6.6 14V8.4L2 3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
let filterPanelScope = null; // 'people' (Address book) or 'occ' (an occasion's list) while the panel is open

function filterButton(scope) {
  const n = activeCount(state.filters[scope]);
  return `<div class="filter-wrap" data-filter-wrap="${scope}">
    <button type="button" class="btn filter-btn${n ? ' on' : ''}" data-action="filter-toggle" data-scope="${scope}" aria-haspopup="dialog" aria-expanded="${filterPanelScope === scope}" title="Filter">
      ${FUNNEL}<span>Filter</span>${n ? `<span class="filter-count">${n}</span>` : ''}
    </button>
  </div>`;
}

function filterChipsHtml(scope) {
  const chips = filterChips(state.filters[scope]);
  if (!chips.length) return '';
  return chips.map((c, i) => (c.remove
    ? `<span class="chip-tag"><span>${esc(c.label)}</span><button type="button" class="chip-x" data-action="filter-chip-remove" data-scope="${scope}" data-i="${i}" aria-label="Remove ${esc(c.label)}" title="Remove">×</button></span>`
    : `<span class="chip-tag plain"><span>${esc(c.label)}</span></span>`)).join('')
    + `<button type="button" class="link small" data-action="filter-clear" data-scope="${scope}">Clear all</button>`;
}

function setFilter(scope, patch) {
  state.filters[scope] = { ...state.filters[scope], ...patch };
  refreshFilterUI(scope);
}

// Re-draws the button badge, the chips and the list, without touching the search box or the open panel.
function refreshFilterUI(scope) {
  const wrap = document.querySelector(`[data-filter-wrap="${scope}"]`);
  if (wrap) {
    const n = activeCount(state.filters[scope]);
    const btn = wrap.querySelector('.filter-btn');
    btn.classList.toggle('on', Boolean(n));
    btn.querySelector('.filter-count')?.remove();
    if (n) btn.insertAdjacentHTML('beforeend', `<span class="filter-count">${n}</span>`);
  }
  const chips = document.getElementById(`fchips-${scope}`);
  if (chips) chips.innerHTML = filterChipsHtml(scope);
  if (scope === 'people') renderHouseholdList(); else renderRecipientRows();
  const panel = document.querySelector('.filter-panel');
  if (panel && filterPanelScope === scope) {
    panel.querySelector('[data-match-count]').textContent = matchSummary(scope);
    syncFilterPanel(panel, scope);
  }
}

function matchSummary(scope) {
  const n = state.households.filter((h) => matchesFilter(h, state.filters[scope])).length;
  return n === 1 ? '1 household matches' : `${plural(n, 'household')} match`;
}

function checklist(name, options, chosen, { search = false } = {}) {
  if (!options.length) return '<p class="muted small" style="margin:0">None yet</p>';
  const picked = new Set(chosen.map((v) => v.toLowerCase()));
  return `${search && options.length > 8 ? `<input type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" class="fp-search" data-fp-search="${name}" placeholder="Find…" aria-label="Find">` : ''}
    <div class="fp-list" data-fp-list="${name}">${options.map((o) => `<label class="check fp-opt" data-label="${esc(o.value.toLowerCase())}">
      <input type="checkbox" data-f="${name}" value="${esc(o.value)}" ${picked.has(o.value.toLowerCase()) ? 'checked' : ''}>
      <span>${esc(o.value)}</span><span class="fp-n">${o.count}</span></label>`).join('')}</div>`;
}

const radios = (name, value, choices) => `<div class="seg fp-seg" role="radiogroup">${choices.map(([v, l]) => `<label><input type="radio" name="fp-${name}" data-f="${name}" value="${v}" ${(value ?? '') === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;

function toggleFilterPanel(scope) {
  if (filterPanelScope === scope) { closeFilterPanel(); return; }
  closeFilterPanel();
  const wrap = document.querySelector(`[data-filter-wrap="${scope}"]`);
  if (!wrap) return;
  filterPanelScope = scope;
  const f = state.filters[scope];
  const o = filterOptions(state.households);
  wrap.insertAdjacentHTML('beforeend', `<div class="filter-panel" role="dialog" aria-label="Filter households">
    <div class="fp-body">
      <section><div class="fp-head"><h3>Groups</h3>${o.groups.length > 1 ? radios('groupMode', f.groupMode, [['any', 'Any'], ['all', 'All']]) : ''}</div>${checklist('groups', o.groups, f.groups)}</section>
      <section><h3>City</h3>${checklist('cities', o.cities, f.cities, { search: true })}</section>
      <section><h3>State</h3>${checklist('states', o.states, f.states, { search: true })}</section>
      <section><h3>ZIP starts with</h3><input type="text" class="fp-zip" data-f="zip" value="${val(f.zip)}" inputmode="numeric" maxlength="10"></section>
      <section><h3>Email</h3>${radios('email', f.email, [['', 'Any'], ['yes', 'Has email'], ['no', 'No email']])}</section>
      <section><h3>Mailing address</h3>${radios('address', f.address, [['', 'Any'], ['complete', 'Has one'], ['missing', 'Missing']])}
        <label class="check fp-under"><input type="checkbox" data-f="verified" ${f.verified ? 'checked' : ''}> Verified</label></section>
      <section><label class="check"><input type="checkbox" data-f="review" ${f.review ? 'checked' : ''}> Sent back an address to review</label></section>
    </div>
    <div class="fp-foot"><span class="small muted" data-match-count>${matchSummary(scope)}</span>
      <span class="fp-buttons"><button type="button" class="btn sm ghost" data-action="filter-clear" data-scope="${scope}">Clear all</button>
      <button type="button" class="btn sm primary" data-action="filter-done">Done</button></span></div>
  </div>`);
  wrap.querySelector('.filter-btn').setAttribute('aria-expanded', 'true');
}

// Ticks the boxes to match the filter (e.g. after a chip is removed while the panel is open).
function syncFilterPanel(panel, scope) {
  const f = state.filters[scope];
  for (const name of ['groups', 'cities', 'states']) {
    const on = new Set(f[name].map((v) => v.toLowerCase()));
    panel.querySelectorAll(`[data-f="${name}"]`).forEach((cb) => { cb.checked = on.has(cb.value.toLowerCase()); });
  }
  for (const name of ['groupMode', 'email', 'address']) panel.querySelectorAll(`[data-f="${name}"]`).forEach((r) => { r.checked = r.value === (f[name] ?? ''); });
  const rv = panel.querySelector('[data-f=review]'); if (rv) rv.checked = Boolean(f.review);
  const vf = panel.querySelector('[data-f=verified]'); if (vf) vf.checked = Boolean(f.verified);
  const zip = panel.querySelector('[data-f=zip]'); if (zip && document.activeElement !== zip) zip.value = f.zip ?? '';
}

function readFilterPanel(panel) {
  const vals = (name) => [...panel.querySelectorAll(`[data-f="${name}"]:checked`)].map((cb) => cb.value);
  const radio = (name) => panel.querySelector(`[data-f="${name}"]:checked`)?.value ?? '';
  return {
    groups: vals('groups'), groupMode: radio('groupMode') || 'any', cities: vals('cities'), states: vals('states'),
    zip: panel.querySelector('[data-f=zip]').value.trim(), email: radio('email'), address: radio('address'),
    verified: panel.querySelector('[data-f=verified]').checked,
    review: panel.querySelector('[data-f=review]').checked,
  };
}

function closeFilterPanel() {
  document.querySelector('.filter-panel')?.remove();
  document.querySelectorAll('.filter-btn[aria-expanded=true]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  filterPanelScope = null;
}

document.addEventListener('change', (e) => {
  const panel = e.target.closest?.('.filter-panel');
  if (panel && e.target.dataset.f && filterPanelScope) setFilter(filterPanelScope, readFilterPanel(panel));
});
document.addEventListener('input', (e) => {
  const panel = e.target.closest?.('.filter-panel');
  if (!panel) return;
  if (e.target.dataset.f === 'zip' && filterPanelScope) setFilter(filterPanelScope, readFilterPanel(panel));
  const list = e.target.dataset.fpSearch;
  if (list) {
    const q = e.target.value.trim().toLowerCase();
    panel.querySelectorAll(`[data-fp-list="${list}"] .fp-opt`).forEach((row) => { row.hidden = Boolean(q) && !row.dataset.label.includes(q); });
  }
});
document.addEventListener('mousedown', (e) => {
  if (filterPanelScope && !e.target.closest('.filter-panel, .filter-btn, .filter-chips')) closeFilterPanel();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && filterPanelScope && !modal.open && !confirmEl.open) { closeFilterPanel(); document.querySelector('.filter-btn')?.focus(); }
});

// The households the Address book shows: search and filters applied, by name.
const shownHouseholds = () => state.households
  .filter((h) => matchesSearch(h, state.search) && matchesFilter(h, state.filters.people))
  .sort(byName);

function renderHouseholdList() {
  const el = document.getElementById('hh-list');
  if (!el) return;
  const list = shownHouseholds();
  el.innerHTML = list.map(householdCard).join('') || '<p class="muted">No households match.</p>';
}

// Where an emailed address check stands: sent and waiting, no reply before the link expired, or
// confirmed in reply. Nothing once a newer edit or review has taken over.
function requestBadge(h) {
  const r = h.addressRequest;
  if (!r?.sentAt) return '';
  const day = (iso) => fmtDate(iso, { month: 'short', day: 'numeric' });
  const title = r.sentTo?.length ? ` title="Sent to ${esc(r.sentTo.join(', '))}"` : '';
  const confirmed = h.addressConfirmedAt && h.addressConfirmedAt >= r.sentAt;
  if (confirmed) return `<span class="pill ok"${title}>Address confirmed ${day(h.addressConfirmedAt)}</span>`;
  if (r.repliedAt) return '';
  if (Date.parse(r.expiresAt) < Date.now()) return `<span class="pill unknown"${title}>No reply to address check sent ${day(r.sentAt)}</span>`;
  return `<span class="pill info"${title}>Address check sent ${day(r.sentAt)}</span>`;
}

function householdCard(h) {
  const lines = addressLines('', h.address);
  const badges = [
    h.pendingUpdate ? '<span class="pill due-soon">New address to review</span>' : requestBadge(h),
    !isMailable(h.address) && `<span class="pill unknown">${esc(addressProblem(h.address))}</span>`,
  ].filter(Boolean).join('');
  const note = h.notes?.trim();
  const verified = h.addressVerifiedAt && isMailable(h.address);
  // Top-right corner, stacked: the note (click to read it), then the green check for a verified address.
  const corner = [
    note && `<span class="hh-note" data-action="show-note" data-note="${esc(note)}" title="Show note"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="10" cy="6.3" r="1.1" fill="currentColor"/><path d="M10 9v5.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span class="sr">Note: ${esc(note)}</span></span>`,
    verified && `<span class="hh-verified" title="Address verified ${esc(fmtDate(h.addressVerifiedAt))}"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6.2 10.3l2.5 2.5 5.1-5.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="sr">Address verified</span></span>`,
  ].filter(Boolean).join('');
  const sel = state.selecting && state.selected.has(h.id);
  return `<button class="hh-card${note ? ' has-note' : ''}${corner ? ' has-corner' : ''}${state.selecting ? ' selecting' : ''}${sel ? ' selected' : ''}" data-action="${state.selecting ? 'select-household' : 'edit-household'}" data-id="${esc(h.id)}"${state.selecting ? ` aria-pressed="${sel}"` : ''}>
    ${state.selecting ? `<span class="hh-select" aria-hidden="true">${sel ? '<svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="9" fill="currentColor"/><path d="M6 10.4l2.6 2.6 5.3-5.5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '<svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>'}</span>` : ''}
    ${corner ? `<span class="hh-corner">${corner}</span>` : ''}
    <span class="hh-name">${esc(h.labelName)}</span>
    ${effectiveFormalName(h) ? `<span class="small muted">${esc(effectiveFormalName(h))}</span>` : ''}
    <span class="hh-addr">${lines.map(esc).join('<br>') || '<span class="muted">—</span>'}</span>
    ${peopleNames(h) ? `<span class="small">${esc(peopleNames(h))}</span>` : ''}
    ${allEmails(h).length ? `<span class="small muted hh-email">${MAIL} ${esc(allEmails(h).join(', '))}</span>` : ''}
    ${(h.groups ?? []).length || badges ? `<span class="chips">${badges}${(h.groups ?? []).map((g) => `<span class="chip">${esc(g)}</span>`).join('')}</span>` : ''}
  </button>`;
}

// ---------- Trash: deleted households and occasions, kept 30 days ----------
const TRASH_DAYS = 30;
const daysLeft = (iso) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));

async function trashModal() {
  let res;
  try { res = await api('/trash'); } catch (e) { toast(e.message, true); return; }
  const items = res.items;
  const row = (t) => {
    const left = daysLeft(t.expiresAt);
    return `<div class="trash-row">
      <span class="pill ${t.type === 'household' ? 'unknown' : 'due-soon'}">${t.type === 'household' ? 'Household' : 'Occasion'}</span>
      <div class="trash-what"><div class="trash-name">${esc(t.name)}</div>
        <div class="small muted">${[t.detail, `Deleted ${fmtDate(t.deletedAt)}${t.deletedBy && t.deletedBy !== state.session?.user?.email ? ` by ${esc(t.deletedBy)}` : ''}`].filter(Boolean).map(esc).join(' · ')}</div></div>
      <span class="small ${left <= 3 ? 'trash-soon' : 'muted'}">${left === 0 ? 'Deleted today' : `${plural(left, 'day')} left`}</span>
      ${canEdit() ? `<span class="trash-actions"><button type="button" class="btn sm" data-action="trash-restore" data-type="${t.type}" data-id="${esc(t.id)}" data-name="${esc(t.name)}">Restore</button>
        <button type="button" class="btn sm ghost del-btn" data-action="trash-forever" data-type="${t.type}" data-id="${esc(t.id)}" data-name="${esc(t.name)}" title="Delete forever" aria-label="Delete ${esc(t.name)} forever">${TRASH}</button></span>` : ''}
    </div>`;
  };
  openModal('Trash', items.length
    ? `<div class="trash-list">${items.map(row).join('')}</div>`
    : '<p class="muted" style="margin:0">The Trash is empty.</p>', {
    form: 'trash',
    wide: true,
    foot: `<div>${items.length && canEdit() ? '<button type="button" class="btn danger" data-action="trash-empty">Empty trash</button>' : ''}</div>
      <div class="right"><button type="button" class="btn" data-action="close">Close</button></div>`,
  });
}

async function restoreFromTrash(btn) {
  const { type, id, name } = btn.dataset;
  await withBusy(btn, async () => {
    const res = await api(`/trash/${type}/${encodeURIComponent(id)}/restore`, { method: 'POST' });
    if (type === 'household') upsertHousehold(res.household); else await refreshOccasions();
    if (state.occasionId) await openOccasion(state.occasionId, { quiet: true });
    toast(type === 'household'
      ? `${name} restored${res.relinked ? `, back on ${plural(res.relinked, 'occasion list')}` : ''}`
      : `"${name}" restored${res.relinked ? ` with ${plural(res.relinked, 'household')} on its list` : ''}`);
    render();
    await trashModal();
  });
}

// ---------- note bubble (the "i" on a card) ----------
let noteTip = null;
function hideNoteTip() {
  noteTip?.remove();
  noteTip = null;
}
function showNoteTip(icon) {
  const again = noteTip?.dataset.for === icon.closest('[data-id]')?.dataset.id;
  hideNoteTip();
  if (again) return; // a second click on the same "i" closes it
  noteTip = document.createElement('div');
  noteTip.className = 'note-tip';
  noteTip.setAttribute('role', 'tooltip');
  noteTip.dataset.for = icon.closest('[data-id]')?.dataset.id ?? '';
  noteTip.textContent = icon.dataset.note;
  document.body.appendChild(noteTip);
  // Below the icon, right edges aligned, kept inside the window.
  const r = icon.getBoundingClientRect();
  const w = noteTip.offsetWidth;
  const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
  let top = r.bottom + 6;
  if (top + noteTip.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - noteTip.offsetHeight - 6);
  noteTip.style.left = `${left}px`;
  noteTip.style.top = `${top}px`;
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideNoteTip(); setBookMenu(false); }
  // N on the Address book screen: new household. Not while typing, with a dialog open, or with Cmd/Ctrl/Alt.
  if (e.key.toLowerCase() === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat
    && state.session && state.view === 'people' && !modal.open && canEdit()
    && !e.target.closest?.('input, textarea, select, [contenteditable]')) {
    e.preventDefault();
    hideNoteTip();
    setUserMenu(false);
    householdModal();
  }
});
window.addEventListener('scroll', hideNoteTip, true);
window.addEventListener('resize', hideNoteTip);

// ---------- modal ----------
function openModal(title, body, { form, foot = '', wide = false, head = '', base = '' } = {}) {
  modal.style.width = wide === 'xl' ? 'min(980px, calc(100vw - 32px))' : wide ? 'min(760px, calc(100vw - 32px))' : '';
  modal.innerHTML = `<form data-form="${form}" data-base="${esc(base)}" novalidate>
    <div class="modal-head"><h2>${title}</h2><div class="head-actions">${head}<button type="button" class="btn ghost sm" data-action="close" aria-label="Close">✕</button></div></div>
    <div class="modal-body stack">${body}<p class="error" data-error hidden></p></div>
    <div class="modal-foot">${foot}</div>
  </form>`;
  if (!modal.open) modal.showModal();
  (modal.querySelector('[autofocus]') ?? modal.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea'))?.focus();
}
const closeModal = () => modal.close();
function modalError(msg) {
  const el = modal.open ? modal.querySelector('[data-error]') : null;
  if (!el) return false;
  el.textContent = msg; el.hidden = !msg;
  if (msg) el.scrollIntoView({ block: 'nearest' });
  return true;
}

const addressFields = (a = {}, prefix = '') => `
  <label>Street address<input name="${prefix}line1" value="${val(a.line1)}" autocomplete="off" maxlength="120"></label>
  <label>Apt, suite, unit<input name="${prefix}line2" value="${val(a.line2)}" autocomplete="off" maxlength="120"></label>
  <div class="grid-3">
    <label>City<input name="${prefix}city" value="${val(a.city)}" autocomplete="off" maxlength="80"></label>
    <label>State<input name="${prefix}state" value="${val(a.state)}" autocomplete="off" maxlength="40"></label>
    <label>ZIP<input name="${prefix}zip" value="${val(a.zip)}" autocomplete="off" maxlength="20" inputmode="numeric"></label>
  </div>
  <label>Country <span class="muted">(leave blank for the US)</span><input name="${prefix}country" value="${val(a.country)}" autocomplete="off" maxlength="60"></label>`;

const readAddress = (form, prefix = '') => Object.fromEntries(['line1', 'line2', 'city', 'state', 'zip', 'country']
  .map((k) => [k, form.elements[`${prefix}${k}`]?.value.trim() ?? '']));

// The default contact: the person ticked, else the first person with an email (ticked on screen too).
function defaultPerson(members = []) {
  const withEmail = members.filter((m) => m.email);
  return withEmail.find((m) => m.primary) ?? withEmail[0] ?? null;
}
function withDefaultShown(members) {
  const d = defaultPerson(members);
  return members.map((m) => ({ ...m, primary: m === d }));
}

function memberRow(m = {}) {
  return `<div class="member-row" data-member data-id="${val(m.id)}">
    <input data-m="firstName" placeholder="First name" value="${val(m.firstName)}" aria-label="First name" maxlength="60">
    <input data-m="lastName" placeholder="Last name" value="${val(m.lastName)}" aria-label="Last name" maxlength="60">
    <input data-m="email" type="email" placeholder="Email" value="${val(m.email)}" aria-label="Email" maxlength="254">
    <input data-m="phone" type="tel" placeholder="Phone" value="${val(m.phone)}" aria-label="Phone" maxlength="30">
    <label class="default-cell" title="Default contact"><input type="checkbox" data-m="primary" ${m.primary ? 'checked' : ''} aria-label="Default contact"></label>
    <button type="button" class="btn ghost sm" data-action="remove-member" aria-label="Remove person">✕</button>
  </div>`;
}

// ----- Groups: one rounded chip per group with an ×, a box to add more, and suggestions from the groups in use -----
const groupChip = (g) => `<span class="chip-tag" data-chip="${esc(g)}"><span>${esc(g)}</span><button type="button" class="chip-x" data-action="chip-remove" aria-label="Remove ${esc(g)}" title="Remove">×</button></span>`;

function groupChipsField(groups) {
  return `<div class="chip-input" data-chips>
    ${groups.map(groupChip).join('')}
    <input type="text" class="chip-text" data-chip-text maxlength="40" autocomplete="off" placeholder="Add group"
      role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="group-suggest" aria-labelledby="groups-label">
    <div class="chip-suggest" id="group-suggest" role="listbox" hidden></div>
  </div>`;
}

const groupValues = (root) => {
  const box = root.querySelector('[data-chips]');
  if (!box) return [];
  addTypedGroup(box); // a group typed but not yet entered still counts when saving
  return [...box.querySelectorAll('[data-chip]')].map((c) => c.dataset.chip);
};

function addGroupChip(box, raw) {
  const name = String(raw ?? '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return;
  const have = [...box.querySelectorAll('[data-chip]')].map((c) => c.dataset.chip.toLowerCase());
  if (have.includes(name.toLowerCase())) return;
  if (have.length >= 20) { toast('At most 20 groups per household', true); return; }
  // Reuse the spelling of an existing group ("family" becomes "Family").
  const known = allGroups().find((g) => g.toLowerCase() === name.toLowerCase()) ?? name;
  box.querySelector('[data-chip-text]').insertAdjacentHTML('beforebegin', groupChip(known));
  box.querySelector('[data-chip-text]').placeholder = 'Add group';
}

function addTypedGroup(box) {
  const input = box.querySelector('[data-chip-text]');
  if (input?.value.trim()) { addGroupChip(box, input.value); input.value = ''; }
  hideGroupSuggest(box);
}

function showGroupSuggest(box) {
  const input = box.querySelector('[data-chip-text]');
  const list = box.querySelector('.chip-suggest');
  const q = input.value.trim().toLowerCase();
  const have = new Set([...box.querySelectorAll('[data-chip]')].map((c) => c.dataset.chip.toLowerCase()));
  const matches = allGroups().filter((g) => !have.has(g.toLowerCase()))
    .filter((g) => !q || g.toLowerCase().includes(q))
    .sort((a, b) => (b.toLowerCase().startsWith(q) - a.toLowerCase().startsWith(q)) || a.localeCompare(b))
    .slice(0, 8);
  const exact = matches.some((g) => g.toLowerCase() === q) || have.has(q); // already a chip: nothing to add
  const items = [...matches.map((g) => ({ value: g, label: esc(g) })), ...(q && !exact ? [{ value: input.value.trim(), label: `Add "<b>${esc(input.value.trim())}</b>"`, isNew: true }] : [])];
  if (!items.length) return hideGroupSuggest(box);
  list.innerHTML = items.map((it, i) => `<div class="chip-option${it.isNew ? ' new' : ''}" role="option" id="group-opt-${i}" data-value="${esc(it.value)}" aria-selected="${i === 0 && q ? 'true' : 'false'}">${it.label}</div>`).join('');
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  return undefined;
}

function hideGroupSuggest(box) {
  const list = box?.querySelector('.chip-suggest');
  if (!list) return;
  list.hidden = true;
  list.innerHTML = '';
  box.querySelector('[data-chip-text]')?.setAttribute('aria-expanded', 'false');
}

function moveGroupHighlight(box, step) {
  const opts = [...box.querySelectorAll('.chip-option')];
  if (!opts.length) return;
  const cur = opts.findIndex((o) => o.getAttribute('aria-selected') === 'true');
  const next = cur < 0 ? (step > 0 ? 0 : opts.length - 1) : (cur + step + opts.length) % opts.length;
  opts.forEach((o, i) => o.setAttribute('aria-selected', String(i === next)));
  opts[next].scrollIntoView({ block: 'nearest' });
}

function onGroupKey(e) {
  const input = e.target;
  const box = input.closest('[data-chips]');
  const list = box.querySelector('.chip-suggest');
  const open = !list.hidden;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!open) showGroupSuggest(box);
    moveGroupHighlight(box, e.key === 'ArrowDown' ? 1 : -1);
  } else if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && input.value.trim())) {
    // Enter / comma / Tab add a chip (Enter never submits the form from here).
    const picked = open && box.querySelector('.chip-option[aria-selected=true]');
    if (!picked && !input.value.trim()) { if (e.key !== 'Tab') e.preventDefault(); return; }
    e.preventDefault();
    addGroupChip(box, picked ? picked.dataset.value : input.value);
    input.value = '';
    hideGroupSuggest(box);
  } else if (e.key === 'Backspace' && !input.value) {
    // Backspace in the empty box removes the last chip.
    const chips = box.querySelectorAll('[data-chip]');
    chips[chips.length - 1]?.remove();
    showGroupSuggest(box);
  } else if (e.key === 'Escape' && open) {
    e.preventDefault(); // close the suggestions, not the dialog
    e.stopPropagation();
    hideGroupSuggest(box);
  }
}

// The household editor's sections. All of them belong to one form, so Save keeps every tab's changes.
const HOUSEHOLD_TABS = [['greetings', 'Greetings'], ['address', 'Address'], ['people', 'People'], ['more', 'Groups & Notes']];

function householdTabs(active, { people = 0, pending = false } = {}) {
  return `<div class="tabs settings-tabs hh-tabs" role="tablist">${HOUSEHOLD_TABS.map(([id, label]) => `
    <button type="button" role="tab" class="tab" data-action="hh-tab" data-tab="${id}" aria-selected="${id === active}">${label}${
      id === 'people' && people ? `<span class="count">${people}</span>` : ''}${id === 'address' && pending ? '<span class="tab-dot" title="Address update to review"></span>' : ''}</button>`).join('')}</div>`;
}

const NEXT_BTN = '<button type="button" class="btn" data-action="hh-next">Next ›</button>';

function showHouseholdTab(id, { focus = true } = {}) {
  if (id === 'address') loadAddressChecks();
  const next = modal.querySelector('[data-action=hh-next]');
  if (next) next.hidden = id === HOUSEHOLD_TABS.at(-1)[0];
  modalError(''); // an old message would point at the wrong tab
  modal.querySelectorAll('[data-action=hh-tab]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === id)));
  modal.querySelectorAll('[data-hh-panel]').forEach((p) => { p.inert = p.dataset.hhPanel !== id; });
  if (focus) modal.querySelector(`[data-hh-panel="${id}"]`)?.querySelector('input:not([type=checkbox]):not([disabled]), textarea:not([disabled])')?.focus();
}

// ---------- address checks (Google Address Validation) ----------
// The app allows a number of checks a month for everyone; the API counts them and says how many are left.
// The button is hidden until address checks are set up, and disabled (no message) while the month's checks
// are used up; it turns itself back on when they're available again.
let addressChecks = null; // { enabled, remaining, availableAt, at }
let addressChecksTimer = null;

async function loadAddressChecks() {
  const box = modal.querySelector('[data-addr-check]');
  if (!box || !canEdit()) return;
  if (!addressChecks || Date.now() - addressChecks.at > 60_000) {
    try { addressChecks = { ...(await api('/address-check')).checks, at: Date.now() }; } catch { return; }
  }
  showAddressChecks();
}

function showAddressChecks() {
  const box = modal.querySelector('[data-addr-check]');
  if (!box) return;
  const c = addressChecks ?? {};
  box.hidden = !c.enabled;
  if (!c.enabled) return;
  const out = c.remaining <= 0;
  box.querySelector('[data-action=check-address]').disabled = out;
  // Turn the button back on when the month turns (timers can't wait longer than about 24 days).
  clearTimeout(addressChecksTimer);
  if (out && c.availableAt) {
    addressChecksTimer = setTimeout(() => { addressChecks = null; if (modal.open) loadAddressChecks(); }, Math.min(2 ** 31 - 1, Math.max(5_000, Date.parse(c.availableAt) - Date.now() + 2_000)));
  }
}

const ADDRESS_KEYS = ['line1', 'line2', 'city', 'state', 'zip'];
const sameAddress = (a, b) => ADDRESS_KEYS.every((k) => String(a[k] ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b[k] ?? '').trim().replace(/\s+/g, ' ').toLowerCase());
const CHECK_VERDICTS = {
  confirmed: ['ok', 'Confirmed: mail is delivered here.'],
  'needs-unit': ['warn', 'This address needs an apartment or unit number.'],
  'unit-unconfirmed': ['ok', "Confirmed: mail is delivered to this building. The Post Office doesn't list its apartments."],
  'not-found': ['bad', "This address couldn't be confirmed."],
};

async function checkAddress(btn) {
  const form = modal.querySelector('form');
  const out = modal.querySelector('[data-addr-result]');
  const typed = readAddress(form);
  modalError('');
  out.innerHTML = '';
  await withBusy(btn, async () => {
    let res;
    try {
      res = await api('/address-check', { method: 'POST', body: { address: typed } });
    } catch (e) {
      if (e.data?.checks) { addressChecks = { ...e.data.checks, at: Date.now() }; showAddressChecks(); }
      throw e;
    }
    addressChecks = { ...res.checks, at: Date.now() };
    const { status, suggested, vacant } = res.result;
    const [tone, text] = CHECK_VERDICTS[status] ?? CHECK_VERDICTS['not-found'];
    const differs = suggested && !sameAddress(typed, suggested);
    out.innerHTML = `<div class="check-result ${tone}">
      <div>${tone === 'ok' ? CHECK_ICON : ''} <b>${esc(text)}</b>${vacant ? ' <span class="muted">It\'s listed as vacant.</span>' : ''}</div>
      ${differs ? `<div class="compare">
          <div><span class="small muted">You entered</span><div>${addressLines('', typed).map(esc).join('<br>') || '—'}</div></div>
          <div><span class="small muted">Suggested</span><div>${addressLines('', suggested).map(esc).join('<br>')}</div></div>
        </div>
        <div class="row-gap"><button type="button" class="btn sm primary" data-action="use-suggested-address">Use suggested address</button>
          <button type="button" class="btn sm" data-action="keep-typed-address">Keep mine</button></div>` : ''}
    </div>`;
    out.querySelector('[data-action=use-suggested-address]')?.addEventListener('click', () => {
      for (const k of ADDRESS_KEYS) form.elements[k].value = suggested[k] ?? '';
      out.innerHTML = `<div class="check-result ok"><div>${CHECK_ICON} <b>Updated to the suggested address.</b> <span class="muted">Save to keep it.</span></div></div>`;
    }, { once: true });
    out.querySelector('[data-action=keep-typed-address]')?.addEventListener('click', () => { out.innerHTML = ''; }, { once: true });
  });
  showAddressChecks();
}

// Share one household as a vCard or a CSV: the system share sheet (AirDrop, Mail, Messages…) where the
// browser has one, plus plain downloads. What's on screen is shared, including edits not yet saved.
// In a book someone shared with you: copy the household into your own book, or download it (say, for
// your contacts app); sending it on through the share sheet is left to the owner.
function shareMenu(h) {
  const downloads = `<button type="button" role="menuitem" data-action="hh-share" data-how="download" data-kind="vcf">vCard (.vcf)</button>
      <button type="button" role="menuitem" data-action="hh-share" data-how="download" data-kind="csv">CSV (.csv)</button>`;
  if (!isOwner()) {
    return `<div class="share-menu">
    <button type="button" class="btn ghost sm icon-only" data-action="toggle-share-menu" aria-haspopup="menu" aria-expanded="false" aria-controls="share-menu-list" title="Share" aria-label="Share">${SHARE_ICON}</button>
    <div class="menu" id="share-menu-list" role="menu" hidden>
      <button type="button" role="menuitem" data-action="hh-copy-mine" data-id="${esc(h.id)}" title="Add a copy of this household to your own address book">Copy to my address book</button>
      <hr><div class="menu-label">Download</div>
      ${downloads}
    </div>
  </div>`;
  }
  const canShareSheet = typeof navigator.share === 'function';
  const items = (verb) => `<button type="button" role="menuitem" data-action="hh-share" data-how="${verb}" data-kind="vcf">vCard (.vcf)</button>
      <button type="button" role="menuitem" data-action="hh-share" data-how="${verb}" data-kind="csv">CSV (.csv)</button>`;
  return `<div class="share-menu">
    <button type="button" class="btn ghost sm icon-only" data-action="toggle-share-menu" aria-haspopup="menu" aria-expanded="false" aria-controls="share-menu-list" title="Share" aria-label="Share">${SHARE_ICON}</button>
    <div class="menu" id="share-menu-list" role="menu" hidden>
      ${canShareSheet ? `<div class="menu-label">Share</div>${items('share')}<hr><div class="menu-label">Download</div>` : '<div class="menu-label">Download</div>'}
      ${items('download')}
    </div>
  </div>`;
}

// The Designer, opened from Edit occasion, goes back there when it's closed without saving.
function backToOccasion() {
  if (modal.querySelector('form')?.dataset.back !== 'occasion' || !state.occ?.occasion) return false;
  occasionModal(state.occ.occasion);
  return true;
}

// Escape closes an open share menu before it closes the dialog.
modal.addEventListener('cancel', (e) => {
  if (backToOccasion()) { e.preventDefault(); return; }
  const menu = modal.querySelector('#share-menu-list');
  if (menu && !menu.hidden) { e.preventDefault(); setShareMenu(false); modal.querySelector('[data-action=toggle-share-menu]')?.focus(); }
});

function setShareMenu(open) {
  const btn = modal.querySelector('[data-action=toggle-share-menu]');
  const menu = modal.querySelector('#share-menu-list');
  if (!btn || !menu) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}

async function shareHousehold(how, kind) {
  setShareMenu(false);
  const form = modal.querySelector('form');
  const saved = hhById().get(form.dataset.form.replace(/^household-/, '')) ?? {};
  const h = { ...saved, ...readHousehold(form) };
  if (!h.labelName) { showHouseholdTab('greetings'); return modalError('Enter the Household Greeting.'); }
  const name = `${fileBaseName(h)}.${kind}`;
  const text = kind === 'vcf' ? householdToVcard(h) : householdsToCsv([h]);
  const type = kind === 'vcf' ? 'text/vcard' : 'text/csv';
  if (how === 'share') {
    const file = new File([text], name, { type });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: h.labelName }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
  }
  download(name, text, type);
}

function householdModal(h) {
  const isNew = !h;
  h ??= { members: [{}], address: {}, groups: state.filters.people.groups.length === 1 ? [...state.filters.people.groups] : [] };
  const p = h.pendingUpdate;
  const req = h.addressRequest;
  const suggestedFormal = defaultFormalName(h.greeting, householdLastName({ ...h, members: splitMembers(h.members ?? []) }));
  const pendingBox = p ? `<div class="pending-box">
      <div><b>They sent ${p.unchanged ? 'a confirmation' : 'a new address'}</b> <span class="muted small">${fmtDate(p.receivedAt)}</span></div>
      <div class="compare">
        <div><span class="small muted">On file</span><div>${addressLines('', h.address).map(esc).join('<br>') || '—'}</div></div>
        <div><span class="small muted">They sent</span><div>${addressLines('', p.address).map(esc).join('<br>')}</div></div>
      </div>
      ${p.note ? `<p class="small" style="margin:0">Note: ${esc(p.note)}</p>` : ''}
      <div class="row-gap"><button type="button" class="btn sm primary" data-action="pending" data-do="accept" data-id="${esc(h.id)}">Use new address</button>
      <button type="button" class="btn sm" data-action="pending" data-do="discard" data-id="${esc(h.id)}">Keep the one on file</button></div>
    </div>` : '';
  const people = withDefaultShown(peopleWithHouseholdContact(h).length ? peopleWithHouseholdContact(h) : [{}]);
  const start = p ? 'address' : 'greetings';
  const panel = (id, html) => `<div class="hh-panel stack" role="tabpanel" data-hh-panel="${id}" ${id === start ? '' : 'inert'}>${html}</div>`;
  openModal(isNew ? 'New household' : esc(h.labelName), `
    ${householdTabs(start, { people: people.filter((m) => m.firstName || m.lastName || m.email).length, pending: !!p })}
    <div class="hh-panels">
    ${panel('greetings', `
      <label>Household Greeting${REQUIRED}<input name="labelName" required aria-required="true" maxlength="120" value="${val(h.labelName)}"></label>
      <div class="grid-2">
        <label>Formal Greeting<input name="formalName" maxlength="160" value="${val(h.formalName || suggestedFormal)}" ${!h.formalName && suggestedFormal ? 'data-auto="1"' : ''}></label>
        <label>Informal Greeting<input name="greeting" maxlength="120" value="${val(h.greeting)}"></label>
      </div>`)}
    ${panel('address', `
      ${pendingBox}
      ${addressFields(h.address)}
      <div class="addr-check" data-addr-check hidden>
        <div class="addr-check-row"><button type="button" class="btn sm" data-action="check-address">${CHECK_ICON} Check address</button></div>
        <div data-addr-result></div>
      </div>
      ${h.addressConfirmedAt ? `<p class="hint">Confirmed by them ${fmtDate(h.addressConfirmedAt)}.</p>` : ''}
      ${req && !p ? `<p class="hint">Address check sent ${fmtDate(req.sentAt)} to ${esc(req.sentTo.join(', '))}; the link works until ${fmtDate(req.expiresAt)}.</p>` : ''}`)}
    ${panel('people', `
      <div class="member-head small muted"><span>First</span><span>Last</span><span>Email</span><span>Phone</span><span class="default-head">Default</span><span></span></div>
      <div data-members>${people.map(memberRow).join('')}</div>
      <button type="button" class="btn sm" data-action="add-member">+ Person</button>`)}
    ${panel('more', `
      <div>
        <div class="label-like" id="groups-label">Groups</div>
        ${groupChipsField(h.groups ?? [])}
      </div>
      <label>Notes<textarea name="notes" rows="4" maxlength="2000">${esc(h.notes ?? '')}</textarea></label>`)}
    </div>`, {
    form: isNew ? 'household-new' : `household-${h.id}`,
    base: isNew ? '' : h.updatedAt ?? '',
    wide: true,
    head: isNew ? '' : shareMenu(h),
    foot: `<div class="left-actions">${isNew ? '' : `<button type="button" class="btn icon-only del-btn" data-action="delete-household" data-id="${esc(h.id)}" title="Delete household" aria-label="Delete household">${TRASH_BTN}</button>
      <button type="button" class="btn" data-action="request-address" data-id="${esc(h.id)}" ${allEmails(h).length ? '' : 'disabled title="Add an email address first"'}>${MAIL} Confirm address</button>`}</div>
      <div class="right"><button type="button" class="btn" data-action="close">Cancel</button>${NEXT_BTN}<button class="btn primary">Save</button></div>`,
  });
  if (!canEdit()) {
    // View only: everything shown, nothing changeable.
    modal.querySelectorAll('.modal-body input, .modal-body textarea, .modal-body select, .modal-body button:not(.tab)').forEach((el) => { el.disabled = true; });
    modal.querySelectorAll('[data-action=add-member], [data-action=remove-member], .pending-box .row-gap').forEach((el) => el.remove());
    modal.querySelector('.modal-foot').innerHTML = `<div class="small muted">View only</div><div class="right"><button type="button" class="btn" data-action="close">Close</button>${NEXT_BTN}</div>`;
  }
  showHouseholdTab(start);
}

function refreshFormalName(form) {
  const field = form?.elements.formalName;
  if (!field || (field.value.trim() && !field.dataset.auto)) return;
  const lastName = householdLastName({
    labelName: form.elements.labelName.value,
    members: [...form.querySelectorAll('[data-m=lastName]')].map((i) => ({ lastName: i.value })),
  });
  const suggestion = defaultFormalName(form.elements.greeting.value, lastName);
  field.value = suggestion;
  if (suggestion) field.dataset.auto = '1'; else delete field.dataset.auto;
}

function readHousehold(form) {
  const members = [...form.querySelectorAll('[data-member]')].map((row) => ({
    id: row.dataset.id || undefined,
    ...Object.fromEntries([...row.querySelectorAll('[data-m]')].map((i) => [i.dataset.m, i.type === 'checkbox' ? i.checked : i.value.trim()])),
  }));
  return {
    labelName: form.labelName.value.trim(),
    formalName: form.formalName.value.trim(),
    greeting: form.greeting.value.trim(),
    address: readAddress(form),
    members,
    emails: [], // the shared email and home phone now live on the people
    phone: '',
    groups: groupValues(form),
    notes: form.notes.value.trim(),
  };
}

// Someone else (or this person in another window) saved the same thing first. The API refuses the
// save and sends their version; this asks which to keep. Only the two buttons answer, so a stray
// click can't throw away either version.
async function resolveConflict(err, what, { loadTheirs, saveMine }) {
  if (err.status !== 409 || err.data?.code !== 'conflict' || !err.data.current) throw err;
  const who = err.data.changedBy === 'you' ? 'You' : err.data.changedBy;
  const mine = await askConfirm({
    title: err.data.changedBy === 'you' ? `You changed this ${what} in another window while editing it here` : `${who} changed this ${what} while you were editing it`,
    text: 'Load their version to see the latest (what you typed here is dropped), or save yours over it.',
    ok: 'Save mine anyway', cancel: 'Load their version', strict: true,
  });
  return mine ? saveMine(err.data.current) : loadTheirs(err.data.current);
}

async function saveHousehold(form) {
  const id = form.dataset.form.replace(/^household-/, '');
  const body = readHousehold(form);
  if (!body.labelName) { showHouseholdTab('greetings'); return modalError('Enter the Household Greeting.'); }
  const done = (household, msg) => { upsertHousehold(household); closeModal(); toast(msg); render(); };
  await withBusy(form.querySelector('.btn.primary'), async () => {
    if (id === 'new') return done((await api('/households', { method: 'POST', body })).household, 'Household added');
    const put = (base) => api(`/households/${id}`, { method: 'PUT', body: { ...body, baseUpdatedAt: base } });
    try {
      return done((await put(form.dataset.base || null)).household, 'Saved');
    } catch (err) {
      return resolveConflict(err, 'household', {
        saveMine: async (theirs) => done((await put(theirs.updatedAt ?? null)).household, 'Saved'),
        loadTheirs: (theirs) => { upsertHousehold(theirs); render(); householdModal(theirs); toast('Showing their version'); },
      });
    }
  });
}

function requestAddressModal(h) {
  const days = state.me?.linkDays ?? 30;
  openModal('Ask them to confirm their address', `
    <p style="margin:0">We'll email <b>${esc(allEmails(h).join(', '))}</b> a private link to confirm or correct the address for <b>${esc(h.labelName)}</b>. What they send comes back here for you to review; nothing changes until you accept it. The link works for ${days} days.</p>
    <label>Personal note <span class="muted">(optional)</span><textarea name="message" rows="3" maxlength="2000"></textarea></label>
    <p class="hint">Emails come from ${esc(fromName())} and replies go to ${esc(state.session.user.email)}.</p>`, {
    form: `addrreq-${h.id}`,
    foot: `<div></div><div class="right"><button type="button" class="btn" data-action="edit-household" data-id="${esc(h.id)}">Back</button><button class="btn primary">Send</button></div>`,
  });
}

function fromName() {
  const p = state.me?.profile ?? {};
  return p.emailFromName || [p.firstName, p.lastName].filter(Boolean).join(' ') || 'your name (set it in Settings)';
}

// ---------- CSV ----------
let importRows = null;

function importModal() {
  importRows = null;
  vcardImport = null;
  setUserMenu(false);
  openModal('Import', `
    <label class="drop-zone" data-drop tabindex="0" role="button" aria-label="Choose a spreadsheet (.csv) or contacts (.vcf) file">
      <input type="file" accept=".csv,text/csv,.vcf,text/vcard,text/x-vcard" data-input="csv-file" hidden>
      ${UPLOAD_ICON}
      <span class="dz-main" data-drop-label>Drop a spreadsheet (.csv) or contacts (.vcf) here</span>
      <span class="dz-sub">or <span class="link">choose a file</span></span>
    </label>
    <div data-import-step></div>`, { form: 'import', wide: true, foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary" disabled data-import-go>Import</button></div>' });
}

// A file chosen in Import: contacts (.vcf, e.g. exported from Contacts on a Mac or iPhone) or a CSV.
async function readImportFile(file) {
  modalError('');
  const zone = modal.querySelector('[data-drop]');
  if (zone) { zone.classList.add('has-file'); zone.querySelector('[data-drop-label]').textContent = file.name; zone.querySelector('.dz-sub').innerHTML = 'Drop another file, or <span class="link">choose a different one</span>'; }
  const text = await file.text();
  if (/\.vcf$/i.test(file.name) || /^\uFEFF?\s*BEGIN:VCARD/i.test(text)) return readVcardFile(text);
  vcardImport = null;
  return readCsvFile(file, text);
}

// ---- contacts (vCard) import ----
// Contacts become households (people at the same address together), listed with a checkbox each so
// only the ones wanted come in. Households already in the address book start unticked.
let vcardImport = null; // { households, picked: Set }
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function readVcardFile(text) {
  importRows = null;
  const households = contactsToHouseholds(parseVcards(text), { phoneFormat: formatPhone }).map((h) => ({
    ...h, members: h.members.map((m) => ({ ...m, email: m.email && EMAIL_OK.test(m.email) ? m.email : undefined })),
  }));
  if (!households.length) return modalError('No contacts found in that file.');
  households.forEach((h, i) => {
    h.idx = i;
    h.existingId = findExistingHousehold(state.households, h)?.id;
  });
  // Ticked: a contact already here is merged into it, adding only what's missing.
  vcardImport = { households, picked: new Set(households.map((h) => h.idx)) };
  modal.querySelector('[data-import-step]').innerHTML = `
    <div class="vc-tools">
      <input type="search" data-vc-search placeholder="Find…" aria-label="Find" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
      <button type="button" class="link" data-vc-all="1">Select all</button><button type="button" class="link" data-vc-all="">Select none</button>
    </div>
    <div class="imp-scroll tall"><div class="vc-list">${households.map((h) => `
      <label class="vc-row" data-vc-row="${h.idx}" data-text="${esc([h.labelName, ...h.members.map((m) => `${m.firstName} ${m.lastName} ${m.email ?? ''}`), h.address?.city].join(' ').toLowerCase())}">
        <input type="checkbox" data-vc="${h.idx}" ${vcardImport.picked.has(h.idx) ? 'checked' : ''}>
        <span class="vc-main"><span class="vc-name"><b>${esc(h.labelName)}</b>${h.existingId ? '<span class="pill info">Merges with existing</span>' : ''}</span>
          <span class="small muted">${esc([h.members.map((m) => m.firstName || m.email).filter(Boolean).join(', '), addressLines('', h.address).join(', '), addressProblem(h.address)].filter(Boolean).join(' · '))}</span></span>
      </label>`).join('')}</div></div>`;
  updateVcardSummary();
  return undefined;
}
function updateVcardSummary() {
  const n = vcardImport.picked.size;
  const go = modal.querySelector('[data-import-go]');
  go.disabled = !n;
  go.textContent = n ? `Import ${plural(n, 'contact')}` : 'Import';
}
// The Import drop zone: drag a file onto it (or click to choose one).
modal.addEventListener('dragover', (e) => {
  const zone = e.target.closest?.('[data-drop]');
  if (!zone) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  zone.classList.add('over');
});
modal.addEventListener('keydown', (e) => {
  const zone = e.target.closest?.('[data-drop]');
  if (zone && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); zone.querySelector('input[type=file]').click(); }
});
modal.addEventListener('dragleave', (e) => { const zone = e.target.closest?.('[data-drop]'); if (zone && !zone.contains(e.relatedTarget)) zone.classList.remove('over'); });
modal.addEventListener('drop', (e) => {
  const zone = e.target.closest?.('[data-drop]');
  if (!zone) return;
  e.preventDefault();
  zone.classList.remove('over');
  const file = e.dataTransfer?.files?.[0];
  if (file) readImportFile(file).catch((err) => modalError(err.message));
});

modal.addEventListener('change', (e) => {
  if (!vcardImport || !e.target.matches('[data-vc]')) return;
  const i = Number(e.target.dataset.vc);
  if (e.target.checked) vcardImport.picked.add(i); else vcardImport.picked.delete(i);
  updateVcardSummary();
});
modal.addEventListener('input', (e) => {
  if (!vcardImport || !e.target.matches('[data-vc-search]')) return;
  const q = e.target.value.trim().toLowerCase();
  modal.querySelectorAll('[data-vc-row]').forEach((row) => { row.hidden = Boolean(q) && !row.dataset.text.includes(q); });
});
modal.addEventListener('click', (e) => {
  const all = e.target.closest('[data-vc-all]');
  if (!vcardImport || !all) return;
  // Select all / none apply to the households shown by Find.
  modal.querySelectorAll('[data-vc-row]:not([hidden]) [data-vc]').forEach((cb) => {
    cb.checked = Boolean(all.dataset.vcAll);
    const i = Number(cb.dataset.vc);
    if (cb.checked) vcardImport.picked.add(i); else vcardImport.picked.delete(i);
  });
  updateVcardSummary();
});

async function readCsvFile(file, text) {
  const rows = parseCsv(text ?? await file.text());
  if (!rows.length) return modalError('That file is empty.');
  const header = looksLikeHeader(rows[0]);
  const cols = Math.max(...rows.map((r) => r.length));
  importRows = { header: header ? rows[0] : null, data: header ? rows.slice(1) : rows, cols, at: 0 };
  const mapping = header ? guessMapping(rows[0]) : Array(cols).fill('');
  const sample = importRows.data[0] ?? [];
  const many = importRows.data.length > 1;
  modal.querySelector('[data-import-step]').innerHTML = `
    <p class="small muted" style="margin:0">${plural(importRows.data.length, 'row')} found. Check what each column holds:</p>
    <div class="imp-scroll short"><table class="imp-map"><thead><tr><th>Column</th><th class="imp-ex-head">${many ? `<span class="imp-nav">
      <button type="button" class="btn ghost sm" data-action="imp-row" data-step="-1" aria-label="Previous row" disabled>‹</button>
      <span data-imp-pos>Row 1 of ${importRows.data.length.toLocaleString('en-US')}</span>
      <button type="button" class="btn ghost sm" data-action="imp-row" data-step="1" aria-label="Next row">›</button></span>` : 'Example'}</th><th>Holds</th></tr></thead><tbody>
    ${Array.from({ length: cols }, (_, i) => `<tr>
      <td class="imp-col">${esc(importRows.header?.[i] || `Column ${i + 1}`)}</td>
      <td><div class="imp-sample" data-sample="${i}" title="${esc(sample[i] ?? '')}">${esc(sample[i] ?? '')}</div></td>
      <td><select data-map="${i}"><option value="">Don't import</option>${FIELDS.map((f) => `<option value="${f.key}" ${mapping[i] === f.key ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select></td>
    </tr>`).join('')}
    </tbody></table></div>
    <p class="small" data-import-summary></p>`;
  updateImportSummary();
}

// Steps the Example column through the file's rows.
function showImportRow(at) {
  const total = importRows.data.length;
  importRows.at = Math.min(Math.max(0, at), total - 1);
  const row = importRows.data[importRows.at] ?? [];
  modal.querySelectorAll('[data-sample]').forEach((el) => {
    const v = row[Number(el.dataset.sample)] ?? '';
    el.textContent = v;
    el.title = v;
  });
  modal.querySelector('[data-imp-pos]').textContent = `Row ${(importRows.at + 1).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
  modal.querySelector('[data-step="-1"]').disabled = importRows.at === 0;
  modal.querySelector('[data-step="1"]').disabled = importRows.at === total - 1;
}

function currentMapping() {
  return [...modal.querySelectorAll('[data-map]')].map((s) => s.value);
}

function updateImportSummary() {
  if (!importRows) return;
  const { households, skipped } = buildHouseholds(importRows.data, currentMapping());
  const merging = households.filter((h) => findExistingHousehold(state.households, h)).length;
  const fresh = households.length - merging;
  const noAddr = households.filter((h) => !isMailable(h.address)).length;
  const mergeText = merging ? `merge <b>${merging}</b> into ${merging === 1 ? 'a household' : 'households'} already here` : '';
  modal.querySelector('[data-import-summary]').innerHTML = `Ready to ${[fresh && `import <b>${plural(fresh, 'new household')}</b>`, mergeText].filter(Boolean).join(' and ') || 'import nothing'}${
    skipped.length ? `; ${plural(skipped.length, 'row')} without a name will be skipped` : ''}${
    noAddr ? `; ${noAddr} ${noAddr === 1 ? 'has' : 'have'} no complete mailing address yet` : ''}.`;
  const go = modal.querySelector('[data-import-go]');
  go.disabled = !households.length;
  go.textContent = households.length ? `Import ${plural(households.length, 'household')}` : 'Import';
}

function exportModal() {
  openModal('Export', `<div class="export-choices">
      <button type="button" class="btn" data-action="export-as" data-kind="csv"><b>Spreadsheet (.csv)</b><span class="small muted">Excel, Numbers, Google Sheets; imports back here</span></button>
      <button type="button" class="btn" data-action="export-as" data-kind="vcf"><b>Contacts (.vcf)</b><span class="small muted">Contacts on a Mac or iPhone, Google Contacts, Outlook</span></button>
    </div>`, { form: 'export', foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Close</button></div>' });
}

// New households are added; ones already in the address book get only what they're missing
// (mergeHousehold: what's here always wins).
async function runImport(btn) {
  const incoming = vcardImport
    ? vcardImport.households.filter((h) => vcardImport.picked.has(h.idx)).map(({ idx, existingId, ...h }) => h)
    : buildHouseholds(importRows.data, currentMapping()).households;
  await withBusy(btn, async () => {
    await refreshHouseholds(); // merge into the latest version
    const fresh = [];
    const merged = new Map(); // household id -> merged household
    let updated = 0;
    for (const h of incoming) {
      const found = findExistingHousehold(state.households, h);
      if (!found) { fresh.push(h); continue; }
      const { household, added } = mergeHousehold(merged.get(found.id) ?? found, h);
      if (added.length) merged.set(found.id, household);
      else if (!merged.has(found.id)) merged.set(found.id, null); // already had everything
    }
    for (let i = 0; i < fresh.length; i += 500) {
      await api('/households/import', { method: 'POST', body: { households: fresh.slice(i, i + 500) } });
    }
    for (const [id, h] of merged) {
      if (!h) continue;
      const { id: _id, PK, SK, createdAt, updatedAt, updatedBy, updatedByName, pendingUpdate, addressRequest, addressConfirmedAt, addressVerifiedAt, ...body } = h;
      await api(`/households/${id}`, { method: 'PUT', body: { ...body, baseUpdatedAt: updatedAt ?? null } });
      updated++;
    }
    await refreshHouseholds();
    closeModal();
    const same = [...merged.values()].filter((x) => !x).length;
    toast([
      fresh.length && `Imported ${plural(fresh.length, 'new household')}`,
      updated && `added missing details to ${plural(updated, 'household')}`,
      same && `${plural(same, 'household')} already had everything`,
    ].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase()) || 'Nothing to import');
    render();
  });
}

function download(name, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- occasions ----------
function renderOccasions() {
  return `
  <div class="page-head">
    <h1>Occasions</h1>
    <div class="actions">${canEdit() ? '<button class="btn primary" data-action="add-occasion">+ Occasion</button>' : ''}</div>
  </div>
  ${state.occasions.length ? `<div class="occ-grid">${state.occasions.map((o) => `
    <button class="occ-card" data-action="open-occasion" data-id="${esc(o.id)}">
      ${canEdit() ? `<span class="occ-dup" data-action="duplicate-occasion" data-id="${esc(o.id)}" title="Duplicate">${DUPLICATE_ICON}<span class="sr">Duplicate ${esc(o.name)}</span></span>` : ''}
      <span class="occ-kind pill ${KIND_PILL[kindOf(o)]}">${KIND_LABEL[kindOf(o)]}</span>
      <span class="hh-name">${esc(o.name)}</span>
      ${kindOf(o) === 'card' ? '' : `<span class="small muted">${o.date ? fmtDate(o.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : 'No date'}</span>`}
      <span class="small">${plural(o.counts.tagged, 'household')} on the list${isEmailKind(o) ? ` · ${o.counts.invited} emailed` : ` · ${o.counts.mailed} mailed`}</span>
    </button>`).join('')}</div>` : `<div class="panel empty">
      <h2>Plan an occasion</h2>
      <p>Create an occasion like <b>Christmas cards 2026</b> or <b>Graduation party</b>, tick who it's for, then print labels or envelopes and email invitations.</p>
      ${canEdit() ? '<button class="btn primary" data-action="add-occasion">+ Occasion</button>' : ''}</div>`}`;
}

async function openOccasion(id, { quiet = false } = {}) {
  state.occasionId = id;
  try {
    state.occ = await api(`/occasions/${id}`);
  } catch (e) {
    state.occasionId = null; state.occ = null;
    if (!quiet) toast(e.message, true);
  }
}

const tagMap = () => new Map((state.occ?.tags ?? []).map((t) => [t.householdId, t]));

function renderOccasion() {
  const o = state.occ.occasion;
  const tags = tagMap();
  const byId = hhById();
  const onList = [...tags.keys()].map((id) => byId.get(id)).filter(Boolean);
  const mailed = [...tags.values()].filter((t) => t.mailedAt).length;
  const invited = [...tags.values()].filter((t) => t.invitedAt).length;
  const noAddr = onList.filter((h) => !isMailable(h.address)).length;
  const withEmail = onList.filter((h) => allEmails(h).length).length;
  const kind = kindOf(o);
  const when = kind === 'card' ? '' : [o.date && fmtDate(o.date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), o.time].filter(Boolean).join(' at ');
  return `
  <button class="link back" data-action="view" data-view="occasions">← Occasions</button>
  <div class="page-head">
    <div><h1>${esc(o.name)}</h1>
      <p class="muted" style="margin:2px 0 0">${[KIND_LABEL[kind], when, kind === 'card' ? '' : o.location].filter(Boolean).map(esc).join(' · ')}</p></div>
    <div class="actions">
      ${canEdit() ? `<button class="btn" data-action="edit-occasion">${PENCIL} Edit</button>
      ${kind === 'email' ? `<button class="btn primary" data-action="invites" ${withEmail ? '' : 'disabled'}>${MAIL} Send emails…</button>` : ''}
      ${kind === 'card' && o.design?.html ? `<button class="btn" data-action="card-emails" ${withEmail ? '' : 'disabled'}>${MAIL} Email…</button>` : ''}` : ''}
      ${kind !== 'email' ? `<button class="btn primary" data-action="print" ${onList.length ? '' : 'disabled'}>Print…</button>` : ''}
    </div>
  </div>
  <div class="stats">
    <div><b>${onList.length}</b><span>on the list</span></div>
    ${kind === 'email' ? `<div><b>${invited}</b><span>emailed</span></div>
    ${rsvpStats()}
    ${onList.length - withEmail ? `<div class="warn"><b>${onList.length - withEmail}</b><span>no email</span></div>` : ''}`
    : `<div><b>${mailed}</b><span>mailed</span></div>
    ${noAddr ? `<div class="warn"><b>${noAddr}</b><span>missing an address</span></div>` : ''}`}
  </div>
  <div class="filters">
    <div class="seg" role="group" aria-label="Show">
      ${[['all', 'Everyone'], ['on', 'On the list'], ['off', 'Not on the list'], ['unmailed', kind === 'email' ? 'Not emailed yet' : 'Not mailed yet']].map(([k, l]) => `<button type="button" data-action="occ-filter" data-filter="${k}" aria-pressed="${state.occFilter === k}">${l}</button>`).join('')}
    </div>
    <input type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-input="occ-search" placeholder="Search…" value="${val(state.occSearch)}" aria-label="Search">
    ${filterButton('occ')}
  </div>
  <div class="filter-chips" id="fchips-occ">${filterChipsHtml('occ')}</div>
  <div class="bulk small"><span data-shown></span>
    ${canEdit() ? `<button class="link" data-action="bulk-tag" data-add="1">Add all shown to the list</button>
    <button class="link" data-action="bulk-tag" data-add="">Remove all shown</button>` : ''}
  </div>
  <div class="panel tight"><table class="items rcpt kind-${kind}${kind === 'card' && o.design?.html ? ' card-email' : ''}">
    <thead><tr><th style="width:44px"><span class="sr">On the list</span></th><th>Household</th><th>Greeting</th><th>${kind === 'email' ? 'People' : 'Address'}</th><th class="col-note">Note</th><th class="col-mailed">Mailed</th><th class="col-email">Email</th></tr></thead>
    <tbody id="rcpt-rows"></tbody></table></div>`;
}

function shownRecipients() {
  const tags = tagMap();
  return state.households.filter((h) => {
    const t = tags.get(h.id);
    if (state.occFilter === 'on' && !t) return false;
    if (state.occFilter === 'off' && t) return false;
    if (state.occFilter === 'unmailed' && (!t || (isEmailKind(state.occ?.occasion) ? t.invitedAt : t.mailedAt))) return false;
    return matchesFilter(h, state.filters.occ) && matchesSearch(h, state.occSearch);
  }).sort(byName);
}

// Who's in a household, for the occasion list: the greeting, else the people's first names.
function whoText(h) {
  if (h.greeting?.trim()) return h.greeting.trim();
  const names = splitMembers(h.members ?? []).map((m) => m.firstName).filter(Boolean);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}

// Emails: who in a household it goes to. The people ticked on the list, else the default contact.
function tagPeople(h, t) {
  if (!t) return [];
  const withEmail = (h.members ?? []).filter((m) => m.email);
  const ids = Array.isArray(t.to) ? t.to : [defaultPerson(h.members)?.id];
  return withEmail.filter((m) => ids.includes(m.id));
}
// The greeting the occasion's Greeting setting gives a household on the list. "The person's first
// name" uses the people it goes to; the others name the household however many people get it
// (send to Kim alone, greet "Kim and Jim").
function listGreeting(h, t) {
  const style = state.occ?.occasion?.greetStyle ?? 'informal';
  if (style !== 'person') return greetingFor(h, style);
  return joinNames(tagPeople(h, t).map((m) => m.firstName || personName(m))) || greetingFor(h, 'informal');
}
// One checkbox per person with an email address.
function peopleCell(h, t) {
  const people = (h.members ?? []).filter((m) => m.email);
  if (!people.length) return '<span class="muted">No email</span>';
  const on = new Set(tagPeople(h, t).map((m) => m.id));
  return `<div class="people-checks">${people.map((m) => `<label class="check" title="${esc(m.email)}"><input type="checkbox" data-action="tag-person" data-id="${esc(h.id)}" data-person="${esc(m.id)}" ${on.has(m.id) ? 'checked' : ''} ${canEdit() ? '' : 'disabled'}> ${esc(personName(m))}</label>`).join('')}</div>`;
}

// RSVP answers from emailed invitations: Yes / Maybe / No, with how many are coming.
const RSVP_WORD = { yes: 'Yes', maybe: 'Maybe', no: 'No' };
const RSVP_PILL = { yes: 'ok', maybe: 'due-soon', no: 'unknown' };
function rsvpPill(r) {
  if (!r?.answer) return '';
  const title = [`Answered ${fmtDate(r.at, { month: 'short', day: 'numeric' })}`, r.note && `Note: ${r.note}`].filter(Boolean).join(' · ');
  return `<span class="pill ${RSVP_PILL[r.answer]}" title="${esc(title)}">${RSVP_WORD[r.answer]}${r.answer !== 'no' && r.count ? ` · ${r.count}` : ''}</span>`;
}
function rsvpStats() {
  const tags = [...tagMap().values()].filter((t) => t.rsvp?.answer);
  if (!tags.length) return '';
  const n = (a) => tags.filter((t) => t.rsvp.answer === a);
  const heads = (a) => n(a).reduce((sum, t) => sum + (t.rsvp.count || 1), 0);
  return `<div><b>${heads('yes')}</b><span>coming (${n('yes').length} yes)</span></div>
    ${n('maybe').length ? `<div><b>${n('maybe').length}</b><span>maybe</span></div>` : ''}
    ${n('no').length ? `<div><b>${n('no').length}</b><span>can't come</span></div>` : ''}`;
}

function renderRecipientRows() {
  const el = document.getElementById('rcpt-rows');
  if (!el) return;
  const tags = tagMap();
  const list = shownRecipients();
  document.querySelector('[data-shown]').textContent = `${plural(list.length, 'household')} shown ·`;
  el.innerHTML = list.map((h) => {
    const t = tags.get(h.id);
    const email = allEmails(h).length;
    const emailKind = isEmailKind(state.occ?.occasion);
    const emailCell = !t ? '' : t.invitedAt ? `<span class="pill ok" title="${esc((t.invitedTo ?? []).join(', '))}">Sent ${fmtDate(t.invitedAt, { month: 'short', day: 'numeric' })}</span>${t.rsvp ? ` ${rsvpPill(t.rsvp)}` : ''}`
      : t.inviteError ? `<span class="pill overdue" title="${esc(t.inviteError)}">Failed</span>`
        : email ? '<span class="muted small">Not sent</span>' : '<span class="muted small">No email</span>';
    return `<tr class="${t ? 'on' : ''}">
      <td><input type="checkbox" data-action="tag" data-id="${esc(h.id)}" ${t ? 'checked' : ''} ${canEdit() && (!emailKind || email) ? '' : 'disabled'} aria-label="${esc(h.labelName)} on the list"></td>
      <td><button class="link-btn" data-action="edit-household" data-id="${esc(h.id)}">${esc(h.labelName)}</button>${h.pendingUpdate ? ' <span class="pill due-soon">New address</span>' : ''}</td>
      <td class="col-greeting small">${esc(emailKind && t ? listGreeting(h, t) : whoText(h))}</td>
      <td class="small">${emailKind ? peopleCell(h, t)
    : [esc(addressLines('', h.address).join(', ')), addressProblem(h.address) && `<span class="pill unknown">${esc(addressProblem(h.address))}</span>`].filter(Boolean).join(' ')}</td>
      <td class="col-note small">${t ? noteCell(h, t) : ''}</td>
      <td class="col-mailed">${t ? `<input type="checkbox" data-action="mailed" data-id="${esc(h.id)}" ${t.mailedAt ? 'checked' : ''} ${canEdit() ? '' : 'disabled'} aria-label="Mailed">` : ''}</td>
      <td class="col-email">${emailCell}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="muted">No households match.</td></tr>';
}

// A household's note for this occasion only (like the gift they gave), filled in for the Occasion
// note field in designs.
function noteCell(h, t) {
  const text = t.note ? `<span class="occ-note" title="${esc(t.note)}">${esc(t.note)}</span>` : '';
  if (!canEdit()) return text;
  return `<button type="button" class="occ-note-btn" data-action="occ-note" data-id="${esc(h.id)}" title="${t.note ? 'Change the note' : 'Add a note'}" aria-label="${t.note ? 'Change' : 'Add'} the note for ${esc(h.labelName)}">${text}${PENCIL}</button>`;
}
function occNoteModal(id) {
  const h = hhById().get(id);
  const t = tagMap().get(id);
  if (!h || !t) return;
  openModal(`Note for ${h.labelName}`, `<label>Note for this occasion<textarea name="note" rows="4" maxlength="500">${esc(t.note ?? '')}</textarea></label>`, {
    form: 'occ-note',
    foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary">Save note</button></div>',
  });
  modal.querySelector('form').dataset.id = id;
  modal.querySelector('[name=note]').focus();
}
async function saveOccNote(form) {
  return withBusy(form.querySelector('.btn.primary'), async () => {
    const res = await api(`/occasions/${state.occasionId}/note`, { method: 'PUT', body: { householdId: form.dataset.id, note: form.elements.note.value } });
    state.occ.tags = state.occ.tags.map((t) => (t.householdId === res.tag.householdId ? res.tag : t));
    closeModal();
    render();
  });
}

async function setTags(add, remove) {
  const res = await api(`/occasions/${state.occasionId}/tags`, { method: 'PUT', body: { add, remove } });
  state.occ.tags = res.tags;
}

async function setMailed(ids, mailed) {
  for (let i = 0; i < ids.length; i += 1000) {
    const res = await api(`/occasions/${state.occasionId}/mailed`, { method: 'POST', body: { householdIds: ids.slice(i, i + 1000), mailed } });
    state.occ.tags = res.tags;
  }
}

// Which greeting goes on the first line of labels and envelopes.
function nameStyleOptions(current) {
  const style = ['formal', 'informal'].includes(current) ? current : 'label';
  return [['label', 'Household Greeting'], ['formal', 'Formal Greeting'], ['informal', 'Informal Greeting']]
    .map(([v, l]) => `<option value="${v}" ${style === v ? 'selected' : ''}>${l}</option>`).join('');
}

function occasionModal(o) {
  const isNew = !o;
  o ??= { kind: 'card', nameStyle: 'label', invite: {} };
  const kind = kindOf(o);
  openModal(isNew ? 'New occasion' : 'Edit occasion', `
    <div class="occ-head">
      <label>Type<select name="kind" data-occ-kind>${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}" ${kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Name<input name="name" required maxlength="120" autofocus value="${val(o.name)}"></label>
    </div>
    <div class="grid-2 greet-row">
      <label data-kinds="card invite" ${kind === 'email' ? 'hidden' : ''}>Address Greeting Style<select name="nameStyle">
        ${nameStyleOptions(o.nameStyle)}</select></label>
      <label data-kinds="invite email" ${kind === 'card' ? 'hidden' : ''}><span data-kinds="invite" ${kind === 'invite' ? '' : 'hidden'}>Invitation Greeting Style</span><span data-kinds="email" ${kind === 'email' ? '' : 'hidden'}>Email Greeting Style</span><select name="greetStyle">
        ${[['informal', 'Informal Greeting'], ['formal', 'Formal Greeting'], ['household', 'Household Greeting'], ['person', "The person's first name"]]
      .map(([k, l]) => `<option value="${k}" ${k === 'person' ? `data-kinds="email" ${kind === 'email' ? '' : 'hidden disabled'}` : ''} ${(o.greetStyle ?? 'informal') === k && !(k === 'person' && kind !== 'email') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <fieldset data-kinds="invite email" ${kind === 'card' ? 'hidden' : ''}><legend>When, Where and Who</legend>
      <div class="grid-2">
        <label>Location <span class="muted">(optional)</span><input name="location" maxlength="300" value="${val(o.location)}"></label>
        <label>Subject <span class="muted">(optional)</span><input name="honoree" maxlength="120" value="${val(o.subject)}"></label>
      </div>
      <div class="grid-2">
        <label>Date <span class="muted">(optional)</span><input type="date" name="date" value="${val(o.date)}"></label>
        <label>Time <span class="muted">(optional)</span><input name="time" maxlength="40" value="${val(o.time)}"></label>
      </div>
    </fieldset>
    <fieldset class="stack"><legend>Design</legend>
      <div class="stack" data-tpl-picker>${templatePicker(o)}</div>
      <div data-kinds="card" ${kind === 'card' ? '' : 'hidden'}><button type="button" class="btn" data-action="design-from-edit" title="Open the Designer with the current design">${BRUSH} Design card…</button></div>
      <div data-kinds="invite" ${kind === 'invite' ? '' : 'hidden'}><button type="button" class="btn" data-action="design-from-edit" title="Open the Designer with the current design">${BRUSH} Design invitation…</button></div>
      <div data-kinds="email" ${kind === 'email' ? '' : 'hidden'}><button type="button" class="btn" data-action="design-from-edit" title="Open the Designer with the current design">${BRUSH} Design email…</button></div>
    </fieldset>
    <label data-kinds="email" ${kind === 'email' ? '' : 'hidden'}>Email subject<input name="subject" maxlength="200" value="${val(o.invite?.subject)}"></label>
    <label>Notes<textarea name="notes" rows="2" maxlength="2000">${esc(o.notes ?? '')}</textarea></label>`, {
    form: isNew ? 'occasion-new' : 'occasion-edit',
    base: isNew ? '' : o.updatedAt ?? '',
    wide: true,
    foot: `<div class="left-actions">${isNew ? '' : `<button type="button" class="btn icon-only del-btn" data-action="delete-occasion" title="Delete occasion" aria-label="Delete occasion">${TRASH_BTN}</button>`}</div>
      <div class="right"><button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary">${isNew ? 'Create' : 'Save'}</button></div>`,
  });
  loadAllFonts(); // the template previews use the design fonts
  // The list opens at the occasion's current design: scroll down to it (custom ones once they've loaded).
  const showCurrent = () => modal.querySelector('.tpl-grid:not([hidden]) .tpl-current')?.closest('.tpl-card')?.scrollIntoView({ block: 'center' });
  requestAnimationFrame(showCurrent);
  const form = modal.querySelector('form');
  fillCustomGrid(form).then(() => {
    // A design saved before the app kept which one it came from (or whose custom design was since
    // deleted) is found by its name: a custom design first, else a template.
    if (!form.dataset.template && !form.querySelector('.tpl-current') && o.design?.name) {
      const name = o.design.name.trim().toLowerCase();
      const card = [...form.querySelectorAll('[data-custom-grid] .tpl-card'), ...form.querySelectorAll('.tpl-grid:not([data-custom-grid]) .tpl-card')]
        .find((c) => c.dataset.id !== BLANK && c.querySelector('.tpl-name')?.textContent.trim().toLowerCase() === name);
      if (card) {
        markCurrent(form, card.dataset.id);
        const theme = card.closest('.tpl-grid')?.dataset.tpl;
        if (theme) { form.elements.tplTheme.value = theme; showTemplateTheme(theme); }
      }
    }
    if (currentKey(o).startsWith(`${CUSTOM}:`) || !currentKey(o)) showCurrent();
  });
}

// ---------- design templates and custom designs ----------
// On the Edit occasion screen, the Design section's list ("Emails" or "Invitations", by Type) has
// the template themes and "Custom Emails / Invitations": the person's own named designs, up to
// CUSTOM_MAX of each, saved from the Designer. Clicking one picks it; Save puts it on the occasion.
const CUSTOM = 'custom';
const CUSTOM_MAX = 12;
// The Blank card in the custom list: opens an empty page in the Designer.
const BLANK = 'blank';
const BLANK_DESIGN = { ...DESIGN_DEFAULTS, html: '<p><br></p>' };
const svgDataUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const designKind = (kind) => (kind === 'invite' || kind === 'card' ? kind : 'email');
const kindWord = (kind) => ({ invite: 'Invitations', card: 'Cards', email: 'Emails' })[designKind(kind)];
const customLabel = (kind) => `Custom ${({ invite: 'Invitation', card: 'Card', email: 'Email' })[designKind(kind)]} Designs`;
// The templates offered for a kind: printed cards have their own (photo cards); invitations and
// emails share theirs. preview: a template as a design with its picture shown from here.
const TEMPLATE_SETS = {
  card: { themes: CARD_THEMES, list: CARD_TEMPLATES, byId: cardTemplateById, key: 'oab.cardTheme', preview: (t) => cardDesign(t, { art: svgDataUrl(cardArtSvg(t)) }) },
  other: { themes: TEMPLATE_THEMES, list: TEMPLATES, byId: templateById, key: 'oab.tplTheme', preview: (t) => templateDesign(t, artFile(t) || svgDataUrl(artSvg(t))) },
};
const templateSet = (kind) => (designKind(kind) === 'card' ? TEMPLATE_SETS.card : TEMPLATE_SETS.other);
const anyTemplate = (id) => templateById(id) ?? cardTemplateById(id);

let customDesigns = null; // the person's custom designs, once loaded
async function loadCustomDesigns(force = false) {
  if (!customDesigns || force) customDesigns = (await api('/designs')).designs;
  return customDesigns;
}

const previewValues = (o) => ({
  greeting: 'Kim and Joe', occasion: o.name || 'Our party', date: longDateOf(o.date) || 'Saturday, December 19, 2026',
  time: o.time || '7:00 PM', location: o.location || '14 Cherry Lane, Troy', subject: o.subject || 'Emma', from: fromName() || 'The Szmansky Family',
});
// The design an occasion has now, to mark its card "Current".
const currentKey = (o) => (o?.design?.customId ? `${CUSTOM}:${o.design.customId}` : o?.design?.template || '');
function designCard(id, name, design, values, { current = false, removable = false } = {}) {
  return `<div class="tpl-card" role="button" tabindex="0" aria-pressed="false" data-action="use-template" data-id="${esc(id)}" title="Use ${esc(name)}">
      ${current ? '<span class="tpl-current">Current</span>' : ''}
      ${removable ? `<span class="tpl-del" role="button" tabindex="0" data-action="delete-custom-design" data-id="${esc(id.slice(CUSTOM.length + 1))}" data-name="${esc(name)}" title="Delete ${esc(name)}" aria-label="Delete ${esc(name)}">${TRASH}</span>` : ''}
      <span class="tpl-prev"><span class="tpl-scale">${renderDesign(design, values, { padding: '34px' })}</span></span>
      <span class="tpl-name">${esc(name)}</span></div>`;
}

function templatePicker(o) {
  const kind = kindOf(o);
  const set = templateSet(kind);
  const cur = currentKey(o);
  let theme = set.themes[0];
  try { const saved = localStorage.getItem(set.key); if (saved === CUSTOM || set.themes.includes(saved)) theme = saved; } catch { /* default */ }
  if (cur) theme = cur.startsWith(`${CUSTOM}:`) ? CUSTOM : set.byId(cur)?.theme ?? theme; // open where the current design is
  const values = previewValues(o);
  return `<label><span data-design-list-label>${kindWord(kind)}</span><select name="tplTheme" data-tpl-theme>${set.themes.map((th) => `<option ${th === theme ? 'selected' : ''}>${esc(th)}</option>`).join('')}
      <option value="${CUSTOM}" data-custom-option ${theme === CUSTOM ? 'selected' : ''}>${customLabel(kind)}</option></select></label>
    <div class="tpl-grids">${set.themes.map((th) => `<div class="tpl-grid" data-tpl="${esc(th)}" ${th === theme ? '' : 'hidden'}>${set.list.filter((t) => t.theme === th)
    .map((t) => designCard(t.id, t.name, set.preview(t), values, { current: cur === t.id })).join('')}</div>`).join('')}
      <div class="tpl-grid" data-tpl="${CUSTOM}" data-custom-grid ${theme === CUSTOM ? '' : 'hidden'}><p class="muted small" style="margin:0">Loading…</p></div></div>`;
}

// Fills the Custom list for the occasion's Type (after loading, after a delete, when Type changes).
async function fillCustomGrid(form) {
  const grid = form?.querySelector('[data-custom-grid]');
  if (!grid) return;
  const kind = designKind(form.elements.kind.value);
  form.querySelector('[data-design-list-label]').textContent = kindWord(kind);
  form.querySelector('[data-custom-option]').textContent = customLabel(kind);
  let list;
  try { list = (await loadCustomDesigns()).filter((d) => d.kind === kind); } catch (e) { grid.innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  const o = state.occ?.occasion && form.dataset.form === 'occasion-edit' ? state.occ.occasion : {};
  const values = previewValues({ ...o, name: form.elements.namedItem('name').value });
  // Current: the one clicked on this screen, else the occasion's own.
  const cur = form.dataset.template || currentKey(o);
  grid.innerHTML = designCard(BLANK, 'Blank', BLANK_DESIGN, values, { current: cur === BLANK })
    + list.map((d) => designCard(`${CUSTOM}:${d.id}`, d.name, d.design, values, { current: cur === `${CUSTOM}:${d.id}`, removable: true })).join('');
  if (form.dataset.template) markCurrent(form, form.dataset.template);
}

const longDateOf = (ymd) => fieldValues({ occasion: { date: ymd } }).date;

// Moves the Current badge to the design with this id (wherever it is in the lists).
function markCurrent(form, id) {
  form.querySelectorAll('.tpl-current').forEach((b) => b.remove());
  form.querySelectorAll('.tpl-card').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.id === id)));
  form.querySelector(`.tpl-card[data-id="${CSS.escape(id)}"]`)?.insertAdjacentHTML('afterbegin', '<span class="tpl-current">Current</span>');
}

function showTemplateTheme(theme) {
  modal.querySelectorAll('.tpl-grid').forEach((g) => { g.hidden = g.dataset.tpl !== theme; });
  const kind = modal.querySelector('form')?.elements.kind?.value;
  try { localStorage.setItem(templateSet(kind).key, theme); } catch { /* not remembered */ }
}

// Draws an SVG picture as a PNG (mail apps can't show SVG).
async function svgToPng(svg, w, h) {
  const img = new Image();
  img.src = svgDataUrl(svg);
  await img.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't draw the template's picture"))), 'image/png'));
}

// The picked template or custom design as a design for the occasion: a template's picture is
// uploaded like any other; a custom design is used as saved. Either keeps its name and where it's from.
async function designFromTemplate(id) {
  if (id === BLANK) return { ...BLANK_DESIGN, name: '' };
  const card = cardTemplateById(id);
  if (card) {
    // A photo card: its decoration is drawn here and uploaded like any picture.
    const scale = 6;
    const [w, h] = cardArtSize(card);
    const art = card.art ? await uploadPicture(await svgToPng(cardArtSvg(card, scale), w * scale, h * scale), 'image/png') : '';
    return { ...cardDesign(card, { art }), name: card.name, template: card.id };
  }
  if (id.startsWith(`${CUSTOM}:`)) {
    const d = (await loadCustomDesigns()).find((x) => x.id === id.slice(CUSTOM.length + 1));
    if (!d) throw new Error('That custom design is no longer available');
    return { ...d.design, name: d.name, customId: d.id };
  }
  const t = templateById(id);
  if (!t) throw new Error('That template is no longer available');
  let url;
  if (artFile(t)) {
    const res = await fetch(artFile(t));
    if (!res.ok) throw new Error('Could not load the template picture');
    const type = /\.png$/i.test(artFile(t)) ? 'image/png' : 'image/jpeg';
    url = await uploadPicture(new Blob([await res.arrayBuffer()], { type }), type);
  } else {
    const scale = 6;
    const [w, h] = artSize(t);
    url = await uploadPicture(await svgToPng(artSvg(t, scale), w * scale, h * scale), 'image/png');
  }
  return { ...templateDesign(t, url), name: t.name, template: t.id };
}
const pickedName = (id) => (id === BLANK ? 'Blank' : id.startsWith(`${CUSTOM}:`) ? customDesigns?.find((x) => x.id === id.slice(CUSTOM.length + 1))?.name ?? 'custom design' : anyTemplate(id)?.name ?? 'template');

async function openDesigner(templateId) {
  if (!templateId) return designModal(null, { fromEdit: true });
  if (!templateId.startsWith(`${CUSTOM}:`)) toast('Setting up the template…');
  try {
    const design = await designFromTemplate(templateId);
    // A template changed in the Designer is saved as your own: "Custom Champagne".
    if (anyTemplate(templateId)) design.name = `Custom ${design.name}`;
    return designModal(design, { fromEdit: true });
  } catch (e) {
    return toast(e.message, true);
  }
}

// thenDesign: the Design button on this screen saves the occasion first, then opens the design window
// (with a template: { template: id }).
async function saveOccasion(form, { thenDesign = false } = {}) {
  const f = form.elements;
  const dated = f.kind.value !== 'card'; // cards and labels have no date, time or place
  const body = {
    name: f.namedItem('name').value.trim(), kind: f.kind.value,
    date: dated ? f.date.value : '', time: dated ? f.time.value.trim() : '', location: dated ? f.location.value.trim() : '', subject: dated ? f.honoree.value.trim() : '',
    nameStyle: f.nameStyle.value, greetStyle: f.greetStyle.value, notes: f.notes.value.trim(),
    // The plain message from earlier versions is kept; designs are saved from the design window.
    invite: { subject: f.subject.value.trim(), message: (form.dataset.form === 'occasion-new' ? '' : state.occ?.occasion?.invite?.message) || undefined },
  };
  if (!body.name) return modalError('Give the occasion a name.');
  const isNew = form.dataset.form === 'occasion-new';
  // A template picked on this screen becomes the design on Save (or opens in the Designer from the
  // Design button). An email needs one or a saved design.
  const picked = form.dataset.template || '';
  // Blank only opens an empty page in the Designer; Save on its own doesn't put an empty design on the occasion.
  const template = picked === BLANK ? '' : picked;
  const hasDesign = !isNew && Boolean(state.occ?.occasion?.design?.html);
  // An email needs a design marked Current (Blank only starts one in the Designer).
  const current = form.querySelector('.tpl-current')?.closest('.tpl-card')?.dataset.id;
  if (!thenDesign && body.kind === 'email' && (!current || current === BLANK)) return modalError('An email template needs to be selected or a design saved');
  await withBusy(form.querySelector('.btn.primary'), async () => {
    let res;
    try {
      res = isNew ? await api('/occasions', { method: 'POST', body }) : await api(`/occasions/${state.occasionId}`, { method: 'PUT', body: { ...body, baseUpdatedAt: form.dataset.base || null } });
    } catch (err) {
      return resolveConflict(err, 'occasion', {
        saveMine: async (theirs) => { form.dataset.base = theirs.updatedAt ?? ''; return saveOccasion(form, { thenDesign }); },
        loadTheirs: async (theirs) => { await openOccasion(state.occasionId); await refreshOccasions(); render(); occasionModal(theirs); toast('Showing their version'); },
      });
    }
    await refreshOccasions();
    closeModal();
    state.view = 'occasions';
    if (isNew) { state.occFilter = res.copied ? 'on' : 'all'; state.occSearch = ''; }
    await openOccasion(res.occasion.id);
    render();
    if (thenDesign) { await openDesigner(thenDesign.template ?? (picked || undefined), { fromEdit: true }); return; }
    if (template) {
      try {
        const design = await designFromTemplate(template);
        state.occ.occasion = (await api(`/occasions/${state.occasionId}/design`, { method: 'PUT', body: { ...design, baseUpdatedAt: state.occ.occasion.design?.updatedAt ?? null } })).occasion;
        render();
        toast(`${isNew ? 'Created' : 'Saved'} with ${pickedName(template)}`);
      } catch (e) {
        toast(`Saved, but the template couldn't be added: ${e.message}`, true);
      }
      return;
    }
    toast(isNew ? (res.copied ? `Created with ${plural(res.copied, 'household')} from the earlier list` : 'Created. Tick who it\'s for.') : 'Saved');
  });
}

// ---------- printing ----------

// The last name in the return address, for a monogram: from the return name ("The Szmansky Family"), else yours.
function returnLastName() {
  const p = state.me?.profile ?? {};
  return householdLastName({ labelName: p.returnName || '' }) || p.lastName || '';
}

function returnLines() {
  const p = state.me?.profile ?? {};
  const name = p.returnName || [p.firstName, p.lastName].filter(Boolean).join(' ');
  return isMailable(p.returnAddress) ? addressLines(name, p.returnAddress) : [];
}

let lastPrinted = [];

// ---------- printing ----------
// First what to print (invitations, addresses or return addresses), then what to print it on; only
// the stock that suits that choice is offered. Everything prints in a new tab through the browser's
// print dialog. Tips live on the help page.
// Envelopes: only the sizes you use (Settings > Printer).
// Labels and envelopes: only the sizes you use (Settings > Printer). Addresses go on address labels;
// return addresses on return-address labels first, then address labels.
const myEnvelopes = () => usedEnvelopes(state.me?.profile?.print?.envelopes).map((k) => [k, ENVELOPES[k].name]);
const myLabels = (group) => usedLabels(state.me?.profile?.print?.labels).filter((k) => LABEL_SHEETS[k].group === group).map((k) => [k, LABEL_SHEETS[k].name]);
const PRINT_MEDIA = {
  get invitations() { return Object.entries(INVITE_MEDIA).map(([k, m]) => [k, m.name]); },
  get cards() { return Object.entries(CARD_MEDIA).map(([k, m]) => [k, m.name]); },
  get addresses() { return [...myLabels('Address labels'), ...myLabels('Shipping and large labels'), ...myEnvelopes(), ['checklist', 'Occasion Report']]; },
  get return() { return [...myLabels('Return address labels'), ...myLabels('Address labels'), ...myLabels('Shipping and large labels'), ...myEnvelopes()]; },
};
// On envelopes, Addresses and Return addresses are the same print: each envelope gets the recipient
// and the return address (in the chosen design) together.
// Printing follows the occasion: its Address Greeting Style for the first line of addresses, and its
// Invitation Greeting for the greeting inside each invitation.
const inviteGreetStyle = (o) => (['formal', 'household'].includes(o?.greetStyle) ? o.greetStyle : 'informal');
const isEnvelope = (media) => Boolean(ENVELOPES[media]);

// The last stock chosen for each kind of printing (this browser only).
function printPrefs() { try { return JSON.parse(localStorage.getItem('oab.print') || '{}'); } catch { return {}; } }
function savePrintPref(prefs) { try { localStorage.setItem('oab.print', JSON.stringify({ ...printPrefs(), ...prefs })); } catch { /* not saved */ } }

// Makes "Copy of …" with the same settings and list (mailed and sent marks start fresh).
async function duplicateOccasion(el) {
  if (el.dataset.busy) return;
  el.dataset.busy = '1';
  try {
    const { occasion, copied } = await api(`/occasions/${el.dataset.id}/duplicate`, { method: 'POST' });
    await refreshOccasions();
    render();
    toast(`Created "${occasion.name}"${copied ? ` with ${plural(copied, 'household')} on the list` : ''}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    delete el.dataset.busy;
  }
}

function printModal() {
  const o = state.occ.occasion;
  const tags = tagMap();
  const unmailed = [...tags.values()].filter((t) => !t.mailedAt).length;
  const hasReturn = returnLines().length > 0;
  const invite = kindOf(o) === 'invite';
  const designed = Boolean(o.design?.html);
  const cards = kindOf(o) === 'card' && designed; // printed cards designed in the Card Designer
  // Return labels: the last design picked, shown in its theme.
  const retStyle = labelStyle(printPrefs().retStyle).id;
  const retTheme = labelStyle(retStyle).group;
  const whatChoice = (value, label, { checked = false, disabled = false } = {}) => `<label><input type="radio" name="what" value="${value}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span>${label}</span></label>`;
  openModal('Print', `
    <div class="print-what"><span class="field-label">Print</span><div class="seg fp-seg" role="radiogroup" aria-label="Print">
      ${invite ? whatChoice('invitations', 'Invitations', { checked: designed, disabled: !designed }) : ''}
      ${cards ? whatChoice('cards', 'Cards', { checked: true }) : ''}
      ${whatChoice('addresses', 'Addresses', { checked: !(invite && designed) && !cards })}
      ${whatChoice('return', 'Return addresses', { disabled: !hasReturn })}
    </div></div>
    ${invite && !designed ? '<p class="small muted" style="margin:0">Design the invitation (Edit › Design invitation…) to print it.</p>' : ''}
    ${!hasReturn ? '<p class="small muted" style="margin:0">Return addresses: set yours in Settings first.</p>' : ''}
    <label>Print on<select name="media"></select></label>
    <div class="grid-2" data-for="who">
      <label>Who<select name="who">
        <option value="unmailed">Not mailed yet (${unmailed})</option>
        <option value="all">Everyone on the list (${tags.size})</option>
        <option value="shown">On the list and shown below (${shownRecipients().filter((h) => tags.has(h.id)).length})</option></select></label>
      <label>Order<select name="order"><option value="name">By last name</option><option value="zip">By ZIP code</option></select></label>
    </div>
    <div class="print-what" data-for="orient"><span class="field-label">Orientation</span><div class="seg fp-seg" role="radiogroup" aria-label="Orientation">
      <label><input type="radio" name="orient" value="portrait" ${printPrefs().orient === 'landscape' ? '' : 'checked'}><span>Portrait</span></label>
      <label><input type="radio" name="orient" value="landscape" ${printPrefs().orient === 'landscape' ? 'checked' : ''}><span>Landscape</span></label>
    </div></div>
    <div data-for="style" class="stack">
      <label>Styles<select name="retTheme">${LABEL_THEMES.map((g) => `<option value="${g}" ${g === retTheme ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
      <div class="lbl-styles" role="radiogroup" aria-label="Label style">
      ${LABEL_THEMES.map((g) => `<div class="lbl-grid" data-theme="${g}" ${g === retTheme ? '' : 'hidden'}>${LABEL_STYLES.filter((x) => x.group === g).map((x) => `<label class="lbl-opt" title="${esc(x.name)}"><input type="radio" name="retStyle" value="${x.id}" ${retStyle === x.id ? 'checked' : ''}>
        <span class="lbl-prev">${hasReturn ? renderReturnLabel(x.id, returnLines(), { last: returnLastName() }) : ''}</span><span class="lbl-name">${esc(x.name)}</span></label>`).join('')}</div>`).join('')}
    </div></div>
    <label class="check" data-for="retonly"><input type="checkbox" name="retOnly"> Return address only</label>
    <label data-for="count">How many<input name="count" type="number" min="1" max="500" value="${Math.max(1, tags.size)}" style="max-width:110px"></label>
    <label data-for="start">Start on label number<input name="start" type="number" min="1" max="30" value="1" style="max-width:110px"></label>
    <label class="check" data-for="back"><input type="checkbox" name="withBack" checked> Print the address on the back</label>
    <label data-for="cardback">On the back<select name="cardBack"></select></label>
    <label class="check" data-for="ret"><input type="checkbox" name="withReturn" ${hasReturn ? 'checked' : 'disabled'}> Return address in the corner</label>
    <label class="check" data-for="outline"><input type="checkbox" name="outline"> Draw outlines (test print on plain paper)</label>
    <div data-after hidden class="notice"></div>`, {
    form: 'print',
    foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Close</button><button class="btn primary">Print…</button></div>',
  });
  syncPrintForm({ whatChanged: true });
  showLabelPreviews();
}

// Styles: show one theme's designs; if the picked design isn't in it, pick that theme's first one.
function showLabelTheme(form, theme) {
  form.querySelectorAll('.lbl-grid').forEach((g) => { g.hidden = g.dataset.theme !== theme; });
  const grid = form.querySelector(`.lbl-grid[data-theme="${theme}"]`);
  if (grid && !grid.querySelector('input:checked')) grid.querySelector('input').checked = true;
  requestAnimationFrame(() => grid?.querySelectorAll('.lbl-prev').forEach(fitLabel));
}

// The label designs use a few web fonts and their own styles; both are added to the app once.
let labelStylesLoaded = null;
function ensureLabelStyles() {
  labelStylesLoaded ??= new Promise((resolve) => {
    document.head.insertAdjacentHTML('beforeend', `<style id="label-styles">${LABEL_CSS}</style>`);
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: LABEL_FONT_LINK, id: 'label-fonts' });
    link.onload = resolve; link.onerror = resolve;
    setTimeout(resolve, 5000);
    document.head.appendChild(link);
    // Refit the previews whenever more fonts arrive.
    document.fonts?.addEventListener?.('loadingdone', () => modal.querySelectorAll('.lbl-prev').forEach(fitLabel));
  });
  return labelStylesLoaded;
}
// Each preview refits itself whenever its text changes size: when it first becomes visible (the
// Style section starts hidden), and when a font arrives, however late the browser loads it.
async function showLabelPreviews() {
  const previews = [...modal.querySelectorAll('.lbl-prev')];
  if (!previews.length) return;
  const loaded = ensureLabelStyles();
  if (typeof ResizeObserver === 'function') {
    const pending = new Set();
    const refit = () => { pending.forEach(fitLabel); pending.clear(); };
    const ro = new ResizeObserver((entries) => {
      if (!pending.size) requestAnimationFrame(refit);
      for (const e of entries) { const p = e.target.closest('.lbl-prev'); if (p) pending.add(p); }
    });
    previews.forEach((p) => p.querySelectorAll('.fit > span').forEach((t) => ro.observe(t)));
    const stop = () => { ro.disconnect(); modal.removeEventListener('close', stop); };
    modal.addEventListener('close', stop);
  }
  previews.forEach(fitLabel); // with whatever fonts are here now
  await loaded;
  await loadLabelFonts(document);
  modal.querySelectorAll('.lbl-prev').forEach(fitLabel);
}

// Shows what applies to the current choices. whatChanged: refill "Print on" and the greeting default.
function syncPrintForm({ whatChanged = false } = {}) {
  const form = modal.querySelector('form');
  const f = form.elements;
  const what = f.what.value || 'addresses';
  if (whatChanged) {
    const options = PRINT_MEDIA[what];
    // An envelope stays picked when switching between Addresses and Return addresses. Otherwise return
    // addresses start on the first return-address label sheet (the list's first), and the others from
    // their last choice.
    // Invitations laid out on a card start on that card, the way it was laid out.
    const card = what === 'invitations' || what === 'cards' ? /data-free="([^"]+)"[^>]*data-orient="(\w+)"/.exec(state.occ?.occasion?.design?.html ?? '') : null;
    const keep = card ? card[1] : isEnvelope(f.media.value) && !['invitations', 'cards'].includes(what) ? f.media.value : what === 'return' ? options[0][0] : printPrefs()[what];
    f.media.innerHTML = options.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
    f.media.value = options.some(([k]) => k === keep) ? keep : options[0][0];
    if (card) { const r = form.querySelector(`[name=orient][value="${card[2]}"]`); if (r) r.checked = true; }
  }
  const media = f.media.value;
  const postcard = what === 'invitations' && INVITE_MEDIA[media]?.postcard;
  const show = (k, on) => { form.querySelector(`[data-for=${k}]`).hidden = !on; };
  const envelope = isEnvelope(media) && !['invitations', 'cards'].includes(what);
  // Printed cards: what goes on the back of flat cards (folded cards have theirs on the same sheet).
  const backs = what === 'cards' ? cardBackOptions(CARD_MEDIA[media]) : [];
  if (what === 'cards') {
    const was = f.cardBack.value || printPrefs().cardBack;
    f.cardBack.innerHTML = backs.map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
    f.cardBack.value = backs.some(([k]) => k === was) ? was : backs[0]?.[0] ?? 'none';
  }
  show('cardback', backs.length > 1);
  const retOnly = what === 'return' && envelope && f.retOnly.checked; // envelopes to address by hand
  show('retonly', what === 'return' && envelope);
  show('count', retOnly);
  show('who', what !== 'return' || (envelope && !retOnly));
  show('orient', what === 'invitations' || what === 'cards');
  const sheet = LABEL_SHEETS[media];
  show('start', Boolean(sheet));
  if (sheet) f.start.max = String(sheet.cols * sheet.rows);
  // Styles only under Return addresses; Addresses on envelopes puts the return address in the plain style.
  const styled = what === 'return' && (Boolean(sheet) || envelope);
  show('style', styled);
  // Hidden previews can't be measured, so they're fitted once they show.
  if (styled) requestAnimationFrame(() => form.querySelectorAll('.lbl-prev').forEach(fitLabel));
  show('back', Boolean(postcard));
  show('ret', (what === 'addresses' && envelope) || Boolean(postcard && f.withBack.checked) || (what === 'cards' && backs.length > 1 && f.cardBack.value === 'address'));
  show('outline', Boolean(sheet) || (isEnvelope(media) && what !== 'cards') || media === 'avery8387');
}

function chosenHouseholds(f, { needAddress }) {
  const tags = tagMap();
  const byId = hhById();
  const shownIds = new Set(shownRecipients().map((h) => h.id));
  let households = [...tags.values()]
    .filter((t) => f.who.value === 'all' || (f.who.value === 'unmailed' ? !t.mailedAt : shownIds.has(t.householdId)))
    .map((t) => byId.get(t.householdId)).filter(Boolean);
  const skipped = needAddress ? households.filter((h) => !isMailable(h.address)) : [];
  if (needAddress) households = households.filter((h) => isMailable(h.address));
  households.sort(f.order.value === 'zip'
    ? (a, b) => String(a.address?.zip ?? '').localeCompare(String(b.address?.zip ?? '')) || byName(a, b)
    : byName);
  return { households, skipped };
}

// The first line of an address: the occasion's Address Greeting Style, falling back to the Household Greeting.
const addressName = (h, o) => envelopeName({ ...h, formalName: effectiveFormalName(h) }, o.nameStyle);

function skippedToast(skipped) {
  if (skipped.length) toast(`Skipped ${plural(skipped.length, 'household')} with no complete address: ${skipped.slice(0, 3).map((h) => h.labelName).join(', ')}${skipped.length > 3 ? '…' : ''}`, true);
}

function showAfterPrint(message) {
  const after = modal.querySelector('[data-after]');
  after.hidden = false;
  after.innerHTML = `<span>${message}${lastPrinted.length && canEdit() ? ` Once they're in the mail, mark ${plural(lastPrinted.length, 'household')} as mailed.` : ''}</span>
    ${lastPrinted.length && canEdit() ? '<button type="button" class="btn sm primary" data-action="mark-printed">Mark mailed</button>' : ''}`;
}

// Opens the pages in the new tab, as a page of their own with a small script that waits for fonts
// and pictures, fits any text that's too long (fitLabel), then opens the browser's print dialog
// (where "Save as PDF" makes a PDF). A real page, rather than one written into a blank tab, loads
// its fonts reliably.
const fontCss = new Map(); // web-font stylesheet text, fetched once per address
// prepare: a function run in the new page (as text) once fonts are in, before fitting and printing.
async function printPages(win, { title, css, body, fontHref = '', prepare = null }) {
  let fonts = '';
  if (fontHref) {
    if (!fontCss.has(fontHref)) fontCss.set(fontHref, await fetch(fontHref).then((r) => (r.ok ? r.text() : '')).catch(() => ''));
    fonts = fontCss.get(fontHref) ? `<style>${fontCss.get(fontHref)}</style>` : `<link rel="stylesheet" href="${esc(fontHref)}">`;
  }
  const script = `(async () => {
    const fit = ${fitLabel.toString()};
    const loadFonts = ${loadLabelFonts.toString()};
    await loadFonts(document);
    await Promise.resolve(document.fonts && document.fonts.ready).catch(() => {});
    await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r; }))));
    ${prepare ? `(${prepare.toString()})(document);` : ''}
    fit(document.body);
    await new Promise((r) => setTimeout(r, 300)); // fonts that arrived late: fit once more
    fit(document.body);
    window.focus(); window.print();
  })();`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    ${fonts}<style>${css}</style></head><body>${body}<script>${script.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  win.location.replace(url);
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

const openPrintTab = () => {
  const win = window.open('', '_blank'); // opened right away, in the click, so the browser doesn't block it
  if (!win) modalError('Your browser blocked the new tab. Allow pop-ups for this site and try again.');
  return win;
};

// Printed invitations: the design filled in for each household, one card per cell of the chosen
// stock. On postcards the back can carry the address, each sheet's back following its front and
// laid out so every address lands behind its own invitation (two-sided, flip on long edge).
async function printInvitations(form, win) {
  const f = form.elements;
  const o = state.occ.occasion;
  const media = INVITE_MEDIA[f.media.value] ?? INVITE_MEDIA.avery8387;
  const backs = Boolean(media.postcard && f.withBack.checked);
  const { households, skipped } = chosenHouseholds(f, { needAddress: backs });
  const problem = !households.length ? (skipped.length ? 'Nobody chosen has a complete mailing address for the back.' : 'Nobody to print for.')
    : !o.design?.html ? 'Design the invitation first.' : '';
  if (problem) { win.close(); return modalError(problem); }
  skippedToast(skipped);
  const layout = inviteLayout(media, f.orient.value);
  const [cw, ch] = layout.card;
  const ret = backs && f.withReturn.checked ? returnLines() : [];
  // Content drawn the other way round from its place is turned a quarter to fit it.
  const place = (html, turn, cls = '') => (turn
    ? `<div class="turned ${cls}" style="width:${ch}in;height:${cw}in;transform:translate(${cw}in,0) rotate(90deg)">${html}</div>`
    : `<div class="upright ${cls}">${html}</div>`);
  const front = (h) => place(renderDesign(o.design, fieldValues({ occasion: o, greeting: greetingFor(h, inviteGreetStyle(o)), fromName: fromName(), note: tagMap().get(h.id)?.note }), { padding: `${media.pad}in`, fill: true }), layout.rotateFront);
  // The address side always runs along the card's long side.
  const back = (h) => place(`${ret.length ? `<div class="ret">${ret.map(esc).join('<br>')}</div>` : ''}
      <div class="to">${addressLines(addressName(h, o), h.address).map(esc).join('<br>')}</div>`, cw < ch, 'back');
  const body = invitePages(households.length, media, { backs }).map((pg) => `<section class="sheet">${pg.cells.map((i, c) => {
    const x = (c % media.cols) * cw;
    const y = Math.floor(c / media.cols) * ch;
    const inner = i === null ? '' : pg.side === 'front' ? front(households[i]) : back(households[i]);
    return `<div class="cell${f.outline.checked ? ' outlined' : ''}" style="left:${x}in;top:${y}in">${inner}</div>`;
  }).join('')}</section>`).join('');
  lastPrinted = households.map((h) => h.id);
  showAfterPrint(`${plural(households.length, 'invitation')} opened in a new tab.`);
  await printPages(win, {
    title: `${o.name} - invitations`,
    fontHref: fontLink(o.design),
    body,
    css: `
      @page { size: ${layout.sheet[0]}in ${layout.sheet[1]}in; margin: 0; }
      html, body { margin: 0; }
      .sheet { position: relative; width: ${layout.sheet[0]}in; height: ${layout.sheet[1]}in; overflow: hidden; break-after: page; page-break-after: always; background: #fff; }
      .sheet:last-child { break-after: auto; page-break-after: auto; }
      .cell { position: absolute; width: ${cw}in; height: ${ch}in; overflow: hidden; box-sizing: border-box; }
      .cell.outlined { outline: 1px dashed #9a9a9a; outline-offset: -1px; }
      .turned { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
      .upright { position: absolute; inset: 0; }
      .turned > .design, .upright > .design { height: 100%; box-sizing: border-box; }
      .design.design-free p { margin: 0; }
      .design p { margin: 0 0 12px; }
      .design img { max-width: 100%; height: auto; }
      .back { font-family: Helvetica, Arial, sans-serif; color: #000; }
      .back .ret { position: absolute; left: 0.3in; top: 0.3in; max-width: 45%; font-size: 8pt; line-height: 1.25; }
      .back .to { position: absolute; left: 46%; top: 47%; transform: translateY(-50%); max-width: 50%; font-size: 12pt; line-height: 1.3; overflow-wrap: anywhere; }
      @media screen { body { background: #8a8a8a; padding: 16px 0; } .sheet { margin: 0 auto 16px; box-shadow: 0 2px 10px rgba(0,0,0,.35); } }
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
  });
  return undefined;
}

// Printed cards: what can go on the back of a flat card: its designed back, the address (postcards),
// or nothing. Folded cards print their back with the front.
function cardBackOptions(media) {
  if (!media || media.folded) return [];
  const o = state.occ.occasion;
  return [
    ...(/data-item=/.test(o.design?.back ?? '') ? [['design', "The card's back"]] : []),
    ...(media.postcard ? [['address', 'The address']] : []),
    ['none', 'Nothing'],
  ];
}

// Printed cards: the card filled in for each household. Flat cards print one per cell of the stock,
// with the card's back or the address on the back (two-sided, flip on the long edge). Folded cards:
// a Letter sheet each, the back and front side by side on the outside, then the inside on the other
// side of the sheet (two-sided, flip on the short edge).
async function printCards(form, win) {
  const f = form.elements;
  const o = state.occ.occasion;
  const media = CARD_MEDIA[f.media.value] ?? CARD_MEDIA.card5x7;
  const backKind = media.folded ? 'none' : f.cardBack.value || 'none';
  const { households, skipped } = chosenHouseholds(f, { needAddress: backKind === 'address' });
  const problem = !households.length ? (skipped.length ? 'Nobody chosen has a complete mailing address for the back.' : 'Nobody to print for.')
    : !o.design?.html ? 'Design the card first.' : '';
  if (problem) { win.close(); return modalError(problem); }
  skippedToast(skipped);
  const landscape = f.orient.value === 'landscape';
  const notes = tagMap();
  const values = (h) => fieldValues({ occasion: o, greeting: greetingFor(h, inviteGreetStyle(o)), fromName: fromName(), note: notes.get(h.id)?.note });
  const side = (h, html) => renderDesign({ ...o.design, html }, values(h), { padding: `${media.pad}in`, fill: true });
  const hasInside = /data-item=/.test(o.design.inside ?? '');
  const hasBack = /data-item=/.test(o.design.back ?? '');
  const outline = f.outline?.checked ? ' outlined' : '';
  let sheet; let body;
  // A panel: content w × h inches at (x, y) on the sheet, turned by deg (0, 90, -90 or 180).
  const panel = (x, y, w, h, html, deg = 0) => {
    const turned = deg === 90 || deg === -90;
    const [iw, ih] = turned ? [h, w] : [w, h];
    const move = { 0: '', 90: `translate(${w}in,0) rotate(90deg)`, '-90': `translate(0,${h}in) rotate(-90deg)`, 180: `translate(${w}in,${h}in) rotate(180deg)` }[deg];
    return `<div class="cell${outline}" style="left:${x}in;top:${y}in;width:${w}in;height:${h}in"><div class="turned" style="width:${iw}in;height:${ih}in;transform:${move}">${html}</div></div>`;
  };
  if (media.folded) {
    // Portrait cards fold down the middle of a landscape sheet; landscape cards across a portrait one.
    const [pw, ph] = landscape ? [media.card[1], media.card[0]] : media.card;
    sheet = landscape ? [pw, ph * 2] : [pw * 2, ph];
    const pages = [];
    for (const h of households) {
      const back = hasBack ? side(h, o.design.back) : '';
      pages.push(landscape
        ? panel(0, 0, pw, ph, back, 180) + panel(0, ph, pw, ph, side(h, o.design.html))
        : panel(0, 0, pw, ph, back) + panel(pw, 0, pw, ph, side(h, o.design.html)));
      if (hasInside) pages.push(landscape ? panel(0, ph, pw, ph, side(h, o.design.inside)) : panel(pw, 0, pw, ph, side(h, o.design.inside)));
    }
    body = pages.map((pg) => `<section class="sheet">${pg}</section>`).join('');
  } else {
    const layout = inviteLayout(media, f.orient.value);
    const [cw, ch] = layout.card;
    sheet = layout.sheet;
    const ret = backKind === 'address' && f.withReturn.checked ? returnLines() : [];
    const front = (h) => side(h, o.design.html);
    // Two-sided on the long edge: a back turned the other way round from its front lines up with it.
    const back = (h) => (backKind === 'design' ? { html: side(h, o.design.back), deg: layout.rotateFront ? -90 : 0 }
      : { html: `<div class="back">${ret.length ? `<div class="ret">${ret.map(esc).join('<br>')}</div>` : ''}<div class="to">${addressLines(addressName(h, o), h.address).map(esc).join('<br>')}</div></div>`, deg: cw < ch ? 90 : 0 });
    const backs = backKind !== 'none' && (backKind !== 'design' || hasBack);
    body = invitePages(households.length, media, { backs }).map((pg) => `<section class="sheet">${pg.cells.map((i, c) => {
      if (i === null) return '';
      const x = (c % media.cols) * cw;
      const y = Math.floor(c / media.cols) * ch;
      if (pg.side === 'front') return panel(x, y, cw, ch, front(households[i]), layout.rotateFront ? 90 : 0);
      const b = back(households[i]);
      return panel(x, y, cw, ch, b.html, b.deg);
    }).join('')}</section>`).join('');
  }
  lastPrinted = households.map((h) => h.id);
  showAfterPrint(`${plural(households.length, 'card')} opened in a new tab.`);
  await printPages(win, {
    title: `${o.name} - cards`,
    fontHref: fontLink(o.design),
    body,
    css: `
      @page { size: ${sheet[0]}in ${sheet[1]}in; margin: 0; }
      html, body { margin: 0; }
      .sheet { position: relative; width: ${sheet[0]}in; height: ${sheet[1]}in; overflow: hidden; break-after: page; page-break-after: always; background: #fff; }
      .sheet:last-child { break-after: auto; page-break-after: auto; }
      .cell { position: absolute; overflow: hidden; box-sizing: border-box; }
      .cell.outlined { outline: 1px dashed #9a9a9a; outline-offset: -1px; }
      .turned { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
      .turned > .design { height: 100%; box-sizing: border-box; }
      .design.design-free p { margin: 0; }
      .back { position: absolute; inset: 0; font-family: Helvetica, Arial, sans-serif; color: #000; }
      .back .ret { position: absolute; left: 0.3in; top: 0.3in; max-width: 45%; font-size: 8pt; line-height: 1.25; }
      .back .to { position: absolute; left: 46%; top: 47%; transform: translateY(-50%); max-width: 50%; font-size: 12pt; line-height: 1.3; overflow-wrap: anywhere; }
      @media screen { body { background: #8a8a8a; padding: 16px 0; } .sheet { margin: 0 auto 16px; box-shadow: 0 2px 10px rgba(0,0,0,.35); } }
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
  });
  return undefined;
}

// The Address book report: the households shown, numbered, with everything on their cards.
async function printAddressBook() {
  const win = window.open('', '_blank');
  if (!win) return toast('Your browser blocked the new tab. Allow pop-ups for this site and try again.', true);
  const book = currentBook();
  const title = book && !book.own ? `${bookLabel(book)} address book` : 'Address book';
  const filters = [state.search.trim() ? `Search: "${state.search.trim()}"` : '', ...filterChips(state.filters.people).map((c) => c.label)].filter(Boolean);
  // The report opens as its own page, so the logo needs its full address.
  const { css, body } = addressBookReport(shownHouseholds(), { title, filters, logo: new URL('icon-192.png', window.location.href).href, site: window.location.host });
  return printPages(win, { title, css, body, prepare: paginateReport });
}

// Everything prints the same way: the pages open in a new tab with the print dialog.
async function runPrint(form) {
  const f = form.elements;
  const what = f.what.value;
  const media = f.media.value;
  const retStyle = what === 'return' ? f.retStyle?.value || 'plain' : 'plain'; // other designs: from Return addresses
  const envelope = isEnvelope(media);
  // On envelopes, the return address goes in the corner (always, from Return addresses).
  const envReturn = envelope && (what === 'return' || f.withReturn.checked);
  savePrintPref({ [what]: media, ...(what === 'invitations' ? { orient: f.orient.value } : {}), ...(what === 'return' ? { retStyle } : {}), ...(what === 'cards' && f.cardBack.value ? { cardBack: f.cardBack.value } : {}) });
  const win = openPrintTab();
  if (!win) return undefined;
  if (what === 'invitations') return printInvitations(form, win);
  if (what === 'cards') return printCards(form, win);
  const print = state.me?.profile?.print ?? {};
  const outline = f.outline.checked;
  const labelOpts = { offsetX: print.labelOffsetX ?? 0, offsetY: print.labelOffsetY ?? 0, outline };
  const envOpts = { envelope: media, offsetX: print.envelopeOffsetX ?? 0, offsetY: print.envelopeOffsetY ?? 0, outline, turn: print.envelopeTurn };
  let pages;
  let households = [];
  let fontHref = '';
  let title;
  if (what === 'return' && envelope && f.retOnly.checked) {
    // Envelopes with only the return address, to address by hand.
    const lines = returnLines();
    if (!lines.length) { win.close(); return modalError('Set your return address in Settings first.'); }
    title = 'Return addresses';
    const count = Math.min(500, Math.max(1, Math.floor(Number(f.count.value)) || 1));
    const retLabel = renderReturnLabel(retStyle, lines, { last: returnLastName() });
    pages = envelopesHtml(Array.from({ length: count }, () => ({ retLabel })), envOpts);
    if (retStyle !== 'plain') fontHref = LABEL_FONT_LINK;
  } else if (what === 'return' && !envelope) {
    const lines = returnLines();
    if (!lines.length) { win.close(); return modalError('Set your return address in Settings first.'); }
    title = 'Return addresses';
    // The rest of the sheet, from the starting label, in the chosen style.
    const sheet = LABEL_SHEETS[media] ?? LABEL_SHEETS.avery5195;
    const per = sheet.cols * sheet.rows;
    const start = Math.min(per, Math.max(1, Number(f.start.value) || 1));
    const label = renderReturnLabel(retStyle, lines, { last: returnLastName() });
    pages = labelSheetsHtml(Array(per - start + 1).fill(label), { ...labelOpts, sheet: LABEL_SHEETS[media] ? media : 'avery5195', start });
    if (retStyle !== 'plain') fontHref = LABEL_FONT_LINK;
  } else if (media === 'checklist') {
    // A numbered list with boxes to tick, for addressing envelopes by hand (everyone chosen, with an
    // address or not).
    const { households: chosen } = chosenHouseholds(f, { needAddress: false });
    if (!chosen.length) { win.close(); return modalError('Nobody to print for.'); }
    households = chosen;
    const o = state.occ.occasion;
    const tags = tagMap();
    const items = chosen.map((h) => ({ name: addressName(h, o), address: h.address, members: h.members, mailedAt: tags.get(h.id)?.mailedAt }));
    title = `${o.name} - addresses`;
    pages = addressChecklist(items, {
      title: o.name,
      subtitle: [f.who.selectedOptions[0]?.textContent.replace(/\s*\(\d+\)$/, '') ?? '', f.order.value === 'zip' ? 'By ZIP code' : 'By last name'].filter(Boolean),
      logo: new URL('icon-192.png', window.location.href).href, site: window.location.host,
    });
    lastPrinted = []; // a report to double-check the list, not envelopes: nothing to mark mailed
    showAfterPrint('Opened in a new tab with the print window.');
    await printPages(win, { title, css: pages.css, body: pages.body, prepare: paginateReport });
    return undefined;
  } else {
    // Addresses, on labels or envelopes; on envelopes from either button, with the return address.
    const chosen = chosenHouseholds(f, { needAddress: true });
    households = chosen.households;
    if (!households.length) { win.close(); return modalError(chosen.skipped.length ? 'Nobody chosen has a complete mailing address.' : 'Nobody to print for.'); }
    skippedToast(chosen.skipped);
    title = `${state.occ.occasion.name} - addresses`;
    const items = households.map((h) => addressLines(addressName(h, state.occ.occasion), h.address));
    const lines = envReturn ? returnLines() : [];
    if (envReturn && !lines.length) { win.close(); return modalError('Set your return address in Settings first.'); }
    const retLabel = lines.length ? renderReturnLabel(retStyle, lines, { last: returnLastName() }) : '';
    if (retLabel && retStyle !== 'plain') fontHref = LABEL_FONT_LINK;
    pages = envelope
      ? envelopesHtml(items.map((to) => ({ to, retLabel })), envOpts)
      : labelSheetsHtml(items.map((lines) => renderReturnLabel('plain', lines)), { ...labelOpts, sheet: media, start: Number(f.start.value) || 1 });
  }
  lastPrinted = households.map((h) => h.id);
  showAfterPrint('Opened in a new tab with the print window.');
  await printPages(win, { title, fontHref, css: pages.css, body: pages.body });
  return undefined;
}

// ---------- design window (Invitations and Emails) ----------
// Emails are laid out in rows of one to three columns (designer-rows.js): blocks of text, pictures,
// lines and space, dragged anywhere in the rows, and saved as tables every mail app draws the same
// way. Invitations are laid out freely on the card (designer-free.js): text, pictures and lines
// dragged and sized anywhere. Both share this window: the name, the text toolbar (fonts, sizes,
// colors, alignment, lists, fill-in fields such as {{greeting}}), the page's background and border,
// undo and redo, the color window and the preview. The API cleans the HTML on save.
const FONT_SIZES = [['2', 'Small'], ['3', 'Normal'], ['4', 'Large'], ['5', 'Larger'], ['6', 'Huge']];
const PT_SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 60, 72];
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
let designRange = null; // the text selection, kept while the toolbar has focus
let designer = null;    // the open Designer's page (rows for emails, free for invitations)

function loadFont(design) {
  const href = fontLink(design);
  if (!href || document.querySelector(`link[href="${CSS.escape(href)}"]`)) return;
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
}
// All web fonts, so the font list shows each one in its own face.
function loadAllFonts() {
  loadFont({ html: FONTS.filter((f) => f.web).map((f) => f.stack).join(' '), font: '' });
}

// Colors offered in the color window: classic invitation colors.
const PALETTE = ['#000000', '#1d2125', '#4b5563', '#9ca3af', '#ffffff', '#fdf6e3', '#f5e6c8', '#c9a227', '#b8860b', '#7f1d1d',
  '#9f1239', '#dc2626', '#f472b6', '#ea580c', '#facc15', '#14532d', '#16a34a', '#0f766e', '#1e3a8a', '#2563eb', '#7c3aed', '#78350f'];
const EYE_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
const UPLOAD_ICON = '<svg class="dz-icon" viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const UNDO_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M5.5 3.5 2.5 6.5l3 3M2.75 6.5h6.5a4 4 0 0 1 0 8H7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const REDO_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="m10.5 3.5 3 3-3 3M13.25 6.5h-6.5a4 4 0 0 0 0 8H9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ALIGN = (w) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="${{ l: 'M2 3h12M2 6.5h8M2 10h12M2 13.5h8', c: 'M2 3h12M4 6.5h8M2 10h12M4 13.5h8', r: 'M2 3h12M6 6.5h8M2 10h12M6 13.5h8' }[w]}" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
// Divider lines: the same styles as the page border (drawn by mail apps), plus calligraphy flourishes
// (drawn here and saved as pictures).
const LINE_STYLES = [['thin', 'Thin line'], ['thick', 'Thick line'], ['double', 'Double line'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['rounded', 'Rounded'], ['groove', 'Engraved']];
const LINE_CSS = { thin: '1px solid', thick: '4px solid', double: '5px double', dashed: '2px dashed', dotted: '3px dotted', groove: '6px groove' };
const LINE_OPTIONS = `${LINE_STYLES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}<optgroup label="Calligraphy">${FLOURISHES.map((f) => `<option value="${f.key}">${esc(f.label.replace(' flourish', ''))}</option>`).join('')}</optgroup>`;
const toHexColor = (c) => {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c ?? '');
  return m ? `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : (/^#[0-9a-f]{6}$/i.test(c ?? '') ? c.toLowerCase() : null);
};
// A divider line as HTML: a styled <hr> for the plain styles, a flourish picture for the others.
async function lineHtml(type, color, width) {
  const meta = `data-line="${type}" data-line-color="${color}"`;
  if (LINE_CSS[type]) return `<hr ${meta} style="border:0;border-top:${LINE_CSS[type]} ${color};height:0;width:${width};margin:0 auto">`;
  if (type === 'rounded') return `<hr ${meta} style="border:0;height:4px;border-radius:2px;background-color:${color};width:${width};margin:0 auto">`;
  const f = FLOURISHES.find((x) => x.key === type) ?? FLOURISHES[0];
  const url = await uploadPicture(await drawFlourish(f.key, color), 'image/png');
  return `<img ${meta} src="${esc(url)}" alt="${esc(f.label)}" style="display:block;width:${width};max-width:100%;height:auto;margin:0 auto">`;
}
/** A divider line element's style and color, or null when it isn't one. */
function lineInfo(el) {
  if (!el) return null;
  let type = el.dataset.line || null;
  if (!type && el.tagName === 'IMG') type = flourishByLabel(el.getAttribute('alt'))?.key ?? null;
  if (!type && el.tagName === 'HR') {
    if (el.style.backgroundColor && !el.style.borderTopStyle) type = 'rounded';
    else {
      const w = parseFloat(el.style.borderTopWidth) || 1;
      const st = el.style.borderTopStyle;
      type = ['double', 'dashed', 'dotted', 'groove'].includes(st) ? st : w >= 3 ? 'thick' : 'thin';
    }
  }
  if (!type) return null;
  return { type, color: el.dataset.lineColor || toHexColor(el.style.borderTopColor) || toHexColor(el.style.backgroundColor) || '#9ca3af' };
}

// A picture from the computer: big photos are scaled down to 1600px wide (animated GIFs are left
// alone), then it's uploaded. Resolves to its address.
async function uploadPictureFile(file) {
  if (!PICTURE_TYPES.includes(file.type)) throw new Error('Pictures must be PNG, JPEG, GIF or WebP.');
  modalError('');
  const busy = modal.querySelector('[data-add=image]');
  busy?.classList.add('busy');
  try {
    let blob = file;
    if (file.type !== 'image/gif') {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
      if (bitmap && bitmap.width > 1600) {
        const scale = 1600 / bitmap.width;
        const c = Object.assign(document.createElement('canvas'), { width: 1600, height: Math.round(bitmap.height * scale) });
        c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
        blob = await new Promise((r) => c.toBlob(r, file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.88));
      }
      bitmap?.close?.();
    }
    if (blob.size > 5 * 1024 * 1024) throw new Error('That picture is too large (over 5 MB).');
    return await uploadPicture(blob, blob.type || file.type);
  } finally {
    busy?.classList.remove('busy');
  }
}
// Asks for a picture file and uploads it; resolves to its address (null if none was chosen).
const pickPicture = () => new Promise((resolve, reject) => {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: PICTURE_TYPES.join(',') });
  input.addEventListener('change', () => { const f = input.files[0]; if (!f) resolve(null); else uploadPictureFile(f).then(resolve, reject); }, { once: true });
  input.addEventListener('cancel', () => resolve(null), { once: true });
  input.click();
});

const ADD_ICONS = {
  photo: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.5 4.5v-2a1 1 0 0 1 1-1h2M11.5 1.5h2a1 1 0 0 1 1 1v2M14.5 11.5v2a1 1 0 0 1-1 1h-2M4.5 14.5h-2a1 1 0 0 1-1-1v-2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="6" cy="6.5" r="1.2" fill="currentColor"/><path d="m3.5 11.5 3-3 2 2 1.5-1.5 2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  text: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 3.5h10M8 3.5v9.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  image: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="5.5" cy="6.25" r="1.25" fill="currentColor"/><path d="m2.5 12 3.8-3.8 2.4 2.4 1.8-1.8L13.5 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  line: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2 8h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M2 4.5h4M2 11.5h7" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" opacity=".45"/></svg>',
  spacer: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 2v12M5.5 4.5 8 2l2.5 2.5M5.5 11.5 8 14l2.5-2.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

// start: a design to begin from instead of the saved one (a template); nothing changes until Save.
// fromEdit: opened from the Edit occasion screen, so Cancel (or ✕, or Esc) goes back to it.
function designModal(start = null, { fromEdit = false } = {}) {
  const o = state.occ.occasion;
  const email = kindOf(o) === 'email';
  const card = kindOf(o) === 'card'; // a printed card: photos, and a back (and inside, folded)
  const d = { ...DESIGN_DEFAULTS, ...(start ?? o.design ?? {}) };
  const html = start?.html ?? o.design?.html ?? (card ? '<p><br></p>' : starterHtml(o.invite?.message));
  const media = card ? CARD_MEDIA : INVITE_MEDIA;
  loadAllFonts();
  loadFont(d);
  const colorInput = (name, value, label, title, extra = '') => `<span class="tb-swatch" ${extra}><span class="tb-label">${label}</span><button type="button" class="tb-color" data-color-for="${name}" title="${title}" aria-label="${title}" aria-haspopup="dialog" style="background:${esc(value)}"></button><input type="color" name="${name}" value="${esc(value)}" data-design="${name}" class="native-color" tabindex="-1" aria-hidden="true"></span>`;
  const designName = start?.name ?? o.design?.name ?? '';
  const addBtn = (type, label, title) => `<button type="button" class="tb tb-add" data-add="${type}" title="${title}">${ADD_ICONS[type]} <span>${label}</span></button>`;
  const sizes = email ? FONT_SIZES : PT_SIZES.map((pt) => [`${pt}pt`, `${pt} pt`]);
  openModal(email ? 'Email Designer' : card ? 'Card Designer' : 'Invitation Designer', `
    <label class="design-namebar">Name<input name="designName" maxlength="60" value="${val(designName)}" autocomplete="off"></label>
    <div class="design-toolbar" role="toolbar" aria-label="Formatting">
      <span class="tb-group">
        <button type="button" class="tb" data-history="undo" title="Undo (⌘Z)" aria-label="Undo" disabled>${UNDO_ICON}</button>
        <button type="button" class="tb" data-history="redo" title="Redo (⇧⌘Z)" aria-label="Redo" disabled>${REDO_ICON}</button>
      </span>
      <select data-design="font" aria-label="Font" title="Font">${FONTS.map((f) => `<option value="${f.key}" ${f.key === d.font ? 'selected' : ''} style="font-family:${esc(f.stack)}">${esc(f.label)}</option>`).join('')}</select>
      <select data-design="fontSize" aria-label="Size" title="Size"><option value="">Size</option>${sizes.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <span class="tb-group">
        <button type="button" class="tb" data-cmd="bold" title="Bold" aria-label="Bold"><b>B</b></button>
        <button type="button" class="tb" data-cmd="italic" title="Italic" aria-label="Italic"><i>I</i></button>
        <button type="button" class="tb" data-cmd="underline" title="Underline" aria-label="Underline"><u>U</u></button>
      </span>
      ${colorInput('color', d.color, 'Text', 'Text color')}
      <span class="tb-group">
        <button type="button" class="tb" data-cmd="justifyLeft" title="Align left" aria-label="Align left">${ALIGN('l')}</button>
        <button type="button" class="tb" data-cmd="justifyCenter" title="Center" aria-label="Center">${ALIGN('c')}</button>
        <button type="button" class="tb" data-cmd="justifyRight" title="Align right" aria-label="Align right">${ALIGN('r')}</button>
      </span>
      <button type="button" class="tb" data-cmd="insertUnorderedList" title="Bulleted list" aria-label="Bulleted list">•≡</button>
      <select data-design="field" aria-label="Insert a fill-in field" title="Insert a fill-in field"><option value="">Insert field</option>${DESIGN_FIELDS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
      <span class="tb-break"></span>
      ${addBtn('text', 'Text', email ? 'Add text (click, or drag onto the page)' : 'Add a text box')}
      ${addBtn('image', 'Picture', email ? 'Add a picture (click, or drag onto the page)' : 'Add a picture')}
      ${card ? addBtn('photo', 'Photo', 'Add a photo spot') : ''}
      ${addBtn('line', 'Line', email ? 'Add a line (click, or drag onto the page)' : 'Add a line')}
      ${email ? addBtn('spacer', 'Space', 'Add space (click, or drag onto the page)') : ''}
      ${email ? `<span class="tb-rowadd"><span class="tb-label">Row</span>${Object.keys(ROW_LAYOUTS).map((k) => `<button type="button" class="tb" data-add-row="${k}" title="Add a row: ${esc(ROW_LAYOUTS[k].label)} (click, or drag onto the page)" aria-label="Add a row: ${esc(ROW_LAYOUTS[k].label)}">${LAYOUT_ICON(k)}</button>`).join('')}</span>` : ''}
      <span class="tb-spacer"></span>
      ${card ? `<span class="tb-group tb-sides" role="group" aria-label="Side of the card">${[['front', 'Front'], ['back', 'Back'], ['inside', 'Inside']].map(([k, l]) => `<button type="button" class="tb tb-side" data-side="${k}" aria-pressed="${k === 'front'}" title="${l} of the card" ${k === 'inside' ? 'hidden' : ''}>${l}</button>`).join('')}</span>` : ''}
      ${email ? '' : `<label class="tb-swatch"><span class="tb-label">Card</span><select data-design-card aria-label="Card size">${Object.entries(media).map(([k, m]) => `<option value="${k}">${esc(cardLabel(m))}</option>`).join('')}</select></label>
      <span class="tb-group">${[['portrait', 'Portrait'], ['landscape', 'Landscape']].map(([k, l]) => `<button type="button" class="tb tb-orient" data-orient="${k}" aria-pressed="false" title="${l}">${ORIENT_ICON(k)}</button>`).join('')}</span>`}
      ${colorInput('background', d.background, 'Background', 'Background color')}
      <label class="tb-swatch"><span class="tb-label">Border</span><select data-design="border" aria-label="Border">${BORDERS.map((x) => `<option value="${x.key}" ${x.key === d.border ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      ${colorInput('borderColor', d.borderColor, 'Color', 'Border color', `data-border-color ${d.border === 'none' ? 'hidden' : ''}`)}
    </div>
    <div class="color-pop" data-color-pop hidden role="dialog" aria-label="Choose a color"></div>
    <div class="design-imgbar" data-design-ctxbar hidden></div>
    <div class="design-stage ${email ? 'rows' : 'free'}">
      <div class="design-canvas ${email ? 'rows' : 'free'}" data-design-canvas data-font="${esc(d.font)}" data-color="${esc(d.color)}" style="background:${esc(d.background)};color:${esc(d.color)};font-family:${esc(fontByKey(d.font).stack)}">
        <div data-design-root></div>
      </div>
      <div class="design-preview" data-design-preview-pane hidden>
        <div class="preview-nav">
          <button type="button" class="btn ghost sm" data-preview-step="-1" aria-label="Previous household">‹</button>
          <span data-preview-pos></span>
          <button type="button" class="btn ghost sm" data-preview-step="1" aria-label="Next household">›</button>
        </div>
        <div data-preview-body></div>
      </div>
    </div>`, {
    form: 'design', wide: 'xl', base: o.design?.updatedAt ?? '',
    foot: `<div class="left-actions"><button type="button" class="btn btn-preview" data-design-preview aria-pressed="false" title="See it filled in for each household">${EYE_ICON} Preview</button></div><div class="right"><button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary">Save design</button></div>`,
  });
  if (fromEdit) modal.querySelector('form').dataset.back = 'occasion';
  try { document.execCommand('styleWithCSS', false, true); } catch { /* older browsers */ }
  wireDesign(email ? 'rows' : 'free', html, card ? { back: start ? start.back ?? '' : o.design?.back ?? '', inside: start ? start.inside ?? '' : o.design?.inside ?? '' } : null);
}
const ORIENT_ICON = (k) => (k === 'portrait'
  ? '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="4" y="1.75" width="8" height="12.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>'
  : '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.75" y="4" width="12.5" height="8" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>');
// "5 × 7 in cards" → "5 × 7 in", "Avery 8387 postcards (4¼ × 5½ in, 4 per sheet)" → "4¼ × 5½ in (Avery 8387)"
const cardLabel = (m) => {
  const size = /(\d[^\s(]*\s×\s\d[^\s,)]*\sin)/.exec(m.name)?.[1] ?? m.name;
  const avery = /Avery \d+/.exec(m.name)?.[0];
  return avery ? `${size} (${avery})` : m.folded ? `${size} folded` : size;
};

// cardSides: a printed card's back and inside (HTML), or null for invitations and emails.
function wireDesign(mode, html, cardSides = null) {
  const form = modal.querySelector('form');
  const canvas = modal.querySelector('[data-design-canvas]');
  const root = modal.querySelector('[data-design-root]');
  const ctxbar = modal.querySelector('[data-design-ctxbar]');
  const bar = modal.querySelector('.design-toolbar');
  const bgInput = modal.querySelector('[name=background]');
  const colorIn = modal.querySelector('[data-design=color]');
  const fontSel = modal.querySelector('[data-design=font]');
  const sizeSel = modal.querySelector('[data-design=fontSize]');
  const undoBtn = modal.querySelector('[data-history=undo]');
  const redoBtn = modal.querySelector('[data-history=redo]');
  const borderSel = modal.querySelector('[data-design=border]');
  const borderColor = modal.querySelector('[name=borderColor]');
  const textSwatch = modal.querySelector('[data-color-for=color]');
  const colorInput = (name, value, label, title, extra = '') => `<span class="tb-swatch" ${extra}><span class="tb-label">${label}</span><button type="button" class="tb-color" data-color-for="${name}" title="${title}" aria-label="${title}" aria-haspopup="dialog" style="background:${esc(value)}"></button><input type="color" name="${name}" value="${esc(value)}" data-design="${name}" class="native-color" tabindex="-1" aria-hidden="true"></span>`;
  const run = async (fn) => { try { return await fn(); } catch (e) { modalError(e.message); return undefined; } };
  let record = () => {}; let recordSoon = () => {};
  // Printed cards: each side is laid out in turn on the one card on screen.
  let sides = cardSides ? { front: html, back: cardSides.back, inside: cardSides.inside } : null;
  let curSide = 'front';
  let syncing = false; // turning the other sides along with this one: one step for undo
  const ctx = {
    bar: ctxbar, canvas, colorInput, esc, toHex: toHexColor, run,
    changed: (soon) => (syncing ? null : soon ? recordSoon() : record()),
    lineHtml, lineInfo, lineOptions: LINE_OPTIONS, pickPicture, uploadFile: uploadPictureFile,
    lineColor: () => (borderByKey(borderSel.value).css ? borderColor.value : canvas.dataset.color),
    cards: cardSides ? CARD_MEDIA : INVITE_MEDIA,
    side: () => curSide,
    templateSide: (id, side, orient) => { const t = cardTemplateById(id); return t ? cardSideLayout(t, side, orient, { art: t.art ? 'art' : '' }) : null; },
  };
  const ed = mode === 'rows' ? createRowsEditor(root, ctx) : createFreeEditor(root, ctx);
  designer = ed;
  modal.addEventListener('close', () => { ed.destroy(); if (designer === ed) designer = null; document.removeEventListener('selectionchange', onSelection); }, { once: true });

  // The page border, drawn like the finished design: a frame a little inside the edge.
  const pageFrame = Object.assign(document.createElement('div'), { className: 'page-frame' });
  if (mode === 'free') canvas.prepend(pageFrame);
  const applyBorder = () => {
    const b = borderByKey(borderSel.value);
    modal.querySelector('[data-border-color]').hidden = !b.css;
    if (mode === 'free') {
      pageFrame.hidden = !b.css;
      pageFrame.style.border = b.css ? `${b.css} ${borderColor.value}` : '';
      pageFrame.style.borderRadius = b.radius ?? '';
      return;
    }
    canvas.style.padding = b.css ? '16px' : '';
    root.style.border = b.css ? `${b.css} ${borderColor.value}` : '';
    root.style.borderRadius = b.radius ?? '';
    root.style.padding = b.css ? '16px' : '';
  };
  applyBorder();

  // The card's size and shape (invitations).
  const cardSel = modal.querySelector('[data-design-card]');
  const syncCard = () => {
    if (mode !== 'free') return;
    const c = ed.card();
    cardSel.value = c.size;
    modal.querySelectorAll('[data-orient]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.orient === c.orient)));
  };
  const hasParts = (h) => /data-item=/.test(h ?? '');
  const blankSide = () => { const c = ed.card(); return freeHtml({ size: c.size, orient: c.orient, shape: c.shape, items: [] }); };
  const allSides = () => (sides ? { ...sides, [curSide]: ed.html() } : null);
  // Loads a side, turned to the card as it is now.
  const loadSide = (k, c) => {
    curSide = k;
    ed.load(hasParts(sides[k]) || k === 'front' ? sides[k] : blankSide());
    const n = ed.card();
    if (n.size !== c.size || n.orient !== c.orient) ed.setCard(c.size, c.orient);
  };
  const syncSides = () => {
    modal.querySelectorAll('[data-side]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.side === curSide));
      if (b.dataset.side === 'inside') b.hidden = !CARD_MEDIA[ed.card().size]?.folded;
    });
  };
  const showSide = (k) => {
    if (!sides || k === curSide) return;
    ed.select(null);
    const c = ed.card();
    sides[curSide] = ed.html();
    syncing = true;
    loadSide(k, c);
    syncing = false;
    syncSides();
  };
  // A new card size or shape: every side of a printed card takes it.
  const changeCard = (size, orient) => {
    syncing = true;
    ed.setCard(size, orient);
    if (sides) {
      const c = ed.card();
      const here = curSide;
      sides[here] = ed.html();
      for (const k of ['front', 'back', 'inside']) {
        if (k === here || !hasParts(sides[k])) continue;
        loadSide(k, c);
        sides[k] = ed.html();
      }
      curSide = here;
      ed.load(sides[here]);
      if (curSide === 'inside' && !CARD_MEDIA[c.size]?.folded) loadSide('front', c);
    }
    syncing = false;
    syncCard();
    syncSides();
    record();
  };
  cardSel?.addEventListener('change', () => changeCard(cardSel.value, ed.card().orient));
  bar.addEventListener('click', (e) => {
    const or = e.target.closest('[data-orient]');
    if (or && mode === 'free') changeCard(ed.card().size, or.dataset.orient);
    const side = e.target.closest('[data-side]');
    if (side) showSide(side.dataset.side);
  });
  if (sides) form.cardSides = allSides;

  // ---- text: selection and formatting ----
  const liveRange = () => Boolean(designRange && root.contains(designRange.startContainer) && ed.textHost(designRange.startContainer));
  const keepRange = () => {
    const sel = window.getSelection();
    if (sel.rangeCount && root.contains(sel.getRangeAt(0).commonAncestorContainer) && ed.textHost(sel.getRangeAt(0).startContainer)) designRange = sel.getRangeAt(0).cloneRange();
  };
  const restore = () => {
    if (!liveRange()) return false;
    ed.textHost(designRange.startContainer).focus();
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(designRange);
    return true;
  };
  const selectAll = (el) => { const r = document.createRange(); r.selectNodeContents(el); designRange = r; };
  // The kept selection is in text that can be typed in now (a text box no longer being typed in is
  // formatted as a whole instead).
  const editableRange = () => liveRange() && ed.textHost(designRange.startContainer).isContentEditable;
  const hasSelection = () => editableRange() && !designRange.collapsed;
  const textTarget = () => (editableRange() ? ed.textHost(designRange.startContainer) : ed.wholeText());
  // Formats the selected words; with nothing selected, all of the selected text box or block.
  const exec = (cmd, value = null, { whole = false } = {}) => {
    if (whole || !editableRange()) {
      const t = textTarget();
      if (!t) return false;
      selectAll(t);
    }
    restore();
    document.execCommand(cmd, false, value);
    keepRange();
    return true;
  };

  // ---- undo / redo: the whole design (parts, text, font, colors, card) ----
  const snap = () => {
    const all = allSides();
    return { html: all ? all.front : ed.html(), back: all?.back ?? '', inside: all?.inside ?? '', font: canvas.dataset.font, color: canvas.dataset.color, background: bgInput.value, border: borderSel.value, borderColor: borderColor.value };
  };
  const same = (a, b) => ['html', 'back', 'inside', 'font', 'color', 'background', 'border', 'borderColor'].every((k) => a[k] === b[k]);
  let history = [];
  let at = 0;
  let pending = null;
  const syncHistory = () => { undoBtn.disabled = at === 0; redoBtn.disabled = at === history.length - 1; };
  record = () => {
    clearTimeout(pending); pending = null;
    const now = snap();
    if (same(now, history[at])) return;
    history.splice(at + 1, Infinity, now);
    if (history.length > 200) history.shift();
    at = history.length - 1;
    syncHistory();
  };
  recordSoon = () => { clearTimeout(pending); pending = setTimeout(record, 500); };
  const setFont = (key) => { canvas.dataset.font = key; canvas.style.fontFamily = fontByKey(key).stack; fontSel.value = key; };
  const setColor = (c) => { canvas.dataset.color = c; canvas.style.color = c; colorIn.value = c; textSwatch.style.background = c; };
  const apply = (s) => {
    if (sides) {
      sides = { front: s.html, back: s.back, inside: s.inside };
      ed.load(hasParts(sides[curSide]) || curSide === 'front' ? sides[curSide] : blankSide());
      syncSides();
    } else ed.load(s.html);
    setFont(s.font); setColor(s.color);
    bgInput.value = s.background; canvas.style.background = s.background;
    borderSel.value = s.border; borderColor.value = s.borderColor; applyBorder();
    for (const [n, v] of [['background', s.background], ['borderColor', s.borderColor]]) {
      const sw = modal.querySelector(`[data-color-for="${n}"]`); if (sw) sw.style.background = v;
    }
    designRange = null;
    syncCard();
    syncHistory();
  };
  const step = (dir) => {
    if (pending) record(); // finish the step being typed
    const to = at + dir;
    if (to < 0 || to >= history.length) return;
    at = to;
    apply(history[at]);
  };
  bar.addEventListener('click', (e) => {
    const h = e.target.closest('[data-history]');
    if (h) step(h.dataset.history === 'undo' ? -1 : 1);
  });
  form.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    if (e.target.closest?.('input, select, textarea')) return;
    const k = e.key.toLowerCase();
    if (k === 'z') { e.preventDefault(); step(e.shiftKey ? 1 : -1); } else if (k === 'y') { e.preventDefault(); step(1); }
  });
  root.addEventListener('input', recordSoon);
  root.addEventListener('keyup', keepRange);
  root.addEventListener('mouseup', keepRange);
  root.addEventListener('input', keepRange);

  // ---- the toolbar ----
  // Buttons act without stealing the text selection; a color window or list remembers it first.
  bar.addEventListener('mousedown', (e) => { if (e.target.closest('button.tb')) e.preventDefault(); });
  bar.addEventListener('pointerdown', (e) => { if (e.target.closest('input[type=color], select, [data-color-for]')) keepRange(); });
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (b) { if (exec(b.dataset.cmd)) record(); syncToolbar(); }
  });
  // Adding parts: click to add (emails: or drag onto the page).
  for (const b of bar.querySelectorAll('[data-add]')) {
    if (mode === 'rows') ed.palette(b, b.dataset.add);
    else b.addEventListener('click', () => run(() => ed.add(b.dataset.add)));
  }
  for (const b of bar.querySelectorAll('[data-add-row]')) ed.palette(b, `row:${b.dataset.addRow}`);
  // Free layouts: sizes in points on the card, kept relative to the card's width.
  const cardWidthIn = () => (mode === 'free' ? ed.card().shape[0] : 0);
  function setPointSize(pt) {
    const host = textTarget();
    if (!host) return false;
    if (!hasSelection()) selectAll(host);
    restore();
    document.execCommand('fontSize', false, '7');
    const cqw = `${Math.round(ptToCqw(pt, cardWidthIn()) * 1000) / 1000}cqw`;
    host.querySelectorAll('font[size="7"]').forEach((f) => { const s = document.createElement('span'); s.style.fontSize = cqw; s.append(...f.childNodes); f.replaceWith(s); });
    host.querySelectorAll('[style*="xxx-large"]').forEach((el) => { el.style.fontSize = cqw; });
    keepRange();
    return true;
  }
  bar.addEventListener('change', (e) => {
    const t = e.target;
    const what = t.dataset.design;
    if (what === 'font') {
      const stack = fontByKey(t.value).stack;
      // These words, else all of the text box or block being typed in or selected, else the whole design.
      if (!(hasSelection() ? exec('fontName', stack) : exec('fontName', stack, { whole: true }))) setFont(t.value);
      record();
      syncToolbar();
    }
    if (what === 'border') { applyBorder(); record(); }
    if (what === 'fontSize' && t.value && t.value !== 'current') {
      const done = mode === 'free' ? setPointSize(parseFloat(t.value)) : (hasSelection() ? exec('fontSize', t.value) : exec('fontSize', t.value, { whole: true }));
      if (done) record();
      syncToolbar();
    }
    if (what === 'field' && t.value) {
      const field = `{{${t.value}}}`;
      t.value = '';
      if (editableRange()) { exec('insertText', field); record(); return; }
      const host = ed.wholeText();
      if (host) {
        const r = document.createRange(); r.selectNodeContents(host.lastElementChild ?? host); r.collapse(false); designRange = r;
        exec('insertText', field); record(); return;
      }
      ed.addText(mode === 'free' ? `<p style="text-align:center">${field}</p>` : `<p>${field}</p>`);
    }
  });
  // Colors: Safari's color panel may report a pick only as "change" (other browsers send "input" while
  // dragging), so both are handled; applying the same color twice is harmless.
  const onColor = (e) => {
    const t = e.target;
    if (t.type !== 'color') return;
    const sw = modal.querySelector(`[data-color-for="${t.name}"]`);
    if (sw) sw.style.background = t.value;
    if (t.dataset.design === 'color') {
      if (!(hasSelection() ? exec('foreColor', t.value) : exec('foreColor', t.value, { whole: true }))) setColor(t.value);
      recordSoon(); // dragging through colors is one step
    }
    if (t.dataset.design === 'background') { canvas.style.background = t.value; recordSoon(); }
    if (t.dataset.design === 'borderColor') { applyBorder(); recordSoon(); }
  };
  bar.addEventListener('input', onColor);
  bar.addEventListener('change', onColor);

  // The color window: the color now on the swatch with its code, the colors already used in this
  // design (so text can match the background or border exactly), a palette, a code box, and the
  // computer's own color picker under "More colors…".
  const pop = modal.querySelector('[data-color-pop]');
  let popFor = null;
  const usedColors = () => {
    const found = [canvas.dataset.color, bgInput.value, borderColor.value];
    root.querySelectorAll('[style]').forEach((el) => { found.push(toHexColor(el.style.color), toHexColor(el.style.backgroundColor)); });
    root.querySelectorAll('font[color]').forEach((el) => found.push(toHexColor(el.getAttribute('color'))));
    return [...new Set(found.filter(Boolean).map((c) => c.toLowerCase()))].slice(0, 14);
  };
  const chip = (c) => `<button type="button" class="pop-chip" data-pick="${c}" style="background:${c}" title="${c.toUpperCase()}" aria-label="${c.toUpperCase()}"></button>`;
  const closePop = () => { pop.hidden = true; popFor = null; };
  const pickColor = (hex) => {
    const input = modal.querySelector(`input[name="${popFor}"]`);
    input.value = hex;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    closePop();
  };
  const openPop = (btn) => {
    const input = modal.querySelector(`input[name="${btn.dataset.colorFor}"]`);
    popFor = input.name;
    const now = input.value.toLowerCase();
    pop.innerHTML = `
      <div class="pop-now"><span class="pop-big" style="background:${now}"></span>
        <div><div class="small muted">${esc(btn.title)}</div><b class="mono">${now.toUpperCase()}</b></div></div>
      <div class="small muted">In this design</div>
      <div class="pop-row">${usedColors().map(chip).join('')}</div>
      <div class="small muted">Colors</div>
      <div class="pop-row">${PALETTE.map(chip).join('')}</div>
      <div class="pop-code"><label class="small muted" for="pop-hex">Color code</label>
        <input id="pop-hex" data-pop-hex value="${now.toUpperCase()}" maxlength="7" spellcheck="false" autocomplete="off">
        <button type="button" class="btn sm" data-pop-apply>Use</button></div>
      <button type="button" class="link" data-pop-more>More colors…</button>`;
    pop.querySelectorAll(`[data-pick="${now}"]`).forEach((c) => c.classList.add('on'));
    const r = btn.getBoundingClientRect();
    const host = modal.querySelector('.modal-body').getBoundingClientRect();
    pop.hidden = false;
    pop.style.left = `${Math.max(8, Math.min(r.left - host.left, host.width - pop.offsetWidth - 8))}px`;
    pop.style.top = `${r.bottom - host.top + 6 + modal.querySelector('.modal-body').scrollTop}px`;
  };
  form.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-color-for]');
    if (!sw) return;
    keepRange();
    if (popFor === sw.dataset.colorFor) closePop(); else openPop(sw);
  });
  pop.addEventListener('mousedown', (e) => { if (!e.target.closest('input')) e.preventDefault(); }); // keep the text selection
  pop.addEventListener('click', (e) => {
    const c = e.target.closest('[data-pick]')?.dataset.pick;
    if (c) return pickColor(c);
    if (e.target.closest('[data-pop-apply]')) {
      const v = pop.querySelector('[data-pop-hex]').value.trim();
      const hex = /^#?[0-9a-f]{6}$/i.test(v) ? `#${v.replace('#', '').toLowerCase()}` : null;
      if (hex) pickColor(hex); else pop.querySelector('[data-pop-hex]').focus();
      return undefined;
    }
    if (e.target.closest('[data-pop-more]')) {
      const input = modal.querySelector(`input[name="${popFor}"]`);
      closePop();
      input.click();
    }
    return undefined;
  });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-pop-hex]')) { e.preventDefault(); pop.querySelector('[data-pop-apply]').click(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); }
  });
  modal.addEventListener('pointerdown', (e) => { if (!pop.hidden && !e.target.closest('[data-color-pop], [data-color-for]')) closePop(); });
  ctxbar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });

  // ---- the toolbar follows the text ----
  // Click into any text and the toolbar shows its font, size, color, bold, italic, underline,
  // alignment and list.
  const SIZE_PX = { 2: 13, 3: 16, 4: 18, 5: 24, 6: 32 }; // what the browser draws for each size
  const firstFamily = (ff) => String(ff ?? '').split(',')[0].replace(/['"]/g, '').trim().toLowerCase();
  const fontKeyOf = (ff) => FONTS.find((f) => firstFamily(f.stack) === firstFamily(ff))?.key ?? null;
  const caretEl = () => {
    if (!liveRange()) return null;
    const r = designRange;
    let n = r.startContainer;
    if (n.nodeType !== 1) n = n.parentElement;
    else if (n.childNodes[r.startOffset]?.nodeType === 1) n = n.childNodes[r.startOffset];
    return n && root.contains(n) ? n : null;
  };
  const showSize = (value, label) => {
    let current = sizeSel.querySelector('[data-current]');
    if (value) { current?.remove(); sizeSel.value = value; return; }
    if (!current) { current = new Option('', 'current'); current.dataset.current = ''; sizeSel.add(current, 1); }
    current.textContent = label;
    sizeSel.value = 'current';
  };
  function syncToolbar() {
    const el = caretEl();
    if (!el) return;
    const cs = getComputedStyle(el);
    fontSel.value = fontKeyOf(cs.fontFamily) ?? canvas.dataset.font;
    const px = parseFloat(cs.fontSize);
    if (mode === 'free') {
      const pt = Math.round(cqwToPt((px / canvas.clientWidth) * 100, cardWidthIn()));
      showSize(PT_SIZES.includes(pt) ? `${pt}pt` : '', `${pt} pt`);
    } else {
      const level = Object.keys(SIZE_PX).find((k) => SIZE_PX[k] === Math.round(px));
      showSize(level ?? '', `${Math.round(px)} px`);
    }
    const hex = toHexColor(cs.color);
    if (hex) { colorIn.value = hex; textSwatch.style.background = hex; }
    for (const b of bar.querySelectorAll('[data-cmd]')) {
      let on = false;
      try { on = document.queryCommandState(b.dataset.cmd); } catch { /* not supported */ }
      b.setAttribute('aria-pressed', String(on));
    }
  }
  function onSelection() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !root.contains(sel.getRangeAt(0).startContainer)) return;
    keepRange();
    syncToolbar();
  }
  document.addEventListener('selectionchange', onSelection);

  // Formatting tools are off while the preview shows.
  function lockToolbar(on) {
    bar.querySelectorAll('select, button.tb, input, .tb-color').forEach((el) => {
      if (el.matches('[data-history]')) { el.disabled = on || (el.dataset.history === 'undo' ? at === 0 : at === history.length - 1); return; }
      el.classList.toggle('off', on);
      if ('disabled' in el) el.disabled = on;
    });
  }

  // Preview: the design filled in for each household on the list (‹ ›), with its real greeting
  // and the occasion's date, time and location, exactly as it will print or arrive.
  const previewBtn = modal.querySelector('[data-design-preview]');
  const pane = modal.querySelector('[data-design-preview-pane]');
  let previewAt = 0;
  const previewPeople = () => {
    const tags = tagMap();
    const byId = hhById();
    const onList = [...tags.keys()].map((id) => byId.get(id)).filter(Boolean).sort(byName);
    return onList.length ? onList : [...state.households].sort(byName);
  };
  const currentDesign = () => ({
    html: ed.html(), background: bgInput.value, color: canvas.dataset.color, font: canvas.dataset.font,
    border: borderSel.value, borderColor: borderColor.value,
  });
  const showPreview = () => {
    const list = previewPeople();
    const o = state.occ.occasion;
    previewAt = Math.min(Math.max(0, previewAt), Math.max(0, list.length - 1));
    const h = list[previewAt];
    const greeting = !h ? 'Friend' : kindOf(o) === 'email' ? listGreeting(h, tagMap().get(h.id) ?? {}) : greetingFor(h, inviteGreetStyle(o));
    const design = currentDesign();
    loadFont(design);
    pane.querySelector('[data-preview-pos]').innerHTML = h
      ? `<b>${esc(h.labelName)}</b> <span class="muted">· ${previewAt + 1} of ${list.length}${tagMap().size ? '' : ' in the address book'}</span>`
      : '<span class="muted">No households yet</span>';
    pane.querySelector('[data-preview-step="-1"]').disabled = previewAt <= 0;
    pane.querySelector('[data-preview-step="1"]').disabled = previewAt >= list.length - 1;
    const values = fieldValues({ occasion: o, greeting, fromName: fromName(), note: h ? tagMap().get(h.id)?.note : '' });
    const page = (h, label = '') => `${label ? `<div class="preview-side small muted">${label}</div>` : ''}<div class="preview-page${mode === 'free' ? ' free' : ''}"${mode === 'free' ? ` style="width:${canvas.style.width}"` : ''}>${renderDesign({ ...design, html: h }, values)}</div>`;
    if (sides) {
      // A printed card: each side that has something on it (the inside only on folded cards).
      const all = allSides();
      const shown = [['front', 'Front'], ['back', 'Back'], ['inside', 'Inside']].filter(([k]) => k === 'front' || (hasParts(all[k]) && (k !== 'inside' || CARD_MEDIA[ed.card().size]?.folded)));
      pane.querySelector('[data-preview-body]').innerHTML = shown.map(([k, l]) => page(all[k], shown.length > 1 ? l : '')).join('');
    } else pane.querySelector('[data-preview-body]').innerHTML = page(design.html);
  };
  previewBtn.addEventListener('click', () => {
    const on = pane.hidden;
    if (on) { ed.select(null); closePop(); }
    pane.hidden = !on;
    canvas.hidden = on;
    previewBtn.setAttribute('aria-pressed', String(on));
    lockToolbar(on);
    if (on) showPreview();
  });
  pane.addEventListener('click', (e) => {
    const s = Number(e.target.closest('[data-preview-step]')?.dataset.previewStep);
    if (s) { previewAt += s; showPreview(); }
  });

  // ---- start ----
  const begin = async () => {
    await ed.load(html);
    syncCard();
    if (sides) syncSides();
    history = [snap()];
    at = 0;
    syncHistory();
    if (mode === 'rows') root.querySelector('.rb-text')?.focus();
  };
  // Earlier invitations are laid out once their fonts are in, so each part lands where it printed.
  if (mode === 'free' && !isFreeDesign(html)) document.fonts.ready.then(() => { if (designer === ed) begin(); });
  else begin();
}

async function uploadPicture(blob, type) {
  const { uploadUrl, url } = await api(`/occasions/${state.occasionId}/images`, { method: 'POST', body: { type, size: blob.size } });
  const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': type }, body: blob });
  if (!put.ok) throw new Error(`Upload failed (${put.status})`);
  return url;
}

async function saveDesign(form) {
  const name = form.elements.designName.value.trim();
  if (!name) { form.elements.designName.focus(); return modalError('Give the design a name'); }
  if (!designer) return undefined;
  const cs = form.cardSides?.(); // a printed card: all its sides
  const body = {
    name,
    html: cs ? cs.front : designer.html(),
    ...(cs ? { back: /data-item=/.test(cs.back ?? '') ? cs.back : '', inside: /data-item=/.test(cs.inside ?? '') ? cs.inside : '' } : {}),
    background: form.querySelector('[name=background]').value,
    color: form.querySelector('[data-design-canvas]').dataset.color,
    font: form.querySelector('[data-design-canvas]').dataset.font,
    border: form.querySelector('[data-design=border]').value,
    borderColor: form.querySelector('[name=borderColor]').value,
  };
  // Opened from Edit occasion: back there once it's saved; otherwise the window closes.
  const back = form.dataset.back === 'occasion';
  const done = (occasion) => {
    state.occ.occasion = occasion;
    render();
    if (back) occasionModal(occasion); else closeModal();
    toast(`Saved "${name}"`);
  };
  // Saved as one of your custom designs by its name (the same name replaces it; a new name takes
  // another place, up to CUSTOM_MAX), and as the occasion's design.
  let customId;
  const put = (base) => api(`/occasions/${state.occasionId}/design`, { method: 'PUT', body: { ...body, customId, baseUpdatedAt: base } });
  await withBusy(form.querySelector('.btn.primary'), async () => {
    const { name: _n, ...design } = body;
    const res = await api('/designs', { method: 'POST', body: { kind: designKind(kindOf(state.occ.occasion)), name, design } });
    customId = res.design.id;
    customDesigns = res.designs;
    try {
      return done((await put(form.dataset.base || null)).occasion);
    } catch (err) {
      return resolveConflict(err, 'design', {
        saveMine: async (theirs) => done((await put(theirs.design?.updatedAt ?? null)).occasion),
        loadTheirs: (theirs) => { state.occ.occasion = theirs; render(); designModal(); toast('Showing their version'); },
      });
    }
  });
  return undefined;
}

// ---------- invitations ----------
function invitesModal() {
  const o = state.occ.occasion;
  const tags = tagMap();
  const byId = hhById();
  const on = [...tags.values()].map((t) => ({ t, h: byId.get(t.householdId) })).filter((x) => x.h);
  const withEmail = on.filter((x) => allEmails(x.h).length).sort((a, b) => byName(a.h, b.h));
  const notSent = withEmail.filter((x) => !x.t.invitedAt);
  if (!o.design?.html && !o.invite?.message) {
    openModal('Send emails', '<p style="margin:0">Design the email first.</p>', {
      form: 'noop', foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Close</button><button type="button" class="btn primary" data-action="design">Design email</button></div>',
    });
    return;
  }
  const sample = withEmail[0]?.h;
  const design = o.design?.html ? o.design : { html: starterHtml(o.invite?.message) };
  loadFont(design);
  openModal('Send emails', `
    <div class="invite-preview"><div class="small muted">Subject</div><div><b>${esc(o.invite?.subject || `You're invited: ${o.name}`)}</b></div></div>
    <div class="email-preview">${renderDesign(design, fieldValues({ occasion: o, greeting: sample ? listGreeting(sample, tags.get(sample.id)) : 'Friend', fromName: fromName(), note: sample ? tags.get(sample.id)?.note : '' }), { padding: '20px' })}</div>
    <div class="row-gap">
      <label class="check"><input type="radio" name="who" value="new" checked data-who> Not sent yet (${notSent.length})</label>
      <label class="check"><input type="radio" name="who" value="all" data-who> Everyone with email (${withEmail.length})</label>
    </div>
    ${withEmail.length ? `<div class="send-table-wrap"><table class="items send-table"><thead><tr><th>Household</th><th>To</th><th>Greeting</th></tr></thead><tbody>
      ${withEmail.map(({ h, t }) => sendRow(h, t)).join('')}</tbody></table></div>` : ''}
    <div data-progress hidden class="notice"></div>`, {
    form: 'invites', wide: true,
    foot: `<div class="left-actions"><button type="button" class="btn" data-action="test-invite">Send a test to me</button></div>
      <div class="right"><button type="button" class="btn" data-action="close">Close</button><button class="btn primary">Send</button></div>`,
  });
  syncSendRows();
}

const personName = (m) => [m.firstName, m.lastName].filter(Boolean).join(' ') || m.email;

const joinNames = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '');
/**
 * The greeting text for a style: 'informal' (default), 'formal', 'household', or 'p:<person id>' for one
 * person's first name (e.g. just the dad, or an adult child).
 */
function greetingFor(h, style) {
  if (style === 'formal') return effectiveFormalName(h) || h.labelName;
  if (style === 'household') return h.labelName;
  if (String(style).startsWith('p:')) {
    const m = (h.members ?? []).find((x) => x.id === style.slice(2));
    if (m) return m.firstName || personName(m);
  }
  return h.greeting || h.labelName;
}

// The people it goes to are the ones ticked on the occasion's list; the greeting can still be changed here.
function sendRow(h, t) {
  const id = esc(h.id);
  return `<tr data-send-row="${id}" data-sent="${t.invitedAt ? '1' : ''}">
    <td>${esc(h.labelName)}${t.invitedAt ? ` <span class="pill ok">Sent ${fmtDate(t.invitedAt, { month: 'short', day: 'numeric' })}</span>` : ''}</td>
    <td class="small">${esc(tagPeople(h, t).map(personName).join(', '))}</td>
    <td><select data-greeting="${id}" aria-label="Greeting for ${esc(h.labelName)}"></select></td>
  </tr>`;
}

// Fills each row's Greeting choices with the actual words: Informal, Formal, Household, or any one
// person in the household by first name. It starts on the occasion's Greeting setting and follows
// Send to when a person's name is chosen (send to Mary, greet Mary).
function syncSendRows() {
  const byId = hhById();
  const tags = tagMap();
  const showAll = modal.querySelector('[data-who][value=all]')?.checked;
  modal.querySelectorAll('[data-send-row]').forEach((row) => {
    row.hidden = !showAll && row.dataset.sent === '1';
    if (row.dataset.filled) return;
    row.dataset.filled = '1';
    const h = byId.get(row.dataset.sendRow);
    const to = tagPeople(h, tags.get(h.id));
    const sel = row.querySelector('[data-greeting]');
    const people = (h.members ?? []).filter((m) => m.firstName || m.lastName);
    const opts = [['informal', 'Informal'], ['formal', 'Formal'], ['household', 'Household']]
      .map(([k, l]) => [k, `${greetingFor(h, k)} (${l})`])
      .concat(to.length > 1 ? [['to', joinNames(to.map((m) => m.firstName || personName(m)))]] : [])
      .concat(people.map((m) => [`p:${m.id}`, greetingFor(h, `p:${m.id}`)]));
    const style = state.occ?.occasion?.greetStyle ?? 'informal';
    const chosen = style !== 'person' ? style : to.length === 1 ? `p:${to[0].id}` : to.length > 1 ? 'to' : 'informal';
    sel.innerHTML = opts.map(([k, text]) => `<option value="${esc(k)}" data-text="${esc(k === 'to' ? text : '')}" ${k === chosen ? 'selected' : ''}>${esc(text)}</option>`).join('');
  });
}

async function sendInvites(form) {
  const byId = hhById();
  const rows = [...modal.querySelectorAll('[data-send-row]')].filter((r) => !r.hidden);
  if (!rows.length) return modalError('Nobody to send to.');
  if (!await askConfirm({ title: 'Send emails?', text: `Email ${plural(rows.length, 'household')} now.`, ok: 'Send' })) return undefined;
  const pick = (row) => {
    const h = byId.get(row.dataset.sendRow);
    const sel = row.querySelector('[data-greeting]');
    return [h.id, sel.value === 'to' ? sel.selectedOptions[0].dataset.text : greetingFor(h, sel.value)];
  };
  const chosen = rows.map(pick);
  const prog = modal.querySelector('[data-progress]');
  prog.hidden = false;
  const results = [];
  await withBusy(form.querySelector('.btn.primary'), async () => {
    for (let i = 0; i < chosen.length; i += INVITE_BATCH) {
      prog.textContent = `Sending… ${Math.min(i, chosen.length)} of ${chosen.length}`;
      const batch = chosen.slice(i, i + INVITE_BATCH);
      const res = await api(`/occasions/${state.occasionId}/invites`, {
        method: 'POST',
        body: {
          householdIds: batch.map(([id]) => id),
          greetings: Object.fromEntries(batch.map(([id, g]) => [id, g])),
        },
      });
      results.push(...res.results);
    }
  });
  await openOccasion(state.occasionId);
  await refreshOccasions();
  const sent = results.filter((r) => r.status === 'sent').length;
  const problems = results.filter((r) => r.status !== 'sent');
  prog.innerHTML = `<div><b>${plural(sent, 'email')} sent.</b>${problems.length ? `<ul class="small">${problems.map((r) => `<li>${esc(byId.get(r.householdId)?.labelName ?? '?')}: ${esc(r.reason)}</li>`).join('')}</ul>` : ''}</div>`;
  render();
  return undefined;
}

// ---------- a printed card emailed as pictures ----------
// Each side of the card (front, the inside of a folded card, back) becomes a picture in the email,
// under a few words of real text. Sides with {{greeting}} or {{note}} are made for each household;
// the rest once for everyone.
const CARD_EMAIL_MESSAGE = 'Dear {{greeting}},\n\nWe hope you enjoy our card!\n\n{{from}}';
const hasCardParts = (h) => /data-item=/.test(h ?? '');
const personalSide = (h) => /\{\{\s*(greeting|note)\s*\}\}/.test(h ?? '');
function cardEmailSides(o) {
  const d = o.design ?? {};
  const folded = CARD_MEDIA[/data-free="([^"]+)"/.exec(d.html ?? '')?.[1]]?.folded;
  return [d.html, folded && hasCardParts(d.inside) ? d.inside : '', hasCardParts(d.back) ? d.back : ''].filter(Boolean);
}
let htmlToImageLib = null;
const loadHtmlToImage = () => (htmlToImageLib ??= new Promise((resolve, reject) => {
  const s = Object.assign(document.createElement('script'), { src: 'vendor/html-to-image.js' });
  s.onload = () => resolve(window.htmlToImage);
  s.onerror = () => { htmlToImageLib = null; reject(new Error('The card pictures could not be made. Try again.')); };
  document.head.append(s);
}));
// The design's web fonts with the font files written in, so the pictures use them (a picture of the
// page can't fetch fonts itself). Fetched once per set of fonts.
const embeddedFonts = new Map();
const asDataUrl = (blob) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
function embeddedFontCss(design) {
  const href = fontLink(design);
  if (!href) return Promise.resolve('');
  if (!embeddedFonts.has(href)) {
    embeddedFonts.set(href, (async () => {
      const css = await (await fetch(href)).text();
      const urls = [...new Set([...css.matchAll(/url\((https?:[^)]+)\)/g)].map((m) => m[1]))];
      const files = await Promise.all(urls.map(async (u) => [u, await asDataUrl(await (await fetch(u)).blob())]));
      return files.reduce((text, [u, data]) => text.split(u).join(data), css);
    })().catch(() => { embeddedFonts.delete(href); return ''; }));
  }
  return embeddedFonts.get(href);
}
/** One side of the card, filled in, as a JPEG (1200 pixels wide), uploaded; resolves to its address. */
async function cardPicture(o, html, values) {
  const lib = await loadHtmlToImage();
  loadFont(o.design);
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:600px';
  holder.innerHTML = renderDesign({ ...o.design, html }, values);
  document.body.append(holder);
  try {
    await document.fonts.ready;
    await Promise.all([...holder.querySelectorAll('img')].map((im) => (im.complete ? null : new Promise((r) => { im.onload = r; im.onerror = r; }))));
    const el = holder.firstElementChild;
    const opts = { pixelRatio: 2, quality: 0.88, backgroundColor: '#ffffff', fontEmbedCSS: await embeddedFontCss(o.design) };
    await lib.toJpeg(el, opts); // Safari draws the pictures in it only from the second time
    const blob = await (await fetch(await lib.toJpeg(el, opts))).blob();
    return await uploadPicture(blob, 'image/jpeg');
  } finally {
    holder.remove();
  }
}

function cardEmailsModal() {
  const o = state.occ.occasion;
  const tags = tagMap();
  const byId = hhById();
  const withEmail = [...tags.values()].map((t) => ({ t, h: byId.get(t.householdId) }))
    .filter((x) => x.h && allEmails(x.h).length).sort((a, b) => byName(a.h, b.h));
  const notSent = withEmail.filter((x) => !x.t.invitedAt);
  const sample = withEmail[0]?.h;
  const values = fieldValues({ occasion: o, greeting: sample ? greetingFor(sample, inviteGreetStyle(o)) : 'Friend', fromName: fromName(), note: sample ? tags.get(sample.id)?.note : '' });
  loadFont(o.design);
  openModal('Email cards', `
    <label>Subject<input name="subject" maxlength="200" required value="${val(o.cardEmail?.subject ?? o.name)}"></label>
    <label>Message<textarea name="message" rows="5" maxlength="2000">${esc(o.cardEmail?.message ?? CARD_EMAIL_MESSAGE)}</textarea></label>
    <div class="card-email-preview">${cardEmailSides(o).map((h) => `<div class="preview-page free">${renderDesign({ ...o.design, html: h }, values)}</div>`).join('')}</div>
    <div class="row-gap">
      <label class="check"><input type="radio" name="who" value="new" checked data-who> Not sent yet (${notSent.length})</label>
      <label class="check"><input type="radio" name="who" value="all" data-who> Everyone with email (${withEmail.length})</label>
    </div>
    ${withEmail.length ? `<div class="send-table-wrap"><table class="items send-table"><thead><tr><th>Household</th><th>To</th><th>Greeting</th></tr></thead><tbody>
      ${withEmail.map(({ h, t }) => sendRow(h, t)).join('')}</tbody></table></div>` : ''}
    <div data-progress hidden class="notice"></div>`, {
    form: 'card-emails', wide: true,
    foot: `<div class="left-actions"><button type="button" class="btn" data-action="test-card-email">Send a test to me</button></div>
      <div class="right"><button type="button" class="btn" data-action="close">Close</button><button class="btn primary">Send</button></div>`,
  });
  syncSendRows();
}

const cardEmailWords = (form) => ({ subject: form.elements.subject.value.trim(), message: form.elements.message.value.trim() });

async function testCardEmail(el) {
  const form = el.closest('form');
  const words = cardEmailWords(form);
  if (!words.subject) { form.elements.subject.focus(); return modalError('Give the email a subject.'); }
  const o = state.occ.occasion;
  const row = form.querySelector('[data-send-row]');
  const h = row ? hhById().get(row.dataset.sendRow) : null;
  const greeting = h ? greetingFor(h, inviteGreetStyle(o)) : 'Friend';
  const values = fieldValues({ occasion: o, greeting, fromName: fromName(), note: h ? tagMap().get(h.id)?.note : '' });
  await withBusy(el, async () => {
    const images = [];
    for (const side of cardEmailSides(o)) images.push(await cardPicture(o, side, values));
    const res = await api(`/occasions/${state.occasionId}/card-emails`, { method: 'POST', body: { test: true, ...words, images, greeting } });
    o.cardEmail = words;
    toast(`Test sent to ${res.sentTo}`);
  });
  return undefined;
}

async function sendCardEmails(form) {
  const words = cardEmailWords(form);
  if (!words.subject) { form.elements.subject.focus(); return modalError('Give the email a subject.'); }
  const byId = hhById();
  const tags = tagMap();
  const rows = [...modal.querySelectorAll('[data-send-row]')].filter((r) => !r.hidden);
  if (!rows.length) return modalError('Nobody to send to.');
  if (!await askConfirm({ title: 'Email cards?', text: `Email the card to ${plural(rows.length, 'household')} now.`, ok: 'Send' })) return undefined;
  const chosen = rows.map((row) => {
    const h = byId.get(row.dataset.sendRow);
    const sel = row.querySelector('[data-greeting]');
    return [h.id, sel.value === 'to' ? sel.selectedOptions[0].dataset.text : greetingFor(h, sel.value)];
  });
  const o = state.occ.occasion;
  const sides = cardEmailSides(o);
  const prog = modal.querySelector('[data-progress]');
  prog.hidden = false;
  const results = [];
  await withBusy(form.querySelector('.btn.primary'), async () => {
    // Sides that are the same for everyone are made once.
    prog.textContent = 'Making the card pictures…';
    const everyone = fieldValues({ occasion: o, greeting: '', fromName: fromName() });
    const shared = [];
    for (const side of sides) shared.push(personalSide(side) ? null : await cardPicture(o, side, everyone));
    let made = 0;
    for (let i = 0; i < chosen.length; i += INVITE_BATCH) {
      const batch = chosen.slice(i, i + INVITE_BATCH);
      const images = {};
      if (shared.includes(null)) {
        for (const [hid, greeting] of batch) {
          prog.textContent = `Making cards… ${++made} of ${chosen.length}`;
          const values = fieldValues({ occasion: o, greeting, fromName: fromName(), note: tags.get(hid)?.note });
          images[hid] = [];
          for (const [k, side] of sides.entries()) images[hid].push(shared[k] ?? await cardPicture(o, side, values));
        }
      }
      prog.textContent = `Sending… ${Math.min(i, chosen.length)} of ${chosen.length}`;
      const res = await api(`/occasions/${state.occasionId}/card-emails`, {
        method: 'POST',
        body: {
          ...words,
          householdIds: batch.map(([id]) => id),
          greetings: Object.fromEntries(batch),
          ...(shared.includes(null) ? { images } : { shared }),
        },
      });
      results.push(...res.results);
    }
  });
  await openOccasion(state.occasionId);
  await refreshOccasions();
  const sent = results.filter((r) => r.status === 'sent').length;
  const problems = results.filter((r) => r.status !== 'sent');
  prog.innerHTML = `<div><b>${plural(sent, 'email')} sent.</b>${problems.length ? `<ul class="small">${problems.map((r) => `<li>${esc(byId.get(r.householdId)?.labelName ?? '?')}: ${esc(r.reason)}</li>`).join('')}</ul>` : ''}</div>`;
  render();
  return undefined;
}

// ---------- admin: everyone's accounts ----------
// Only for admins (the user pool's "admin" group); the API checks too. Explanations are on the help page.
let adminUsers = null; // null while loading
let adminTab = 'accounts';
let adminSettings = null;

async function openAdmin(tab = 'accounts') {
  state.view = 'admin';
  state.occasionId = null; state.occ = null;
  adminTab = tab;
  adminUsers = null; adminSettings = null;
  render();
  window.scrollTo(0, 0);
  await Promise.all([
    api('/admin/users').then((r) => { adminUsers = r.users; }).catch((e) => { adminUsers = []; toast(e.message, true); }),
    api('/admin/settings').then((r) => { adminSettings = r.settings; }).catch((e) => { adminSettings = {}; toast(e.message, true); }),
  ]);
  if (state.view === 'admin') render();
}

function adminSettingsPanel() {
  if (!adminSettings) return '<div class="panel"><p class="muted" style="margin:0">Loading…</p></div>';
  return `<form class="panel admin-settings stack" data-form="admin-settings">
    <label>Inactivity timeout (minutes)<input type="number" name="idleMinutes" min="5" max="480" step="1" required value="${val(adminSettings.idleMinutes)}" style="max-width:120px"></label>
    <div><button class="btn primary" title="Save the settings for everyone">Save</button></div>
  </form>`;
}

async function saveAdminSettings(form) {
  return withBusy(form.querySelector('.btn.primary'), async () => {
    const res = await api('/admin/settings', { method: 'PUT', body: { idleMinutes: Number(form.elements.idleMinutes.value) } });
    adminSettings = res.settings;
    if (state.me) state.me.settings = res.settings;
    try { localStorage.setItem(IDLE_KEY, String(res.settings.idleMinutes)); } catch { /* this visit only */ }
    toast('Settings saved');
  });
}

const ACCOUNT_STATUS = { active: ['Active', 'ok'], invited: ['Invited', 'info'] };
function accountStatus(u) {
  if (!u.enabled) return '<span class="pill overdue">Disabled</span>';
  const [label, cls] = ACCOUNT_STATUS[u.status] ?? [u.status.replace(/_/g, ' '), 'unknown'];
  return `<span class="pill ${cls}">${esc(label)}</span>`;
}

function renderAdmin() {
  const me = state.session?.user?.sub;
  const users = adminUsers ?? [];
  const rows = users.map((u) => {
    const self = u.id === me;
    const who = esc(u.name || u.email);
    return `<tr data-account="${esc(u.id)}">
      <td><div class="iname">${who}${u.admin ? ' <span class="pill unknown admin-pill">Admin</span>' : ''}</div>${u.name ? `<div class="small muted">${esc(u.email)}</div>` : ''}</td>
      <td>${accountStatus(u)}</td>
      <td class="small">${u.createdAt ? fmtDate(u.createdAt) : ''}</td>
      <td class="small">${u.lastLoginAt ? esc(new Date(u.lastLoginAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })) : ''}</td>
      <td class="row-actions"><div class="admin-actions">${self ? '' : `
        ${u.status === 'invited' && u.enabled ? `<button type="button" class="icon-btn" data-action="admin-resend" data-id="${esc(u.id)}" data-email="${esc(u.email)}" title="Resend invite" aria-label="Resend the invitation to ${esc(u.email)}">${REFRESH_ICON}</button>` : '<span class="icon-slot"></span>'}
        <button type="button" class="icon-btn" data-action="admin-onoff" data-id="${esc(u.id)}" data-email="${esc(u.email)}" data-on="${u.enabled ? '0' : '1'}" title="${u.enabled ? 'Disable' : 'Enable'}" aria-label="${u.enabled ? 'Disable' : 'Enable'} ${esc(u.email)}">${u.enabled ? BAN_ICON : ENABLE_ICON}</button>
        <button type="button" class="icon-btn admin-del del-btn" data-action="admin-delete" data-id="${esc(u.id)}" data-email="${esc(u.email)}" data-name="${who}" title="Delete ${esc(u.email)}'s account" aria-label="Delete ${esc(u.email)}'s account">${TRASH_BTN}</button>`}</div></td>
    </tr>`;
  }).join('');
  const tabs = `<div class="tabs admin-tabs" role="tablist">${[['accounts', 'Accounts'], ['settings', 'Settings']].map(([id, label]) => `
    <button type="button" role="tab" class="tab" data-action="admin-tab" data-tab="${id}" aria-selected="${id === adminTab}">${label}${id === 'accounts' && adminUsers ? `<span class="count">${users.length}</span>` : ''}</button>`).join('')}</div>`;
  if (adminTab === 'settings') return `<div class="page-head"><h1>Admin</h1></div>${tabs}${adminSettingsPanel()}`;
  return `
  <div class="page-head"><h1>Admin</h1></div>
  ${tabs}
  <div class="admin-bar">
    <button type="button" class="btn primary" data-action="admin-invite-open" title="Email someone an invitation with a temporary password">Invite</button>
  </div>
  <div class="panel tight admin-panel">${adminUsers === null ? '<p class="muted" style="margin:12px">Loading…</p>' : `
    <table class="items admin-table">
      <thead><tr><th>Name</th><th>Status</th><th>Joined</th><th>Last sign-in</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`}</div>`;
}

function adminInviteModal() {
  openModal('Invite someone', '<label>Email address<input type="email" name="email" required autocomplete="off" maxlength="254"></label>', {
    form: 'admin-invite',
    foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary" title="Email an invitation with a temporary password">Invite</button></div>',
  });
  modal.querySelector('[name=email]').focus();
}

async function adminInvite(form) {
  const email = form.elements.email.value.trim();
  if (!email) { form.elements.email.focus(); return modalError('Enter their email address'); }
  return withBusy(form.querySelector('.btn.primary'), async () => {
    const res = await api('/admin/users', { method: 'POST', body: { email } });
    adminUsers = res.users;
    closeModal();
    render();
    toast(`Invitation emailed to ${res.invited}`);
  });
}

async function adminAction(el, what) {
  const { id, email } = el.dataset;
  if (what === 'disable' && !await askConfirm({ title: `Disable ${email}?`, text: "They're signed out and can't sign in until you enable the account again. Nothing is deleted.", ok: 'Disable', danger: true })) return;
  if (what === 'delete' && !await askConfirm({ title: `Delete ${el.dataset.name}?`, text: `This permanently deletes ${email}'s account, address book, occasions and designs, and stops all sharing with it. It can't be undone.`, ok: 'Delete account', danger: true, strict: true })) return;
  await withBusy(el, async () => {
    const res = what === 'delete'
      ? await api(`/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' })
      : await api(`/admin/users/${encodeURIComponent(id)}/${what}`, { method: 'POST' });
    adminUsers = res.users;
    render();
    toast({ resend: `Invitation re-sent to ${email}`, enable: `${email} is enabled`, disable: `${email} is disabled`, delete: `${email} is deleted` }[what]);
  });
}

// ---------- settings ----------
// Tabs across the top, like Vehicle Maintenance. Each tab saves only its own fields.
const SETTINGS_TABS = [['profile', 'Profile'], ['return', 'Return address'], ['security', 'Security'], ['printer', 'Printer'], ['sharing', 'Sharing']];
let settingsTab = 'profile';
let mfaEnrollment = null; // { qr, secret } while setting up an authenticator app

function settingsTabs(active) {
  return `<div class="tabs settings-tabs" role="tablist">${SETTINGS_TABS.map(([id, label]) => `
    <button type="button" role="tab" class="tab" data-action="settings-tab" data-tab="${id}" aria-selected="${id === active}">${label}</button>`).join('')}</div>`;
}

const saveFoot = (label) => `<div></div><div class="right"><button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary">${label}</button></div>`;

function settingsModal(tab = settingsTab) {
  settingsTab = SETTINGS_TABS.some(([id]) => id === tab) ? tab : 'profile';
  if (settingsTab === 'return') return returnAddressTab();
  if (settingsTab === 'security') return securityTab();
  if (settingsTab === 'printer') return printerTab();
  if (settingsTab === 'sharing') return sharingTab();
  return profileTab();
}

function profileTab() {
  const p = state.me?.profile ?? {};
  const email = state.session?.user?.email ?? p.email;
  openModal('Settings', `
    ${settingsTabs('profile')}
    <div class="avatar-row">
      <div class="avatar-edit">
        <div data-avatar-preview>${avatarHtml(p, email, 72)}</div>
        ${p.avatarUrl ? `<button type="button" class="avatar-remove" data-action="remove-avatar" title="Remove photo" aria-label="Remove photo">${TRASH}</button>` : ''}
      </div>
      <div class="avatar-actions">
        <label class="btn sm">
          <input type="file" data-avatar-input accept="image/jpeg,image/png,image/webp,image/heic,.heic" hidden>
          ${p.avatarUrl ? 'Change photo' : 'Upload photo'}
        </label>
      </div>
    </div>
    <div class="grid-2">
      <label>First name<input name="firstName" maxlength="60" value="${val(p.firstName)}" autocomplete="given-name"></label>
      <label>Last name<input name="lastName" maxlength="60" value="${val(p.lastName)}" autocomplete="family-name"></label>
    </div>
    <label>Name on cards and emails <span class="muted">(optional; default is your name)</span><input name="emailFromName" maxlength="80" value="${val(p.emailFromName)}"></label>
    <div>
      <div class="label-like">Sign-in email</div>
      <div class="email-row"><span>${esc(email)}</span><button type="button" class="icon-btn" data-action="show-email-change" aria-expanded="${state.pendingEmail ? 'true' : 'false'}" title="Change email" aria-label="Change email">${PENCIL}</button></div>
      <div class="email-change" data-email-change ${state.pendingEmail ? '' : 'hidden'}>${emailChangeBody(state.pendingEmail)}</div>
      <p class="hint">Replies to your invitations and address checks come here.</p>
    </div>`, { form: 'settings-profile', foot: saveFoot('Save profile') });
  modal.querySelector('[data-avatar-input]').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) uploadAvatar(file);
  });
}

// Profile photos are cropped to a centered square and saved as a 400px JPEG before upload.
async function squareJpeg(file, size = 400) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close?.();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process that image'))), 'image/jpeg', 0.88));
}

async function uploadAvatar(file) {
  const preview = modal.querySelector('[data-avatar-preview]');
  preview?.classList.add('busy');
  try {
    let blob;
    try { blob = await squareJpeg(file); } catch { throw new Error("That image couldn't be read. Try a JPEG or PNG."); }
    const { id, uploadUrl } = await api('/me/avatar', { method: 'POST', body: { type: 'image/jpeg', size: blob.size } });
    const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob });
    if (!put.ok) throw new Error(`Upload failed (${put.status})`);
    state.me.profile = (await api(`/me/avatar/${id}/complete`, { method: 'POST', body: { type: 'image/jpeg' } })).profile;
    toast('Photo updated');
    profileTabKeepingInput();
    render();
  } catch (e) {
    toast(e.message, true);
  } finally {
    preview?.classList.remove('busy');
  }
}

async function removeAvatar(btn) {
  await withBusy(btn, async () => {
    state.me.profile = (await api('/me/avatar', { method: 'DELETE' })).profile;
    toast('Photo removed');
    profileTabKeepingInput();
    render();
  });
}

// Re-draws the Profile tab (new photo, new email) without losing names typed but not yet saved.
function profileTabKeepingInput() {
  const names = ['firstName', 'lastName', 'emailFromName'];
  const typed = modal.open ? Object.fromEntries(names.map((n) => [n, modal.querySelector(`[name=${n}]`)?.value])) : null;
  profileTab();
  if (typed) for (const n of names) if (typed[n] !== undefined) modal.querySelector(`[name=${n}]`).value = typed[n];
}

function returnAddressTab() {
  const p = state.me?.profile ?? {};
  openModal('Settings', `
    ${settingsTabs('return')}
    <p style="margin:0">Printed in the corner of envelopes, and on return-address labels.</p>
    <label>Name<input name="returnName" maxlength="120" value="${val(p.returnName)}"></label>
    ${addressFields(p.returnAddress, 'r_')}`, { form: 'settings-return', foot: saveFoot('Save return address') });
}

// ----- sharing: the owner shares the address book and occasions, each person "Can edit" or "View only" -----
let shares = [];
const roleSelect = (name, role, extra = '') => `<select ${name} ${extra}>
  <option value="edit" ${role === 'edit' ? 'selected' : ''}>Can edit</option>
  <option value="view" ${role === 'view' ? 'selected' : ''}>View only</option></select>`;

async function sharingTab() {
  const withMe = state.books.filter((b) => !b.own);
  openModal('Settings', `
    ${settingsTabs('sharing')}
    <p style="margin:0">Share <b>your</b> address book and its occasions. The people you share with keep their own address book too, and switch between them at the top of the screen. Changes in a shared book show up for everyone using it.</p>
    <div data-share-list class="share-list"><p class="muted small" style="margin:0">Loading…</p></div>
    <fieldset class="stack"><legend>Share with someone</legend>
      <div class="share-add">
        <label>Email<input type="email" name="shareEmail" autocomplete="off"></label>
        <label>Access${roleSelect('name="shareRole"', 'edit')}</label>
      </div>
      <p class="hint">If they don't have an account yet, they'll get an invitation email with a temporary password. The share stays with their account, so it keeps working if they change their email.</p>
    </fieldset>
    ${withMe.length ? `<fieldset class="stack"><legend>Shared with you</legend>
      <div class="share-list">${withMe.map((b) => `<div class="share-row two">
        <div><div>${esc(bookLabel(b))} address book</div><div class="small muted">${esc(b.ownerEmail)}${b.sharedAt ? ` · since ${fmtDate(b.sharedAt)}` : ''}</div></div>
        <span class="pill ${b.role === 'edit' ? 'ok' : 'unknown'}">${ROLE_LABEL[b.role]}</span>
      </div>`).join('')}</div>
      <p class="hint">Only the owner can change your access to their book.</p>
    </fieldset>` : ''}`, {
    form: 'share',
    foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Close</button><button class="btn primary">Share</button></div>',
  });
  try { shares = (await api('/shares')).shares; } catch (e) { shares = []; modalError(e.message); }
  renderShareList();
}

function renderShareList() {
  const box = modal.querySelector('[data-share-list]');
  if (!box) return;
  box.innerHTML = shares.length ? shares.map((sh) => `
    <div class="share-row">
      <div><div>${esc(sh.email)}</div><div class="small muted">Shared ${fmtDate(sh.sharedAt)}${sh.invited ? ' · invited' : ''}</div></div>
      ${roleSelect(`data-share-role="${esc(sh.id)}" data-email="${esc(sh.email)}" aria-label="Access for ${esc(sh.email)}"`, sh.role)}
      <button type="button" class="btn sm danger" data-action="unshare" data-id="${esc(sh.id)}" data-email="${esc(sh.email)}">Stop sharing</button>
    </div>`).join('') : '<p class="muted small" style="margin:0">Not shared with anyone yet.</p>';
}

// Select mode's share button: like a household's share menu, for all the selected households, with
// "Occasions Address Book" (a private copy in someone else's own book) at the top.
function selShareMenu() {
  const canShareSheet = typeof navigator.share === 'function';
  const items = (verb) => `<button type="button" role="menuitem" data-action="sel-share" data-how="${verb}" data-kind="vcf">vCard (.vcf)</button>
      <button type="button" role="menuitem" data-action="sel-share" data-how="${verb}" data-kind="csv">CSV (.csv)</button>`;
  return `<div class="share-menu sel-share">
    <button type="button" class="btn icon-only" data-action="toggle-sel-share" aria-haspopup="menu" aria-expanded="false" aria-controls="sel-share-list" title="Share the selected households" aria-label="Share the selected households" ${state.selected.size ? '' : 'disabled'}>${SHARE_ICON}</button>
    <div class="menu" id="sel-share-list" role="menu" hidden>
      <div class="menu-label">Share</div>
      <button type="button" role="menuitem" data-action="send-households">Occasions Address Book User</button>
      ${canShareSheet ? items('share') : ''}
      <hr><div class="menu-label">Download</div>
      ${items('download')}
    </div>
  </div>`;
}

function setSelShareMenu(open) {
  const btn = document.querySelector('[data-action=toggle-sel-share]');
  const menu = document.getElementById('sel-share-list');
  if (!btn || !menu) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}

// The selected households as one vCard or CSV file: the share sheet where there is one, else a download.
async function shareSelected(how, kind) {
  setSelShareMenu(false);
  const list = shownHouseholds().filter((h) => state.selected.has(h.id));
  if (!list.length) return;
  const base = list.length === 1 ? fileBaseName(list[0]) : 'Households';
  const name = `${base}.${kind}`;
  const text = kind === 'vcf' ? list.map(householdToVcard).join('') : householdsToCsv(list);
  const type = kind === 'vcf' ? 'text/vcard' : 'text/csv';
  if (how === 'share') {
    const file = new File([text], name, { type });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: plural(list.length, 'household') }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
  }
  download(name, text, type);
}

// Select mode's Share: a private copy of each selected household for someone else's own address book.
function sendHouseholdsModal() {
  const n = state.selected.size;
  if (!n) return;
  openModal(`Share ${plural(n, 'household')}`, `
    <label>Their email<input type="email" name="sendEmail" autocomplete="off" maxlength="254" required></label>`, {
    form: 'send-households',
    foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Cancel</button><button class="btn primary">Share</button></div>',
  });
  modal.querySelector('[name=sendEmail]').focus();
}

async function sendHouseholds(form) {
  const email = form.elements.sendEmail.value.trim();
  if (!email) return modalError('Enter their email address');
  return withBusy(form.querySelector('.btn.primary'), async () => {
    const res = await api('/households/send', { method: 'POST', body: { email, ids: [...state.selected] } });
    closeModal();
    const skipped = res.skipped?.length ? ` (${plural(res.skipped.length, 'household')} they already had ${res.skipped.length === 1 ? 'was' : 'were'} skipped)` : '';
    toast(res.sent ? `Shared ${plural(res.sent, 'household')} with ${email}${res.invited ? ', and invited them to create an account' : ''}${skipped}` : `${email} already has ${res.skipped.length === 1 ? 'that household' : 'those households'}`);
  });
}

async function addShare(form) {
  const email = form.elements.shareEmail.value.trim();
  if (!email) return modalError('Enter their email address');
  return withBusy(form.querySelector('.btn.primary'), async () => {
    const res = await api('/shares', { method: 'POST', body: { email, role: form.elements.shareRole.value } });
    shares = res.shares;
    form.elements.shareEmail.value = '';
    renderShareList();
    toast(res.share.invited ? `Shared, and invited ${res.share.email} to create an account` : `Shared with ${res.share.email}`);
  });
}

function printerTab() {
  const pr = state.me?.profile?.print ?? {};
  const usedEnv = usedEnvelopes(pr.envelopes);
  const usedLab = usedLabels(pr.labels);
  const off = (name, label, v) => `<label>${label}<input name="${name}" type="number" step="0.01" min="-1" max="1" value="${Number(v ?? 0)}"></label>`;
  // The sizes to offer when printing: a short scrolling list of checkboxes, by group.
  const sizeList = (all, groups, used, name, strip) => `<div class="label-like">Sizes</div>
      <div class="size-list" role="group" aria-label="Sizes">${groups.map((g) => `<div class="size-group"><div class="size-group-name">${g}</div>${Object.entries(all).filter(([, x]) => x.group === g).map(([k, x]) => `
        <label class="check" title="Offer ${esc(x.name)} when printing"><input type="checkbox" name="${name}" value="${k}" ${used.includes(k) ? 'checked' : ''}> ${esc(x.name.replace(strip, ''))}</label>`).join('')}</div>`).join('')}</div>`;
  const alignRow = (name, keys, all, what, label) => `<div class="align-row"><select name="${name}" aria-label="${label} for the alignment page" title="${label} for the alignment page">${keys.map((k) => `<option value="${k}">${esc(all[k].name)}</option>`).join('')}</select>
        <button type="button" class="btn sm" data-action="align-test" data-what="${what}">Alignment page</button></div>`;
  openModal('Settings', `
    ${settingsTabs('printer')}
    <div class="small stack" style="gap:6px">
      <p style="margin:0 0 6px"><b>Sizes</b>: tick the label sheets and envelopes you keep on hand. Only the ticked ones are offered under <b>Print on</b> when you print. Store brands marked "Avery compatible" use the same Avery numbers.</p>
      <p style="margin:0"><b>Across</b> and <b>Down</b>: if printing lands a little off, move it in inches. Positive moves right or down, negative left or up (0.06 is about 1/16 in). Print an <b>Alignment page</b> on plain paper for the size picked beside it and hold it against a sheet or envelope to check.</p>
    </div>
    <fieldset class="stack"><legend>Labels</legend>
      ${sizeList(LABEL_SHEETS, LABEL_GROUPS, usedLab, 'useLabel', / (return address|address|shipping|half-sheet|full-sheet) labels/)}
      <div class="grid-2">${off('labelOffsetX', 'Across', pr.labelOffsetX)}${off('labelOffsetY', 'Down', pr.labelOffsetY)}</div>
      ${alignRow('alignLabel', usedLab, LABEL_SHEETS, 'labels', 'Label sheet')}
    </fieldset>
    <fieldset class="stack"><legend>Envelopes</legend>
      ${sizeList(ENVELOPES, ENVELOPE_GROUPS, usedEnv, 'useEnvelope', / envelopes/)}
      <div class="grid-2">${off('envelopeOffsetX', 'Across', pr.envelopeOffsetX)}${off('envelopeOffsetY', 'Down', pr.envelopeOffsetY)}</div>
      <label>Envelope feeds<select name="envelopeTurn">${[['none', 'Long edge first (not turned)'], ['right', 'Short edge first (turned right)'], ['left', 'Short edge first (turned left)']].map(([k, l]) => `<option value="${k}" ${(pr.envelopeTurn ?? 'none') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      ${alignRow('alignEnvelope', usedEnv, ENVELOPES, 'envelopes', 'Envelope')}
    </fieldset>
    <p class="hint">Always print at <b>Actual size / 100%</b>, not "Fit to page".</p>`, { form: 'settings-printer', foot: saveFoot('Save printer settings') });
}

async function securityTab() {
  openModal('Settings', `
    ${settingsTabs('security')}
    <fieldset class="stack">
      <legend>Change password</legend>
      <label>Current password<input type="password" name="currentPassword" autocomplete="current-password" required></label>
      <div class="grid-2">
        <label>New password<input type="password" name="newPassword" autocomplete="new-password" minlength="8" required></label>
        <label>Confirm new password<input type="password" name="confirmPassword" autocomplete="new-password" minlength="8" required></label>
      </div>
      <div><button class="btn" type="submit">Update password</button></div>
    </fieldset>
    <fieldset class="stack">
      <legend>Two-step verification</legend>
      <div data-mfa class="stack"><p class="muted small" style="margin:0">Checking…</p></div>
    </fieldset>`, {
    form: 'settings-password',
    foot: '<div></div><div class="right"><button type="button" class="btn" data-action="close">Close</button></div>',
  });
  await renderMfaSection();
}

// What each tab sends; the API keeps everything it isn't sent.
function readSettings(form, tab) {
  const f = form.elements;
  if (tab === 'profile') return { firstName: f.firstName.value.trim(), lastName: f.lastName.value.trim(), emailFromName: f.emailFromName.value.trim() };
  if (tab === 'return') return { returnName: f.returnName.value.trim(), returnAddress: readAddress(form, 'r_') };
  const n = (k) => Number(f[k].value || 0);
  const ticked = (name) => [...form.querySelectorAll(`[name=${name}]:checked`)].map((el) => el.value);
  return { print: { labelOffsetX: n('labelOffsetX'), labelOffsetY: n('labelOffsetY'), envelopeOffsetX: n('envelopeOffsetX'), envelopeOffsetY: n('envelopeOffsetY'), envelopeTurn: f.envelopeTurn.value, envelopes: ticked('useEnvelope'), labels: ticked('useLabel') } };
}

async function changePassword(form) {
  const f = form.elements;
  const [current, next, again] = [f.currentPassword.value, f.newPassword.value, f.confirmPassword.value];
  if (next !== again) throw new Error("The new passwords don't match");
  if (next.length < 8) throw new Error('Use at least 8 characters for the new password');
  if (next === current) throw new Error('Choose a password different from your current one');
  try {
    await auth.changePassword(current, next); // Cognito checks the current password
  } catch (e) {
    if (e.code === 'NotAuthorizedException') throw new Error('Your current password is incorrect');
    throw e;
  }
  closeModal();
  toast('Password updated');
  api('/me/password-changed', { method: 'POST' }).catch(() => {}); // the "your password was changed" email
}

// ----- sign-in email change: Cognito emails a code to the new address -----
function emailChangeBody(pending) {
  if (pending) {
    return `<p class="small" style="margin:0">We emailed a 6-digit code to <b>${esc(pending)}</b>. Enter it to make that your sign-in email.</p>
      <label>Code<input type="text" name="emailCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" class="mono code-input"></label>
      <div class="row-gap" style="justify-content:flex-start"><button type="button" class="btn sm primary" data-action="confirm-email-change">Confirm</button>
        <button type="button" class="btn sm" data-action="send-email-change" data-email="${esc(pending)}">Send a new code</button>
        <button type="button" class="btn sm ghost" data-action="cancel-email-change">Cancel</button></div>`;
  }
  return `<label>New email address<input type="email" name="newEmail" autocomplete="email"></label>
    <div><button type="button" class="btn sm" data-action="send-email-change">Email me a code</button></div>
    <div class="hint">We'll email a 6-digit code to the new address. Your email changes once you enter it; until then, keep signing in with your current one.</div>`;
}

async function changeEmail(btn) {
  const email = (btn.dataset.email ?? modal.querySelector('[name=newEmail]')?.value ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('Enter a valid email address', true);
  if (email === state.session?.user?.email?.toLowerCase()) return toast("That's already your email", true);
  return withBusy(btn, async () => {
    await auth.startEmailChange(email);
    state.pendingEmail = email;
    const box = modal.querySelector('[data-email-change]');
    box.innerHTML = emailChangeBody(email);
    box.querySelector('[name=emailCode]').focus();
  });
}

async function confirmEmailChange(btn) {
  const code = (modal.querySelector('[name=emailCode]')?.value ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return toast('Enter the 6-digit code from the email', true);
  return withBusy(btn, async () => {
    await auth.confirmEmailChange(code);
    state.pendingEmail = null;
    state.session = await auth.getSession();
    if (rememberedEmail()) rememberEmail(state.session?.user?.email);
    state.me = await api('/me'); // the profile follows the new sign-in email
    toast('Your sign-in email is changed');
    profileTabKeepingInput();
    render();
  });
}

// ----- two-step verification with an authenticator app -----
async function renderMfaSection() {
  const box = modal.querySelector('[data-mfa]');
  if (!box) return;
  if (mfaEnrollment) {
    box.innerHTML = `
      <ol class="mfa-steps">
        <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…) and scan this code.
          <div class="mfa-qr"><img src="${esc(mfaEnrollment.qr)}" alt="QR code for your authenticator app" width="180" height="180"></div></li>
        <li>Can't scan it? Enter this key instead: <span class="mono mfa-secret">${esc(mfaEnrollment.secret)}</span></li>
        <li><label>Enter the 6-digit code it shows<input type="text" data-mfa-code inputmode="numeric" autocomplete="one-time-code" maxlength="6" class="mono code-input"></label></li>
      </ol>
      <div class="mfa-buttons"><button type="button" class="btn" data-action="mfa-cancel">Cancel</button><button type="button" class="btn primary" data-action="mfa-verify">Verify and turn on</button></div>`;
    box.querySelector('[data-mfa-code]').focus();
    return;
  }
  let account;
  try { account = await auth.getAccount(); } catch (e) { box.innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  box.innerHTML = account.mfaEnabled
    ? `<div class="mfa-on"><span class="pill ok">On</span> Authenticator app</div>
      <p class="hint">You'll be asked for a code from the app each time you sign in.</p>
      <div><button type="button" class="btn danger" data-action="mfa-disable">Turn off</button></div>`
    : `<p style="margin:0">Add a second step when signing in: a 6-digit code from an authenticator app on your phone. Someone who learns your password still can't get in.</p>
      <div><button type="button" class="btn primary" data-action="mfa-start">Set up authenticator app</button></div>`;
}

// QR codes for the authenticator app are drawn in the browser (the secret never leaves it).
let qrLib = null;
async function qrDataUrl(text) {
  qrLib ??= (await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm')).default;
  return qrLib.toDataURL(text, { width: 360, margin: 1 });
}

async function startMfaEnroll(btn) {
  await withBusy(btn, async () => {
    const { secret, uri } = await auth.startMfaSetup(state.session?.user?.email ?? '');
    mfaEnrollment = { secret, qr: await qrDataUrl(uri) };
    await renderMfaSection();
  });
}

async function finishMfaEnroll(btn) {
  const code = modal.querySelector('[data-mfa-code]').value.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return toast('Enter the 6-digit code from your authenticator app', true);
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  try {
    await auth.finishMfaSetup(code);
    mfaEnrollment = null;
    toast('Two-step verification is on');
    await renderMfaSection();
  } catch (e) {
    toast(e.code === 'CodeMismatchException' || e.code === 'EnableSoftwareTokenMFAException' ? "That code didn't work. Codes change every 30 seconds; try the current one." : e.message, true);
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
  }
  return undefined;
}

async function disableMfa(btn) {
  if (!await askConfirm({ title: 'Turn off two-step verification?', text: 'Signing in will only need your password.', ok: 'Turn off', danger: true })) return;
  await withBusy(btn, async () => {
    await auth.disableMfa();
    toast('Two-step verification is off');
    await renderMfaSection();
  });
}

// Alignment pages use the offsets typed on the Printer tab (saved or not) and the saved return address.
async function alignTest(what) {
  const s = readSettings(modal.querySelector('form'), 'printer');
  const win = window.open('', '_blank');
  if (!win) { toast('Your browser blocked the new tab. Allow pop-ups for this site and try again.', true); return; }
  const sample = ['The Sample Family', '1234 Example Street', 'Apt 5', 'Evergreen Falls, MI  49001'];
  const ret = returnLines();
  const pages = what === 'labels'
    ? (() => {
      const sheet = modal.querySelector('[name=alignLabel]')?.value || 'avery5160';
      const g = LABEL_SHEETS[sheet];
      return labelSheetsHtml(Array(g.cols * g.rows).fill(renderReturnLabel('plain', sample)), { sheet, offsetX: s.print.labelOffsetX ?? 0, offsetY: s.print.labelOffsetY ?? 0, outline: true });
    })()
    : envelopesHtml([{ to: sample, ret: ret.length ? ret : ['Your Name', '1 Return Street', 'Evergreen Falls, MI  49001'] }], {
      envelope: modal.querySelector('[name=alignEnvelope]')?.value || 'a7', offsetX: s.print.envelopeOffsetX ?? 0, offsetY: s.print.envelopeOffsetY ?? 0, outline: true, turn: modal.querySelector('[name=envelopeTurn]')?.value ?? s.print.envelopeTurn,
    });
  await printPages(win, { title: 'Alignment test', css: pages.css, body: pages.body });
}

// ---------- show / hide passwords ----------
// Every password box gets an eye button that shows what's typed (and hides it again).
const EYE_OPEN = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
const EYE_SHUT = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 13.5 13.5 2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
function addPasswordEyes(root = document) {
  root.querySelectorAll?.('input[type=password]:not([data-eye])').forEach((input) => {
    input.dataset.eye = '1';
    const wrap = document.createElement('span');
    wrap.className = 'pw-wrap';
    input.replaceWith(wrap);
    wrap.append(input);
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'pw-eye', innerHTML: EYE_OPEN, title: 'Show password' });
    btn.setAttribute('aria-label', 'Show password');
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the box
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.innerHTML = show ? EYE_SHUT : EYE_OPEN;
      btn.title = show ? 'Hide password' : 'Show password';
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-pressed', String(show));
    });
    wrap.append(btn);
  });
}
new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) addPasswordEyes(n.parentNode ?? n); })
  .observe(document.body, { childList: true, subtree: true });
addPasswordEyes();

// ---------- events ----------
document.addEventListener('click', async (e) => {
  if (!e.target.closest('.note-tip, .hh-note')) hideNoteTip();
  const el = e.target.closest('[data-action]');
  if (!e.target.closest('.user-menu')) setUserMenu(false);
  if (!e.target.closest('.book-menu')) setBookMenu(false);
  if (!e.target.closest('.share-menu')) setShareMenu(false);
  if (!e.target.closest('.sel-share')) setSelShareMenu(false);
  if (!el) return;
  const { action, id } = el.dataset;
  switch (action) {
    case 'show-signin': state.showLanding = false; renderAuth(); window.scrollTo(0, 0); break;
    case 'auth-mode': auth.cancelSignIn(); state.authMode = el.dataset.mode; state.authErr = ''; state.authMsg = ''; renderAuth(); break;
    case 'toggle-user-menu': setUserMenu(document.getElementById('user-menu-list').hidden); break;
    case 'toggle-book-menu': setBookMenu(document.getElementById('book-menu-list').hidden); break;
    case 'switch-book': await switchBook(el.dataset.id); break;
    case 'signout': await auth.signOut(); break;
    case 'close':
      if (backToOccasion()) break;
      closeModal();
      break;
    case 'view':
      state.view = el.dataset.view;
      state.occasionId = null; state.occ = null;
      if (state.view === 'occasions') await refreshOccasions().catch((err) => toast(err.message, true));
      render();
      break;
    case 'admin': setUserMenu(false); await openAdmin(); break;
    case 'admin-tab': adminTab = el.dataset.tab; render(); break;
    case 'admin-invite-open': adminInviteModal(); break;
    case 'admin-resend': await adminAction(el, 'resend'); break;
    case 'admin-onoff': await adminAction(el, el.dataset.on === '1' ? 'enable' : 'disable'); break;
    case 'admin-delete': await adminAction(el, 'delete'); break;
    case 'settings': setUserMenu(false); mfaEnrollment = null; settingsModal('profile'); break;
    case 'align-test': await withBusy(el, () => alignTest(el.dataset.what)); break;
    case 'settings-tab': settingsModal(el.dataset.tab); break;
    case 'hh-tab': showHouseholdTab(el.dataset.tab); break;
    case 'check-address': await checkAddress(el); break;
    case 'toggle-share-menu': setShareMenu(modal.querySelector('#share-menu-list').hidden); break;
    case 'hh-share': await shareHousehold(el.dataset.how, el.dataset.kind); break;
    case 'print-book': await printAddressBook(); break;
    case 'hh-copy-mine':
      setShareMenu(false);
      await withBusy(el, async () => {
        const res = await api(`/households/${encodeURIComponent(id)}/copy-to-mine`, { method: 'POST' });
        toast(`Copied ${res.household.labelName} to your address book`);
      });
      break;
    case 'hh-next': {
      const at = HOUSEHOLD_TABS.findIndex(([t]) => t === modal.querySelector('[data-action=hh-tab][aria-selected=true]')?.dataset.tab);
      showHouseholdTab(HOUSEHOLD_TABS[Math.min(at + 1, HOUSEHOLD_TABS.length - 1)][0]);
      break;
    }
    case 'remove-avatar': await removeAvatar(el); break;
    case 'unshare':
      if (!await askConfirm({ title: 'Stop sharing?', text: `${el.dataset.email} will no longer see your address book and occasions.`, ok: 'Stop sharing', danger: true })) break;
      await withBusy(el, async () => {
        shares = (await api(`/shares/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' })).shares;
        renderShareList();
        toast(`Stopped sharing with ${el.dataset.email}`);
      });
      break;
    case 'show-email-change': {
      const box = modal.querySelector('[data-email-change]');
      box.hidden = !box.hidden;
      el.setAttribute('aria-expanded', String(!box.hidden));
      if (!box.hidden) box.querySelector('input')?.focus();
      break;
    }
    case 'send-email-change': await changeEmail(el); break;
    case 'confirm-email-change': await confirmEmailChange(el); break;
    case 'cancel-email-change':
      state.pendingEmail = null;
      modal.querySelector('[data-email-change]').innerHTML = emailChangeBody(null);
      break;
    case 'mfa-start': await startMfaEnroll(el); break;
    case 'mfa-verify': await finishMfaEnroll(el); break;
    case 'mfa-cancel': mfaEnrollment = null; await renderMfaSection(); break; // Cognito drops an unverified setup on its own
    case 'mfa-disable': await disableMfa(el); break;
    // address book
    case 'add-household': householdModal(); break;
    case 'edit-household': householdModal(hhById().get(id)); break;
    case 'send-households': setSelShareMenu(false); sendHouseholdsModal(); break;
    case 'toggle-sel-share': setSelShareMenu(document.getElementById('sel-share-list').hidden); break;
    case 'sel-share': await shareSelected(el.dataset.how, el.dataset.kind); break;
    case 'select-mode': state.selecting = !state.selecting; state.selected = new Set(); render(); break;
    case 'select-household': {
      if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
      renderHouseholdList();
      const n = document.querySelector('[data-select-count]');
      if (n) n.textContent = `${state.selected.size} selected`;
      const send = document.querySelector('[data-action=toggle-sel-share]');
      if (send) { send.disabled = !state.selected.size; if (!state.selected.size) setSelShareMenu(false); }
      break;
    }
    case 'add-member': {
      const box = modal.querySelector('[data-members]');
      if (box.children.length >= 20) return toast('At most 20 people per household', true);
      box.insertAdjacentHTML('beforeend', memberRow());
      box.lastElementChild.querySelector('input').focus();
      break;
    }
    case 'remove-member': el.closest('[data-member]').remove(); break;
    case 'chip-remove': {
      const box = el.closest('[data-chips]');
      el.closest('[data-chip]').remove();
      box.querySelector('[data-chip-text]').focus();
      break;
    }
    case 'delete-household': {
      const h = hhById().get(id);
      if (!await askConfirm({ title: `Move ${h.labelName} to the Trash?`, text: `You can restore them for ${TRASH_DAYS} days.`, ok: 'Move to Trash', danger: true })) return;
      await withBusy(el, async () => {
        await api(`/households/${id}`, { method: 'DELETE' });
        state.households = state.households.filter((x) => x.id !== id);
        if (state.occ) state.occ.tags = state.occ.tags.filter((t) => t.householdId !== id);
        closeModal(); toast(`${h.labelName} moved to the Trash`); render();
      });
      break;
    }
    case 'pending':
      await withBusy(el, async () => {
        const res = await api(`/households/${id}/pending/${el.dataset.do}`, { method: 'POST' });
        upsertHousehold(res.household);
        toast(el.dataset.do === 'accept' ? 'Address updated' : 'Kept the address on file');
        householdModal(res.household);
        render();
      });
      break;
    case 'request-address': requestAddressModal(hhById().get(id)); break;
    case 'pending-only': setFilter('people', { review: !state.filters.people.review }); render(); break;
    case 'filter-toggle': toggleFilterPanel(el.dataset.scope); break;
    case 'filter-done': closeFilterPanel(); break;
    case 'filter-clear': setFilter(el.dataset.scope, emptyFilter()); closeFilterPanel(); break;
    case 'filter-chip-remove': {
      const { scope } = el.dataset;
      const chip = filterChips(state.filters[scope])[Number(el.dataset.i)];
      if (chip?.remove) setFilter(scope, chip.remove);
      break;
    }
    case 'show-note': showNoteTip(el); break;
    case 'duplicate-occasion': duplicateOccasion(el); break;
    case 'import': importModal(); break;
    case 'imp-row': showImportRow(importRows.at + Number(el.dataset.step)); break;
    case 'export': setUserMenu(false); exportModal(); break;
    case 'export-as': {
      const day = new Date().toISOString().slice(0, 10);
      const list = [...state.households].sort(byName);
      if (el.dataset.kind === 'vcf') download(`address-book-${day}.vcf`, list.map(householdToVcard).join(''), 'text/vcard');
      else download(`address-book-${day}.csv`, householdsToCsv(list));
      closeModal();
      break;
    }
    // occasions
    case 'add-occasion': occasionModal(); break;
    case 'open-occasion':
      state.occFilter = 'all'; state.occSearch = ''; state.filters.occ = emptyFilter(); closeFilterPanel();
      await openOccasion(id); render(); window.scrollTo(0, 0);
      break;
    case 'edit-occasion': occasionModal(state.occ.occasion); break;
    case 'trash': setUserMenu(false); await trashModal(); break;
    case 'trash-restore': await restoreFromTrash(el); break;
    case 'trash-forever': {
      if (!await askConfirm({ title: `Delete "${el.dataset.name}" forever?`, text: "This can't be undone.", ok: 'Delete forever', danger: true })) break;
      await withBusy(el, async () => {
        await api(`/trash/${el.dataset.type}/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' });
        toast(`"${el.dataset.name}" deleted forever`);
        await trashModal();
      });
      break;
    }
    case 'trash-empty':
      if (!await askConfirm({ title: 'Empty the Trash?', text: "Everything in it is deleted forever. This can't be undone.", ok: 'Empty trash', danger: true })) break;
      await withBusy(el, async () => {
        const res = await api('/trash', { method: 'DELETE' });
        toast(`Deleted ${plural(res.emptied, 'item')} forever`);
        await trashModal();
      });
      break;
    case 'delete-occasion':
      if (!await askConfirm({ title: `Move "${state.occ.occasion.name}" to the Trash?`, text: `You can restore it, with its list, for ${TRASH_DAYS} days.`, ok: 'Move to Trash', danger: true })) return;
      await withBusy(el, async () => {
        const name = state.occ.occasion.name;
        await api(`/occasions/${state.occasionId}`, { method: 'DELETE' });
        state.occasionId = null; state.occ = null;
        await refreshOccasions(); closeModal(); toast(`"${name}" moved to the Trash`); render();
      });
      break;
    case 'occ-filter': state.occFilter = el.dataset.filter; render(); break;
    case 'tag': {
      const on = el.checked;
      el.disabled = true;
      try { await setTags(on ? [id] : [], on ? [] : [id]); } catch (err) { el.checked = !on; toast(err.message, true); }
      el.disabled = false;
      render();
      break;
    }
    case 'tag-person': {
      const h = hhById().get(id);
      const t = tagMap().get(id);
      const now = new Set(tagPeople(h, t).map((m) => m.id));
      if (el.checked) now.add(el.dataset.person); else now.delete(el.dataset.person);
      el.disabled = true;
      try {
        const res = await api(`/occasions/${state.occasionId}/tags`, { method: 'PUT', body: { people: { [id]: [...now] } } });
        state.occ.tags = res.tags;
      } catch (err) { el.checked = !el.checked; toast(err.message, true); }
      render();
      break;
    }
    case 'occ-note': occNoteModal(id); break;
    case 'mailed': {
      const on = el.checked;
      el.disabled = true;
      try { await setMailed([id], on); } catch (err) { el.checked = !on; toast(err.message, true); }
      el.disabled = false;
      render();
      break;
    }
    case 'bulk-tag': {
      const tags = tagMap();
      const add = Boolean(el.dataset.add);
      // Emails: only households someone can be emailed at.
      const shown = shownRecipients().filter((h) => !add || !isEmailKind(state.occ?.occasion) || allEmails(h).length);
      const ids = shown.map((h) => h.id).filter((x) => (add ? !tags.has(x) : tags.has(x)));
      if (!ids.length) return toast(add ? 'Everyone shown is already on the list' : 'Nobody shown is on the list');
      if (!add && !await askConfirm({ title: `Remove ${plural(ids.length, 'household')} from this occasion?`, text: 'They stay in your address book.', ok: 'Remove', danger: true })) return;
      await withBusy(el, async () => {
        for (let i = 0; i < ids.length; i += 1000) await setTags(add ? ids.slice(i, i + 1000) : [], add ? [] : ids.slice(i, i + 1000));
        render();
      });
      break;
    }
    case 'print': printModal(); break;
    case 'mark-printed':
      await withBusy(el, async () => {
        await setMailed(lastPrinted, true);
        el.closest('[data-after]').textContent = `Marked ${plural(lastPrinted.length, 'household')} as mailed.`;
        render();
      });
      break;
    case 'invites': invitesModal(); break;
    case 'card-emails': cardEmailsModal(); break;
    case 'test-card-email': await testCardEmail(el); break;
    case 'design': designModal(); break;
    case 'design-from-edit': await saveOccasion(el.closest('form'), { thenDesign: true }); break;
    case 'delete-custom-design': {
      e.stopPropagation();
      if (!await askConfirm({ title: `Delete ${el.dataset.name}?`, text: 'Occasions already using it keep their design.', ok: 'Delete', danger: true })) break;
      try {
        customDesigns = (await api(`/designs/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' })).designs;
        const form = modal.querySelector('form');
        if (form?.dataset.template === `${CUSTOM}:${el.dataset.id}`) delete form.dataset.template;
        fillCustomGrid(form);
      } catch (err) { toast(err.message, true); }
      break;
    }
    case 'use-template': { // one click makes it Current; Save puts it on the occasion (Cancel doesn't)
      const form = el.closest('form');
      const saved = form.dataset.form === 'occasion-edit' ? currentKey(state.occ?.occasion) : '';
      form.dataset.template = el.dataset.id === saved ? '' : el.dataset.id;
      markCurrent(form, el.dataset.id);
      modalError('');
      break;
    }
    case 'test-invite':
      await withBusy(el, async () => {
        const res = await api(`/occasions/${state.occasionId}/invites`, { method: 'POST', body: { test: true } });
        toast(`Test sent to ${res.sentTo}`);
      });
      break;
    default:
  }
});

document.addEventListener('keydown', (e) => { if (e.target.matches?.('[data-chip-text]')) onGroupKey(e); }, true);
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.tpl-card')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('mousedown', (e) => {
  // Picking a suggestion: keep focus in the box.
  const opt = e.target.closest('.chip-option');
  if (opt) {
    e.preventDefault();
    const box = opt.closest('[data-chips]');
    addGroupChip(box, opt.dataset.value);
    box.querySelector('[data-chip-text]').value = '';
    hideGroupSuggest(box);
    showGroupSuggest(box);
  } else if (e.target.matches?.('[data-chips]')) {
    e.preventDefault();
    e.target.querySelector('[data-chip-text]').focus();
    showGroupSuggest(e.target);
  }
});
// The group suggestions open when you click into Groups or start typing (or press ↓), not just
// because the box got the focus, so they don't cover the tab when it opens.
document.addEventListener('click', (e) => { if (e.target.matches?.('[data-chip-text]')) showGroupSuggest(e.target.closest('[data-chips]')); });
document.addEventListener('focusout', (e) => { if (e.target.matches?.('[data-chip-text]')) hideGroupSuggest(e.target.closest('[data-chips]')); });
// Phone numbers tidy themselves into (248) 555-0101 when you leave the box.
document.addEventListener('focusout', (e) => {
  if (!e.target.matches?.('[data-m=phone]')) return;
  const tidy = formatPhone(e.target.value);
  if (tidy !== e.target.value) e.target.value = tidy;
});

document.addEventListener('input', (e) => {
  // Changing the address makes an earlier check out of date.
  if (e.target.closest?.('[data-hh-panel=address]') && e.target.name && ['line1', 'line2', 'city', 'state', 'zip', 'country'].includes(e.target.name)) {
    const out = modal.querySelector('[data-addr-result]');
    if (out) out.innerHTML = '';
  }
  if (e.target.matches?.('[data-chip-text]')) {
    const box = e.target.closest('[data-chips]');
    if (e.target.value.includes(',')) { // pasted "Family, Work"
      const parts = e.target.value.split(',');
      e.target.value = parts.pop();
      parts.forEach((g) => addGroupChip(box, g));
    }
    showGroupSuggest(box);
  }
  if (e.target.name === 'formalName') delete e.target.dataset.auto; // typed by hand: never replace it
  const k = e.target.dataset?.input;
  if (k === 'search') { state.search = e.target.value; renderHouseholdList(); }
  if (k === 'occ-search') { state.occSearch = e.target.value; renderRecipientRows(); }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches?.('[data-who]')) syncSendRows();
  if (t.matches?.('[data-tpl-theme]')) showTemplateTheme(t.value);
  if (t.matches?.('[data-occ-kind]') && t.form?.querySelector('[data-tpl-picker]')) {
    delete t.form.dataset.template;
    const o = t.form.dataset.form === 'occasion-edit' ? state.occ?.occasion ?? {} : {};
    t.form.querySelector('[data-tpl-picker]').innerHTML = templatePicker({ ...o, kind: t.value, name: t.form.elements.namedItem('name').value });
    markCurrent(t.form, t.form.dataset.form === 'occasion-edit' ? currentKey(state.occ?.occasion) : '');
    fillCustomGrid(t.form);
  }
  if (t.matches?.('[data-occ-kind]')) {
    modal.querySelectorAll('[data-kinds]').forEach((el) => {
      el.hidden = !el.dataset.kinds.split(' ').includes(t.value);
      if (el.tagName === 'OPTION') { el.disabled = el.hidden; if (el.hidden && el.selected) el.parentElement.value = 'informal'; }
    });
  }
  if (t.dataset?.m === 'primary' && t.checked) {
    t.closest('[data-members]').querySelectorAll('[data-m=primary]').forEach((cb) => { if (cb !== t) cb.checked = false; });
  }
  // "Peter and Paula" typed into one First box becomes two people sharing the last name.
  if (t.dataset?.m === 'firstName') {
    const names = splitFirstNames(t.value);
    const row = t.closest('[data-member]');
    if (names && row) {
      const box = row.parentElement;
      const room = 20 - box.children.length;
      const last = row.querySelector('[data-m=lastName]').value.trim();
      t.value = names[0];
      row.insertAdjacentHTML('afterend', names.slice(1, 1 + room).map((firstName) => memberRow({ firstName, lastName: last })).join(''));
      toast(`Split into ${names.length} people`);
    }
  }
  // Formal name follows the greeting and last name until it's typed by hand.
  if (['greeting', 'labelName'].includes(t.name) || t.dataset?.m === 'lastName' || t.dataset?.m === 'firstName') refreshFormalName(t.form);
  const k = t.dataset?.input;
  if (t.dataset?.shareRole) {
    const { email } = t.dataset;
    t.disabled = true;
    api(`/shares/${encodeURIComponent(t.dataset.shareRole)}`, { method: 'PUT', body: { role: t.value } })
      .then((res) => { shares = res.shares; toast(`${email}: ${ROLE_LABEL[t.value]}`); })
      .catch((err) => { toast(err.message, true); renderShareList(); })
      .finally(() => { t.disabled = false; });
  }
  if (k === 'csv-file' && t.files?.[0]) readImportFile(t.files[0]).catch((err) => modalError(err.message));
  if (t.dataset?.map !== undefined) updateImportSummary();
  if (t.form?.dataset.form === 'print' && ['what', 'media', 'withBack', 'withReturn', 'retOnly', 'cardBack'].includes(t.name)) syncPrintForm({ whatChanged: t.name === 'what' });
  if (t.form?.dataset.form === 'print' && t.name === 'retTheme') showLabelTheme(t.form, t.value);
});

document.addEventListener('submit', async (e) => {
  const form = e.target;
  const kind = form.dataset.form;
  if (!kind) return;
  e.preventDefault();
  modalError('');
  if (kind === 'auth') return submitAuth(form);
  if (kind.startsWith('household-')) return saveHousehold(form);
  if (kind.startsWith('occasion-')) return saveOccasion(form);
  if (kind === 'print') return runPrint(form);
  if (kind === 'invites') return sendInvites(form);
  if (kind === 'card-emails') return sendCardEmails(form);
  if (kind === 'design') return saveDesign(form);
  if (kind === 'import') return runImport(form.querySelector('[data-import-go]'));
  if (kind === 'share') return addShare(form);
  if (kind === 'send-households') return sendHouseholds(form);
  if (kind === 'admin-invite') return adminInvite(form);
  if (kind === 'occ-note') return saveOccNote(form);
  if (kind === 'admin-settings') return saveAdminSettings(form);
  if (kind === 'settings-password') return withBusy(form.querySelector('button[type=submit]'), () => changePassword(form));
  if (['settings-profile', 'settings-return', 'settings-printer'].includes(kind)) {
    const tab = kind.slice('settings-'.length);
    return withBusy(form.querySelector('.btn.primary'), async () => {
      const res = await api('/me', { method: 'PUT', body: readSettings(form, tab) });
      state.me.profile = res.profile;
      state.me.book = res.book;
      closeModal();
      toast({ profile: 'Profile saved', return: 'Return address saved', printer: 'Printer settings saved' }[tab]);
      render();
    });
  }
  if (kind.startsWith('addrreq-')) {
    const id = kind.slice('addrreq-'.length);
    return withBusy(form.querySelector('.btn.primary'), async () => {
      const res = await api(`/households/${id}/address-request`, { method: 'POST', body: { message: form.message.value.trim() } });
      upsertHousehold(res.household);
      closeModal(); toast(`Sent to ${res.sentTo.join(', ')}`); render();
    });
  }
  return undefined;
});

// The close event arrives a moment later; if another window has opened in the meantime (Edit occasion →
// Design), keep it.
modal.addEventListener('close', () => { if (!modal.open) modal.innerHTML = ''; });

// ---------- inactivity sign-out ----------
// After the inactivity timeout (30 minutes unless an admin changes it) with no mouse, keyboard, scroll or touch activity, the app signs out; a dialog
// warns 2 minutes before. The last activity time is shared through localStorage, so working in one
// tab keeps the others signed in, and a Mac that slept past the limit signs out when it wakes.
// The warning sits on top of any open dialog, so "Stay signed in" keeps unsaved edits.
// The limit is set by admins (Admin › Settings); the last value seen is kept so it also applies
// before the app has loaded, when it's reopened.
const IDLE_KEY = 'oab.idleMinutes';
function idleMinutes() {
  const fromApi = Number(state.me?.settings?.idleMinutes);
  if (fromApi > 0) return fromApi;
  try { return Number(localStorage.getItem(IDLE_KEY)) || 30; } catch { return 30; }
}
const idleLimit = () => idleMinutes() * 60_000;
const idleNote = () => `You were signed out after ${plural(idleMinutes(), 'minute')} without activity.`;
const IDLE_WARNING = 2 * 60_000;
const ACTIVE_KEY = 'oab.lastActive';
const idleEl = Object.assign(document.createElement('dialog'), { className: 'confirm-modal idle-modal' });
idleEl.setAttribute('aria-labelledby', 'idle-title');
document.body.append(idleEl);
let lastActive = Date.now();
let idleTimer = null;

function readLastActive() {
  try { return Math.max(lastActive, Number(localStorage.getItem(ACTIVE_KEY)) || 0); } catch { return lastActive; }
}
function markActive(force = false) {
  const t = Date.now();
  if (!force && t - lastActive < 10_000) return; // write at most every 10 seconds
  lastActive = t;
  try { localStorage.setItem(ACTIVE_KEY, String(t)); } catch { /* private mode: this tab only */ }
}
const fmtLeft = (ms) => { const sec = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };

function showIdleWarning(left) {
  if (!idleEl.open) {
    idleEl.innerHTML = `<form method="dialog" class="confirm-box">
      <h2 id="idle-title">Still there?</h2>
      <p>You'll be signed out in <b data-idle-left>${fmtLeft(left)}</b>.</p>
      <div class="confirm-buttons">
        <button type="submit" value="out" class="btn">Sign out</button>
        <button type="submit" value="stay" class="btn primary" data-idle-stay>Stay signed in</button>
      </div></form>`;
    idleEl.returnValue = '';
    idleEl.onclose = () => {
      if (idleEl.returnValue === 'out') auth.signOut();
      else markActive(true); // "Stay signed in", or Esc
    };
    idleEl.showModal();
    idleEl.querySelector('[data-idle-stay]').focus();
  } else {
    idleEl.querySelector('[data-idle-left]').textContent = fmtLeft(left);
  }
}

function checkIdle() {
  if (!state.session) { if (idleEl.open) { idleEl.onclose = null; idleEl.close(); } return; }
  const idle = Date.now() - readLastActive();
  const limit = idleLimit();
  if (idle >= limit) {
    if (idleEl.open) { idleEl.onclose = null; idleEl.close(); }
    auth.signOut();
  } else if (idle >= limit - IDLE_WARNING) {
    showIdleWarning(limit - idle);
  } else if (idleEl.open) {
    idleEl.onclose = null; idleEl.close(); // activity in another tab
  }
}

// Still signed in from a visit that ended more than 30 minutes ago?
function staleSession() {
  try {
    const stored = Number(localStorage.getItem(ACTIVE_KEY)) || 0;
    return Boolean(stored) && Date.now() - stored >= idleLimit();
  } catch { return false; }
}

function startIdleWatch() {
  markActive(true);
  clearInterval(idleTimer);
  idleTimer = setInterval(checkIdle, 1000);
}
function stopIdleWatch() {
  clearInterval(idleTimer);
  idleTimer = null;
  if (idleEl.open) { idleEl.onclose = null; idleEl.close(); }
}

for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) {
  document.addEventListener(ev, () => { if (state.session && !idleEl.open) markActive(); }, { passive: true, capture: true });
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.session) checkIdle(); });


auth.onChange((event, session) => {
  const wasSignedIn = Boolean(state.session);
  state.session = session;
  if (!session) {
    stopIdleWatch();
    if (wasSignedIn) state.showLanding = true; // signing out goes back to the welcome page
    Object.assign(state, { me: null, books: [], households: [], occasions: [], occasionId: null, occ: null, view: 'people' });
    if (wasSignedIn && Date.now() - readLastActive() >= idleLimit()) { state.authErr = ''; state.authMsg = idleNote(); }
    if (wasSignedIn) state.bookId = storedBook(); // a different person may sign in next; loadAll checks the book is theirs
    if (modal.open) modal.close();
    if (wasSignedIn || event !== 'INITIAL_SESSION') state.authMode = 'signin';
    return renderAuth();
  }
  if (!wasSignedIn) {
    // A sign-in link for someone else (say, a person you invited, opened on your computer): sign out
    // so they can sign in.
    if (event === 'INITIAL_SESSION' && linkEmail && (session.user?.email ?? '').toLowerCase() !== linkEmail) {
      state.session = null;
      state.authEmail = linkEmail;
      auth.signOut();
      return renderAuth();
    }
    // Reopening the app after longer than the inactivity timeout: sign out instead of picking up where it left off.
    if (event === 'INITIAL_SESSION' && staleSession()) {
      state.session = null;
      state.authMsg = idleNote();
      auth.signOut();
      return renderAuth();
    }
    state.authMode = 'signin'; state.authErr = ''; state.authMsg = '';
    startIdleWatch();
    setTimeout(loadAll, 0);
  }
  return undefined;
});
