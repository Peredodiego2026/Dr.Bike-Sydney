// ── Sunday / NSW public holiday surcharge (+20%) ────────────────────────────
// Display-side mirror of the authoritative copy in api/auth.js (isSurchargeDay
// / applySurcharge) - the server recomputes both prices in handleCreateBooking
// and verifies the Stripe charge against ITS number, so these two lists must
// stay in sync or Sunday/holiday payments will be rejected as amount mismatch.
// Saturday is deliberately normal price (Diego's rule, 12 Jul 2026).
const NSW_PUBLIC_HOLIDAYS_2026 = [
  '2026-01-01', // New Year's Day
  '2026-01-26', // Australia Day
  '2026-04-03', // Good Friday
  '2026-04-04', // Easter Saturday
  '2026-04-05', // Easter Sunday
  '2026-04-06', // Easter Monday
  '2026-04-25', // Anzac Day
  '2026-04-27', // Anzac Day additional public holiday
  '2026-06-08', // King's Birthday
  '2026-10-05', // Labour Day
  '2026-12-25', // Christmas Day
  '2026-12-26', // Boxing Day
  '2026-12-28', // Boxing Day additional public holiday
];
const SURCHARGE_MULTIPLIER = 1.2;

function isSurchargeDay(dateStr) {
  const [Y, Mo, D] = String(dateStr || '')
    .split('-')
    .map(Number);
  if (!Y || !Mo || !D) return false;
  if (new Date(Y, Mo - 1, D).getDay() === 0) return true; // Sunday
  return NSW_PUBLIC_HOLIDAYS_2026.includes(dateStr);
}

function applySurcharge(amount, dateStr) {
  if (!isSurchargeDay(dateStr)) return amount;
  return Math.round(amount * SURCHARGE_MULTIPLIER * 100) / 100;
}
// ───────────────────────────────────────────────────────────────────────────

import router from './router.js';
import {
  sb,
  getServices,
  getAvailableSlots,
  submitReview,
  signIn,
  signUp,
  getMyBookings,
  bookingsTruncated,
} from './supabase.js';
import {
  confirmDialog,
  createBookingCard,
  createBottomNav,
  createBrandLoader,
  createDateItem,
  createEmptyState,
  createHeader,
  createServiceCard,
  createSummaryRow,
  createTierBadge,
  createTimeSlot,
  formatServiceDuration,
  showCelebration,
  showToast,
  announce,
} from './components.js';
import { openGiftCardModal } from './gift-card.js';
import { openPartsPrices } from './parts-prices.js';
import { getRiderTier } from './rider-tier.js';
import {
  renderShop,
  renderShopProduct,
  renderCart,
  renderShopCheckout,
  mountShopBand,
  configureShop,
} from './shop-ui.js';
import { canSeeShop } from './shop.js';
import { toDbTime, toDisplayTime, sameTime, timeToMinutes } from './time-format.js';
import { questionsFor } from './triage-questions.js';
import {
  getLang,
  setLang,
  translateScreen,
  ensureLang,
  translateValue,
  dateLocale,
  sourceOf,
  LANGUAGES,
} from './i18n.js';
import {
  createPaymentForm,
  createPaymentRequestButton,
  processPayment,
  confirmCardSetup,
  destroyPaymentForm,
  createCheckoutSession,
  verifyCheckoutSession,
} from './stripe.js';

window.appState = {
  service: null,
  date: null,
  time: null,
  location: 'Home',
  bookingId: null,
  bikeId: null,
  trackingToken: null,
  preferredMechanicId: null,
  // The optional questions answered under the chosen service (step 1):
  // { question_id: "answer" }. See "The triage" above renderBookService().
  triage: {},
  // The photo of the bike the client took in step 1, as a data URL. DELIBERATELY
  // not persisted: saveBookingDraft() destructures the fields it keeps by name,
  // so adding it there is the only way it could reach localStorage - and a
  // 400 KB data URL eats the 5 MB quota and breaks the whole draft, which is
  // what holds a half-built booking together. Accepted consequence: a reload
  // loses the photo and brings everything else back.
  triagePhoto: null,
  // Service to auto-select when the wizard opens, as an id OR a name - the
  // landing page CTAs only know the name printed on the card they sit in.
  // Consumed and cleared by renderBookService()'s step 1.
  preselect: null,
};

const CHECKOUT_DRAFT_KEY = 'dbs_checkout_draft';

// ── The half-built booking ───────────────────────────────────────────────────
// window.appState lives in the page and nowhere else, so any full page load
// threw away everything the client had chosen. Moving between screens never
// did - that was measured - but a reload does, and there are several ways to
// cause one without meaning to: signing in with Google takes the whole page
// and comes back at /, iOS reloads a tab it evicted while you were in another
// app copying a code, a stray refresh. Diego lost a finished booking to this
// on the way to look up his referral code.
//
// localStorage, not sessionStorage: the OAuth round trip and an evicted tab
// both survive one and not the other.
const BOOKING_DRAFT_KEY = 'drbike-booking-draft';
const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Where to go back to after signing in. Set when the summary sends someone to
// create an account, so they land back on their booking instead of on the home
// screen wondering what happened to it. localStorage rather than session
// storage for the same reason as the draft above: the Google round trip
// reloads the whole page.
const RETURN_TO_KEY = 'drbike-return-to';

// Consumed once. If nothing was pending, signing in lands on home as before.
function goAfterLogin() {
  let dest = null;
  try {
    dest = localStorage.getItem(RETURN_TO_KEY);
    localStorage.removeItem(RETURN_TO_KEY);
  } catch {
    /* private mode: fall through to home */
  }
  router.navigate(dest || 'home');
}

function saveBookingDraft(step) {
  try {
    const { service, date, time, location, bikeId, triage } = window.appState;
    if (!service && !date && !time) return; // nothing worth keeping yet
    localStorage.setItem(
      BOOKING_DRAFT_KEY,
      JSON.stringify({ service, date, time, location, bikeId, triage, step, savedAt: Date.now() })
    );
  } catch {}
}

function loadBookingDraft() {
  try {
    const raw = localStorage.getItem(BOOKING_DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    // A day-old draft is a different intention, and the slot it holds has
    // probably been taken by someone else.
    if (!d?.savedAt || Date.now() - d.savedAt > DRAFT_MAX_AGE_MS) {
      localStorage.removeItem(BOOKING_DRAFT_KEY);
      return null;
    }
    return d;
  } catch {
    return null;
  }
}

function clearBookingDraft() {
  try {
    localStorage.removeItem(BOOKING_DRAFT_KEY);
  } catch {}
}

// Restored before the router runs, so the first screen already knows what the
// client had picked. The date is dropped if it has gone past - offering
// yesterday would be worse than offering nothing.
(function restoreBookingDraft() {
  const d = loadBookingDraft();
  if (!d) return;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const stillAhead = (ds) => {
    if (!ds) return false;
    const [y, m, day] = String(ds).split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, day || 1);
    // A draft saved before Sundays closed (12-nov-2026) must not bring one back.
    return dt >= today && dt.getDay() !== 0;
  };
  window.appState.service = d.service || null;
  window.appState.date = stillAhead(d.date) ? d.date : null;
  window.appState.time = window.appState.date ? d.time || null : null;
  window.appState.location = d.location || 'Home';
  window.appState.bikeId = d.bikeId || null;
  // Through askedAnswers, not as-is: localStorage is the one input here that
  // nothing validated, and it ends up in the request body.
  window.appState.triage = askedAnswers(d.service, d.triage);
  window.__bookingDraftStep = window.appState.date && window.appState.time ? d.step : null;
})();

// Capture ?ref=CODE from URL and store for after login
(function captureReferralCode() {
  const p = new URLSearchParams(window.location.search);
  const ref = p.get('ref');
  if (ref) {
    localStorage.setItem('dbs_pending_ref', ref.trim().toUpperCase());
    history.replaceState({}, '', window.location.pathname);
  }
})();

// Handle return from Stripe Checkout (Apple Pay / Google Pay / card via hosted page)
(function handleCheckoutReturn() {
  const p = new URLSearchParams(window.location.search);
  const sessionId = p.get('session_id');

  if (p.get('payment') === 'success' && sessionId) {
    history.replaceState({}, '', '/');
    document.addEventListener(
      'routerinit',
      async () => {
        const draftRaw = sessionStorage.getItem(CHECKOUT_DRAFT_KEY);
        sessionStorage.removeItem(CHECKOUT_DRAFT_KEY);
        try {
          if (!draftRaw) throw new Error('Booking details missing');
          const draft = JSON.parse(draftRaw);
          const {
            data: { session },
          } = await sb.auth.getSession();
          if (!session?.user) throw new Error('Please sign in to complete your booking.');
          // Server verifies the Stripe checkout, looks up the price, and inserts the booking.
          const resp = await fetch('/api/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              role: 'create-booking',
              access_token: session.access_token,
              client_lang: getLang(),
              service_name: draft.serviceName,
              scheduled_date: draft.date,
              scheduled_time: draft.time,
              address: draft.location || 'Home',
              checkout_session_id: sessionId,
              discount_code: draft.discountCode || null,
              utm_source: sessionStorage.getItem('utm_source') || null,
              utm_medium: sessionStorage.getItem('utm_medium') || null,
              utm_campaign: sessionStorage.getItem('utm_campaign') || null,
            }),
          });
          const d = await resp.json();
          if (!resp.ok) throw new Error(d.error || 'Payment could not be confirmed');
          window.appState.bookingId = d.id;
          if (window.gtag)
            gtag('event', 'purchase', {
              transaction_id: d.id,
              value: draft.calloutFee,
              currency: 'AUD',
              items: [{ item_name: draft.serviceName }],
            });
          if (window.posthog)
            posthog.capture('booking_completed', {
              value: draft.calloutFee,
              currency: 'AUD',
              service: draft.serviceName,
            });
          router.navigate('tracking');
        } catch (e) {
          showToast(
            translateValue(
              e.message || 'Payment could not be confirmed. Please contact us if you were charged.'
            )
          );
          router.navigate('book-service');
        }
      },
      { once: true }
    );
  }
  if (p.get('payment') === 'cancelled') {
    sessionStorage.removeItem(CHECKOUT_DRAFT_KEY);
    history.replaceState({}, '', '/');
  }
  // Handle review link from SMS/email: /?review=bookingId&t=trackingToken
  //
  // `t` is what lets a GUEST review at all. A guest booking carries no account
  // (api/auth.js writes client_id: null), so the session chain the endpoint
  // used to demand could never match, and the review screen dead-ended on
  // "Please sign in to leave a review". Read it BEFORE the replaceState below,
  // which is what wipes the query string out of the address bar.
  const reviewId = p.get('review');
  if (reviewId) {
    const reviewToken = p.get('t') || '';
    history.replaceState({}, '', '/');
    window.appState.bookingId = reviewId;
    window._pendingReview = reviewId;
    window._pendingReviewToken = reviewToken;
  }
})();

let _trackingMap = null;
let _mechanicMarker = null;
let _unsubTracking = null;
let _trackingMechId = null;
// Bumped on every renderTracking() call so a stale call (superseded by a
// newer one before its own async setup finished - e.g. rapid double-nav to
// the tracking screen) can tell it's stale and bail instead of fighting the
// newer call over _trackingMap/DOM state.
let _trackingRenderSeq = 0;
let _loginMode = 'signin';
let _bookingsTab = 'upcoming';

// ── Helpers ───────────────────────────────────────────────────────────────────
// YYYY-MM-DD from a Date's LOCAL fields. `.toISOString().split('T')[0]`
// converts through UTC first, and Sydney is UTC+10/11: from local midnight to
// ~10-11am, the UTC date is still yesterday, so a date computed that way is a
// day behind. Same bug the admin calendar had (docs/PENDIENTES.md 21.11).
function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function generateDates(count = 7) {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i);
    return localDateStr(d);
  });
}

function formatDate(dateStr) {
  if (!dateStr) return '-';
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(dateLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function bookingRef(id) {
  if (!id) return '#DBS-XXXX';
  return `#DBS-${String(id).replace(/-/g, '').substring(0, 6).toUpperCase()}`;
}

function updateContinueBtn(screen) {
  const btn = screen.querySelector('#continue-btn');
  if (btn)
    btn.disabled = !(window.appState.service && window.appState.date && window.appState.time);
}

async function loadTimeSlots(screen, date, serviceId) {
  const grid = screen.querySelector('#time-grid');
  if (!grid) return;
  grid.innerHTML =
    '<div class="skeleton" style="height:44px;grid-column:1/-1"></div>' +
    '<div class="skeleton" style="height:44px;grid-column:1/-1"></div>';
  let slots;
  try {
    slots = await getAvailableSlots(date, serviceId);
  } catch (e) {
    grid.innerHTML =
      '<div style="grid-column:1/-1;padding:20px 0;text-align:center">' +
      '<div style="font-size:24px;margin-bottom:6px">⚠️</div>' +
      '<div style="font-weight:700;color:var(--navy);font-size:15px;margin-bottom:4px">Could not load available times</div>' +
      '<div style="font-size:13px;color:var(--gray);margin-bottom:14px">Please check your connection and try again.</div>' +
      '<button id="retry-slots-btn" style="padding:11px 20px;background:var(--blue);color:var(--white);border:none;border-radius:8px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit">Retry</button>' +
      '</div>';
    const retry = screen.querySelector('#retry-slots-btn');
    retry?.addEventListener('click', () => loadTimeSlots(screen, date, serviceId));
    // El aviso se pinta al final de la pantalla, debajo del boton fijo de
    // Continuar y de la barra de navegacion, que son las dos `position: fixed`.
    // Se alcanza scrolleando, pero lo que se ve sin moverse es una frase
    // cortada a la mitad y ningun boton - justo cuando algo fallo y la persona
    // necesita el boton. Se lo trae a la vista.
    retry?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  const allBooked = slots.length > 0 && slots.every((s) => !s.available);
  if (allBooked) {
    grid.innerHTML =
      '<div style="grid-column:1/-1;padding:20px 0">' +
      '<div style="text-align:center;margin-bottom:16px">' +
      '<div style="font-size:24px;margin-bottom:6px">😔</div>' +
      '<div style="font-weight:700;color:var(--navy);font-size:15px;margin-bottom:4px">Fully booked on this date</div>' +
      '<div style="font-size:13px;color:var(--gray)">Please choose another day or join the waitlist</div></div>' +
      '<button id="waitlist-btn" style="width:100%;padding:13px;background:var(--blue);color:var(--white);border:none;border-radius:10px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit">' +
      '<span>Join Waitlist for</span> ' +
      date +
      '</button>' +
      '<div id="waitlist-form" style="display:none;margin-top:14px;background:var(--surface);border:1px solid #DBEAFE;border-radius:10px;padding:16px">' +
      '<div style="font-weight:700;color:var(--navy);font-size:15px;margin-bottom:10px">Which times work for you?</div>' +
      '<div id="waitlist-times" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px">' +
      slots
        .map(
          (s) =>
            '<label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--gray);cursor:pointer">' +
            '<input type="checkbox" value="' +
            s.time +
            '" style="accent-color:var(--blue)"> ' +
            s.time +
            '</label>'
        )
        .join('') +
      '</div>' +
      '<div id="waitlist-msg" style="font-size:13px;color:var(--red-text);margin-bottom:10px;display:none"></div>' +
      '<button id="waitlist-submit" style="width:100%;padding:12px;background:var(--green);color:var(--white);border:none;border-radius:8px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit">Notify Me When a Slot Opens</button>' +
      '</div></div>';

    screen.querySelector('#waitlist-btn').addEventListener('click', () => {
      const form = screen.querySelector('#waitlist-form');
      form.style.display = form.style.display === 'none' ? 'block' : 'none';
    });

    screen.querySelector('#waitlist-submit').addEventListener('click', async () => {
      const btn = screen.querySelector('#waitlist-submit');
      const msg = screen.querySelector('#waitlist-msg');
      const times = [...screen.querySelectorAll('#waitlist-times input:checked')].map(
        (i) => i.value
      );
      if (!times.length) {
        msg.textContent = 'Please select at least one time slot.';
        msg.style.display = 'block';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Joining...';
      msg.style.display = 'none';
      try {
        const {
          data: { session },
        } = await sb.auth.getSession();
        if (!session) throw new Error('Please sign in first to join the waitlist.');
        const user = session.user;
        const resp = await fetch('/api/auth?role=join-waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            access_token: session.access_token,
            client_id: user.id,
            email: user.email,
            name: user.user_metadata?.full_name || user.user_metadata?.name || '',
            date,
            preferred_times: times,
            service_name: window.appState?.service?.name || '',
          }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Failed to join waitlist');
        screen.querySelector('#waitlist-form').innerHTML =
          '<div style="text-align:center;padding:8px 0">' +
          '<div style="font-size:24px;margin-bottom:8px">✅</div>' +
          '<div style="font-weight:700;color:var(--green-text);font-size:15px">You\'re on the waitlist!</div>' +
          '<div style="font-size:13px;color:var(--gray);margin-top:4px"><span>We\'ll email</span> ' +
          user.email +
          ' <span>if a slot opens up on</span> ' +
          date +
          '.</div>' +
          '</div>';
      } catch (e) {
        msg.textContent = translateValue(e.message);
        msg.style.display = 'block';
        btn.disabled = false;
        btn.textContent = 'Notify Me When a Slot Opens';
      }
    });
    return;
  }
  grid.innerHTML = slots.map((s) => createTimeSlot(s.time, s.available, false, s.reason)).join('');
  // A job must finish by 5pm (Diego, 26-oct-2026), so a long service's late
  // hours are shown unavailable but still answer a tap, with the reason and
  // the last hour that works for it, instead of just not working.
  const lastStart = slots.find((s) => s.reason === 'long-service')?.until || '';
  grid.querySelectorAll('.time-slot[data-reason="long-service"]').forEach((btn) => {
    btn.addEventListener('click', () =>
      showToast(
        translateValue(
          'The latest start for this service is LASTSTART, due to the complexity of the job.'
        ).replace('LASTSTART', lastStart),
        'error'
      )
    );
  });
  grid.querySelectorAll('.time-slot:not([disabled]):not([data-reason])').forEach((btn) => {
    btn.addEventListener('click', () => {
      grid.querySelectorAll('.time-slot').forEach((s) => s.classList.remove('selected'));
      btn.classList.add('selected');
      window.appState.time = btn.dataset.time;
      saveBookingDraft('time');
      updateContinueBtn(screen);
    });
  });
}

function cleanupTracking() {
  if (_unsubTracking) {
    _unsubTracking();
    _unsubTracking = null;
  }
  if (_trackingMap) {
    _trackingMap.remove();
    _trackingMap = null;
    _mechanicMarker = null;
  }
  _trackingMechId = null;
}

// Tracks the in-flight load so two near-simultaneous callers (e.g. rapid
// double-navigation to the tracking screen) await the SAME promise instead
// of the second one seeing the <script> tag already in the DOM and
// resolving immediately, before window.L actually exists.
let _leafletLoadPromise = null;
async function loadLeaflet() {
  if (window.L) return;
  if (_leafletLoadPromise) return _leafletLoadPromise;
  _leafletLoadPromise = new Promise((resolve, reject) => {
    if (!document.getElementById('leaflet-css')) {
      const link = Object.assign(document.createElement('link'), {
        id: 'leaflet-css',
        rel: 'stylesheet',
        href: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.min.css',
      });
      document.head.appendChild(link);
    }
    const existing = document.querySelector('script[src*="leaflet"]');
    if (existing) {
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', reject, { once: true });
      return;
    }
    const s = Object.assign(document.createElement('script'), {
      src: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.min.js',
    });
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
  try {
    await _leafletLoadPromise;
  } finally {
    _leafletLoadPromise = null;
  }
}

// ── "Check my diagnosis fee" zone price checker ───────────────────────────────────────
// Public, no login needed - same role:'zone-price' endpoint the desktop hero
// button calls (js/landing-inline.js), so the two surfaces can never disagree
// on a price. matchCalloutZone (api/auth.js) is the single source of truth
// both go through.
function feeCheckKeyframes() {
  if (document.getElementById('fee-check-styles')) return;
  const s = document.createElement('style');
  s.id = 'fee-check-styles';
  s.textContent = '@keyframes feeCheckSpin{to{transform:rotate(360deg)}}';
  document.head.appendChild(s);
}

function feeCheckInputHtml() {
  return `
<h2 class="confirm-box__title">What's your suburb?</h2>
<p class="confirm-box__msg">We'll check your visit & diagnosis fee - takes 2 seconds.</p>
<input type="text" class="fee-check-input" placeholder="e.g. Bondi, Parramatta, Cronulla..." style="width:100%;min-height:44px;margin-top:14px;padding:11px 14px;border:1.5px solid var(--border);border-radius:8px;font-size:14px;font-family:var(--font-family);outline:none;box-sizing:border-box">
<div class="fee-check-err" style="display:none;color:var(--red-text);font-size:13px;margin-top:8px"></div>
<div class="confirm-box__actions">
  <button type="button" class="confirm-box__btn confirm-box__btn--cancel" data-act="close">Cancel</button>
  <button type="button" class="confirm-box__btn confirm-box__btn--go fee-check-submit">Check My Fee</button>
</div>`;
}

function feeCheckScanningHtml() {
  feeCheckKeyframes();
  return `
<div style="text-align:center;padding:8px 0">
  <div style="width:100px;height:100px;margin:0 auto 18px;position:relative;border-radius:50%">
    <div style="position:absolute;inset:0;border-radius:50%;border:2px solid var(--blue-lt)"></div>
    <div style="position:absolute;inset:16px;border-radius:50%;border:2px solid var(--blue-lt)"></div>
    <div style="position:absolute;inset:0;border-radius:50%;background:conic-gradient(from 0deg, var(--blue) 0deg, transparent 65deg);animation:feeCheckSpin 1.1s linear infinite"></div>
    <div style="position:absolute;inset:7px;border-radius:50%;background:var(--white)"></div>
    <div style="position:absolute;top:50%;left:50%;width:9px;height:9px;margin:-4.5px;border-radius:50%;background:var(--blue)"></div>
  </div>
  <div style="font-size:15px;font-weight:700;color:var(--navy)">Checking your area...</div>
  <div style="font-size:13px;color:var(--gray);margin-top:4px">Comparing against our Sydney zones</div>
</div>`;
}

// The label used to be the callout_zones row name ("Northern Beaches"), which
// told every customer where the base was. Diego, 7-dec-2026: the base is never
// named. The fee is the only thing this card states.
function feeCheckResultHtml(fee) {
  return `
<div style="text-align:center">
  <div style="font-size:12px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:6px">Visit &amp; diagnosis fee</div>
  <div class="fee-check-amount" style="font-size:44px;font-weight:900;color:var(--blue-text);line-height:1;font-variant-numeric:tabular-nums" data-target="${Number(fee)}">$0</div>
  <p class="confirm-box__msg" style="margin-top:10px">Calculated from the driving time to your address - the same fee you'll see when you book.</p>
</div>
<div class="confirm-box__actions" style="flex-direction:column">
  <button type="button" class="confirm-box__btn confirm-box__btn--go fee-check-continue" style="width:100%">Continue to Booking →</button>
  <button type="button" class="confirm-box__btn confirm-box__btn--cancel fee-check-again" style="width:100%;margin-top:8px">Check another suburb</button>
</div>`;
}

// Was a dead end: a magnifier, "we don't recognise that suburb", a phone
// number and "try a different suburb". Somebody who typed their suburb into a
// fee checker is interested, and we were sending them away with homework.
//
// It is a door now. Since PR #326 the booking runs to the end for these
// addresses too and finishes on "Ask for my price" instead of a card - free,
// and it reaches Diego with the service, date and address already filled in.
// So the honest next step is "keep going", not "call us".
//
// NOTE: there is a second copy of this screen in js/landing-inline.js for the
// desktop landing. Both were rewritten (this one on 2026-08-25, after Diego
// found the old text still live on his phone AND on the desktop landing -
// landing.html loads app.js too, so this file's version was the one showing on
// both). If you change the wording here, change it there.
function feeCheckNotCoveredHtml(suburbText) {
  return (
    createEmptyState(
      '💬',
      'We quote that area case by case',
      "It's outside our same-day zone, so there's no fixed price to show you - but we do still come. Book as usual and the last step asks for a price instead of a card: no charge, and the mechanic replies to you personally."
    ) +
    `
<div class="confirm-box__actions" style="flex-direction:column">
  <button type="button" class="confirm-box__btn confirm-box__btn--go fee-check-continue" style="width:100%">${translateValue('Continue - book at no cost')}</button>
  <button type="button" class="confirm-box__btn confirm-box__btn--cancel fee-check-again" style="width:100%;margin-top:8px">${translateValue('Try a different suburb')}</button>
</div>`
  );
}

// ── Out-of-zone fee calculator ──────────────────────────────────────────────
// Diego, 2026-12-06: past the 45-minute perimeter the customer used to get
// "we quote that area case by case" and no number. Now they see $1.70 per km
// of road from the base to their door, worked out in front of them.
//
// This file never computes the price. `estimatedFee`, `km`, `ratePerKm` and
// `minFee` all come from the server (check-coverage / zone-price, see
// api/_coverage.js estimateOutOfZoneFee), so the figure here and the one in
// Diego's WhatsApp are the same number. It is shown, never charged: the
// booking still ends on "Ask for my price" with no card.
//
// Exposed on window for js/landing-inline.js, whose desktop fee checker is a
// classic script and cannot import this module.
function ozCalcStyles() {
  if (document.getElementById('oz-calc-styles')) return;
  const s = document.createElement('style');
  s.id = 'oz-calc-styles';
  // Tokens only - scripts/color-check.mjs holds this file's hex budget. The
  // card is dark on purpose in both themes: it is the one "instrument" on the
  // page, and the glow only reads against navy.
  s.textContent = `
.oz-calc{perspective:900px;margin:4px 0 14px;text-align:left;
  /* --cyan is darkened for white text on it, so on navy it is ~3.2:1. Text and
     accents on this dark card use this lighter mix instead (~7.4:1). */
  --oz-glow:color-mix(in srgb,var(--cyan) 55%,var(--white))}
.oz-rise{animation:ozIn .7s cubic-bezier(.2,.8,.2,1) backwards}
.oz-card{position:relative;border-radius:16px;padding:16px 16px 14px;color:var(--white);
  background:radial-gradient(120% 90% at 0% 0%,color-mix(in srgb,var(--blue) 45%,var(--navy)) 0%,var(--navy) 62%);
  border:1px solid color-mix(in srgb,var(--cyan) 45%,transparent);
  box-shadow:0 18px 40px -14px color-mix(in srgb,var(--blue) 60%,transparent),inset 0 1px 0 color-mix(in srgb,var(--white) 12%,transparent);
  transform:rotateX(var(--oz-rx,0deg)) rotateY(var(--oz-ry,0deg));transform-style:preserve-3d;transition:transform .2s ease-out}
.oz-fx{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none}
.oz-fx::before{content:'';position:absolute;inset:0;opacity:.55;
  background-image:linear-gradient(color-mix(in srgb,var(--cyan) 12%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--cyan) 12%,transparent) 1px,transparent 1px);
  background-size:22px 22px;-webkit-mask-image:linear-gradient(180deg,black,transparent 85%);mask-image:linear-gradient(180deg,black,transparent 85%)}
.oz-fx::after{content:'';position:absolute;inset:-40% -70%;
  background:linear-gradient(105deg,transparent 42%,color-mix(in srgb,var(--white) 10%,transparent) 50%,transparent 58%);
  animation:ozSheen 5s ease-in-out 1.2s infinite}
.oz-head{position:relative;display:flex;align-items:center;gap:8px;font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--oz-glow)}
.oz-dot{width:8px;height:8px;border-radius:50%;background:var(--oz-glow);animation:ozPulse 1.8s ease-out infinite}
.oz-route{position:relative;margin:12px 0 4px;transform:translateZ(18px)}
.oz-route svg{display:block;width:100%;height:46px;overflow:visible}
.oz-route-bg{fill:none;stroke:color-mix(in srgb,var(--white) 18%,transparent);stroke-width:2;stroke-dasharray:3 5;vector-effect:non-scaling-stroke}
.oz-route-line{fill:none;stroke:var(--oz-glow);stroke-width:2.5;stroke-linecap:round;stroke-dasharray:100;stroke-dashoffset:100;vector-effect:non-scaling-stroke;
  filter:drop-shadow(0 0 4px var(--oz-glow));animation:ozDraw 1.2s .25s cubic-bezier(.6,0,.2,1) forwards}
.oz-pins{display:flex;justify-content:space-between;font-size:11px;font-weight:600;color:var(--gray-lt);margin-top:2px}
.oz-formula{position:relative;display:flex;align-items:center;gap:8px;margin-top:10px;transform:translateZ(28px)}
.oz-chip{flex:1;min-width:0;background:color-mix(in srgb,var(--white) 6%,transparent);border:1px solid color-mix(in srgb,var(--cyan) 28%,transparent);border-radius:10px;padding:8px 10px}
.oz-num{display:block;font:700 18px/1.15 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--white);white-space:nowrap}
.oz-unit{display:block;font-size:11px;color:var(--gray-lt);margin-top:2px}
.oz-op{font-size:18px;font-weight:700;color:var(--oz-glow)}
.oz-total-wrap{position:relative;margin-top:14px;padding-top:12px;border-top:1px dashed color-mix(in srgb,var(--white) 18%,transparent);transform:translateZ(44px)}
.oz-total-label{font-size:12px;font-weight:600;color:var(--gray-lt)}
.oz-total{font-size:40px;font-weight:800;line-height:1.05;letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:var(--white);
  text-shadow:0 0 18px color-mix(in srgb,var(--cyan) 55%,transparent)}
.oz-min{display:inline-block;margin-top:6px;padding:3px 10px;border-radius:20px;font-size:11px;font-weight:600;color:var(--navy);background:var(--oz-glow)}
.oz-foot{position:relative;margin-top:10px;font-size:12px;line-height:1.5;color:color-mix(in srgb,var(--white) 72%,transparent)}
@keyframes ozIn{from{opacity:0;transform:rotateX(24deg) translateY(16px) scale(.96)}}
@keyframes ozSheen{0%{transform:translateX(-55%)}55%,100%{transform:translateX(55%)}}
@keyframes ozPulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--cyan) 65%,transparent)}100%{box-shadow:0 0 0 9px transparent}}
@keyframes ozDraw{to{stroke-dashoffset:0}}
@keyframes ozFloat{0%,100%{transform:rotateX(5deg) rotateY(-6deg)}50%{transform:rotateX(-3deg) rotateY(6deg)}}
@media (hover:none){.oz-card{animation:ozFloat 7s ease-in-out infinite}}
@media (prefers-reduced-motion:reduce){
  .oz-rise,.oz-card,.oz-fx::after,.oz-dot,.oz-route-line{animation:none}
  .oz-card{transition:none;transform:none}
  .oz-route-line{stroke-dashoffset:0}
}`;
  document.head.appendChild(s);
}

// `info` is the coverage response. Returns '' when there is no estimate (an
// address we could not place has no km), so callers fall back to the old copy.
function ozCalcHtml(info) {
  const fee = Number(info?.estimatedFee);
  const km = Number(info?.km);
  const rate = Number(info?.ratePerKm);
  if (!(fee > 0) || !(km > 0) || !(rate > 0)) return '';
  ozCalcStyles();
  // The fee is rounded to whole dollars on the server, so comparing km x rate
  // with it here would need the rounding rule repeated. The server's own
  // minimum says it directly.
  const floored = fee <= Number(info?.minFee);
  return `
<div class="oz-calc" role="group" aria-label="Out-of-zone fee calculator">
  <div class="oz-rise">
    <div class="oz-card">
      <div class="oz-fx" aria-hidden="true"></div>
      <div class="oz-head"><span class="oz-dot" aria-hidden="true"></span><span>Out-of-zone fee calculator</span></div>
      <div class="oz-route" aria-hidden="true">
        <svg viewBox="0 0 280 46" preserveAspectRatio="none">
          <path class="oz-route-bg" d="M8 36 C 80 4, 170 50, 272 12"></path>
          <path class="oz-route-line" pathLength="100" d="M8 36 C 80 4, 170 50, 272 12"></path>
          <circle cx="8" cy="36" r="4.5" style="fill:var(--white)"></circle>
          <circle cx="272" cy="12" r="5.5" style="fill:var(--oz-glow)"></circle>
        </svg>
        <div class="oz-pins"><span>Our base</span><span>Your address</span></div>
      </div>
      <div class="oz-formula">
        <div class="oz-chip"><span class="oz-num" data-oz-count="${km}" data-oz-dec="0">${km}</span><span class="oz-unit">km</span></div>
        <span class="oz-op" aria-hidden="true">×</span>
        <div class="oz-chip"><span class="oz-num">$${rate.toFixed(2)}</span><span class="oz-unit">per km</span></div>
      </div>
      <div class="oz-total-wrap">
        <div class="oz-total-label">Estimated visit & diagnosis fee</div>
        <div class="oz-total" data-oz-count="${fee}" data-oz-dec="0" data-oz-prefix="$">$${fee}</div>
        ${floored ? `<span class="oz-min">Minimum out-of-zone fee</span>` : ''}
      </div>
      <div class="oz-foot">One way by road from our base. It is an estimate: the mechanic confirms the final price in the reply, and nothing is charged now.</div>
    </div>
  </div>
</div>`;
}

// Count-up and pointer tilt. Safe to call on any root, any number of times.
function ozCalcMount(root) {
  const card = root?.querySelector?.('.oz-card');
  if (!card || card.dataset.ozMounted) return;
  card.dataset.ozMounted = '1';
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  card.querySelectorAll('[data-oz-count]').forEach((el) => {
    const target = Number(el.dataset.ozCount) || 0;
    const dec = Number(el.dataset.ozDec) || 0;
    const prefix = el.dataset.ozPrefix || '';
    const show = (v) => {
      el.textContent = prefix + v.toFixed(dec);
    };
    if (still) return show(target);
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - start) / 1100);
      show(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(tick);
    };
    show(0);
    requestAnimationFrame(tick);
  });
  // Touch screens get the CSS float instead: there is no pointer to follow.
  if (still || !window.matchMedia?.('(hover: hover)').matches) return;
  card.addEventListener('pointermove', (e) => {
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    card.style.setProperty('--oz-ry', `${(x * 12).toFixed(2)}deg`);
    card.style.setProperty('--oz-rx', `${(-y * 9).toFixed(2)}deg`);
  });
  card.addEventListener('pointerleave', () => {
    card.style.setProperty('--oz-rx', '0deg');
    card.style.setProperty('--oz-ry', '0deg');
  });
}

window.__drbikeOzCalc = { html: ozCalcHtml, mount: ozCalcMount };

// Past the perimeter with a measured distance: the $1.70/km figure instead of
// "case by case". With no km (the address could not be placed) there is no
// figure to show, and the old screen is still the honest one.
function feeCheckOutOfZoneHtml(info, suburbText) {
  const calc = ozCalcHtml(info);
  if (!calc) return feeCheckNotCoveredHtml(suburbText);
  return `
<h2 class="confirm-box__title">Outside our same-day zone - but we still come</h2>
${calc}
<p class="confirm-box__msg">Book as usual and the last step asks for a price instead of a card.</p>
<div class="confirm-box__actions" style="flex-direction:column">
  <button type="button" class="confirm-box__btn confirm-box__btn--go fee-check-continue" style="width:100%">${translateValue('Continue - book at no cost')}</button>
  <button type="button" class="confirm-box__btn confirm-box__btn--cancel fee-check-again" style="width:100%;margin-top:8px">${translateValue('Try a different suburb')}</button>
</div>`;
}

function feeCheckAnimateAmount(el) {
  const target = Number(el.dataset.target) || 0;
  const start = performance.now();
  const duration = 700;
  function tick(now) {
    const p = Math.min(1, (now - start) / duration);
    el.textContent = '$' + Math.round(target * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

// `suburb`: what the home's "Do you come to my suburb?" box typed, checked
// straight away. The hero button passes its click event, so only a string
// counts.
function openFeeCheckModal(suburb) {
  document.getElementById('fee-check-overlay')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'fee-check-overlay';
  overlay.className = 'confirm-overlay';
  overlay.tabIndex = -1;
  overlay.innerHTML = `<div class="confirm-box fee-check-box">${feeCheckInputHtml()}</div>`;
  document.body.appendChild(overlay);
  translateScreen(overlay); // outside [data-screen], not covered by the router's auto-translate observer

  const box = overlay.querySelector('.fee-check-box');
  function setStep(html) {
    box.innerHTML = html;
    translateScreen(overlay);
    const amount = box.querySelector('.fee-check-amount');
    if (amount) feeCheckAnimateAmount(amount);
    ozCalcMount(box);
    // Result/not-covered screens have no input to receive focus, which leaves
    // it outside the overlay's DOM subtree - Escape stops bubbling to our
    // keydown listener below. Focus the overlay itself as a fallback so Esc
    // always closes the modal regardless of which screen is showing.
    const input = box.querySelector('.fee-check-input');
    if (input) input.focus();
    else overlay.focus();
  }

  async function submit(suburb) {
    setStep(feeCheckScanningHtml());
    let data = null;
    try {
      const r = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'zone-price', address: suburb }),
      });
      if (r.ok) data = await r.json();
    } catch (e) {}
    // Minimum time on the scanning screen so it always reads as "checking",
    // never a flash - even though the real lookup is near-instant.
    await new Promise((res) => setTimeout(res, 1400));
    if (data && data.covered) setStep(feeCheckResultHtml(data.calloutFee));
    else setStep(feeCheckOutOfZoneHtml(data, suburb));
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-act="close"]')) {
      overlay.remove();
      return;
    }
    if (e.target.closest('.fee-check-submit')) {
      const input = box.querySelector('.fee-check-input');
      const err = box.querySelector('.fee-check-err');
      const val = (input.value || '').trim();
      if (val.length < 3) {
        err.textContent = translateValue('Enter your suburb first.');
        err.style.display = 'block';
        return;
      }
      submit(val);
      return;
    }
    if (e.target.closest('.fee-check-again')) {
      setStep(feeCheckInputHtml());
      return;
    }
    if (e.target.closest('.fee-check-continue')) {
      overlay.remove();
      router.navigate('book-service');
      return;
    }
  });
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      overlay.remove();
      return;
    }
    if (e.key === 'Enter' && e.target.closest('.fee-check-input')) {
      box.querySelector('.fee-check-submit')?.click();
    }
  });
  const typed = typeof suburb === 'string' ? suburb.trim() : '';
  if (typed.length >= 3) {
    submit(typed);
    return;
  }
  const input = box.querySelector('.fee-check-input');
  input.value = typed;
  input.focus();
}

// ── Book a Service (3-step wizard) ───────────────────────────────────────────
// Emergency Service (services table row, category "Scheduled services") is
// intercepted before it ever reaches the normal booking wizard - see the
// service-card click handler in renderStep1() below.
function showEmergencyServiceModal() {
  document.getElementById('emergency-modal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'emergency-modal';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:5000;display:flex;align-items:center;justify-content:center;padding:20px';
  const waText = encodeURIComponent(
    'Hi Dr. Bike! I need emergency service - can you help me right away?'
  );
  modal.innerHTML = `
    <div style="background:var(--white);border-radius:16px;padding:24px;width:100%;max-width:360px;text-align:center">
      <div style="font-size:32px;margin-bottom:8px" aria-hidden="true">🚨</div>
      <div style="font-weight:700;color:var(--navy);font-size:15px;margin-bottom:6px">Emergency Service</div>
      <div style="font-size:13px;color:var(--gray);margin-bottom:20px;line-height:1.5;text-align:left">Emergency visits depend on where our mechanic already is, so we confirm these directly - call or WhatsApp us and we'll tell you right away if we can help and what it'll cost.</div>
      <div style="display:flex;gap:8px;margin-bottom:10px">
        <a href="tel:+61433963250" style="flex:1;text-align:center;background:var(--blue);color:var(--white);padding:12px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none">📞 Call</a>
        <a href="https://wa.me/61433963250?text=${waText}" style="flex:1;text-align:center;background:var(--wa);color:var(--white);padding:12px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none">💬 WhatsApp</a>
      </div>
      <button id="emergency-modal-close" class="btn btn--secondary btn--full">Back to services</button>
    </div>
  `;
  document.body.appendChild(modal);
  translateScreen(modal); // outside [data-screen], not covered by the router's auto-translate observer
  modal.querySelector('#emergency-modal-close').addEventListener('click', () => modal.remove());
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
}

// Outside the function on purpose. Entering this screen can render it more
// than once, and a fresh call starting from null would paint skeletons over an
// error we already know about - leaving the reader with a spinner that never
// resolves, which is the exact thing this is here to stop.
let _servicesError = null;

// ── The triage ───────────────────────────────────────────────────────────────
// A few short questions that unfold under the service card the client tapped,
// so the mechanic knows whether he has the right part BEFORE he drives out
// (docs/superpowers/specs/2026-10-22-triage-reserva-design.md). Which questions
// a service asks lives in js/triage-questions.js; this is only how they are
// drawn, remembered and sent.
//
// ALL of it is optional - the owner decided that explicitly. Nothing in this
// block may disable, hide or otherwise gate the Continue button, and the button
// is not named anywhere in it on purpose.
//
// The answers are { question_id: "text" } in window.appState.triage. The text
// is the English literal the catalogue defines, because Admin reads it back and
// the server stores it as it came; only the label drawn on a chip is
// translated.

// What `service` actually asks, as non-empty text, and nothing else. This is
// the one gate between the answers a client has typed (or an old draft
// remembers) and the request body: a stale answer to a question this service
// does not ask would be stored against a job it was never given for.
function askedAnswers(service, triage) {
  if (!service || !triage || typeof triage !== 'object') return {};
  const asked = new Set(questionsFor(service).map((q) => q.id));
  const out = {};
  for (const [id, value] of Object.entries(triage)) {
    if (asked.has(id) && typeof value === 'string' && value.trim()) out[id] = value.trim();
  }
  return out;
}

// Choosing a service is the ONLY moment the answers can go stale, so it is the
// only way a service is chosen: the tap and Book Again both come through here.
// Brand, tyre size and speeds are answers about one kind of job, so another
// category starts clean; inside a category what is still asked is kept.
function applyServiceChange(state, svc) {
  const prev = state.service;
  state.service = svc;
  state.triage =
    prev && svc && prev.category === svc.category ? askedAnswers(svc, state.triage) : {};
}

// Empty text removes the answer: a field the client cleared is "no answer", not
// an answer that happens to be empty.
function setTriageAnswer(state, id, value) {
  const next = { ...state.triage };
  const text = typeof value === 'string' ? value.trim() : '';
  if (text) next[id] = text;
  else delete next[id];
  state.triage = next;
}

// The block that goes under the selected card: flat chips, everything visible at
// once, no accordion inside (the owner's design). '' when the service asks
// nothing (Emergency Service), so there is never an empty frame.
function renderTriage(service, answers = {}) {
  const questions = questionsFor(service);
  if (!questions.length) return '';

  // Diego stocks one colour of bar tape, black, so there is nothing to ask: say
  // it, or the client assumes there is a choice.
  const note =
    service?.name === 'Bar Tape Install'
      ? '<div class="triage__note">The bar tape we fit comes in black.</div>'
      : '';

  const body = questions
    .map((q) => {
      const id = `tq-${q.id}`;
      const hint = q.hint
        ? `<div class="triage__hint" id="${id}-hint">${escapeHtml(q.hint)}</div>`
        : '';
      const describedBy = q.hint ? ` aria-describedby="${id}-hint"` : '';
      if (q.free) {
        return `
      <div class="triage__q">
        <label class="triage__ask" for="${id}">${escapeHtml(q.ask)}</label>
        ${hint}
        <input type="text" class="triage__input" id="${id}" data-q="${q.id}" maxlength="200" autocomplete="off"${describedBy} value="${escapeHtml(answers[q.id] || '')}">
      </div>`;
      }
      const chips = q.options
        .map((opt) => {
          const on = answers[q.id] === opt;
          return `<button type="button" class="triage__chip${on ? ' is-on' : ''}" data-q="${q.id}" data-value="${escapeHtml(opt)}" aria-pressed="${on}">${escapeHtml(opt)}</button>`;
        })
        .join('');
      return `
      <div class="triage__q" role="group" aria-labelledby="${id}"${describedBy}>
        <div class="triage__ask" id="${id}">${escapeHtml(q.ask)}</div>
        ${hint}
        <div class="triage__chips">${chips}</div>
      </div>`;
    })
    .join('');

  // The photo, last, after the questions. Optional like all of it, and the one
  // thing a client can hand over that words cannot: which part, which standard,
  // which era of the same model.
  //
  // The preview is drawn from the STATE, not from the file input: the photo
  // outlives a re-draw of the panel (coming back from step 2, or switching
  // service inside the category), so a panel that showed nothing would look
  // like the photo had been lost and the client would take another.
  const photo = window.appState?.triagePhoto || '';
  const shot = `
      <div class="triage__photo-shot${photo ? ' is-on' : ''}">
        <img class="triage__photo-img" alt="The photo of your bike"${photo ? ` src="${escapeHtml(photo)}"` : ''}>
        <button type="button" class="triage__photo-drop">Remove photo</button>
      </div>`;

  return `
    <div class="triage" id="triage-panel" role="group" aria-labelledby="triage-title">
      <div class="triage__title" id="triage-title">Help us bring the right part</div>
      <div class="triage__sub">Optional. Skip anything you are not sure about.</div>
      ${note}
      ${body}
      <div class="triage__photo" role="group" aria-labelledby="tq-photo" aria-describedby="tq-photo-hint">
        <div class="triage__ask" id="tq-photo">Add a photo of your bike</div>
        <div class="triage__hint" id="tq-photo-hint">It is how the mechanic knows which parts to bring before he heads out.</div>
        <input type="file" accept="image/*" capture="environment" class="triage__photo-file" id="tq-photo-file">
        <button type="button" class="triage__photo-btn"><span aria-hidden="true">&#128247;</span> Take a photo</button>
        ${shot}
        <div class="triage__photo-msg" role="status"></div>
      </div>
    </div>`;
}

// Takes the photo back out of everywhere it is: the state, the preview, and the
// input (whose `value` has to be cleared, or picking the SAME file again fires
// no change event and nothing happens).
function clearTriagePhoto(panel) {
  window.appState.triagePhoto = null;
  const input = panel.querySelector('.triage__photo-file');
  if (input) input.value = '';
  panel.querySelector('.triage__photo-shot')?.classList.remove('is-on');
  panel.querySelector('.triage__photo-img')?.removeAttribute('src');
  const msg = panel.querySelector('.triage__photo-msg');
  if (msg) msg.textContent = '';
}

// One listener pair on the panel, not one per chip: the panel is rebuilt every
// time a service is picked. The chips are updated in place rather than
// re-rendered, so a field the client is typing in keeps its focus.
// Every answer saves the draft as step 'service', which is what the card tap
// records: the triage is part of step 1, not a step of its own, so there is no
// 'triage' step to invent.
function bindTriage(panel) {
  panel.addEventListener('click', (e) => {
    // The file input is hidden, so the button is the control a finger and a
    // keyboard can both reach.
    if (e.target.closest('.triage__photo-btn')) {
      panel.querySelector('.triage__photo-file')?.click();
      return;
    }
    if (e.target.closest('.triage__photo-drop')) {
      clearTriagePhoto(panel);
      return;
    }
    const chip = e.target.closest('.triage__chip');
    if (!chip) return;
    const { q, value } = chip.dataset;
    // Tapping the chosen answer again takes it back.
    const taken = window.appState.triage?.[q] === value;
    setTriageAnswer(window.appState, q, taken ? '' : value);
    chip
      .closest('.triage__chips')
      .querySelectorAll('.triage__chip')
      .forEach((c) => {
        const on = !taken && c === chip;
        c.classList.toggle('is-on', on);
        c.setAttribute('aria-pressed', String(on));
      });
    saveBookingDraft('service');
  });
  panel.addEventListener('input', (e) => {
    const field = e.target.closest('.triage__input');
    if (!field) return;
    setTriageAnswer(window.appState, field.dataset.q, field.value);
    saveBookingDraft('service');
  });
  // The photo. Nothing here saves the draft: the photo is the one thing in the
  // triage that must never reach localStorage (see window.appState.triagePhoto).
  panel.addEventListener('change', async (e) => {
    if (!e.target.closest('.triage__photo-file')) return;
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const msg = panel.querySelector('.triage__photo-msg');
    if (msg) msg.textContent = '';
    try {
      // 1600/0.8, not the 1920/0.82 default: this is to recognise a part, not
      // to keep a gallery.
      const dataUrl = await compressImageToBase64(file, 1600, 0.8);
      // A hard ceiling BEFORE it travels. Vercel refuses an over-sized body
      // before the handler even runs, so a huge photo cannot be allowed to
      // leave: it would take the booking down with it. 3,000,000 characters of
      // base64 is roughly 2.2 MB of JPEG.
      if (dataUrl.length > 3_000_000) {
        clearTriagePhoto(panel);
        if (msg) msg.textContent = 'That photo is too big to send. Your booking is not affected.';
        return;
      }
      window.appState.triagePhoto = dataUrl;
      panel.querySelector('.triage__photo-img')?.setAttribute('src', dataUrl);
      panel.querySelector('.triage__photo-shot')?.classList.add('is-on');
    } catch (err) {
      // A HEIC the canvas cannot read, a file that is not really an image. The
      // triage stays usable and the booking is untouched.
      clearTriagePhoto(panel);
      if (msg) msg.textContent = 'We could not read that photo. Your booking is not affected.';
      console.warn('[triage] photo not usable:', err?.message || err);
    }
  });
}

// Unfolds the questions under `card`. One panel at a time: choosing another
// service folds the last one. Returns false when there is nothing to unfold, so
// the caller can carry on exactly as it did before the triage existed.
function showTriage(card, svc) {
  const list = card.closest('#step1-services');
  list?.querySelectorAll('#triage-panel').forEach((p) => p.remove());
  list?.querySelectorAll('.service-card.has-triage').forEach((c) => {
    c.classList.remove('has-triage');
    c.removeAttribute('aria-expanded');
    c.removeAttribute('aria-controls');
  });
  const html = renderTriage(svc, window.appState.triage);
  if (!html) return false;
  card.insertAdjacentHTML('afterend', html);
  card.classList.add('has-triage');
  card.setAttribute('aria-expanded', 'true');
  card.setAttribute('aria-controls', 'triage-panel');
  bindTriage(card.nextElementSibling);
  return true;
}

async function renderBookService() {
  const screen = document.querySelector('[data-screen="book-service"]');
  if (!screen) return;
  if (window.gtag) gtag('event', 'begin_checkout');
  if (window.fbq) fbq('track', 'InitiateCheckout');
  sessionStorage.setItem('drbike-booking-start', String(Date.now()));
  if (!window.appState.location) window.appState.location = 'Home';
  window.appState.bikeId = null;

  let _services = null;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let _calYear = today.getFullYear();
  let _calMonth = today.getMonth();

  // "Fully booked until ___", set by Diego in the admin panel while he is not
  // in Sydney. Until this existed the calendar offered every hour of every
  // day, and on 29-sep-2026 a client reached the last step for the next
  // morning while the van was a thousand kilometres away.
  //
  // The client side only greys the days out. What actually refuses the
  // booking is the same check in handleCreateBooking - a stale tab or a saved
  // draft never sees this code.
  let _closedUntil = null;
  async function loadClosedUntil() {
    try {
      const r = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'closed-until' }),
      });
      _closedUntil = r.ok ? (await r.json()).closedUntil || null : null;
    } catch {
      _closedUntil = null;
    }
  }

  const CAT_ORDER = [
    'Scheduled services',
    'Brakes',
    'Cockpit & levers',
    'Drivetrain',
    'Gears & cables',
    'Wheels & tyres',
    'Electronic & e-bike',
    'Suspension',
    'General & assembly',
  ];
  const svgIco = (inner) =>
    `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  const CAT_ICON = {
    'Scheduled services': svgIco(
      '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>'
    ),
    Brakes: svgIco(
      '<polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"></polygon>'
    ),
    'Cockpit & levers': svgIco(
      '<line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line>'
    ),
    Drivetrain: svgIco(
      '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="2"></circle>'
    ),
    'Gears & cables': svgIco(
      '<circle cx="6" cy="6" r="2"></circle><circle cx="18" cy="18" r="2"></circle><line x1="7.5" y1="7.5" x2="16.5" y2="16.5"></line>'
    ),
    'Wheels & tyres': svgIco(
      '<circle cx="12" cy="12" r="9"></circle><line x1="12" y1="3" x2="12" y2="21"></line><line x1="3" y1="12" x2="21" y2="12"></line>'
    ),
    'Electronic & e-bike': svgIco(
      '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>'
    ),
    Suspension: svgIco('<polyline points="3 12 8 12 10 6 14 18 16 12 21 12"></polyline>'),
    'General & assembly': svgIco(
      '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.73z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line>'
    ),
  };

  // ── Step 1: Choose Service ────────────────────────────────────────────────
  // router.js scrolls the new screen to the top, but only when the route
  // actually changes. The wizard's three steps all re-render inside the same
  // book-service screen without touching the hash, so stepping 1->2->3 (or
  // back) left the reader wherever the previous step had put them - halfway
  // down a service list, or mid-calendar. Same intent as the router's call,
  // applied per step.
  function scrollStepToTop(stepLabel) {
    // Audit point 15: the three steps re-render inside the SAME screen
    // without touching the hash, so a screen reader was given no signal that
    // anything had changed - the reader simply found different content under
    // the cursor. Announced from here because this is already the one place
    // that runs on every step change, in both surfaces.
    if (stepLabel) announce(stepLabel);
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // On landing.html this screen is a fixed full-screen overlay with its own
    // scrollbar (css/landing.css), so scrollIntoView has nothing to scroll -
    // the step would open wherever the previous one was left.
    if (document.body.dataset.surface === 'landing') {
      screen.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      return;
    }
    screen.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  function renderStep1() {
    if (window.posthog) posthog.capture('booking_step_viewed', { step: 'select_service' });
    scrollStepToTop('Step 1 of 3: choose a service');
    const groups = {};
    CAT_ORDER.forEach((c) => {
      groups[c] = [];
    });
    (_services || []).forEach((s) => {
      const c = s.category || 'General & assembly';
      if (!groups[c]) groups[c] = [];
      groups[c].push(s);
    });

    const categoriesHtml = _services
      ? CAT_ORDER.filter((cat) => groups[cat].length > 0)
          .map(
            (cat) => `
          <div class="category-section">
            <div class="category-header" data-cat="${cat}"><span aria-hidden="true">${CAT_ICON[cat] || ''}</span> ${cat}</div>
            <div class="services-list">${groups[cat].map((s) => createServiceCard(s)).join('')}</div>
          </div>`
          )
          .join('')
      : _servicesError
        ? // Skeletons that never resolve read as a frozen app. Say what
          // happened, and separate "no signal" from "our end broke" - the
          // reader can do something about the first one.
          `<div style="grid-column:1/-1;padding:24px 0;text-align:center">
             <div style="font-size:24px;margin-bottom:6px" aria-hidden="true">${navigator.onLine ? '⚠️' : '📡'}</div>
             <div style="font-weight:700;color:var(--navy);font-size:15px;margin-bottom:4px">${navigator.onLine ? 'Could not load services' : "You're offline"}</div>
             <div style="font-size:13px;color:var(--gray);margin-bottom:14px">Please check your connection and try again.</div>
             <button id="retry-services-btn" style="padding:11px 20px;background:var(--blue);color:var(--white);border:none;border-radius:8px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit">Retry</button>
           </div>`
        : '<div class="loading-row"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>';

    if (!document.getElementById('chip-styles')) {
      const s = document.createElement('style');
      s.id = 'chip-styles';
      s.textContent = `.cat-chip:hover{background:#1E40AF!important;color:#fff!important;border-color:#1E40AF!important}.cat-chip.active{background:#1E40AF!important;color:#fff!important;border-color:#1E40AF!important}`;
      document.head.appendChild(s);
    }
    const CAT_SHORT = {
      'Scheduled services': 'Scheduled',
      Brakes: 'Brakes',
      'Cockpit & levers': 'Cockpit',
      Drivetrain: 'Drivetrain',
      'Gears & cables': 'Gears',
      'Wheels & tyres': 'Wheels',
      'Electronic & e-bike': 'E-Bike',
      Suspension: 'Suspension',
      'General & assembly': 'General',
    };

    // Everything the client had picked is still here after a reload, but
    // making them click through three steps to find that out is its own kind
    // of loss. One tap back to where they were.
    const draftStep = window.__bookingDraftStep;
    const canResume =
      draftStep &&
      window.appState.service &&
      window.appState.date &&
      window.appState.time &&
      window.appState.location;
    const resumeHtml = canResume
      ? `<div id="resume-draft" style="display:flex;align-items:center;gap:12px;background:var(--blue-lt);border:1px solid var(--blue-edge);border-radius:12px;padding:12px 14px;margin:0 0 16px">
           <span style="font-size:20px" aria-hidden="true">↩️</span>
           <div style="flex:1;min-width:0">
             <div style="font-size:13px;font-weight:700;color:var(--blue-dark-text)">You have a booking in progress</div>
             <div style="font-size:12px;color:var(--gray);margin-top:2px">${escapeHtml(window.appState.service.name || '')}</div>
           </div>
           <button id="resume-draft-btn" style="flex-shrink:0;min-height:36px;padding:8px 14px;background:var(--blue-dark);color:var(--white);border:none;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit">Continue</button>
         </div>`
      : '';

    screen.innerHTML = `
      ${createHeader('Book a Service', true, '#home')}
      ${resumeHtml}
      <div id="diag-block" style="background:var(--blue-lt);border-radius:12px;padding:16px;margin:0 0 20px;border:1px solid var(--blue-edge)">
        <div style="font-size:13px;font-weight:700;color:var(--blue-dark-text);margin-bottom:6px">Not sure what your bike needs?</div>
        <div style="font-size:13px;color:var(--gray);margin-bottom:12px">Take a photo or describe the problem — our AI will recommend the right service.</div>
        <div style="display:flex;align-items:center;gap:8px;width:100%">
          <label style="flex-shrink:0;cursor:pointer">
            <input type="file" accept="image/*" capture="environment" id="diag-photo" style="display:none">
            <div id="diag-photo-btn" style="height:44px;display:inline-flex;align-items:center;gap:6px;background:white;border:1.5px solid var(--blue-edge);border-radius:8px;padding:0 12px;font-size:13px;font-weight:600;color:var(--blue-dark-text);cursor:pointer;white-space:nowrap">Photo</div>
          </label>
          <input type="text" id="diag-text" placeholder="Describe the problem..." aria-label="Describe the problem" style="flex:1;min-width:0;height:44px;border:1.5px solid var(--blue-edge);border-radius:8px;padding:0 12px;font-size:15px;outline:none;box-sizing:border-box;font-family:inherit;background:var(--white)">
          <button id="diag-ask-btn" style="flex-shrink:0;height:44px;background:var(--blue-dark);color:white;border:none;border-radius:8px;padding:0 14px;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap">Ask AI</button>
        </div>
        <div id="diag-result" style="margin-top:10px;display:none"></div>
      </div>
      <div id="cat-chips" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;padding:4px 0">
        ${CAT_ORDER.map((cat) => `<button class="cat-chip" data-cat="${cat}" style="flex-shrink:0;display:inline-flex;align-items:center;gap:5px;min-height:44px;background:var(--white);border:1px solid var(--border);border-radius:22px;padding:0 14px;font-size:13px;font-weight:600;cursor:pointer;color:var(--gray);font-family:inherit;white-space:nowrap;transition:all 150ms ease"><span aria-hidden="true">${CAT_ICON[cat] || ''}</span>${CAT_SHORT[cat]}</button>`).join('')}
      </div>
      <div class="section-label">Select Service</div>
      <div id="step1-services">${categoriesHtml}</div>
      <div id="bike-selector-wrap"></div>
      <div class="sticky-bottom">
        <button class="btn btn--primary btn--full" id="s1-continue" disabled>Continue</button>
      </div>
      ${createBottomNav('home')}
    `;

    screen.querySelector('#resume-draft-btn')?.addEventListener('click', () => {
      window.__bookingDraftStep = null; // one shot: taken, or dismissed by moving on
      router.navigate('service-summary');
    });

    const retryBtn = screen.querySelector('#retry-services-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', async () => {
        retryBtn.disabled = true;
        retryBtn.textContent = 'Loading...';
        try {
          _services = await getServices();
          _servicesError = null;
        } catch (e) {
          _servicesError = e;
        }
        renderStep1();
      });
    }

    const diagPhoto = screen.querySelector('#diag-photo');
    diagPhoto.addEventListener('change', () => runAIDiagnosis(screen));
    screen
      .querySelector('#diag-ask-btn')
      .addEventListener('click', () => runAIDiagnosisText(screen));
    screen.querySelector('#diag-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        runAIDiagnosisText(screen);
      }
    });

    // A question asked on the home (openHomeDiag) is answered here, and only
    // once the services are in: the answer's Book button selects their card.
    const handoff = window.__pendingDiag;
    if (handoff && _services) {
      window.__pendingDiag = null;
      if (handoff.file) {
        runAIDiagnosis(screen, handoff.file);
      } else {
        screen.querySelector('#diag-text').value = handoff.text;
        runAIDiagnosisText(screen);
      }
    }

    const continueBtn = screen.querySelector('#s1-continue');

    if (window.appState.service) {
      const pre = screen.querySelector(`[data-service-id="${window.appState.service.id}"]`);
      if (pre) {
        pre.classList.add('selected');
        continueBtn.disabled = false;
        // Coming back from step 2 (or resuming a draft): their answers are
        // still there, so the questions are too.
        showTriage(pre, window.appState.service);
      }
    }

    screen.querySelectorAll('.service-card').forEach((card) => {
      card.addEventListener('click', () => {
        const svc = (_services || []).find((s) => String(s.id) === card.dataset.serviceId);
        // Emergency Service skips the normal calendar/payment flow entirely -
        // availability and price depend on where the mechanic already is, so
        // Diego confirms these by phone/WhatsApp himself rather than through
        // an automated slot (Diego, 2026-07-22: "que lleve al numero de
        // contacto del administrador... asi el puede tomar la decision").
        if (svc?.name === 'Emergency Service') {
          showEmergencyServiceModal();
          return;
        }
        screen.querySelectorAll('.service-card').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        const prev = window.appState.service;
        applyServiceChange(window.appState, svc);
        saveBookingDraft('service');
        if (!prev || prev.id !== window.appState.service?.id) {
          window.appState.date = null;
          window.appState.time = null;
        }
        if (window.gtag)
          gtag('event', 'add_to_cart', {
            currency: 'AUD',
            items: [
              { item_name: window.appState.service?.name, price: window.appState.service?.price },
            ],
          });
        continueBtn.disabled = false;
        // A tap used to jump straight to step 2 (f0b35985, 2026-06-20). Now the
        // service's questions unfold under the card and Continue moves on, which
        // is the whole point of putting them in step 1 and not on a new screen.
        // A service that asks nothing has nothing to unfold, so it still goes
        // straight on, exactly as before.
        if (showTriage(card, svc)) {
          // Without this the questions land below the fold, behind the Continue
          // bar, and the client never learns they are there.
          card.scrollIntoView({
            block: 'start',
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
              ? 'auto'
              : 'smooth',
          });
        } else {
          renderStep2();
        }
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') card.click();
      });
    });

    continueBtn.addEventListener('click', () => {
      if (window.appState.service) renderStep2();
    });

    screen.querySelectorAll('.cat-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const header = screen.querySelector(`.category-header[data-cat="${chip.dataset.cat}"]`);
        if (header) header.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    // Load user bikes async and render selector chips if any exist
    (async () => {
      const wrap = screen.querySelector('#bike-selector-wrap');
      if (!wrap) return;
      try {
        const {
          data: { session },
        } = await sb.auth.getSession();
        if (!session) return;
        const { data: bikes, error } = await sb
          .from('bikes')
          .select('id, name, brand, model')
          .eq('client_id', session.user.id)
          .order('created_at', { ascending: false });
        if (error || !bikes || bikes.length === 0) return;
        wrap.innerHTML = `
          <div class="section-label" style="margin-top:8px">Which bike?</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;padding:4px 0" id="bike-chips">
            <button class="bike-chip active" data-bike-id="" style="flex-shrink:0;display:inline-flex;align-items:center;height:32px;background:var(--blue-dark);color:var(--white);border:1px solid var(--blue-dark);border-radius:16px;padding:0 14px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;white-space:nowrap">Skip</button>
            ${bikes.map((b) => `<button class="bike-chip" data-bike-id="${b.id}" style="flex-shrink:0;display:inline-flex;align-items:center;height:32px;background:var(--white);border:1px solid var(--border);border-radius:16px;padding:0 14px;font-size:13px;font-weight:600;cursor:pointer;color:var(--gray);font-family:inherit;white-space:nowrap">${escapeHtml(b.name)}${b.brand ? ' · ' + escapeHtml(b.brand) : ''}</button>`).join('')}
          </div>`;
        wrap.querySelectorAll('.bike-chip').forEach((chip) => {
          chip.addEventListener('click', () => {
            wrap.querySelectorAll('.bike-chip').forEach((c) => {
              c.style.background = 'var(--white)';
              c.style.color = 'var(--gray)';
              c.style.borderColor = 'var(--border)';
            });
            chip.style.background = 'var(--blue-dark)';
            chip.style.color = 'var(--white)';
            chip.style.borderColor = 'var(--blue-dark)';
            window.appState.bikeId = chip.dataset.bikeId || null;
          });
        });
      } catch {}
    })();

    // Preselection, e.g. from a landing page service card. Only once the real
    // services are in - the first renderStep1() paints skeletons and has no
    // cards to match against. Resolves an id or a name, same as the old bk-
    // modal did, because the callers only have the name on screen.
    if (_services && window.appState.preselect) {
      const want = String(window.appState.preselect);
      window.appState.preselect = null; // one shot: don't re-fire on Back
      const svc = _services.find((s) => String(s.id) === want || s.name === want);
      const card = svc && screen.querySelector(`[data-service-id="${svc.id}"]`);
      // A real click rather than setting the state by hand, so preselection
      // inherits everything a click already does: the Emergency Service
      // interception, the add_to_cart event and the questions unfolding under
      // the card (a service that asks nothing jumps to step 2 instead). A name
      // that matches nothing just leaves the list open on step 1.
      if (card) card.click();
    }
  }

  // ── Step 2: Date & Time ───────────────────────────────────────────────────
  async function renderStep2() {
    // Asked once per visit to this step. A failure leaves it null, which is
    // the open calendar - the server refuses a closed date anyway, so failing
    // open here costs a confusing error at worst, never a lost booking.
    await loadClosedUntil();
    if (_closedUntil) {
      const [cy, cm] = _closedUntil.split('-').map(Number);
      // Landing on a month where every day is greyed out reads as broken.
      if (new Date(cy, cm - 1, 1) > new Date(_calYear, _calMonth, 1)) {
        _calYear = cy;
        _calMonth = cm - 1;
      }
    }
    if (window.posthog) posthog.capture('booking_step_viewed', { step: 'select_date' });
    scrollStepToTop('Step 2 of 3: choose a date and time');
    if (!document.getElementById('cal-styles')) {
      const s = document.createElement('style');
      s.id = 'cal-styles';
      s.textContent = `
        .cal-nav{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
        .cal-month{font-weight:700;font-size:15px;color:var(--color-text)}
        .cal-arrow{background:#fff;border:1px solid #E2E8F0;border-radius:8px;width:36px;height:36px;cursor:pointer;font-size:20px;color:#0D1F3C;display:flex;align-items:center;justify-content:center;line-height:1;transition:background 150ms ease}
        .cal-arrow:hover:not(:disabled){background:#F8FAFC}
        .cal-arrow:disabled{opacity:0.3;cursor:default}
        .cal-month{font-weight:800;font-size:15px;color:#0D1F3C}
        .cal-dow{text-align:center;font-size:11px;font-weight:700;color:#94A3B8;padding:4px 0;text-transform:uppercase;letter-spacing:0.05em}
        .cal-day{background:none;border:none;border-radius:8px;padding:9px 2px;font-size:15px;cursor:pointer;color:#0D1F3C;text-align:center;width:100%;transition:background 120ms}
        .cal-day:hover:not(:disabled){background:#F1F5F9}
        .cal-day.cal-today{font-weight:800;color:#1E40AF}
        .cal-day.cal-sel{background:#1E40AF!important;color:#fff;font-weight:700;border-radius:8px}
        .cal-day.cal-dis,.cal-day:disabled{color:#94A3B8;opacity:0.4;cursor:default}
        .category-header{font-size:11px;font-weight:700;color:#94A3B8;padding:16px 0 8px;letter-spacing:0.08em;text-transform:uppercase}
        .category-section{margin-bottom:4px}
      `;
      document.head.appendChild(s);
    }

    const maxDate = new Date(today);
    maxDate.setDate(maxDate.getDate() + 90);
    const MONTH_NAMES = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];
    const DOW = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

    function buildCal() {
      const firstDow = new Date(_calYear, _calMonth, 1).getDay();
      const daysInMonth = new Date(_calYear, _calMonth + 1, 0).getDate();
      const prevOk =
        new Date(_calYear, _calMonth - 1, 1) >= new Date(today.getFullYear(), today.getMonth(), 1);
      const nextOk =
        new Date(_calYear, _calMonth + 1, 1) <=
        new Date(maxDate.getFullYear(), maxDate.getMonth(), 1);
      let cells = '';
      for (let i = 0; i < firstDow; i++) cells += '<div></div>';
      for (let d = 1; d <= daysInMonth; d++) {
        const ds = `${_calYear}-${String(_calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const dt = new Date(_calYear, _calMonth, d);
        const beforeWeReopen = _closedUntil ? ds < _closedUntil : false;
        // Closed on Sundays (Diego, 12-nov-2026); api/auth.js isClosedDay refuses them too.
        const disabled = dt < today || dt > maxDate || beforeWeReopen || dt.getDay() === 0;
        const isSel = ds === window.appState.date;
        const isToday = dt.getTime() === today.getTime();
        cells += `<button type="button" class="cal-day${isSel ? ' cal-sel' : ''}${isToday ? ' cal-today' : ''}${disabled ? ' cal-dis' : ''}" ${disabled ? 'disabled' : ''} data-date="${ds}">${d}</button>`;
      }
      return `
        <div class="cal-nav">
          <button type="button" id="cal-prev" class="cal-arrow" ${prevOk ? '' : 'disabled'}>&#8249;</button>
          <span class="cal-month"><span>${MONTH_NAMES[_calMonth]}</span> ${_calYear}</span>
          <button type="button" id="cal-next" class="cal-arrow" ${nextOk ? '' : 'disabled'}>&#8250;</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px">
          ${DOW.map((d) => `<div class="cal-dow">${d}</div>`).join('')}
          ${cells}
        </div>`;
    }

    // A client who needs the bike THIS week and reads "fully booked until
    // November" leaves, and Diego never hears they were there. He asked for
    // the opposite: "quiero saber que el cliente esta ahi y me necesita".
    //
    // Same shape as the out-of-zone handoff further down: the message says
    // what they wanted and why it arrived, so it does not read like any other
    // WhatsApp. They can still edit it before sending - that is WhatsApp.
    const closedWaLines = [];
    if (_closedUntil) {
      closedWaLines.push(
        translateValue(
          'Hi! I need a bike service before DATEHERE - can you come any sooner?'
        ).replace('DATEHERE', formatDate(_closedUntil))
      );
      if (window.appState.service && window.appState.service.name) {
        closedWaLines.push('', translateValue('Service:') + ' ' + window.appState.service.name);
      }
      closedWaLines.push(
        '',
        translateValue('Sent from your website - you are showing as fully booked until then.')
      );
    }
    const closedWaHref =
      'https://wa.me/61433963250?text=' + encodeURIComponent(closedWaLines.join('\n'));

    screen.innerHTML = `
      ${createHeader('Choose Date & Time', true, '#book-service')}
      <div class="section-label">Select Date</div>
      ${
        _closedUntil
          ? `<div style="background:var(--amber-tint);border:1px solid var(--amber-edge);border-radius:12px;padding:14px 16px;margin-bottom:16px">
               <div style="font-size:14px;font-weight:700;color:var(--navy);margin-bottom:4px">${translateValue("We're fully booked until DATEHERE").replace('DATEHERE', formatDate(_closedUntil))}</div>
               <div style="font-size:13px;color:var(--color-text);line-height:1.5">${translateValue('Pick a date from then and we will come to you.')}</div>
               <div style="font-size:13px;color:var(--color-text);line-height:1.5;margin-top:6px">${translateValue('Need it sooner? Tell us what happened and we will see what we can do.')}</div>
               <a href="${closedWaHref}" target="_blank" rel="noopener" style="display:block;text-align:center;background:var(--wa);color:var(--white);padding:12px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none;min-height:44px;box-sizing:border-box;margin-top:10px">${translateValue('💬 Ask on WhatsApp')}</a>
             </div>`
          : ''
      }
      <div id="cal-wrap" style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:20px">${buildCal()}</div>
      <div class="section-label">Select Time</div>
      <div class="time-grid" id="time-grid">
        <div class="skeleton" style="height:44px;grid-column:1/-1"></div>
        <div class="skeleton" style="height:44px;grid-column:1/-1"></div>
      </div>
      <div class="sticky-bottom">
        <button class="btn btn--primary btn--full" id="continue-btn" disabled>Continue</button>
      </div>
      ${createBottomNav('home')}
    `;

    function wireCal() {
      const wrap = screen.querySelector('#cal-wrap');
      wrap.querySelector('#cal-prev')?.addEventListener('click', () => {
        _calMonth--;
        if (_calMonth < 0) {
          _calMonth = 11;
          _calYear--;
        }
        wrap.innerHTML = buildCal();
        wireCal();
      });
      wrap.querySelector('#cal-next')?.addEventListener('click', () => {
        _calMonth++;
        if (_calMonth > 11) {
          _calMonth = 0;
          _calYear++;
        }
        wrap.innerHTML = buildCal();
        wireCal();
      });
      wrap.querySelectorAll('.cal-day:not([disabled])').forEach((btn) => {
        btn.addEventListener('click', () => {
          window.appState.date = btn.dataset.date;
          window.appState.time = null;
          saveBookingDraft('date');
          screen.querySelector('#continue-btn').disabled = true;
          wrap.innerHTML = buildCal();
          wireCal();
          loadTimeSlots(screen, window.appState.date, window.appState.service?.id);
        });
      });
    }
    wireCal();

    // Back: override header link to go to Step 1 (not hash nav)
    screen.querySelector('.header-back')?.addEventListener('click', (e) => {
      e.preventDefault();
      renderStep1();
    });

    screen.querySelector('#continue-btn').addEventListener('click', () => {
      if (window.appState.date && window.appState.time) renderStep3();
    });

    if (window.appState.date) {
      await loadTimeSlots(screen, window.appState.date, window.appState.service?.id);
    }
  }

  // ── Step 3: Address ───────────────────────────────────────────────────────
  function renderStep3() {
    if (window.posthog) posthog.capture('booking_step_viewed', { step: 'address' });
    scrollStepToTop('Step 3 of 3: your address');
    const saved = window.appState.location !== 'Home' ? window.appState.location : '';
    screen.innerHTML = `
      ${createHeader('Your Address', true, '#book-service')}
      <div style="padding-top:8px">
        <div class="section-label">Where should we come?</div>
        <div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:16px">
          <div style="display:flex;align-items:flex-start;gap:12px">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1E40AF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:14px">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
              <circle cx="12" cy="10" r="3"></circle>
            </svg>
            <div style="flex:1;position:relative">
              <label for="location-input" style="font-size:13px;color:var(--color-text-secondary);font-weight:600;display:block;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.5px">Address</label>
              <input id="location-input" type="text" placeholder="e.g. 14 Smith St, Surry Hills NSW 2010"
                value="${escapeHtml(saved)}"
                style="width:100%;border:none;outline:none;background:transparent;font-size:15px;color:var(--color-text);padding:0;font-family:inherit;box-sizing:border-box" autocomplete="off">
              <div id="address-suggestions" style="display:none;position:absolute;top:100%;left:0;right:0;background:white;border:1px solid var(--color-border);border-radius:8px;margin-top:4px;max-height:200px;overflow-y:auto;z-index:10;box-shadow:var(--shadow-md)"></div>
              <div style="height:1px;background:var(--color-border);margin-top:8px"></div>
              <div style="margin-top:6px;font-size:13px;color:var(--color-text-secondary)">Your mechanic will come to this address</div>
            </div>
          </div>
        </div>
        <div id="s3-coverage-msg" style="display:none;background:var(--amber-tint);border:1px solid var(--amber-edge);border-radius:12px;padding:16px;margin-bottom:16px">
          <div id="s3-cov-title" style="font-size:14px;font-weight:700;color:var(--navy);margin-bottom:6px">We quote that area case by case</div>
          <div id="s3-oz-calc"></div>
          <div id="s3-cov-body" style="font-size:13px;color:var(--color-text);line-height:1.5;margin-bottom:12px">It's outside our same-day zone, so there's no fixed price to show you - but we do still come. Book as usual and the last step asks for a price instead of a card: no charge, and the mechanic replies to you personally.</div>
          <a id="s3-coverage-wa" href="https://wa.me/61433963250" target="_blank" rel="noopener" style="display:block;text-align:center;background:var(--wa);color:var(--white);padding:12px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none;min-height:44px;box-sizing:border-box">💬 Ask on WhatsApp</a>
        </div>
        <div style="font-size:13px;color:var(--gray);padding:0 4px;line-height:1.6">The visit & diagnosis fee (from $35, depending on your suburb) covers the mechanic's trip. Most areas in Sydney are covered.</div>
      </div>
      <div class="sticky-bottom">
        <button class="btn btn--primary btn--full" id="s3-continue">Continue to Summary</button>
      </div>
      ${createBottomNav('home')}
    `;

    const input = screen.querySelector('#location-input');
    const suggestionsBox = screen.querySelector('#address-suggestions');
    let debounceTimer = null;

    // The out-of-zone panel. WhatsApp here is the SHORTCUT, not the exit - the
    // booking itself carries on and ends on "Ask for my price" (see the
    // needsQuote branch in the summary step). It used to be the only way out,
    // which made an interested customer do homework instead of book.
    //
    // The message used to be "Hi! Do you cover this address? <address>" and
    // nothing else, so Diego got an address with no idea what the person
    // wanted. It now carries the same fields as the one the server writes at
    // the end of the quote flow, so both land in his WhatsApp looking alike.
    function showCoverageBlock(addr, info, clientName) {
      const box = screen.querySelector('#s3-coverage-msg');
      const wa = screen.querySelector('#s3-coverage-wa');
      if (!box || !wa) return;
      const svc = window.appState.service?.name || '';
      const when = [window.appState.date, window.appState.time].filter(Boolean).join(' ');
      const km = Number(info?.km);
      const mins = Number(info?.minutes);
      const trip =
        Number.isFinite(km) && Number.isFinite(mins) && km > 0
          ? `${Math.round(km)} km / ${Math.round(mins)} min`
          : '';
      // The blank line goes in the join and NOT in the array: filter(Boolean)
      // drops an empty string, so a '' used as a separator silently vanished
      // and the greeting ran straight into the fields.
      const fields = [
        clientName ? `${translateValue('Client:')} ${clientName}` : '',
        svc ? `${translateValue('Service:')} ${svc}` : '',
        when ? `${translateValue('Date:')} ${when}` : '',
        `${translateValue('Address:')} ${addr}`,
        trip ? `${translateValue('Distance from your base:')} ${trip}` : '',
        Number(info?.estimatedFee) > 0
          ? `${translateValue('Estimated fee shown:')} $${Number(info.estimatedFee)}`
          : '',
      ].filter(Boolean);
      // Diego, 2026-09-29, holding an enquiry from Concord: "quiero saber bien
      // por que me llego el mensaje". It opened with a question and listed a
      // job, and nothing in it said it came from the website or that the
      // address had been measured and found too far - so an out-of-zone
      // enquiry read exactly like any other WhatsApp.
      //
      // Worth knowing: the client is typing in WhatsApp before they send, so
      // any of this can be edited out, and the Concord one was - it arrived
      // with no distance line and "Edited" on it. What cannot be edited is the
      // row submitQuoteRequest writes server-side; this button is the shortcut
      // past that, which is the trade it has always made.
      const text =
        translateValue('Hi! Do you cover this address?') +
        '\n\n' +
        fields.join('\n') +
        '\n\n' +
        translateValue('Sent from your website - this address is outside the same-day zone.');
      wa.href = 'https://wa.me/61433963250?text=' + encodeURIComponent(text);

      // With a measured distance the panel shows the $1.70/km calculator and
      // a short line; without one it keeps the "case by case" copy. Both
      // directions are set every time: the same panel serves the next address.
      const slot = screen.querySelector('#s3-oz-calc');
      const title = screen.querySelector('#s3-cov-title');
      const body = screen.querySelector('#s3-cov-body');
      const calc = ozCalcHtml(info);
      if (slot) slot.innerHTML = calc;
      if (calc) {
        title.textContent = translateValue('Outside our same-day zone - but we still come');
        body.textContent = translateValue(
          'Book as usual and the last step asks for a price instead of a card.'
        );
        translateScreen(slot);
        ozCalcMount(slot);
      } else {
        title.textContent = translateValue('We quote that area case by case');
        body.textContent = translateValue(
          "It's outside our same-day zone, so there's no fixed price to show you - but we do still come. Book as usual and the last step asks for a price instead of a card: no charge, and the mechanic replies to you personally."
        );
      }
      box.style.display = 'block';
      // block:'nearest', not 'center': centring a panel near the bottom of a
      // short page makes iOS scroll the sideways axis as well.
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function hideCoverageBlock() {
      const box = screen.querySelector('#s3-coverage-msg');
      if (box) box.style.display = 'none';
    }

    // The address we have already shown the out-of-zone panel for. Without
    // this the second tap re-ran the same check, got the same answer and
    // showed the same panel: the button was enabled but could never advance,
    // so an out-of-zone customer was stuck on step 3 forever.
    let warnedAddress = null;

    // Typing a new address clears the rejection: the message referred to the
    // OLD address, so leaving it up would make a valid new one look rejected.
    input.addEventListener('input', () => {
      hideCoverageBlock();
      warnedAddress = null;
    });

    async function fetchSuggestions(query) {
      if (query.length < 3) {
        suggestionsBox.style.display = 'none';
        return;
      }
      try {
        // Goes through our own server now. This used to call Nominatim
        // straight from the browser, once per 250 ms of typing, per person -
        // and the User-Agent it set was silently dropped (browsers forbid it),
        // so the app was anonymous to a service that rate-limits and asks
        // applications to identify themselves. Server-side there is one
        // caller, a real User-Agent, and a cache. Deduping moved there too.
        const res = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: 'address-suggest', query }),
        });
        const { results: data } = res.ok ? await res.json() : { results: [] };
        if (!data?.length) {
          suggestionsBox.style.display = 'none';
          return;
        }
        suggestionsBox.innerHTML = data
          .map(
            (item) => `
          <button type="button" class="address-suggestion" data-address="${escapeHtml(item.display_name)}"
            style="display:block;width:100%;text-align:left;padding:12px 14px;border:none;background:none;cursor:pointer;font-size:15px;color:var(--color-text);font-family:inherit;border-bottom:1px solid var(--color-border)">
            ${escapeHtml(item.display_name.split(',')[0])}<br>
            <span style="font-size:13px;color:var(--color-text-secondary)">${escapeHtml(item.display_name.split(',').slice(1).join(','))}</span>
          </button>
        `
          )
          .join('');
        suggestionsBox.style.display = 'block';

        suggestionsBox.querySelectorAll('.address-suggestion').forEach((btn) => {
          btn.addEventListener('click', () => {
            input.value = btn.dataset.address;
            window.appState.location = btn.dataset.address;
            suggestionsBox.style.display = 'none';
            input.focus();
          });
        });
      } catch {
        suggestionsBox.style.display = 'none';
      }
    }

    input.addEventListener('input', (e) => {
      window.appState.location = e.target.value;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => fetchSuggestions(e.target.value), 250);
    });

    input.addEventListener('blur', () => {
      setTimeout(() => {
        suggestionsBox.style.display = 'none';
      }, 200);
    });

    // Back: go to Step 2
    screen.querySelector('.header-back')?.addEventListener('click', (e) => {
      e.preventDefault();
      renderStep2();
    });

    screen.querySelector('#s3-continue').addEventListener('click', async () => {
      const addr = input.value.trim() || 'Home';
      window.appState.location = addr;
      saveBookingDraft('address');
      const btn = screen.querySelector('#s3-continue');
      btn.textContent = 'Checking address...';
      btn.disabled = true;
      try {
        const res = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: 'check-coverage', address: addr }),
        });
        const data = res.ok ? await res.json() : { covered: true };
        if (data.covered === false) {
          // Out of the same-day zone. This is NOT a rejection: the first tap
          // explains what that means, the second one carries on to the
          // summary, where the pay button becomes "Ask for my price" and
          // nothing is charged. Blocking here was the bug - it threw away a
          // customer who had already picked a service, a date and a time.
          if (warnedAddress !== addr) {
            warnedAddress = addr;
            // Signed in, so we know who is asking. A guest has not been asked
            // for a name at this step - that is the contact step - so for them
            // the line is left out rather than guessed.
            let who = '';
            try {
              const {
                data: { session },
              } = await sb.auth.getSession();
              const m = session?.user?.user_metadata || {};
              who = m.full_name || m.name || '';
            } catch {
              // no session to read - the message goes without a name
            }
            showCoverageBlock(addr, data, who);
            btn.textContent = translateValue('Continue anyway');
            btn.disabled = false;
            return;
          }
        } else {
          hideCoverageBlock();
        }
      } catch {
        // Coverage check failed (network) - don't block booking on it, the
        // server re-checks authoritatively in create-booking anyway.
      }
      if (window.gtag) gtag('event', 'checkout_progress', { step: 2 });
      router.navigate('service-summary');
    });
  }

  // ── Init: render Step 1 immediately (skeleton), then load services ─────────
  renderStep1();
  try {
    _services = await getServices();
    _servicesError = null;
  } catch (e) {
    // getServices() used to answer with four hardcoded prices here, so a
    // client with no signal was quoted a stale price list as if it were live.
    _servicesError = e;
  }
  renderStep1();
}

// ── Service Summary / Quote ───────────────────────────────────────────────────
const SERVICE_INCLUSIONS = {
  tune: [
    'Gear adjustment & cable tension',
    'Brake check & pad inspection',
    'Wheel true & tyre pressure',
    'Chain lube & basic clean',
    'Safety inspection',
  ],
  standard: [
    'Everything in Tune-Up',
    'Full drivetrain clean & degrease',
    'Cable check & replace if worn',
    'Bearing check (BB, headset, hubs)',
  ],
  major: [
    'Everything in Standard Service',
    'Bottom bracket service',
    'Headset adjustment & grease',
    'Comprehensive component report',
  ],
  ultimate: [
    'Full bike rebuild',
    'All bearings serviced or replaced',
    'Before & after photos',
    'Detailed parts condition report',
  ],
  safety: [
    'Brake pad check',
    'Tyre & wheel inspection',
    'Drivetrain check',
    'Headset & stem safety check',
  ],
  flat: ['Tube replacement', 'Tyre inspection', 'Pressure set to spec'],
  gear: ['Derailleur alignment', 'Cable tension adjustment', 'Limit screw set', 'Test ride'],
  brake: ['Pad replacement', 'Cable tension & rotor/rim check', 'Bedding in if disc'],
  chain: ['Remove, clean & replace chain', 'Check cassette wear'],
  wheel: ['True wheel (spoke tension)', 'Rim or rotor inspection'],
};
function getServiceInclusions(name) {
  const n = (name || '').toLowerCase();
  // Before 'major': "Wheel Truing — Major" is a $47 wheel job, and used to be
  // shown a full service's list ("Everything in Standard Service").
  if (n.includes('wheel')) return SERVICE_INCLUSIONS['wheel'];
  if (n.includes('ultimate') || n.includes('overhaul')) return SERVICE_INCLUSIONS['ultimate'];
  if (n.includes('major')) return SERVICE_INCLUSIONS['major'];
  if (n.includes('standard')) return SERVICE_INCLUSIONS['standard'];
  if (n.includes('tune')) return SERVICE_INCLUSIONS['tune'];
  if (n.includes('safety')) return SERVICE_INCLUSIONS['safety'];
  // Since the 7-nov-2026 catalog split, a word in the name is not enough: the
  // brake list says "Pad replacement", which a brake hose or lever job does
  // not include, and the gear list's cable tension is not an electronic one.
  // Each list now answers only the services it describes; any other gets none.
  if (n.includes('inner tube')) return SERVICE_INCLUSIONS['flat'];
  if (n.includes('gear') && !n.includes('electronic')) return SERVICE_INCLUSIONS['gear'];
  if (n.includes('brake pad')) return SERVICE_INCLUSIONS['brake'];
  if (n.includes('chain')) return SERVICE_INCLUSIONS['chain'];
  return null;
}

// The two pay buttons carry the amount, so their finished text can never match
// a dictionary key - they shipped in English in Spanish and Chinese until this
// was noticed on 2026-07-28. Same fix the "How payment works" note already
// used: keep CALLOUT as a placeholder in the key, substitute after the lookup.
function payButtonLabel(key, amount) {
  return translateValue(key).replace('CALLOUT', amount.toFixed(2));
}

async function renderServiceSummary() {
  const screen = document.querySelector('[data-screen="service-summary"]');
  if (!screen) return;

  const { service, date, time, location } = window.appState;
  if (!service) {
    router.navigate('book-service');
    return;
  }
  if (window.gtag) gtag('event', 'checkout_progress', { step: 3 });

  // The coverage call below is a network round trip, so this screen has the
  // same blank-box problem as Profile - and this one sits in the paid flow.
  screen.innerHTML = `
    ${createHeader('Your Quote', true, '#book-service')}
    ${createBrandLoader()}
    ${createBottomNav('home')}
  `;

  const surcharged = isSurchargeDay(date);
  const serviceTotal = applySurcharge(Number(service.price || 0), date);

  // Ask the server, not the browser's own copy of the price table. The server
  // resolves the trip by real driving time from the base and is the only
  // authority on both the fee and whether we go at all - a client-side
  // callout_zones lookup could disagree with what create-booking charges, and
  // knows nothing about the perimeter.
  // The default is needsQuote, NOT "covered at some price". It used to be
  // covered:true / calloutFee:null, and the line below fell through to
  // getCalloutFee() - a `callout_zones` read from the browser, which is a
  // different calculator from the one create-booking charges with. So a
  // dropped request quietly produced a number nobody would honour: the
  // summary said $20, the payment screen said $45, and the charge bounced.
  //
  // If we cannot reach the server we do not know the fee, and "we don't know"
  // is what the quote flow is for. No card, nothing charged, details to Diego.
  let coverage = { covered: false, needsQuote: true, calloutFee: null, minutes: null, km: null };
  try {
    const cvRes = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'check-coverage', address: location }),
    });
    if (cvRes.ok) coverage = await cvRes.json();
  } catch {
    // Left as needsQuote above - deliberately, see the comment there.
  }
  window.appState.needsQuote = Boolean(coverage.needsQuote);
  window.appState.tripMinutes = coverage.minutes ?? null;
  window.appState.tripKm = coverage.km ?? null;

  const calloutFee = coverage.needsQuote
    ? 0
    : applySurcharge(Number(coverage.calloutFee) || 0, date);

  // El precio de la visita, para poder preguntarle al embudo si una zona de
  // $45 convierte peor que una de $25. Sin el numero, "se va por el precio" no
  // se puede contestar, solo suponer.
  //
  // Va aca y no arriba con el `checkout_progress`: los dos valores recien
  // existen en esta linea. Leerlos antes de su `const` no es un dato en cero,
  // es un ReferenceError que corta la funcion antes del primer innerHTML y
  // deja la pantalla literalmente vacia - ver docs/PENDIENTES.md 81.
  if (window.posthog)
    posthog.capture('booking_step_viewed', {
      step: 'quote_summary',
      callout_fee: calloutFee,
      service_price: serviceTotal,
    });

  const inclusions = getServiceInclusions(service.name);
  const dur = formatServiceDuration(service);
  // When the mechanic should be done: the start plus the service's longest
  // duration (Diego, 26-oct-2026) - so the client knows how long to be home.
  const startMin = timeToMinutes(time);
  const endMin =
    startMin !== null && Number(service.duration_max) > 0
      ? startMin + Number(service.duration_max)
      : null;
  const finishAt =
    endMin === null
      ? ''
      : toDisplayTime(`${Math.floor(endMin / 60)}:${String(endMin % 60).padStart(2, '0')}`);

  screen.innerHTML = `
    ${createHeader('Your Quote', true, '#book-service')}
    <div style="padding:4px 0 16px">

      <!-- Quote card -->
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:14px;overflow:hidden;margin-bottom:14px">
        <div style="background:var(--navy);padding:14px 16px;display:flex;align-items:center;gap:10px">
          <img src="images/logo-db.png" alt="Dr. Bike Sydney" height="20" style="width:auto;display:block">
          <div>
            <div style="color:var(--white);font-size:15px;font-weight:700">${service.name}</div>
            ${dur ? `<div style="color:rgba(255,255,255,0.65);font-size:11px;margin-top:1px">Est. ${dur}</div>` : ''}
          </div>
        </div>
        <div style="padding:2px 0">
          ${createSummaryRow('Date', formatDate(date))}
          ${createSummaryRow('Time', time || '-')}
          ${finishAt ? createSummaryRow(translateValue('Estimated finish'), finishAt) : ''}
          ${createSummaryRow('Location', location || 'Home')}
        </div>
      </div>

      ${
        inclusions
          ? `
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:14px;padding:14px 16px;margin-bottom:14px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-secondary);margin-bottom:2px">What we'll check</div>
        <div style="font-size:11.5px;color:var(--color-text-secondary);opacity:0.75;margin-bottom:10px">Only what your bike needs gets touched</div>
        ${inclusions
          .map(
            (item) => `
          <div style="display:flex;align-items:flex-start;gap:8px;margin-bottom:7px">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--color-success)" stroke-width="2.5" stroke-linecap="round" style="flex-shrink:0;margin-top:2px"><polyline points="20 6 9 17 4 12"/></svg>
            <span style="font-size:13px;color:var(--color-text);line-height:1.4">${item}</span>
          </div>`
          )
          .join('')}
      </div>`
          : ''
      }

      ${surcharged ? `<div style="background:var(--amber-lt);border:1px solid var(--amber-lt);border-radius:10px;padding:10px 14px;font-size:13px;color:var(--amber-ink);margin-bottom:14px;display:flex;justify-content:space-between;gap:8px"><span>Public holiday rate</span><span style="font-weight:700;white-space:nowrap">+20%</span></div>` : ''}

      <!-- Pay online now: this is the ONLY amount Stripe actually charges on
           this screen, so it is the only number that gets to look like a
           total. The old card summed it with the service fee into one
           "Total" that matched neither the button below it nor the amount
           that actually left the card - see docs/PENDIENTES.md for the
           2026-09 quote-screen rework.
           Outside the same-day area there IS no charge now and no agreed
           visit fee, so this card would read "Pay online now $0.00" over a
           button that says "Ask for my price". That version shipped on
           2026-09-23 and is what the needsQuote branch below exists to
           stop: an out-of-area quote request shows the service fee as an
           indication and promises nothing about a payment. -->
      ${
        coverage.needsQuote
          ? `
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:14px;padding:13px 16px;margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:13px;color:var(--color-text-secondary)">Service fee</span>
          <span style="font-size:15px;font-weight:700">$${serviceTotal.toFixed(2)}</span>
        </div>${
          Number(coverage.estimatedFee) > 0
            ? `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">
          <span style="font-size:13px;color:var(--color-text-secondary)">Estimated visit & diagnosis fee</span>
          <span style="font-size:15px;font-weight:700;color:var(--blue)">$${Number(coverage.estimatedFee)}</span>
        </div>`
            : ''
        }
        <div style="font-size:11.5px;color:var(--color-text-secondary);opacity:0.8;margin-top:5px;line-height:1.5">We'll confirm the visit &amp; diagnosis fee for your address when we reply.</div>
      </div>`
          : `
      <div style="border:1.5px solid var(--blue);background:var(--blue-lt);border-radius:12px;padding:13px 14px;margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="display:flex;align-items:center;gap:7px;font-size:12px;font-weight:700;color:var(--blue-dark);text-transform:uppercase;letter-spacing:0.04em">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--blue-dark)" stroke-width="2"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>
            Pay online now
          </span>
          <span style="font-size:19px;font-weight:800;color:var(--blue)">$${calloutFee.toFixed(2)}</span>
        </div>
        <div style="font-size:11.5px;color:var(--blue-dark);opacity:0.8;margin-top:4px">Visit & diagnosis</div>
      </div>`
      }

      <!-- Discount code -->
      <div style="margin-bottom:14px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-secondary);margin-bottom:8px">Promo or referral code</div>
        <div style="display:flex;gap:8px">
          <input id="referral-input" type="text" placeholder="Enter code (optional)" aria-label="Promo or referral code"
            style="flex:1;background:var(--color-surface);border:1px solid var(--color-border);border-radius:var(--radius-md);padding:10px 14px;color:var(--color-text);font-size:15px;outline:none;text-transform:uppercase" />
          <button id="referral-apply-btn" class="btn btn--secondary" style="padding:10px 16px;font-size:13px;white-space:nowrap">Apply</button>
        </div>
        <div id="referral-msg" style="font-size:13px;margin-top:6px;min-height:16px"></div>
      </div>

      <!-- Then, at your door: the OTHER amount, and the one a promo code or
           referral credit actually changes - the callout fee above never
           discounts. Soft red, not gray: gray read as "done, ignore it",
           which is backwards for the number the client still owes.
           Hidden for an out-of-area request: there is no visit booked yet, so
           describing what happens "then, at your door" describes a trip
           nobody has agreed to make. paintTotals() and applyDiscount() both
           null-check the ids below, so neither breaks when this is absent. -->
      ${
        coverage.needsQuote
          ? ''
          : `
      <div style="display:flex;gap:10px;background:var(--red-lt);border-radius:12px;padding:12px 14px;margin-bottom:16px">
        <div style="width:20px;height:20px;border-radius:50%;background:var(--red);color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:1px">2</div>
        <div style="font-size:13px;color:var(--red-text);line-height:1.55;flex:1">
          <strong>Then, at your door:</strong> ${translateValue(
            "once your bike is diagnosed, the mechanic goes ahead with the repair - $DOORAMOUNT, paid at your door when it's done."
          ).replace('DOORAMOUNT', `<span id="q-door-amount">${serviceTotal.toFixed(2)}</span>`)}
          <div style="margin-top:6px;font-size:12px">${translateValue(
            'Parts are extra if your bike needs any - you approve each one first.'
          )} <button type="button" data-action="parts-prices" style="background:none;border:none;padding:12px 4px;margin:-12px -4px;font:inherit;font-weight:700;color:inherit;text-decoration:underline;cursor:pointer">${translateValue('See parts prices')}</button></div>
          <div id="q-discount-row" style="display:none;justify-content:space-between;margin-top:6px;padding-top:6px;border-top:1px solid var(--red-edge);font-size:12px">
            <span>Promo discount</span><span id="q-discount-amt" style="font-weight:700"></span>
          </div>
          <div id="q-credit-row" style="display:none;justify-content:space-between;margin-top:4px;font-size:12px">
            <span>Referral credit</span><span id="q-credit-amt" style="font-weight:700"></span>
          </div>
        </div>
      </div>`
      }

      <!-- What the fee buys. This sits BEFORE the card, deliberately: the fee
           is not refunded when a repair turns out not to be viable, and a
           policy like that is only defensible if it was stated up front. It
           also sets the expectation that pays for itself - the visit buys a
           diagnosis, not a guaranteed repair. -->
      <div style="display:flex;gap:10px;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:16px">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--gray)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
        <div style="font-size:13px;color:var(--gray);line-height:1.55">
          <strong style="color:var(--navy)">${translateValue('What the visit & diagnosis covers')}</strong><br>
          ${translateValue('A mechanic comes to you, inspects the whole bike and tells you exactly what it needs. If the repair is not possible - a part we do not carry, or a job that needs a machinist or welding - you are told on the spot and the service fee is not charged. The visit & diagnosis covers that inspection and is not refunded.')}
          <div style="margin-top:8px;font-size:12px;color:var(--gray)">${translateValue(
            'This does not affect your rights under the Australian Consumer Law, which cannot be excluded.'
          )}</div>
        </div>
      </div>

    </div>
    <div id="booking-error" class="booking-error" hidden></div>
    <div class="sticky-bottom">
      ${
        coverage.needsQuote
          ? `<div style="font-size:13px;color:var(--color-text-secondary);text-align:center;margin-bottom:10px;line-height:1.5">${translateValue('No charge - we check your address and reply personally.')}</div>
             <button class="btn btn--primary btn--full" id="proceed-btn">${translateValue('Ask for my price')}</button>`
          : `<button class="btn btn--primary btn--full" id="proceed-btn">${payButtonLabel('Confirm & Pay $CALLOUT Visit & Diagnosis', calloutFee)}</button>`
      }
    </div>
    ${createBottomNav('home')}
  `;

  let _currentServiceTotal = serviceTotal;
  // The client's referral balance. Display only: api/auth.js recomputes the
  // spend server-side and is the authority, exactly like the promo code. Shown
  // here because a discount the customer only discovers when the mechanic is
  // standing in their driveway is not a discount, it is a surprise.
  let _referralCredit = 0;
  const creditUsed = () => Math.min(_referralCredit, _currentServiceTotal);
  const paintTotals = () => {
    const used = creditUsed();
    const row = screen.querySelector('#q-credit-row');
    const amt = screen.querySelector('#q-credit-amt');
    if (row && amt) {
      row.style.display = used > 0 ? 'flex' : 'none';
      amt.textContent = '-$' + used.toFixed(2);
    }
    // The callout fee above never discounts - only the door amount does, so
    // that is the only figure this screen still owes an update.
    const doorEl = screen.querySelector('#q-door-amount');
    if (doorEl) doorEl.textContent = (_currentServiceTotal - used).toFixed(2);
  };

  // Read the balance and show it. A guest has no profile and no credits, so
  // this quietly does nothing for them - which is also what the server does.
  (async () => {
    try {
      const {
        data: { session },
      } = await sb.auth.getSession();
      if (!session) return;
      const { data: prof, error } = await sb
        .from('profiles')
        .select('referral_credits')
        .eq('id', session.user.id)
        .single();
      if (error) throw new Error(error.message);
      _referralCredit = Number(prof?.referral_credits) || 0;
      paintTotals();
    } catch (e) {
      // Never block the booking over a balance lookup. The credit still gets
      // spent server-side; the client just does not see it here first.
      console.warn('[summary] could not read referral credit:', e.message);
    }
  })();

  screen.querySelector('#referral-apply-btn').addEventListener('click', async () => {
    const input = screen.querySelector('#referral-input');
    const msg = screen.querySelector('#referral-msg');
    const code = (input.value || '').trim().toUpperCase();
    if (!code) return;
    msg.style.color = 'var(--color-text-secondary)';
    msg.textContent = 'Checking...';

    const applyDiscount = (disc, label) => {
      _currentServiceTotal = Math.max(0, serviceTotal - disc);
      window.appState.discountCode = code;
      window.appState.discountAmount = disc;
      const discRow = screen.querySelector('#q-discount-row');
      const discAmt = screen.querySelector('#q-discount-amt');
      if (discRow && discAmt) {
        discRow.style.display = 'flex';
        discAmt.textContent = '-$' + disc.toFixed(2);
      }
      // After the code, not before: the credit can only cover what is left, and
      // that is the same order api/auth.js applies them in.
      paintTotals();
      msg.style.color = 'var(--color-success)';
      msg.textContent = label;
      input.disabled = true;
      screen.querySelector('#referral-apply-btn').disabled = true;
    };

    try {
      // 1. Try discount_codes table first (via RPC - direct table SELECT
      // was removed, it let anon enumerate every active code, see
      // scripts/fix-discount-code-enumeration-2026-07-19.sql)
      const { data: rows, error } = await sb.rpc('validate_discount_code', { p_code: code });
      const data = rows && rows[0];
      if (!error && data) {
        if (data.max_uses && data.uses_count >= data.max_uses)
          throw new Error('Code has reached its limit');
        const base = service.price || 0;
        const disc =
          data.discount_type === 'percent'
            ? Math.round(((base * data.discount_value) / 100) * 100) / 100
            : Math.min(data.discount_value, base);
        applyDiscount(disc, 'Promo code applied! -$' + disc.toFixed(2) + ' off service fee');
        return;
      }

      // 2. Try as referral code
      const {
        data: { session },
      } = await sb.auth.getSession();
      if (!session) throw new Error('Sign in first to use a referral code');
      const refResp = await fetch('/api/auth?role=apply-referral', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: session.access_token, referral_code: code }),
      });
      const refData = await refResp.json();
      if (!refResp.ok) throw new Error(refData.error || 'Invalid code');
      applyDiscount(
        refData.credit,
        'Referral credit applied! -$' + refData.credit.toFixed(2) + ' off'
      );
    } catch (e) {
      msg.style.color = 'var(--color-error)';
      msg.textContent = translateValue(e.message || 'Invalid code');
    }
  });

  // Booking without an account. Three fields, not a sign-up: the mechanic is
  // driving to a stranger's address, so a name and a phone are operational
  // necessities, and the email is where the receipt, the confirmation and the
  // tracking link go. An account is offered afterwards, never demanded.
  //
  // Same shell as confirmDialog() so the scrim, the sizing, the 44px targets
  // and the reduced-motion behaviour are the ones already reviewed.
  function askGuestContact() {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    const field = (id, label, type, placeholder, autocomplete) => `
      <label for="${id}" style="display:block;font-size:12px;font-weight:600;color:var(--gray);margin:12px 0 4px">${translateValue(label)}</label>
      <input id="${id}" type="${type}" autocomplete="${autocomplete}" placeholder="${translateValue(placeholder)}"
             style="width:100%;min-height:44px;padding:11px 14px;border:1.5px solid var(--border);border-radius:8px;font-size:14px;font-family:var(--font-family);outline:none">`;
    overlay.innerHTML = `
<div class="confirm-box" role="dialog" aria-modal="true" aria-labelledby="guest-title">
  <h2 class="confirm-box__title" id="guest-title">${translateValue('Where do we send your booking?')}</h2>
  <p class="confirm-box__msg">${translateValue('No account needed. We only use this to confirm your booking and let the mechanic reach you.')}</p>
  ${field('guest-name', 'Your name', 'text', 'Jane Smith', 'name')}
  ${field('guest-email', 'Email', 'email', 'you@email.com', 'email')}
  ${field('guest-phone', 'Mobile', 'tel', '0400 000 000', 'tel')}
  <div id="guest-err" style="display:none;color:var(--red-text);font-size:13px;margin-top:10px"></div>
  <div class="confirm-box__actions">
    <button type="button" class="confirm-box__btn confirm-box__btn--go" data-act="go">${translateValue('Continue')}</button>
  </div>
  <button type="button" data-act="signin"
          style="display:block;width:100%;min-height:44px;margin-top:8px;background:none;border:none;color:var(--blue-text);font-family:var(--font-family);font-size:13px;font-weight:600;cursor:pointer;text-decoration:underline">
    ${translateValue('I already have an account')}
  </button>
</div>`;

    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.classList.add('confirm-overlay--closing');
      setTimeout(() => overlay.remove(), 250);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) return close();
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'signin') {
        try {
          localStorage.setItem(RETURN_TO_KEY, 'service-summary');
        } catch {
          /* private mode: they resume from the draft on the home screen */
        }
        close();
        router.navigate('login');
        return;
      }
      if (act !== 'go') return;

      const name = overlay.querySelector('#guest-name').value.trim();
      const email = overlay.querySelector('#guest-email').value.trim();
      const phone = overlay.querySelector('#guest-phone').value.trim();
      const err = overlay.querySelector('#guest-err');
      const fail = (msg) => {
        err.textContent = translateValue(msg);
        err.style.display = 'block';
      };
      if (!name) return fail('Please enter your name');
      // The same shape the server enforces. Better to say so here than to take
      // the card and bounce afterwards.
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Please enter a valid email');
      if (phone.replace(/\D/g, '').length < 8) return fail('Please enter a valid mobile number');

      window.appState.guestName = name;
      window.appState.guestEmail = email;
      window.appState.guestPhone = phone;
      close();
      screen.querySelector('#proceed-btn')?.click();
    });

    document.body.appendChild(overlay);
    overlay.querySelector('#guest-name').focus();
  }

  screen.querySelector('#proceed-btn').addEventListener('click', async () => {
    const btn = screen.querySelector('#proceed-btn');
    const errEl = screen.querySelector('#booking-error');
    btn.disabled = true;
    btn.textContent = 'Confirming...';
    errEl.hidden = true;
    try {
      const {
        data: { user },
      } = await sb.auth.getUser();

      // NOTHING IS CHARGED UNTIL WE HAVE A WAY TO REACH THE PERSON.
      //
      // The rule is about the contact details, not about having an account.
      // Being asked to register is the barrier - being asked for an email is
      // not - so someone who never signs up can book, and still gets their
      // receipt, their confirmation and their tracking link.
      //
      // The old version let anyone pay and only then asked them to sign in.
      // create-booking answered 401, so the charge went through and the booking
      // never existed. That happened to every guest, every time, between
      // 2026-07-04 and 2026-08-05, when a real customer paid $20 and got
      // nothing (docs/PENDIENTES.md 14).
      if (!user && !window.appState.guestEmail) {
        btn.disabled = false;
        btn.textContent = coverage.needsQuote
          ? translateValue('Ask for my price')
          : payButtonLabel('Confirm & Pay $CALLOUT Visit & Diagnosis', calloutFee);
        askGuestContact();
        return;
      }

      window.appState.bookingId = null;
      window.appState.isGuest = false;

      // Outside the same-day area, or an address we could not place: no card,
      // no charge. The whole booking is sent to Diego as a question instead,
      // and he answers from his phone. The contact details were collected the
      // same way as any other booking, which is the point - a rejection at the
      // address step would have lost all of this.
      if (coverage.needsQuote) {
        await submitQuoteRequest({ serviceTotal, coverage, btn, errEl });
        return;
      }

      router.navigate('payment');
    } catch (e) {
      errEl.textContent = translateValue(e.message || 'Please try again.');
      errEl.hidden = false;
      btn.disabled = false;
      btn.textContent = coverage.needsQuote
        ? translateValue('Ask for my price')
        : payButtonLabel('Confirm & Pay $CALLOUT Visit & Diagnosis', calloutFee);
    }
  });
}

// Records the enquiry and hands the person off to WhatsApp with the message
// already written.
//
// Diego asked for it to arrive "as if the client had sent it from their
// phone". A message cannot be made to come FROM someone else's number - that
// is impersonation, and the WhatsApp API only sends from the business's own
// number. So the customer sends it, which gets the same result honestly: it
// lands in Diego's WhatsApp as a real chat with them, he replies in the
// thread, and their number is now a contact he owns.
//
// The row is written FIRST. If they never tap send - they changed their mind,
// WhatsApp is not installed, the tab closed - the enquiry is still in the
// admin panel with their name, phone, service and address. The lead does not
// depend on the last tap.
async function submitQuoteRequest({ serviceTotal, coverage, btn, errEl }) {
  const { service, date, time, location } = window.appState;
  btn.textContent = translateValue('Sending...');
  const {
    data: { session },
  } = await sb.auth.getSession();

  const resp = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      role: 'request-quote',
      access_token: session?.access_token || null,
      service_id: service.id,
      service_name: service.name,
      service_price: serviceTotal,
      scheduled_date: date,
      scheduled_time: time,
      address: location,
      client_name: window.appState.guestName || session?.user?.user_metadata?.full_name || '',
      client_email: window.appState.guestEmail || session?.user?.email || '',
      client_phone: window.appState.guestPhone || session?.user?.user_metadata?.phone || '',
      client_lang: getLang(),
      trip_minutes: coverage.minutes ?? null,
      trip_km: coverage.km ?? null,
    }),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || 'Could not send your enquiry');

  window.appState.quoteWhatsAppUrl = data.whatsappUrl || null;
  window.appState.quoteReference = data.reference || null;
  router.navigate('quote-sent');
}

// The end of the quote flow. Deliberately not a "sorry" screen: the enquiry
// is already saved and Diego has already been told, so this is a confirmation
// with one obvious next step, not an apology for a rejection.
function renderQuoteSent() {
  const screen = document.querySelector('[data-screen="quote-sent"]');
  if (!screen) return;
  const waUrl = window.appState.quoteWhatsAppUrl;
  const phone = window.appState.guestPhone || '';

  screen.innerHTML = `
    ${createHeader('Enquiry sent', true, '#home')}
    <div style="padding:8px 0 16px;text-align:center">
      <div style="font-size:44px;line-height:1;margin:18px 0 14px">📨</div>
      <div style="font-size:20px;font-weight:800;color:var(--color-text);margin-bottom:10px">${translateValue('We sent your enquiry to the mechanic')}</div>
      <div style="font-size:15px;color:var(--color-text-secondary);line-height:1.55;padding:0 8px;margin-bottom:8px">${translateValue("We're checking your address and will get back to you shortly.")}</div>
      ${
        phone
          ? `<div style="font-size:14px;color:var(--color-text);font-weight:600;margin-bottom:22px">${escapeHtml(phone)}</div>`
          : '<div style="margin-bottom:22px"></div>'
      }

      ${
        waUrl
          ? `<div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:14px;padding:18px 16px;margin:0 4px 14px;text-align:left">
               <div style="font-size:14px;font-weight:700;color:var(--color-text);margin-bottom:6px">${translateValue('Want an answer faster?')}</div>
               <div style="font-size:13px;color:var(--color-text-secondary);line-height:1.5;margin-bottom:14px">${translateValue('Send us the details on WhatsApp - the message is already written.')}</div>
               <a href="${escapeHtml(waUrl)}" target="_blank" rel="noopener" id="quote-wa-btn"
                  style="display:block;text-align:center;background:var(--wa);color:var(--white);padding:14px;border-radius:10px;font-size:15px;font-weight:700;text-decoration:none;min-height:44px;box-sizing:border-box">💬 ${translateValue('Send on WhatsApp')}</a>
             </div>`
          : ''
      }

      <button class="btn btn--secondary btn--full" id="quote-home-btn" style="margin:0 4px;width:calc(100% - 8px)">${translateValue('Back to home')}</button>
    </div>
    ${createBottomNav('home')}
  `;

  screen.querySelector('#quote-home-btn')?.addEventListener('click', () => {
    router.navigate('home');
  });
  if (window.gtag) gtag('event', 'quote_requested');
  if (window.posthog) posthog.capture('quote_requested');
}

// ── Optional preferred-mechanic picker (admin-toggleable, see Admin > Settings) ──
async function loadMechanicPreferencePicker() {
  try {
    const statusResp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'mechanic-preference-status' }),
    });
    const { enabled } = statusResp.ok ? await statusResp.json() : { enabled: false };
    if (!enabled) return { html: '', mechanics: [] };

    const listResp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'public-mechanics' }),
    });
    const mechanics = listResp.ok ? await listResp.json() : [];
    if (!mechanics.length) return { html: '', mechanics: [] };

    const cards = mechanics
      .map((m) => {
        const initials = m.name
          .split(' ')
          .slice(0, 2)
          .map((w) => w[0])
          .join('')
          .toUpperCase();
        const avatarHTML = m.photo_url
          ? `<img src="${escapeHtml(m.photo_url)}" alt="" style="width:52px;height:52px;border-radius:50%;object-fit:cover">`
          : `<div style="width:52px;height:52px;border-radius:50%;background:var(--blue-lt);display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;color:var(--blue-text)">${escapeHtml(initials)}</div>`;
        // "jobs" stays its own text node (not pre-translated into the string)
        // so translateScreen's automatic re-walk can still catch it if the
        // user switches language after this card is already on screen -
        // baking a translateValue() result into a fused string would freeze
        // it in whatever language was active at render time.
        const metaHTML = [];
        if (m.jobs_completed > 0) metaHTML.push(`${m.jobs_completed} <span>jobs</span>`);
        if (m.rating) metaHTML.push(`★ ${m.rating}`);
        return `
          <button type="button" class="mechanic-pref-card" data-mechanic-id="${escapeHtml(m.id)}"
            style="flex-shrink:0;width:104px;display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 8px;border-radius:12px;border:1.5px solid var(--color-border);background:var(--white);cursor:pointer">
            ${avatarHTML}
            <div style="font-size:13px;font-weight:700;color:var(--navy);text-align:center;line-height:1.3">${escapeHtml(m.name)}</div>
            ${metaHTML.length ? `<div style="font-size:11px;color:var(--gray)">${metaHTML.join(' · ')}</div>` : ''}
          </button>`;
      })
      .join('');

    const html = `
      <div style="margin-bottom:20px">
        <div style="font-size:13px;color:var(--gray);margin-bottom:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em">Prefer a specific mechanic? (optional)</div>
        <div id="mechanic-pref-row" style="display:flex;gap:10px;overflow-x:auto;padding-bottom:4px">${cards}</div>
        <div id="mechanic-pref-note" style="font-size:11px;color:var(--gray-lt);margin-top:8px" hidden>We'll try to send your job to them first.</div>
      </div>`;
    return { html, mechanics };
  } catch {
    return { html: '', mechanics: [] };
  }
}

function wireMechanicPreferencePicker(screen, mechanics) {
  if (!mechanics.length) return;
  const row = screen.querySelector('#mechanic-pref-row');
  const note = screen.querySelector('#mechanic-pref-note');
  if (!row) return;
  row.addEventListener('click', (e) => {
    const card = e.target.closest('.mechanic-pref-card');
    if (!card) return;
    const id = card.dataset.mechanicId;
    const wasSelected = card.classList.contains('is-selected');
    row.querySelectorAll('.mechanic-pref-card').forEach((c) => {
      c.classList.remove('is-selected');
      c.style.borderColor = 'var(--color-border)';
      c.style.background = 'var(--white)';
    });
    if (wasSelected) {
      window.appState.preferredMechanicId = null;
    } else {
      card.classList.add('is-selected');
      card.style.borderColor = 'var(--blue)';
      card.style.background = 'var(--blue-lt)';
      window.appState.preferredMechanicId = id;
    }
    if (note) note.hidden = !window.appState.preferredMechanicId;
  });
}

// ── Payment ───────────────────────────────────────────────────────────────────
// A PaymentIntent that already went through, and the booking it was for. These
// have to outlive renderPayment(): the screen is re-rendered on every
// navigation to #payment, and a guard that lives inside it is no guard at all
// once the client leaves the screen and comes back. Cleared as soon as the
// booking exists, so the next booking pays for itself.
let _paidIntent = null;
let _paidBookingKey = null;
// The slot held for this booking, taken BEFORE the card is charged. Module
// scope for the same reason as _paidIntent: renderPayment() runs again on
// every navigation to #payment, so a local would be lost and the client would
// end up asking for a second hold on a slot they already hold.
let _heldBookingId = null;

// Nothing could work out what the trip to this address costs. This used to
// guess: it read `callout_zones` straight from the browser and charged
// whatever it found, or $20. A guess that does not match what the server
// recomputes gets the payment REFUSED and refunded, so the guess bought
// nothing and cost the customer a booking that just failed.
//
// The free quote loses no one: their details reach Diego, he answers
// personally, and nobody is charged on a number we are not sure of.
function renderPaymentUnavailable(screen) {
  screen.innerHTML = `
    ${createHeader('Confirm Booking', true, '#service-summary')}
    <div style="text-align:center;padding:28px 20px">
      <div style="font-size:40px;line-height:1;margin-bottom:14px" aria-hidden="true">📨</div>
      <div style="font-size:18px;font-weight:800;color:var(--color-text);margin-bottom:10px">${translateValue('We need to price this one by hand')}</div>
      <div style="font-size:14px;color:var(--color-text-secondary);line-height:1.55;margin-bottom:22px">${translateValue("We couldn't work out the trip to your address just now, and we won't take a card for an amount we're not sure of. Send us the booking and we'll confirm the price - no charge.")}</div>
      <button class="btn btn--primary btn--full" id="pay-unavailable-quote">${translateValue('Ask for my price')}</button>
    </div>
    ${createBottomNav('home')}
  `;
  screen
    .querySelector('#pay-unavailable-quote')
    ?.addEventListener('click', () => router.navigate('service-summary'));
}

// The payment screen must show the SAME number handleCreateBooking will
// verify, or the charge is refused as an "amount mismatch" and refunded - and
// from the customer's side the booking simply failed. So the fallback here is
// not a cheaper lookup, it is the same calculator reached without a token.
//
// It used to be getCalloutFee(), which reads `callout_zones` from the browser.
// That is a different answer: North Sydney is $45 by driving time and has no
// row in that table at all, so the fallback quoted $20 for a booking the
// server would price at $45 and then refund.
async function resolvedCalloutFee(address, date) {
  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'check-coverage', address }),
  });
  if (!res.ok) throw new Error('coverage lookup failed');
  const c = await res.json();
  if (c.needsQuote) return 0;
  return applySurcharge(Number(c.calloutFee) || 0, date);
}

async function renderPayment() {
  const screen = document.querySelector('[data-screen="payment"]');
  if (!screen) return;

  destroyPaymentForm();

  const { service, date, time, location } = window.appState;
  if (!service) {
    router.navigate('book-service');
    return;
  }
  // Fresh each visit to this screen - an old selection from a previous,
  // possibly-abandoned booking should never silently carry over.
  window.appState.preferredMechanicId = null;
  // Marks how far they got, so a restored draft can offer to come straight
  // back here instead of walking the wizard again.
  saveBookingDraft('payment');
  if (window.posthog) posthog.capture('booking_step_viewed', { step: 'payment' });

  // Four network calls run before this screen can paint (session, server
  // price, callout zones, mechanic list). It is the last thing a client sees
  // before paying, so it must never be an empty box.
  screen.innerHTML = `
    ${createHeader('Confirm Booking', true, '#service-summary')}
    ${createBrandLoader()}
    ${createBottomNav('home')}
  `;

  const {
    data: { session: paySession },
  } = await sb.auth.getSession();
  const currentUser = paySession?.user || null;
  const isTestAdmin = currentUser?.email === 'peredo.dm@gmail.com';

  // Reaching this screen without paying is the one thing the abandoned-cart
  // reminder could never see: no booking row exists until the charge succeeds,
  // so api/send-cron.js had nothing to find. This is that missing trace.
  //
  // Signed-in clients only (Diego, 2026-07-28): we already have their email and
  // their consent. One row each, upserted, so the table cannot grow without
  // bound - and reminder_sent_at is cleared, because a second abandonment
  // deserves its own reminder. Fire and forget: nothing here may delay or block
  // the payment screen.
  if (currentUser) {
    sb.from('checkout_attempts')
      .upsert({
        client_id: currentUser.id,
        service_name: service.name || null,
        service_price: Number(service.price) || null,
        scheduled_date: date || null,
        scheduled_time: time || null,
        address: location || null,
        reached_payment_at: new Date().toISOString(),
        reminder_sent_at: null,
        updated_at: new Date().toISOString(),
      })
      .then(({ error }) => {
        if (error) console.warn('[checkout_attempts] not recorded:', error.message);
      });
  }

  // Authoritative price from the server (membership waiver/discount + Sunday
  // surcharge already applied) - must match exactly what handleCreateBooking
  // will verify, or a paid charge gets rejected as "amount mismatch" and a
  // membership visit that should be free would otherwise still show a card
  // form asking to pay for it.
  let calloutFee = 0;
  let isIncludedVisit = false;
  let priceUnavailable = false;
  if (currentUser && !isTestAdmin) {
    try {
      const priceResp = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: 'get-price',
          access_token: paySession.access_token,
          service_id: service.id || null,
          service_name: service.name,
          scheduled_date: date,
          address: location,
        }),
      });
      if (priceResp.ok) {
        const priced = await priceResp.json();
        calloutFee = priced.calloutFee;
        isIncludedVisit = priced.isIncludedVisit;
      } else {
        calloutFee = await resolvedCalloutFee(location, date);
      }
    } catch {
      try {
        calloutFee = await resolvedCalloutFee(location, date);
      } catch {
        priceUnavailable = true;
      }
    }
  } else {
    try {
      calloutFee = await resolvedCalloutFee(location, date);
    } catch {
      priceUnavailable = true;
    }
  }

  // No number we trust, so no card form - see renderPaymentUnavailable.
  if (priceUnavailable) {
    renderPaymentUnavailable(screen);
    return;
  }
  const mechanicPicker = await loadMechanicPreferencePicker();

  const waText = encodeURIComponent(
    `Hi Dr. Bike! I'd like to book a ${service.name} on ${date} at ${time} at ${location}. Can you confirm my slot?`
  );
  screen.innerHTML = `
    ${createHeader('Confirm Booking', true, '#service-summary')}
    <div style="padding:0 16px 24px">
      <div style="background:var(--blue-lt);border:1px solid #BAE6FD;border-radius:12px;padding:16px;margin-bottom:20px">
        <div style="font-size:13px;color:var(--gray);margin-bottom:6px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em">Your selection</div>
        <div style="font-weight:700;color:var(--navy);font-size:15px">${service.name}</div>
        <div style="font-size:13px;color:var(--gray);margin-top:4px">${date} &bull; ${time}</div>
        <div style="font-size:13px;color:var(--gray)">${location}</div>
        <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:13px;color:var(--gray)">Visit & diagnosis</span>
          ${
            isIncludedVisit
              ? `<span style="font-size:11px;font-weight:700;color:var(--green-text);background:#05966915;padding:3px 10px;border-radius:20px">Included in your membership</span>`
              : `<span style="font-weight:700;color:var(--navy)">$${calloutFee.toFixed(2)}</span>`
          }
        </div>
      </div>

      ${mechanicPicker.html}

      ${
        calloutFee <= 0
          ? `
      <div id="payment-error" class="booking-error" hidden style="margin-bottom:12px"></div>
      <button class="btn btn--primary btn--full" id="pay-btn">Confirm booking</button>`
          : `
      <div id="payment-request-btn" style="margin-bottom:12px" hidden></div>
      <div class="payment-divider" id="card-divider" hidden><span>or pay by card</span></div>
      <div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:16px">
        <div style="font-size:13px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.04em;margin-bottom:10px">Card details</div>
        <div id="card-element" class="card-element"></div>
      </div>
      <div id="payment-error" class="booking-error" hidden style="margin-bottom:12px"></div>
      <div class="payment-security" style="margin-bottom:16px">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
        </svg>
        <span>Secure payment powered by Stripe. Encrypted and safe.</span>
      </div>
      <button class="btn btn--primary btn--full" id="pay-btn">${payButtonLabel('Pay $CALLOUT Visit & Diagnosis', calloutFee)}</button>`
      }

      <div style="text-align:center;margin-top:16px;font-size:13px;color:var(--gray-lt)">
        Prefer to book manually?
        <a href="https://wa.me/61433963250?text=${waText}" style="color:var(--blue-text);font-weight:600">WhatsApp us</a>
        or
        <a href="tel:+61433963250" style="color:var(--blue-text);font-weight:600">call 0433 963 250</a>
      </div>
    </div>
    ${
      isTestAdmin
        ? `
    <div style="padding:0 16px 16px">
      <button class="btn btn--secondary btn--full" id="test-booking-btn" style="border-style:dashed">
        Test booking - no charge (admin only)
      </button>
    </div>`
        : ''
    }
    ${createBottomNav('home')}
  `;

  wireMechanicPreferencePicker(screen, mechanicPicker.mechanics);

  async function finalizeBooking(paymentIntent, { feeOverride = null, isTest = false } = {}) {
    const {
      data: { session },
    } = await sb.auth.getSession();
    const user = session?.user || null;
    // No session is fine now - it means a guest, who gave their details at the
    // contact step. What is NOT fine is having neither, because then there is
    // nobody to send the confirmation to and nobody for the mechanic to call.
    const guestEmail = window.appState.guestEmail || null;
    if (!user && !guestEmail) throw new Error('We need an email to send your receipt.');
    const meta = (user && user.user_metadata) || {};
    const _clientName = meta.full_name || meta.name || window.appState.guestName || '';
    const _clientEmail = user ? user.email : guestEmail;
    const fee = feeOverride !== null ? feeOverride : calloutFee;
    // Real Stripe payment id only (admin test passes a fake "test_" id → no payment).
    const realPI =
      paymentIntent && paymentIntent.id && !String(paymentIntent.id).startsWith('test_')
        ? paymentIntent.id
        : null;
    // Server is authoritative: it looks up the price, verifies payment, and inserts.
    const resp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'create-booking',
        // Absent for a guest. The server treats the verified Stripe payment as
        // the credential in that case - no payment, no booking.
        access_token: session?.access_token || null,
        client_name: _clientName,
        client_email: _clientEmail,
        client_phone: window.appState.guestPhone || null,
        client_lang: getLang(),
        service_id: service.id || null,
        service_name: service.name,
        scheduled_date: date,
        scheduled_time: time,
        address: location || 'Home',
        bike_id: window.appState.bikeId || null,
        preferred_mechanic_id: window.appState.preferredMechanicId || null,
        // Optional answers from step 1. Re-filtered here against the service
        // that is actually being booked; the server clamps them again.
        triage: askedAnswers(service, window.appState.triage),
        // The photo of the bike, as base64, in this same body - there is no
        // separate upload. The server writes it into the booking's own folder
        // and drops it on any failure; see "The triage photo" in api/auth.js.
        triage_photo: window.appState.triagePhoto || null,
        payment_intent_id: realPI,
        // The row this booking already has. The server updates it instead of
        // inserting, so the slot is never released between the hold and the
        // payment landing.
        hold_booking_id: _heldBookingId,
        discount_code:
          !isTest && window.appState.discountCode ? window.appState.discountCode : null,
        utm_source: sessionStorage.getItem('utm_source') || null,
        utm_medium: sessionStorage.getItem('utm_medium') || null,
        utm_campaign: sessionStorage.getItem('utm_campaign') || null,
        time_to_book_seconds: (() => {
          const start = parseInt(sessionStorage.getItem('drbike-booking-start'), 10);
          return Number.isFinite(start) ? Math.round((Date.now() - start) / 1000) : null;
        })(),
      }),
    });
    const _bk = await resp.json();
    if (!resp.ok) throw new Error(_bk.error || 'Could not create booking');
    sessionStorage.removeItem('drbike-booking-start');
    // It exists in the database now - the draft has done its job.
    clearBookingDraft();
    window.__bookingDraftStep = null;
    // The answers were about THIS booking. appState outlives it (the service
    // stays picked for "book again"), so without this the next booking would
    // carry them.
    window.appState.triage = {};
    // Same for the photo, and worse: it would hang a 400 KB body off a booking
    // nobody attached it to.
    window.appState.triagePhoto = null;
    // The charge has a booking attached, so it must stop standing in for the
    // next one. Released here and not on leaving the screen: while the booking
    // does not exist yet, this is the only record that the client already paid.
    _paidIntent = null;
    _paidBookingKey = null;
    // The hold became the booking, so it must not be reused for the next one.
    _heldBookingId = null;
    // And the checkout is no longer abandoned, so the row that would have
    // triggered a "do you still need it?" email in three hours has to go. RLS
    // limits the delete to their own row; best effort, because a booking that
    // succeeded must never fail on its way out.
    sb.auth.getSession().then(({ data }) => {
      const uid = data?.session?.user?.id;
      if (!uid) return;
      sb.from('checkout_attempts')
        .delete()
        .eq('client_id', uid)
        .then(({ error }) => {
          if (error) console.warn('[checkout_attempts] not cleared:', error.message);
        });
    });
    const booking = { id: _bk.id, tracking_token: _bk.tracking_token };
    window.appState.bookingId = booking.id;
    window.appState.trackingToken = booking.tracking_token || null;
    if (!isTest && window.gtag)
      gtag('event', 'purchase', {
        transaction_id: booking.id,
        value: fee,
        currency: 'AUD',
        items: [{ item_name: service?.name || 'Service' }],
      });
    if (!isTest && window.posthog)
      posthog.capture('booking_completed', {
        value: fee,
        currency: 'AUD',
        service: service?.name || 'Service',
      });
    const _bId = booking.id;
    const _total = fee + applySurcharge(Number(service.price || 0), date);
    Promise.allSettled([
      fetch('/api/send-message?channel=whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: '0433963250',
          template: 'new_booking',
          data: {
            service: service.name,
            date,
            time,
            address: location || 'Home',
            clientName: _clientName,
            price: _total,
            trackUrl: 'https://drbikesydney.com.au/index.html#tracking',
          },
        }),
      }),
      fetch('/api/send-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: '0433963250',
          name: _clientName,
          service: service.name,
          address: location || 'Home',
          time,
          price: _total,
          type: 'new_booking',
          bookingId: _bId,
        }),
      }),
      fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: _clientEmail,
          name: _clientName,
          service: service.name,
          date,
          time,
          address: location || 'Home',
          price: _total,
          // So the email can say what is still owed. Without it the total read
          // as a fresh bill: "$160.80" with no hint that $30 of it was already
          // charged, which is how a confirmation turns into a support message.
          calloutPaid: fee,
          bookingId: _bId,
          type: 'confirmation',
          lang: getLang(),
        }),
      }),
      // Diego's own email of the booking. The template has a fixed recipient
      // (contact@), so the server ignores any `to` for it.
      fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'booking_confirmation',
          clientName: _clientName,
          phone: window.appState.guestPhone || '',
          clientEmail: _clientEmail,
          service: service.name,
          date,
          time,
          address: location || 'Home',
          price: _total,
          bookingId: _bId,
        }),
      }),
    ]).then((results) =>
      results.forEach((r, i) => {
        if (r.status === 'rejected') console.error(`[booking-notif ${i}] failed:`, r.reason);
      })
    );
    router.navigate('tracking');
  }

  // Guards against double-charging if a payment somehow completes twice
  // (e.g. the Payment Request Button fires, then the card form is also
  // submitted) - the second call reuses the first PaymentIntent instead of
  // charging again.
  //
  // The memo lives at module scope, NOT in this function. It used to be a local
  // `let paidIntent`, and js/app.js's screen router calls renderPayment() on
  // every navigation to #payment - so a client who paid, hit the "booking could
  // not be saved" error, went back a screen and returned got a brand new
  // closure with the guard reset, and paying again charged them a second time.
  // Keyed to the booking so it only ever suppresses a repeat charge for the
  // same one; a genuinely new booking gets a fresh charge.
  const paymentKey = [
    service?.id || service?.name || '',
    date || '',
    time || '',
    location || '',
    calloutFee,
  ].join('|');
  // A different booking is a different hold. Without clearing it here, a client
  // who goes back to change the time and returns would pay for the NEW slot
  // while `hold_booking_id` still pointed at the row holding the OLD one - and
  // the server would update that row, moving their appointment to a time they
  // did not pick. The stale hold is just forgotten: it expires on its own after
  // HOLD_MINUTES and gets swept by the next booking on that slot.
  if (_paidBookingKey !== paymentKey) {
    _paidIntent = null;
    _heldBookingId = null;
  }
  _paidBookingKey = paymentKey;

  // Take the slot BEFORE the card is touched.
  //
  // Diego: "debe ser primero la reserva... el sentido comun de la pagina web
  // es bloquear primero la fecha y la hora, y despues ocurre el pago." Step 2
  // of this wizard asks for a date and time, so every visitor already assumes
  // the slot is theirs from that moment. It was not: picking a date only set
  // window.appState.date, in this browser, and the database learned nothing
  // until the single write at the end - after the charge.
  //
  // What that cost: two people can pick the same hour, both reach payment, and
  // both pay. api/auth.js catches the unique-index clash and refunds the
  // second one, so nobody LOSES money - but a charge and a refund on a card
  // takes days to clear and reads like a mistake to the person it happens to.
  // Holding first means the card is never touched for a slot they cannot have.
  //
  // Memoised: renderPayment() runs on every navigation to #payment, and asking
  // twice would leave a second row holding the same hour.
  async function holdSlot() {
    if (_heldBookingId) return _heldBookingId;
    const {
      data: { session },
    } = await sb.auth.getSession();
    const user = session?.user || null;
    const meta = (user && user.user_metadata) || {};
    const email = user ? user.email : window.appState.guestEmail || '';
    if (!email) throw new Error(translateValue('We need an email to send your receipt.'));

    const resp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'hold-slot',
        access_token: session?.access_token || null,
        client_name: meta.full_name || meta.name || window.appState.guestName || '',
        client_email: email,
        client_phone: window.appState.guestPhone || null,
        client_lang: getLang(),
        service_id: service.id || null,
        service_name: service.name,
        scheduled_date: date,
        scheduled_time: time,
        address: location || 'Home',
        bike_id: window.appState.bikeId || null,
        preferred_mechanic_id: window.appState.preferredMechanicId || null,
        // Deliberately NOT sent. A discount is spent when the booking is
        // bought, not when the slot is held - see the guard in api/auth.js.
        // Sending it here would be harmless today and a trap the day somebody
        // removes that guard.
      }),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      // 409 is the slot going to somebody else while this client was typing.
      // It is the ordinary outcome, not an error state - and it happens with
      // their card untouched, which is the entire point.
      throw new Error(
        body.error || translateValue('That time is no longer available. Please pick another time.')
      );
    }
    _heldBookingId = body.id || null;
    return _heldBookingId;
  }

  async function chargeOnce(paymentMethodId) {
    if (_paidIntent) return _paidIntent;
    const {
      data: { user: payingUser },
    } = await sb.auth.getUser();

    // This used to fall back to 'guest@drbikesydney.com.au'. That address goes
    // to Diego's own catch-all, and it is what Stripe puts in receipt_email -
    // so on 2026-08-05 a customer paid $20 and her receipt was delivered to
    // Diego. She got nothing: not the receipt, not a confirmation (there was no
    // booking), and not even the refund notice, because that goes to the same
    // address. Four ways to reach her, all silent.
    //
    // Never invent an address for somebody. The rule is about the ADDRESS, not
    // about being signed in: when guest checkout lands (PENDIENTES 14.2) this
    // reads the address the guest gave at the contact step instead, and the
    // rule still holds unchanged - no address, no charge.
    const email = payingUser?.email || window.appState?.guestEmail || null;
    if (!email) throw new Error('We need an email to send your receipt.');

    // What the booking is for travels WITH the payment. Stripe hands it back
    // on the webhook, so the server can build the booking even if this browser
    // never gets to ask for it - which is how a paid booking was lost on
    // 2026-08-05 (docs/PENDIENTES.md 14).
    const meta = payingUser?.user_metadata || {};
    _paidIntent = await processPayment(Math.round(calloutFee * 100), null, email, paymentMethodId, {
      serviceId: service?.id || null,
      serviceName: service?.name || null,
      date,
      time,
      address: location || 'Home',
      clientName: meta.full_name || meta.name || window.appState?.guestName || '',
      clientPhone: meta.phone || window.appState?.guestPhone || '',
      bikeId: window.appState?.bikeId || null,
      lang: getLang(),
      isGuest: !payingUser,
    });
    return _paidIntent;
  }

  // Un pago que falla es la caida mas cara del embudo y hasta ahora era
  // invisible: se veia gente llegando al pago y no completando, sin
  // saber si la tarjeta fue rechazada o si se arrepintieron. Hasta el
  // 30-sep-2026 solo lo mandaba el boton de tarjeta: Apple Pay y Google Pay
  // fallaban sin dejar rastro. `method` separa los dos.
  //
  // Se manda una CATEGORIA, nunca el mensaje crudo: puede traer datos
  // del banco o del cliente, y esto sale a un servicio de terceros.
  const trackPaymentFailed = (e, method) => {
    if (window.posthog) {
      const raw = String((e && e.message) || '');
      const reason = /declin|insufficient|card/i.test(raw)
        ? 'card_declined'
        : /no longer available|no longer held|just booked/i.test(raw)
          ? 'slot_taken'
          : /email/i.test(raw)
            ? 'missing_email'
            : 'other';
      posthog.capture('payment_failed', {
        reason,
        method,
        // Si ya se habia cobrado, el problema es escribir la reserva, no
        // el cobro - y eso se arregla distinto.
        after_charge: !!_paidIntent,
        callout_fee: calloutFee,
      });
    }
  };

  if (calloutFee > 0) {
    await createPaymentForm('card-element');

    const prSupported = await createPaymentRequestButton('payment-request-btn', {
      amountCents: Math.round(calloutFee * 100),
      label: 'Dr. Bike Sydney - Visit & diagnosis',
      onPayment: async (paymentMethodId) => {
        // Slot first, card second.
        await holdSlot();
        const pi = await chargeOnce(paymentMethodId);
        await finalizeBooking(pi, { isTest: false });
      },
      // The wallet used to fail in total silence - see js/stripe.js. The
      // card button below has said what went wrong since it was written;
      // Apple Pay and Google Pay said nothing at all, which is how a
      // customer ends up messaging "it would not let me pay" with no idea
      // why. Same two messages as the card path, on purpose.
      onError: (e) => {
        trackPaymentFailed(e, 'wallet');
        const errEl = screen.querySelector('#payment-error');
        if (!errEl) return;
        errEl.textContent = _paidIntent
          ? translateValue(
              'Payment received but the booking could not be saved. Tap Pay again to retry, or contact us.'
            )
          : (e && e.message) ||
            translateValue('Payment failed. Please check your card details and try again.');
        errEl.hidden = false;
      },
    });
    if (prSupported) {
      screen.querySelector('#payment-request-btn').hidden = false;
      screen.querySelector('#card-divider').hidden = false;
    }

    screen.querySelector('#pay-btn').addEventListener('click', async () => {
      const btn = screen.querySelector('#pay-btn');
      const errEl = screen.querySelector('#payment-error');
      btn.disabled = true;
      btn.textContent = 'Processing payment...';
      errEl.hidden = true;
      try {
        // Slot first, card second.
        await holdSlot();
        const paymentIntent = await chargeOnce();
        await finalizeBooking(paymentIntent, { isTest: false });
      } catch (e) {
        // translateValue, not a bare literal: this is the single most important
        // sentence in the app - it tells a client their money left and their
        // booking did not - and it was shipping in English to es/zh clients.
        trackPaymentFailed(e, 'card');
        errEl.textContent = _paidIntent
          ? translateValue(
              'Payment received but the booking could not be saved. Tap Pay again to retry, or contact us.'
            )
          : e.message ||
            translateValue('Payment failed. Please check your card details and try again.');
        errEl.hidden = false;
        btn.disabled = false;
        btn.textContent = payButtonLabel('Pay $CALLOUT Visit & Diagnosis', calloutFee);
      }
    });
  } else {
    screen.querySelector('#pay-btn').addEventListener('click', async () => {
      const btn = screen.querySelector('#pay-btn');
      const errEl = screen.querySelector('#payment-error');
      btn.disabled = true;
      btn.textContent = 'Confirming...';
      errEl.hidden = true;
      try {
        await finalizeBooking(null, { isTest: false });
      } catch (e) {
        errEl.textContent = translateValue(
          e.message || 'Could not confirm booking. Please try again.'
        );
        errEl.hidden = false;
        btn.disabled = false;
        btn.textContent = 'Confirm booking';
      }
    });
  }

  if (isTestAdmin) {
    screen.querySelector('#test-booking-btn')?.addEventListener('click', async () => {
      const btn = screen.querySelector('#test-booking-btn');
      btn.disabled = true;
      btn.textContent = 'Creating test booking...';
      try {
        await finalizeBooking({ id: `test_${Date.now()}` }, { feeOverride: 0, isTest: true });
      } catch (e) {
        btn.disabled = false;
        btn.textContent = 'Test booking - no charge (admin only)';
        showToast(translateValue(e.message || 'Test booking failed'));
      }
    });
  }
}

// ── Tracking ──────────────────────────────────────────────────────────────────
// ── Haversine distance (km) ───────────────────────────────────────────────────
function haversineKm([lat1, lng1], [lat2, lng2]) {
  const R = 6371,
    dLat = ((lat2 - lat1) * Math.PI) / 180,
    dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// A browser-side geocodeAddress() lived here with no callers - dead since
// handleCreateBooking started storing coordinates on the booking itself
// (docs/PENDIENTES.md 13.1), so the tracking page never has to look one up.
// Removed rather than left: it was a Nominatim caller waiting for somebody to
// wire it back in, from the browser, without a User-Agent or a cache.

// ── Status config ─────────────────────────────────────────────────────────────
const STATUS_CONFIG = {
  pending: { dot: '#B45309', label: 'Booking received - assigning mechanic...' },
  confirmed: { dot: '#1E40AF', label: 'Mechanic assigned - preparing to depart' },
  enroute: { dot: '#15803D', label: 'Mechanic is on the way!' },
  en_route: { dot: '#15803D', label: 'Mechanic is on the way!' },
  in_progress: { dot: '#15803D', label: 'Mechanic has arrived!' },
  inprogress: { dot: '#15803D', label: 'Mechanic has arrived!' },
  arrived: { dot: '#15803D', label: 'Mechanic has arrived!' },
  completed: { dot: '#64748B', label: 'Service completed' },
};

async function renderTrackingPicker(screen) {
  const ST_COLORS = {
    pending: '#B45309',
    confirmed: '#1E40AF',
    enroute: '#15803D',
    en_route: '#15803D',
    in_progress: '#15803D',
    arrived: '#15803D',
    completed: '#64748B',
    cancelled: '#CF2020',
  };
  const ST_LABELS = {
    pending: 'Pending',
    confirmed: 'Confirmed',
    enroute: 'En Route',
    en_route: 'En Route',
    in_progress: 'In Progress',
    arrived: 'Arrived',
    completed: 'Completed',
    cancelled: 'Cancelled',
  };

  screen.innerHTML = `
    ${createHeader('My Bookings', false)}
    <div style="padding:16px;overflow-y:auto;max-height:calc(100vh - 112px)">
      <div id="booking-picker-list">
        <div class="loading-row"><div class="skeleton"></div><div class="skeleton"></div></div>
      </div>
    </div>
    ${createBottomNav('tracking')}
  `;

  const listEl = screen.querySelector('#booking-picker-list');

  try {
    const {
      data: { session },
    } = await sb.auth.getSession();
    if (!session) {
      listEl.innerHTML = `
        <div style="text-align:center;padding:40px 0">
          <div style="font-size:40px;margin-bottom:12px">🔒</div>
          <div style="font-size:15px;font-weight:700;color:var(--navy);margin-bottom:6px">Sign in to track bookings</div>
          <div style="font-size:13px;color:var(--gray);margin-bottom:20px">Your bookings will appear here</div>
          <button class="btn btn--primary" id="picker-signin-btn" style="padding:12px 28px;font-size:15px;font-weight:700">Sign in</button>
        </div>`;
      listEl
        .querySelector('#picker-signin-btn')
        ?.addEventListener('click', () => router.navigate('login'));
      return;
    }

    const resp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'client-bookings',
        access_token: session.access_token,
        client_id: session.user.id,
      }),
    });
    const bookings = await resp.json();
    const active = (bookings || []).filter((b) => b.status !== 'cancelled');

    if (!active.length) {
      listEl.innerHTML = `
        <div style="text-align:center;padding:40px 0">
          <div style="font-size:40px;margin-bottom:12px">📋</div>
          <div style="font-size:15px;font-weight:700;color:var(--navy);margin-bottom:6px">No bookings yet</div>
          <div style="font-size:13px;color:var(--gray)">Book a service to track it here</div>
        </div>`;
      return;
    }

    const upcoming = active.filter((b) => !['completed'].includes(b.status));
    const past = active.filter((b) => b.status === 'completed');

    let html = '';
    if (upcoming.length) {
      html += `<div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:8px">Active</div>`;
      upcoming.forEach((b) => {
        const color = ST_COLORS[b.status] || '#64748B';
        html += `
          <div class="booking-pick-item" data-id="${b.id}" data-token="${b.tracking_token || ''}"
            style="background:var(--white);border:1px solid var(--border);border-left:4px solid ${color};border-radius:12px;padding:14px 16px;margin-bottom:10px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;min-height:64px;transition:background 150ms ease">
            <div style="flex:1;min-width:0">
              <div style="font-size:15px;font-weight:700;color:var(--navy);margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${b.service_name || 'Service'}</div>
              <div style="font-size:13px;color:var(--gray)">${b.scheduled_date || ''}${toDisplayTime(b.scheduled_time) ? ' · ' + toDisplayTime(b.scheduled_time) : ''}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;margin-left:12px">
              <span style="font-size:11px;font-weight:600;color:${color};background:${color}1A;padding:3px 10px;border-radius:20px;white-space:nowrap">${ST_LABELS[b.status] || b.status}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
            </div>
          </div>`;
      });
    }

    if (past.length) {
      html += `<div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.05em;margin:16px 0 8px">History</div>`;
      past.slice(0, 5).forEach((b) => {
        const color = ST_COLORS[b.status] || '#64748B';
        html += `
          <div class="booking-pick-item" data-id="${b.id}" data-token="${b.tracking_token || ''}"
            style="background:var(--surface);border:1px solid var(--border);border-left:4px solid ${color};border-radius:12px;padding:14px 16px;margin-bottom:10px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;min-height:64px;transition:background 150ms ease">
            <div style="flex:1;min-width:0">
              <div style="font-size:15px;font-weight:700;color:var(--navy);margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${b.service_name || 'Service'}</div>
              <div style="font-size:13px;color:var(--gray)">${b.scheduled_date || ''}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;margin-left:12px">
              <span style="font-size:11px;font-weight:600;color:${color};background:${color}1A;padding:3px 10px;border-radius:20px;white-space:nowrap">${ST_LABELS[b.status] || b.status}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
            </div>
          </div>`;
      });
    }

    listEl.innerHTML = html;
    listEl.querySelectorAll('.booking-pick-item').forEach((item) => {
      item.addEventListener('click', () => {
        window.appState.bookingId = item.dataset.id;
        window.appState.trackingToken = item.dataset.token || null;
        renderTracking();
      });
    });
  } catch (e) {
    listEl.innerHTML = `<div style="text-align:center;padding:32px 0;color:var(--red-text);font-size:13px">Could not load bookings. Try again.</div>`;
  }
}

async function renderTracking() {
  const screen = document.querySelector('[data-screen="tracking"]');
  if (!screen) return;

  const _renderSeq = ++_trackingRenderSeq;
  cleanupTracking();

  const { bookingId } = window.appState;

  if (!bookingId) {
    return renderTrackingPicker(screen);
  }

  const ref = bookingRef(bookingId);

  // Screen is 100dvh flex-column with no padding/animation (see CSS override for [data-screen="tracking"].active)
  screen.innerHTML = `
    <!-- Header -->
    <div style="flex-shrink:0;display:flex;align-items:center;justify-content:space-between;padding:0 16px;height:52px;background:var(--white);border-bottom:1px solid var(--border)">
      <div style="font-size:18px;font-weight:700;color:var(--navy)">Live Tracking</div>
      <button id="change-booking-btn" style="background:none;border:none;font-size:13px;color:var(--blue-text);cursor:pointer;font-weight:600;font-family:inherit;padding:8px 0;display:flex;align-items:center;gap:4px">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
        Change booking
      </button>
    </div>

    <!-- Status bar -->
    <div style="flex-shrink:0;display:flex;align-items:center;gap:8px;padding:9px 16px;background:var(--white);border-bottom:1px solid var(--border-lt)">
      <div id="status-dot" style="width:8px;height:8px;border-radius:50%;background:var(--blue-dark);flex-shrink:0;transition:background 0.3s"></div>
      <span id="status-text" style="font-size:13px;font-weight:600;color:var(--navy)">Loading booking...</span>
      <span id="status-finish" style="margin-left:auto;font-size:13px;font-weight:700;color:var(--navy);white-space:nowrap"></span>
    </div>

    <!-- The map and the panel below it each take HALF the space under the
         status bar - the matching flex:1 on both is the whole fix. The map
         used to be the only thing that grew, so it got "everything the panel
         does not need", and the panel's content is a fixed ~224px: the taller
         the phone the bigger the map. Measured at 63% of the screen on a 14
         and 65% on a 14 Plus (2026-09-25); Diego's report was "el mapa queda
         muy grande, no se puede ver nada mas". It lands at 43-45% on every
         size now.
         min-height keeps it a usable map on a short screen. There is no
         max-height: the 50/50 split already caps it at half, and a cap that
         never binds reads like it is the thing doing the work. -->
    <!-- aria-hidden: a canvas of map tiles is not readable, and a screen
         reader landing in it finds an unlabelled blank. What it conveys
         lives in #map-alt below, kept in sync and announced when it
         changes (audit point 15). -->
    <div id="tracking-map" style="flex:1;min-height:30dvh;display:block" aria-hidden="true" role="presentation"></div>
    <p id="map-alt" class="sr-only">Live map. Waiting for the mechanic position.</p>

    <!-- Bottom panel. overflow-y:auto because the screen itself is
         height:100dvh; overflow:hidden - Leaflet needs a container of a known
         size, so the SCREEN cannot scroll. Without this the panel is simply
         clipped and everything past the fold, buttons included, is
         unreachable.
         flex:1 and not flex-shrink:0: it takes the other half, so there is
         no dead gap on a tall phone. min-height:0 is what
         makes the scroll work at all - a flex item defaults to
         min-height:auto, refuses to shrink under its content, and pushes the
         buttons out of the screen instead of scrolling them. -->
    <div style="flex:1;min-height:0;overflow-y:auto;background:var(--white);border-top:1px solid var(--border)">
      <div id="mechanic-card" style="display:flex;align-items:center;gap:12px;padding:11px 16px;border-bottom:1px solid var(--border-lt)">
        <div id="mechanic-avatar" style="width:40px;height:40px;background:var(--blue-lt);border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:15px;font-weight:700;color:var(--blue-text)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" stroke-width="1.8"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
        </div>
        <!-- Label over name, and no third line. It used to be the name over a
             services-and-rating pair, which falls back to the literal
             "Dr. Bike Sydney" for a mechanic with neither - so a brand new
             mechanic read as "Diego / Dr. Bike Sydney" stacked, which is what
             Diego saw and called out (2026-09-26): the company name under the
             person's name says nothing the client did not already know. The
             services and rating still exist, on the profile the chevron
             opens. -->
        <div style="min-width:0;flex:1">
          <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:var(--gray-lt)">Your mechanic</div>
          <div id="mechanic-name" style="font-size:16px;font-weight:700;color:var(--navy);line-height:1.15">Not assigned yet</div>
        </div>
        <svg id="mechanic-card-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--gray-lt)" stroke-width="2.5" style="display:none;flex-shrink:0"><polyline points="9 18 15 12 9 6"/></svg>
      </div>

      <!-- Arrival time as the headline. It used to be one cramped line on the
           right of the card - "ETA 05:55 pm · 1876 min · 1889.2 km by road" -
           where the three numbers competed and none of them won. The time is
           the only one the client is actually waiting for. -->
      <div style="padding:11px 16px 12px;border-bottom:1px solid var(--border-lt)">
        <div id="eta-label" style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:var(--gray-lt);display:none">ETA</div>
        <div id="eta-time" style="font-size:27px;font-weight:800;color:var(--navy);line-height:1.1;display:none"></div>
        <div id="eta-text" style="font-size:12.5px;color:var(--gray);margin-top:3px">Waiting for a mechanic</div>
      </div>

      <!-- The code the client reads out at the door. Soft red on a pink
           ground, not the app's blue: it is the one thing on this screen the
           client has to DO something with, and it was getting lost in a row
           of blue notices. --><div id="arrival-pin-badge" style="display:none;margin:10px 16px 0;border-radius:12px;padding:11px 14px;text-align:center;background:var(--red-lt);border:1px solid var(--red-edge)">
        <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:var(--red-text)">Your arrival code</div>
        <div id="arrival-pin-value" style="font-size:29px;font-weight:800;letter-spacing:0.14em;line-height:1.2;color:var(--red-text)">----</div>
        <div style="font-size:11px;color:var(--red-text);opacity:0.85">Read this to your mechanic when they arrive</div>
      </div>
      <div style="display:flex;gap:4px;padding:10px 16px">
        ${['Confirmed', 'En Route', 'Arrived', 'Done']
          .map(
            (s, i) =>
              `<div id="step-${i}" style="flex:1;padding:5px 2px;text-align:center;font-size:11px;font-weight:700;border-radius:6px;background:var(--border-lt);color:var(--gray-lt);transition:all 0.3s">${s}</div>`
          )
          .join('')}
      </div>
      <div style="display:flex;gap:8px;padding:0 16px calc(12px + var(--bottom-nav-h))">
        <button id="message-btn" style="flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:11px 8px;background:var(--white);border:1.5px solid var(--border);border-radius:10px;font-size:13px;font-weight:600;color:var(--navy);cursor:pointer;font-family:inherit">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          Message
        </button>
        <button id="share-tracking-btn" style="flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:11px 8px;background:var(--white);border:1.5px solid var(--border);border-radius:10px;font-size:13px;font-weight:600;color:var(--navy);cursor:pointer;font-family:inherit">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
          Share link
        </button>
      </div>
    </div>
    ${createBottomNav('tracking')}
  `;

  screen.querySelector('#share-tracking-btn')?.addEventListener('click', shareTrackingLink);
  screen.querySelector('#change-booking-btn')?.addEventListener('click', () => {
    window.appState.bookingId = null;
    window.appState.trackingToken = null;
    renderTrackingPicker(screen);
  });

  await loadLeaflet();
  if (_renderSeq !== _trackingRenderSeq || !screen.classList.contains('active')) return;

  const SYDNEY_DEFAULT = [-33.8688, 151.2093];
  const CITY_SPEED_KMH = 30;

  // Set explicit pixel height on map container before Leaflet reads dimensions.
  // flex:1 can return 0 in some browsers/timing; explicit px is always reliable.
  //
  // This overrides the flex layout above, so it - not the CSS - is what
  // actually decides how big the map is. It used to size the map as
  // "everything the bottom panel does not need", measuring the panel through
  // `mapEl.nextElementSibling`. That is NOT the panel: the sr-only <p id="map-alt">
  // sits between them (it was added later, for audit point 15). So the height it
  // measured was ~0, the map took the whole screen minus the bars, and the
  // buttons ended up below the fold - 698px of map on an 844px iPhone, 83% of
  // the screen, measured against production on 2026-09-25.
  //
  // It takes a fixed share of the viewport now and measures nothing. Nothing to
  // go stale when
  // the panel's content changes, and no sibling to quietly stop being the
  // panel: whatever the panel ends up holding, it scrolls inside its own box.
  const mapEl = screen.querySelector('#tracking-map');
  const topH = 89; // header(52) + status bar(37)
  const navH = 56; // bottom nav (position:fixed)
  const available = Math.max(280, window.innerHeight - topH - navH);
  const mapH = Math.max(140, Math.round(available * 0.45));
  mapEl.style.height = mapH + 'px';
  mapEl.style.flex = 'none';

  // ── Init map ──────────────────────────────────────────────────────────────
  const map = window.L.map('tracking-map', {
    zoomControl: false,
    attributionControl: false,
    scrollWheelZoom: false,
  });
  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map);
  map.setView(SYDNEY_DEFAULT, 14);
  _trackingMap = map;
  requestAnimationFrame(() => map.invalidateSize({ animate: false }));

  const clientIcon = window.L.divIcon({
    className: '',
    html: `<div style="width:32px;height:32px;background:var(--blue);border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:3px solid var(--white);box-shadow:0 2px 8px rgba(0,0,0,0.5)"></div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 32],
  });
  const mechIcon = window.L.divIcon({
    className: '',
    html: `<div style="width:40px;height:40px;background:var(--green);border-radius:50%;border:3px solid var(--white);display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.5)"><svg width="20" height="14" viewBox="0 0 24 16" fill="white"><rect x="0" y="3" width="16" height="13" rx="1"/><path d="M16 6h5l3 4v6h-8V6z"/><circle cx="5" cy="16" r="3" fill="white"/><circle cx="19" cy="16" r="3" fill="white"/></svg></div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20],
  });

  let clientCoords = SYDNEY_DEFAULT;
  const clientMarker = window.L.marker(clientCoords, { icon: clientIcon })
    .bindPopup('Your location')
    .addTo(map);
  // Mechanic marker not added until real GPS coordinates arrive (avoids showing default Sydney pin)
  _mechanicMarker = null;

  // ── ETA updater ───────────────────────────────────────────────────────────
  // Set once a real driving route has been drawn, so a slower straight-line
  // repaint cannot overwrite a true number with a guess.
  let _routeShown = false;
  let _routeFitted = false;

  // "1876 min" is a true number nobody reads as "31 hours". Minutes up to an
  // hour, then hours - with the minutes kept while they still tell you
  // something, and dropped once the number is long enough that they do not.
  function formatRideTime(min) {
    if (!Number.isFinite(min) || min < 1) return '';
    const m = Math.round(min);
    if (m < 60) return `${m} ${translateValue('min')}`;
    const h = Math.floor(m / 60);
    const rest = m % 60;
    if (h < 10 && rest) return `${h} ${translateValue('h')} ${rest} ${translateValue('min')}`;
    return `${h} ${translateValue('h')}`;
  }

  // The time goes in its own big line; everything else is the small print
  // under it. setEtaMessage() below is the same block with no time - "waiting
  // for a mechanic" has no clock to show.
  function paintETA({ minutes, km, byRoad }) {
    const el = screen.querySelector('#eta-text');
    const timeEl = screen.querySelector('#eta-time');
    const labelEl = screen.querySelector('#eta-label');
    if (!el) return;
    const eta = new Date(Date.now() + minutes * 60000);
    const etaStr = eta.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
    const distance = km === null || km === undefined ? '' : ` \u00b7 ${km.toFixed(1)} km`;
    if (labelEl) labelEl.style.display = 'block';
    if (timeEl) {
      timeEl.style.display = 'block';
      timeEl.textContent = byRoad ? etaStr : `~${etaStr}`;
    }
    // "by road" against "straight line" is not decoration. One of these numbers
    // is a real driving time and the other is a guess, and the client is
    // entitled to know which one they are looking at.
    el.textContent = byRoad
      ? `${formatRideTime(minutes)}${distance} ${translateValue('by road')}`
      : `${distance.replace(' \u00b7 ', '')} ${translateValue('straight line')}`.trim();
    // The map's text equivalent. Polite: the mechanic moving is not an
    // interruption, and this repaints every few seconds.
    describeMap(
      `${translateValue('Mechanic on the way')}. ${minutes} ${translateValue('min')}${distance}.`
    );
  }

  // A message where the time would be: no clock, no label, just the sentence.
  function setEtaMessage(msg) {
    const timeEl = screen.querySelector('#eta-time');
    const labelEl = screen.querySelector('#eta-label');
    const el = screen.querySelector('#eta-text');
    if (timeEl) timeEl.style.display = 'none';
    if (labelEl) labelEl.style.display = 'none';
    if (el) el.textContent = msg;
  }

  // Keeps #map-alt in step with the map, and says it once when it changes.
  // Guarded on the text actually being different: this runs on every position
  // update, and a screen reader repeating the same sentence every few seconds
  // is worse than silence.
  let _lastMapAlt = '';
  function describeMap(text) {
    const alt = screen.querySelector('#map-alt');
    if (!alt || text === _lastMapAlt) return;
    _lastMapAlt = text;
    alt.textContent = text;
    announce(text);
  }

  function updateETA(mechCoords) {
    if (_routeShown) return;
    const distKm = haversineKm(mechCoords, clientCoords);
    if (distKm < 0.1) {
      setEtaMessage(translateValue('Mechanic is right outside!'));
      describeMap(translateValue('Mechanic is right outside!'));
      return;
    }
    paintETA({
      minutes: Math.max(1, Math.round((distKm / CITY_SPEED_KMH) * 60)),
      km: distKm,
      byRoad: false,
    });
  }

  // ── Status updater ────────────────────────────────────────────────────────
  // Once the mechanic is there: when the job should be done (Diego,
  // 26-oct-2026), worked out by public-track from when he started plus the
  // service's longest duration. Blank before he arrives and once it is done.
  function applyFinish(b) {
    const el = screen.querySelector('#status-finish');
    if (!el) return;
    const iso = b?.estimated_finish_at;
    const hhmm = iso
      ? new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Australia/Sydney',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(new Date(iso))
      : '';
    el.textContent = hhmm
      ? translateValue('Done around FINISH').replace('FINISH', toDisplayTime(hhmm))
      : '';
  }

  function applyStatus(status) {
    const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.confirmed;
    const dot = screen.querySelector('#status-dot');
    const text = screen.querySelector('#status-text');
    if (dot) dot.style.background = cfg.dot;
    if (text) text.textContent = cfg.label;
    // Progress bar highlight
    const stepMap = {
      pending: -1,
      confirmed: 0,
      enroute: 1,
      en_route: 1,
      in_progress: 2,
      inprogress: 2,
      arrived: 2,
      completed: 3,
    };
    const activeStep = stepMap[status] ?? 0;
    for (let i = 0; i <= 3; i++) {
      const el = screen.querySelector(`#step-${i}`);
      if (!el) continue;
      const done = i < activeStep;
      const live = i === activeStep;
      // Green only at the end: green on step 0 would say the whole job was
      // finished the moment it was confirmed.
      const liveColour = i === 3 ? 'var(--green)' : 'var(--blue)';
      el.style.background = live ? liveColour : done ? 'var(--blue-dark)' : 'var(--surface)';
      el.style.color = done || live ? '#fff' : 'var(--gray)';
      el.style.opacity = done ? '0.72' : '1';
      // The pulse marks the step in progress, and stops by itself when the next
      // one starts - only one step is ever `live`. Not on Done: that one is
      // over, not in progress, and a finished job that keeps blinking reads as
      // something still owed.
      el.classList.toggle('track-step--live', live && i !== 3);
    }
  }

  // ── Load booking via server-side API (bypasses RLS, includes mechanic_location) ──
  const trackingToken = window.appState.trackingToken;

  async function pollBooking() {
    try {
      const resp = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'public-track', tracking_token: trackingToken }),
      });
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  // The pin is the address the job was BOOKED for, never the phone's GPS.
  //
  // This used to call getCurrentPosition and recentre the map on whatever it
  // returned - the comment even said "always use device location, not geocoded
  // address". That is backwards: the mechanic is going to the booking address,
  // not to wherever the client happens to be standing. Diego booked Curl Curl
  // from Hamilton Island and the map flew to Hamilton Island.
  //
  // It also cost a location-permission prompt for no benefit at all. The
  // coordinates come from the booking row (address_lat/address_lng), which
  // public-track already returns.

  const booking = await pollBooking();
  if (_renderSeq !== _trackingRenderSeq) return;

  if (booking) {
    applyStatus(booking.status || 'confirmed');
    applyFinish(booking);

    const lat = Number(booking.address_lat);
    const lng = Number(booking.address_lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      clientCoords = [lat, lng];
      clientMarker.setLatLng(clientCoords);
      map.setView(clientCoords, 14);
      map.invalidateSize({ animate: false });
    }

    // Show assigned mechanic as soon as one has accepted the job (mechanic_id set)
    if (booking.mechanic_id && booking.mechanic_profile?.name) {
      const p = booking.mechanic_profile;
      const nameEl = screen.querySelector('#mechanic-name');
      const avatarEl = screen.querySelector('#mechanic-avatar');
      if (nameEl) nameEl.textContent = p.name.split(' ')[0];
      // Assigned, but not necessarily moving yet. updateETA overwrites this
      // the moment a real position arrives.
      if (!_mechanicMarker) setEtaMessage(translateValue('Assigned to your booking'));
      if (avatarEl) {
        if (p.photo_url) {
          avatarEl.innerHTML = `<img src="${escapeHtml(p.photo_url)}" alt="${escapeHtml(p.name)}" style="width:100%;height:100%;border-radius:50%;object-fit:cover">`;
          avatarEl.style.background = 'transparent';
        } else {
          const initials = p.name
            .split(' ')
            .slice(0, 2)
            .map((w) => w[0])
            .join('')
            .toUpperCase();
          avatarEl.innerHTML = '';
          avatarEl.textContent = initials;
          avatarEl.style.fontSize = '15px';
        }
      }
      const cardEl = screen.querySelector('#mechanic-card');
      const chevronEl = screen.querySelector('#mechanic-card-chevron');
      if (chevronEl) chevronEl.style.display = 'block';
      if (cardEl) {
        cardEl.style.cursor = 'pointer';
        cardEl.addEventListener('click', () => openMechanicProfile(p, booking, screen));
      }
      // Show the arrival PIN only before the mechanic has arrived - once they're
      // in progress/done, it's already served its purpose.
      const preArrival = ['confirmed', 'enroute', 'en_route'].includes(booking.status);
      if (booking.arrival_pin && preArrival) {
        const pinBadge = screen.querySelector('#arrival-pin-badge');
        const pinValue = screen.querySelector('#arrival-pin-value');
        if (pinValue) pinValue.textContent = booking.arrival_pin;
        if (pinBadge) pinBadge.style.display = 'block';
        // Showing this badge grows the panel by ~40px. There used to be a
        // recalculation of the map height here to make room for it, because
        // the panel could not scroll and the extra 40px pushed the
        // Message/Share buttons behind the fixed bottom nav.
        //
        // It is gone for two reasons. It never worked - it re-used the same
        // `bottomPanel` that was really the sr-only <p>, so it recomputed the
        // same wrong number. And it is no longer needed: the panel scrolls
        // inside its own box now, so it absorbs its own content.
      }
    }

    // Place mechanic marker only if coordinates are valid (within 150km of Sydney)
    if (booking.mechanic_location?.lat && booking.mechanic_location?.lng) {
      const mc = [booking.mechanic_location.lat, booking.mechanic_location.lng];
      const distFromSydney = haversineKm(mc, SYDNEY_DEFAULT);
      if (distFromSydney < 150) {
        if (!_mechanicMarker)
          _mechanicMarker = window.L.marker(mc, { icon: mechIcon })
            .bindPopup('Your mechanic')
            .addTo(map);
        else _mechanicMarker.setLatLng(mc);
        updateETA(mc);
        if (_trackingMap) _trackingMap.panTo(mc, { animate: true, duration: 1 });
      }
    }

    screen
      .querySelector('#message-btn')
      ?.addEventListener('click', () => openClientChat(bookingId, screen));
  } else {
    applyStatus('confirmed');
    screen
      .querySelector('#message-btn')
      ?.addEventListener('click', () => openClientChat(bookingId, screen));
  }

  // ── The road between the two pins ─────────────────────────────────────────
  // Diego: "cuando estaba en ruta tampoco vio ni una ruta ni un tiempo ni
  // nada... se debe ver el camino hacia el mechanico y la ubicacion del
  // mechanico". He was right - nothing ever drew one. Routing has to happen on
  // the server (the CSP does not whitelist the router's host), so this asks
  // /api/auth for the geometry and draws what comes back.
  let _routeLine = null;

  async function refreshRoute() {
    if (!trackingToken || !_trackingMap) return;
    try {
      const resp = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'track-route', tracking_token: trackingToken }),
      });
      if (!resp.ok) return;
      const { route } = await resp.json();
      // No route is a normal answer - not en route yet, address never geocoded,
      // router down. The map keeps its markers and the straight-line estimate
      // rather than showing the client a failure.
      if (!route?.coordinates?.length) return;

      if (_routeLine) _routeLine.setLatLngs(route.coordinates);
      else
        _routeLine = window.L.polyline(route.coordinates, {
          // Coloured from CSS rather than an option, so the line follows the
          // design tokens instead of pinning another hex into this file.
          className: 'track-route-line',
          weight: 5,
          lineJoin: 'round',
          lineCap: 'round',
        }).addTo(_trackingMap);

      _routeShown = true;
      paintETA({ minutes: route.minutes, km: route.km, byRoad: true });

      // Frame the whole trip once. Re-fitting on every refresh would fight the
      // client every time they panned or zoomed the map themselves.
      if (!_routeFitted) {
        _routeFitted = true;
        _trackingMap.fitBounds(_routeLine.getBounds(), { padding: [40, 40], maxZoom: 15 });
      }
    } catch (e) {
      console.warn('[tracking] could not draw the route:', e.message);
    }
  }

  // Straight away, then about once a minute. The line barely changes between
  // ticks and the router is a free service - asking at the 5s cadence of the
  // status poll would be abusive for no gain.
  refreshRoute();
  const routeInterval = setInterval(refreshRoute, 45000);

  // ── Real-time: Supabase Realtime subscription (Uber-style push, no polling) ──
  // Subscribe to mechanic_locations changes for instant map updates
  let realtimeChannel = null;
  let lastMechId = booking?.mechanic_location?.mechanic_id || null;

  function applyMechLocation(lat, lng) {
    if (!lat || !lng) return;
    const mc = [lat, lng];
    if (haversineKm(mc, SYDNEY_DEFAULT) > 150) return;
    if (!_mechanicMarker)
      _mechanicMarker = window.L.marker(mc, { icon: mechIcon })
        .bindPopup('Your mechanic')
        .addTo(map);
    else _mechanicMarker.setLatLng(mc);
    updateETA(mc);
    if (_trackingMap) _trackingMap.panTo(mc, { animate: true, duration: 0.8 });
  }

  function subscribeRealtime(mechId) {
    if (realtimeChannel) sb.removeChannel(realtimeChannel);
    realtimeChannel = sb
      .channel(`mech-loc-${mechId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'mechanic_locations',
          filter: `mechanic_id=eq.${mechId}`,
        },
        (payload) => {
          if (payload.new?.lat && payload.new?.lng)
            applyMechLocation(payload.new.lat, payload.new.lng);
        }
      )
      .subscribe();
  }

  if (lastMechId) subscribeRealtime(lastMechId);

  // ── Fallback poll every 5s (catches status changes + location when realtime not subscribed) ──
  let lastStatus = booking?.status;
  const pollInterval = setInterval(async () => {
    if (!screen.classList.contains('active')) {
      clearInterval(pollInterval);
      return;
    }
    const updated = await pollBooking();
    if (!updated) return;
    if (updated.status !== lastStatus) {
      applyStatus(updated.status);
      lastStatus = updated.status;
    }
    applyFinish(updated);
    // Subscribe to realtime once mechanic_id becomes known
    const newMechId = updated.mechanic_location?.mechanic_id;
    if (newMechId && newMechId !== lastMechId) {
      lastMechId = newMechId;
      subscribeRealtime(newMechId);
    }
    // If realtime not subscribed yet, update from poll
    if (!realtimeChannel || !lastMechId) {
      if (updated.mechanic_location?.lat && updated.mechanic_location?.lng) {
        applyMechLocation(updated.mechanic_location.lat, updated.mechanic_location.lng);
      }
    }
  }, 5000);

  const prev = _unsubTracking;
  _unsubTracking = () => {
    if (prev) prev();
    clearInterval(pollInterval);
    clearInterval(routeInterval);
    if (realtimeChannel) sb.removeChannel(realtimeChannel);
  };
}

// ── Mechanic profile panel (tap "Your Mechanic" bar for details) ────────────
// The textContent/innerHTML round-trip this used to do escapes &, <, > but
// NOT quotes - safe for text nodes, but every call site here that uses it
// inside an attribute (src="...", value="...", data-*="...") was still
// breakout-able via a plain double-quote. Explicit replace matches the esc()
// implementations already used correctly in mechanic.js/admin.js.
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMiniStars(rating) {
  return Array.from({ length: 5 }, (_, i) => (i < rating ? '★' : '☆')).join('');
}

function renderReviewSection(booking) {
  if (booking.status !== 'completed') return '';
  if (booking.client_rating) {
    return `
    <div style="border-top:1px solid var(--border);padding:16px 20px">
      <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.04em;margin-bottom:8px">Your review</div>
      <div style="font-size:18px;color:var(--amber-bright);letter-spacing:2px">${renderMiniStars(booking.client_rating)}</div>
      ${booking.client_review ? `<div style="font-size:13px;color:var(--gray);margin-top:6px;line-height:1.5">"${escapeHtml(booking.client_review)}"</div>` : ''}
    </div>`;
  }
  return `
    <div style="border-top:1px solid var(--border);padding:16px 20px">
      <button data-rate-booking-id="${booking.id}" class="rate-mechanic-btn" style="width:100%;background:var(--amber-bright);color:var(--white);border:none;border-radius:10px;padding:12px;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit">⭐ Rate this mechanic</button>
    </div>`;
}

function renderMechanicTrackRecord(p) {
  if (!p.reviews || !p.reviews.length) return '';
  return `
    <div style="border-top:1px solid var(--border);padding:16px 20px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.04em">Client reviews</div>
        ${p.rating ? `<div style="font-size:13px;color:var(--amber-bright);font-weight:700">★ ${p.rating}</div>` : ''}
      </div>
      <div style="display:flex;flex-direction:column;gap:12px">
        ${p.reviews
          .map(
            (r) => `
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px">
              <span style="font-size:13px;font-weight:600;color:var(--navy)">${escapeHtml(r.client_name)}</span>
              ${r.rating ? `<span style="color:var(--amber-bright);font-size:13px">${renderMiniStars(r.rating)}</span>` : ''}
            </div>
            <p style="font-size:13px;color:var(--gray);line-height:1.5;margin:0">"${escapeHtml(r.comment)}"</p>
          </div>`
          )
          .join('')}
      </div>
    </div>`;
}

function wireRateMechanicButtons(root) {
  root.querySelectorAll('.rate-mechanic-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.appState.bookingId = btn.dataset.rateBookingId;
      router.navigate('review');
    });
  });
}

function openMechanicProfile(p, booking, screen) {
  screen.querySelector('#mechanic-profile-panel')?.remove();
  // In the client's language: Admin translates the bio on save (bio_es /
  // bio_zh), and until it has, the English one.
  const lang = getLang();
  const bio = (lang === 'es' && p.bio_es) || (lang === 'zh' && p.bio_zh) || p.bio || '';

  const initials = p.name
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
  const avatarHTML = p.photo_url
    ? `<img src="${escapeHtml(p.photo_url)}" alt="${escapeHtml(p.name)}" style="width:88px;height:88px;border-radius:50%;object-fit:cover;border:3px solid var(--white);box-shadow:0 2px 8px rgba(0,0,0,0.15)">`
    : `<div style="width:88px;height:88px;border-radius:50%;background:var(--blue-lt);border:3px solid var(--white);box-shadow:0 2px 8px rgba(0,0,0,0.15);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;color:var(--blue-text)">${escapeHtml(initials)}</div>`;

  const statParts = [];
  if (p.jobs_completed > 0)
    statParts.push(
      `<div style="text-align:center"><div style="font-size:18px;font-weight:800;color:var(--navy)">${p.jobs_completed}</div><div style="font-size:11px;color:var(--gray)">Jobs done</div></div>`
    );
  if (p.rating)
    statParts.push(
      `<div style="text-align:center"><div style="font-size:18px;font-weight:800;color:var(--navy)">★ ${p.rating}</div><div style="font-size:11px;color:var(--gray)">Rating</div></div>`
    );

  const panel = document.createElement('div');
  panel.id = 'mechanic-profile-panel';
  panel.style.cssText =
    'position:absolute;inset:0;background:#fff;display:flex;flex-direction:column;z-index:2000';
  panel.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;padding:0 12px;height:52px;border-bottom:1px solid var(--border);flex-shrink:0;background:var(--white)">
      <button id="close-mech-profile-btn" style="background:none;border:none;cursor:pointer;padding:8px;display:flex;align-items:center;color:var(--gray)" aria-label="Close">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
      </button>
      <span style="font-size:15px;font-weight:700;color:var(--navy)">Mechanic profile</span>
    </div>
    <div style="flex:1;overflow-y:auto">
      <div style="height:84px;width:100%;background:var(--blue-lt)"></div>
      <div style="display:flex;justify-content:center;margin-top:-44px">${avatarHTML}</div>
      <div style="text-align:center;padding:10px 20px 0">
        <div style="font-size:18px;font-weight:700;color:var(--navy)">${escapeHtml(p.name)}</div>
        <div style="font-size:13px;color:var(--gray);margin-top:2px">Dr. Bike Mobile Mechanic</div>
        ${bio ? `<div style="font-size:13px;color:var(--gray);margin-top:10px;line-height:1.5">${escapeHtml(bio)}</div>` : ''}
      </div>
      ${statParts.length ? `<div style="display:flex;justify-content:center;gap:32px;padding:16px 20px">${statParts.join('')}</div>` : ''}
      <div style="display:flex;gap:8px;padding:16px 20px">
        <a href="tel:+61433963250" style="flex:1;text-align:center;background:var(--blue);color:var(--white);padding:12px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none">📞 Call</a>
        <a href="https://wa.me/61433963250" style="flex:1;text-align:center;background:var(--wa);color:var(--white);padding:12px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none">💬 WhatsApp</a>
      </div>
      ${renderMechanicTrackRecord(p)}
      ${renderReviewSection(booking)}
    </div>
  `;
  screen.style.position = 'relative';
  screen.appendChild(panel);
  wireRateMechanicButtons(panel);

  // Leaflet's panes use a high z-index and bleed through overlays - hide the map while open
  const trackMapEl = screen.querySelector('#tracking-map');
  if (trackMapEl) trackMapEl.style.visibility = 'hidden';

  panel.querySelector('#close-mech-profile-btn').addEventListener('click', () => {
    panel.remove();
    if (trackMapEl) trackMapEl.style.visibility = 'visible';
    _trackingMap?.invalidateSize?.({ animate: false });
  });
}

// ── Client Chat (in-app, writes to job_messages) ─────────────────────────────
let _clientChatChannel = null;

function openClientChat(bookingId, screen) {
  let panel = screen.querySelector('#client-chat-panel');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'client-chat-panel';
    panel.style.cssText =
      'position:absolute;inset:0;background:#fff;display:flex;flex-direction:column;z-index:2000';
    panel.innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;padding:0 12px 0 6px;height:56px;border-bottom:1px solid var(--border);flex-shrink:0;background:var(--white)">
        <button id="close-chat-btn" style="background:none;border:none;cursor:pointer;padding:8px;display:flex;align-items:center;color:var(--gray)" aria-label="Close chat">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <div style="width:38px;height:38px;border-radius:50%;background:var(--blue-dark);display:flex;align-items:center;justify-content:center;color:var(--white);flex-shrink:0"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg></div>
        <div style="min-width:0;flex:1">
          <div style="font-size:15px;font-weight:700;color:var(--navy)">Your mechanic</div>
          <div style="display:flex;align-items:center;gap:5px;font-size:13px;color:var(--green-text)"><span style="width:7px;height:7px;border-radius:50%;background:var(--green);display:inline-block"></span>Online now</div>
        </div>
      </div>
      <div id="client-chat-msgs" style="flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:8px;background:var(--surface)"></div>
      <div style="display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--border);flex-shrink:0;background:var(--white)">
        <input id="client-chat-inp" style="flex:1;padding:10px 14px;border:1.5px solid var(--border);border-radius:20px;font-family:inherit;font-size:15px;outline:none;color:var(--navy);background:var(--white)" placeholder="Type a message..." aria-label="Type a message" maxlength="500">
        <button id="client-chat-send" style="background:var(--blue);color:var(--white);border:none;border-radius:50%;width:40px;height:40px;flex-shrink:0;cursor:pointer;display:flex;align-items:center;justify-content:center">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
        </button>
      </div>
    `;
    screen.style.position = 'relative';
    screen.appendChild(panel);

    panel.querySelector('#close-chat-btn').addEventListener('click', () => {
      panel.remove();
      const tm = screen.querySelector('#tracking-map');
      if (tm) tm.style.visibility = 'visible';
      _trackingMap?.invalidateSize?.({ animate: false });
      if (_clientChatChannel) {
        sb.removeChannel(_clientChatChannel);
        _clientChatChannel = null;
      }
    });

    const inp = panel.querySelector('#client-chat-inp');
    const sendBtn = panel.querySelector('#client-chat-send');

    async function sendMsg() {
      const text = inp.value.trim();
      if (!text) return;
      inp.value = '';
      try {
        const {
          data: { session },
        } = await sb.auth.getSession();
        if (!session?.user) throw new Error('Please sign in to send a message.');
        const resp = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            role: 'client-message-send',
            booking_id: bookingId,
            access_token: session.access_token,
            client_id: session.user.id,
            message: text,
          }),
        });
        if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error);
        // The realtime subscription below normally echoes this back as an
        // INSERT event, but appending it directly here means the message
        // shows up immediately even if that channel is slow or drops it.
        const msgs = panel.querySelector('#client-chat-msgs');
        if (msgs) {
          msgs.querySelector('[data-empty]')?.remove();
          appendClientMsg(
            { sender_role: 'client', message: text, created_at: new Date().toISOString() },
            msgs,
            true
          );
        }
      } catch (e) {
        showToast('Message failed to send', 'error');
        inp.value = text;
      }
    }
    sendBtn.addEventListener('click', sendMsg);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMsg();
      }
    });
  }

  panel.style.display = 'flex';

  // Hide the Leaflet map behind the chat (its panes use high z-index and bleed through).
  const trackMapEl = screen.querySelector('#tracking-map');
  if (trackMapEl) trackMapEl.style.visibility = 'hidden';

  // Load existing messages
  (async () => {
    const msgs = panel.querySelector('#client-chat-msgs');
    msgs.innerHTML =
      '<div style="text-align:center;font-size:13px;color:var(--gray);padding:20px">Loading messages...</div>';
    let data = [];
    try {
      const {
        data: { session },
      } = await sb.auth.getSession();
      if (session?.user) {
        const resp = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            role: 'client-messages',
            booking_id: bookingId,
            access_token: session.access_token,
            client_id: session.user.id,
          }),
        });
        if (resp.ok) data = await resp.json();
      }
    } catch {}
    msgs.innerHTML = '';
    if (!data?.length) {
      msgs.innerHTML =
        '<div data-empty style="text-align:center;padding:40px 20px;color:var(--gray);margin:auto"><div style="font-size:40px;margin-bottom:10px">💬</div><div style="font-size:15px;font-weight:600;color:var(--navy)">No messages yet</div><div style="font-size:13px;margin-top:4px">Send a message to your mechanic</div></div>';
    } else {
      data.forEach((m) => appendClientMsg(m, msgs, false));
    }
    msgs.scrollTop = msgs.scrollHeight;
  })();

  // Realtime subscription
  if (_clientChatChannel) sb.removeChannel(_clientChatChannel);
  _clientChatChannel = sb
    .channel(`client-chat-${bookingId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'job_messages',
        filter: `booking_id=eq.${bookingId}`,
      },
      async (payload) => {
        const msg = await signClientChatPhoto(payload.new, bookingId);
        const msgs = panel.querySelector('#client-chat-msgs');
        if (msgs) {
          msgs.querySelector('[data-empty]')?.remove();
          appendClientMsg(msg, msgs, true);
        }
      }
    )
    .subscribe();
}

// A chat photo in the private bucket arrives over realtime as a reference,
// `[PHOTO:job-photos-private/...]`, because realtime hands over the raw row
// (api/_job-photos.js). The API read above signs on the way out; this does the
// same for the one message realtime delivers.
async function signClientChatPhoto(msg, bookingId) {
  const ref = msg?.message?.match(/^\[PHOTO:(job-photos-private\/.*)\]$/)?.[1];
  if (!ref) return msg;
  try {
    const {
      data: { session },
    } = await sb.auth.getSession();
    const resp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'photo-sign',
        booking_id: bookingId,
        refs: [ref],
        access_token: session?.access_token,
        client_id: session?.user?.id,
      }),
    });
    const url = resp.ok ? (await resp.json()).urls?.[0] : null;
    if (url) return { ...msg, message: `[PHOTO:${url}]` };
  } catch (e) {
    console.warn('Could not sign chat photo:', e.message);
  }
  return { ...msg, message: translateValue('Photo unavailable') };
}

function appendClientMsg(msg, container, scroll) {
  const isClient = msg.sender_role === 'client';
  const wrap = document.createElement('div');
  wrap.style.cssText = `display:flex;flex-direction:column;align-items:${isClient ? 'flex-end' : 'flex-start'};gap:2px`;
  const bubble = document.createElement('div');
  bubble.style.cssText = `max-width:75%;padding:9px 13px;border-radius:${isClient ? '18px 18px 4px 18px' : '18px 18px 18px 4px'};font-size:15px;line-height:1.4;word-break:break-word;background:${isClient ? '#2563EB' : '#fff'};color:${isClient ? '#fff' : '#0D1F3C'};border:${isClient ? 'none' : '1px solid #E2E8F0'}`;
  const photoMatch = msg.message?.match(/^\[PHOTO:(.*)\]$/);
  if (photoMatch && /^https?:\/\//i.test(photoMatch[1])) {
    const img = document.createElement('img');
    img.src = photoMatch[1];
    img.alt = 'Photo';
    img.style.cssText = 'max-width:200px;border-radius:10px;display:block;cursor:pointer';
    img.addEventListener('click', () => window.open(photoMatch[1], '_blank'));
    bubble.style.padding = '4px';
    bubble.appendChild(img);
  } else {
    bubble.textContent = msg.message;
  }
  const time = document.createElement('div');
  time.style.cssText = 'font-size:11px;color:var(--gray-lt)';
  time.textContent = new Date(msg.created_at).toLocaleTimeString(dateLocale(), {
    hour: '2-digit',
    minute: '2-digit',
  });
  wrap.appendChild(bubble);
  wrap.appendChild(time);
  container.appendChild(wrap);
  if (scroll) container.scrollTop = container.scrollHeight;
}

// ── Review ────────────────────────────────────────────────────────────────────
async function shareTrackingLink() {
  const bookingId = window.appState.bookingId;
  if (!bookingId) {
    showToast('No active booking.');
    return;
  }
  let token = window.appState.trackingToken;
  if (!token) {
    try {
      const { data } = await sb
        .from('bookings')
        .select('tracking_token')
        .eq('id', bookingId)
        .single();
      token = data?.tracking_token || null;
    } catch {}
  }
  const url =
    window.location.origin + '/track.html' + (token ? '?token=' + token : '?id=' + bookingId);
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Track my Dr. Bike service', url });
    } else {
      await navigator.clipboard.writeText(url);
      showToast('Tracking link copied!');
    }
  } catch (e) {
    try {
      await navigator.clipboard.writeText(url);
      showToast('Tracking link copied!');
    } catch {}
  }
}

function compressImageToBase64(file, maxPx = 1920, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.naturalWidth,
        h = img.naturalHeight;
      if (w > maxPx || h > maxPx) {
        if (w >= h) {
          h = Math.round((h * maxPx) / w);
          w = maxPx;
        } else {
          w = Math.round((w * maxPx) / h);
          h = maxPx;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = reject;
    img.src = url;
  });
}

async function renderReview() {
  const screen = document.querySelector('[data-screen="review"]');
  if (!screen) return;

  let currentRating = 0;
  let reviewPhotoFile = null;
  const { bookingId } = window.appState;

  screen.innerHTML = `
    ${createHeader('Review Service', true, '#home')}
    <div class="review-prompt">
      <div class="review-icon">
        <img src="images/logo-db.png" alt="Dr. Bike Sydney" height="40" style="width:auto;display:block;margin:0 auto">
      </div>
      <p class="review-question">How was your experience?<br>We'd love to hear your feedback.</p>
    </div>
    <div class="star-row" id="star-row" role="group" aria-label="Rate your experience">
      ${[1, 2, 3, 4, 5]
        .map(
          (i) => `
        <button class="star-btn" data-value="${i}" type="button" aria-label="${i} star${i > 1 ? 's' : ''}">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--color-primary)" stroke-width="1.5">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
          </svg>
        </button>`
        )
        .join('')}
    </div>
    <div class="review-field">
      <textarea id="review-comment" class="review-textarea" placeholder="Tell us about your experience..." maxlength="500" rows="4"></textarea>
      <div class="char-counter"><span id="char-count">0</span>/500</div>
    </div>
    <div style="margin:0 24px 16px">
      <div style="font-size:11px;font-weight:600;color:var(--gray);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px">Add a photo <span style="font-weight:400;text-transform:none;letter-spacing:0;color:var(--gray-lt)">(optional)</span></div>
      <label id="review-photo-label" style="display:flex;align-items:center;gap:10px;height:56px;padding:0 14px;border:1.5px dashed var(--border);border-radius:10px;cursor:pointer;background:var(--surface)">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--gray-lt)" stroke-width="1.5" stroke-linecap="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
        <span id="review-photo-txt" style="font-size:13px;color:var(--gray)">Tap to add a photo (optional)</span>
        <input type="file" accept="image/*" capture="environment" id="review-photo-inp" style="display:none">
      </label>
      <div id="review-photo-preview" style="display:none;margin-top:10px;position:relative;width:80px;height:80px">
        <img id="review-photo-img" style="width:80px;height:80px;object-fit:cover;border-radius:10px;display:block" alt="Your photo">
        <button type="button" id="review-photo-remove" aria-label="Remove photo" style="position:absolute;top:4px;right:4px;background:rgba(0,0,0,0.55);border:none;border-radius:50%;width:22px;height:22px;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--white)" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <label id="review-photo-web" style="display:none;align-items:flex-start;gap:10px;margin-top:12px;min-height:44px;cursor:pointer">
        <input type="checkbox" id="review-photo-web-ok" style="width:20px;height:20px;margin:2px 0 0;flex-shrink:0;accent-color:var(--color-primary)">
        <span style="display:flex;flex-direction:column;gap:2px">
          <span style="font-size:14px;color:var(--navy)">Dr. Bike Sydney can show this photo on its website</span>
          <span style="font-size:12px;color:var(--gray)">Optional. You can ask us to remove it anytime.</span>
        </span>
      </label>
    </div>
    <div id="review-error" class="booking-error" hidden></div>
    <button class="btn btn--primary btn--full" id="submit-review-btn">Submit Review</button>
    <button class="btn btn--ghost btn--full mt-3" id="skip-btn">Maybe Later</button>
    ${createBottomNav('home')}
  `;

  const stars = [...screen.querySelectorAll('.star-btn')];

  function highlight(n) {
    stars.forEach((star, i) => {
      star.querySelector('svg').style.fill = i < n ? 'var(--color-primary)' : 'none';
      star.classList.toggle('star-btn--active', i < n);
    });
  }

  stars.forEach((star) => {
    star.addEventListener('mouseenter', () => highlight(Number(star.dataset.value)));
    star.addEventListener('mouseleave', () => highlight(currentRating));
    star.addEventListener('click', () => {
      currentRating = Number(star.dataset.value);
      highlight(currentRating);
    });
  });

  const textarea = screen.querySelector('#review-comment');
  const counter = screen.querySelector('#char-count');
  textarea.addEventListener('input', () => {
    counter.textContent = textarea.value.length;
  });

  screen.querySelector('#review-photo-inp').addEventListener('change', function () {
    if (!this.files[0]) return;
    reviewPhotoFile = this.files[0];
    const previewUrl = URL.createObjectURL(reviewPhotoFile);
    screen.querySelector('#review-photo-img').src = previewUrl;
    screen.querySelector('#review-photo-preview').style.display = 'block';
    screen.querySelector('#review-photo-txt').textContent = 'Photo selected — tap to change';
    const lbl = screen.querySelector('#review-photo-label');
    lbl.style.borderColor = 'var(--color-primary)';
    lbl.style.background = 'var(--blue-lt)';
    // The website question only makes sense once there is a photo to ask
    // about. Unticked by default: using it is opt-in, never assumed.
    screen.querySelector('#review-photo-web').style.display = 'flex';
  });

  screen.querySelector('#review-photo-remove').addEventListener('click', function (e) {
    e.preventDefault();
    reviewPhotoFile = null;
    screen.querySelector('#review-photo-preview').style.display = 'none';
    screen.querySelector('#review-photo-inp').value = '';
    screen.querySelector('#review-photo-txt').textContent = 'Tap to add a photo (optional)';
    const lbl = screen.querySelector('#review-photo-label');
    lbl.style.borderColor = 'var(--border)';
    lbl.style.background = 'var(--surface)';
    screen.querySelector('#review-photo-web').style.display = 'none';
    screen.querySelector('#review-photo-web-ok').checked = false;
  });

  screen.querySelector('#submit-review-btn').addEventListener('click', async () => {
    const btn = screen.querySelector('#submit-review-btn');
    const errEl = screen.querySelector('#review-error');
    if (!currentRating) {
      errEl.textContent = 'Please select a rating.';
      errEl.hidden = false;
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Submitting...';
    errEl.hidden = true;
    try {
      let photoBase64 = null;
      let photoThumbBase64 = null;
      if (reviewPhotoFile) {
        btn.textContent = 'Uploading photo...';
        photoBase64 = await compressImageToBase64(reviewPhotoFile);
        // A 400px copy for the Admin > Photos tile (api/_job-photos.js
        // thumbPathOf). Optional: without it the tile loads the full photo.
        photoThumbBase64 = await compressImageToBase64(reviewPhotoFile, 400, 0.8).catch(() => null);
      }
      await submitReview(
        bookingId || 'demo',
        currentRating,
        textarea.value.trim(),
        photoBase64,
        window._pendingReviewToken || '',
        !!photoBase64 && screen.querySelector('#review-photo-web-ok').checked,
        photoThumbBase64
      );
    } catch (e) {
      errEl.textContent = translateValue(e.message || 'Could not submit review. Please try again.');
      errEl.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Submit Review';
      return;
    }
    // And the second half of what he reported: "desde el celular tuve que
    // cerrar la pagina y volver a abrirla para ver el comentario. si aparece
    // pero no es automatico". The home screen was already drawn when the review
    // was sent, so nobody had asked for the data again. Re-rendering on the way
    // out is what makes it appear by itself.
    const thankYou = (message) =>
      showCelebration({
        emoji: '\u2B50',
        title: translateValue('Thanks for your feedback!'),
        message: translateValue(message),
        onClose: () => {
          // Refill the home page's reviews grid. It is an inline module in
          // index.html that ran once at page load, which is why the review only
          // showed up after closing and reopening the app.
          try {
            window.drbikeReloadReviews?.();
          } catch (e) {
            console.warn('[review] could not refresh the reviews list:', e.message);
          }
        },
      });

    // Every client who rates gets the Google ask, whatever the stars. Until
    // 3-nov-2026 only a 5 did, and Google's review policy forbids exactly that
    // ("selectively solicit positive reviews") - a profile caught at it can
    // lose its reviews. The landing's review modal already asked everyone.
    // A low rating also gets the way to the 14-day guarantee: that client may
    // still have a bike to fix.
    const low = currentRating <= 3;
    screen.innerHTML = `
        <div style="padding:48px 24px;text-align:center">
          ${low ? '' : `<div style="font-size:48px;margin-bottom:16px">${'&#11088;'.repeat(currentRating)}</div>`}
          <h2 style="font-size:24px;font-weight:800;color:var(--color-text);margin-bottom:8px">${currentRating === 5 ? 'Thanks for the 5 stars!' : low ? 'Thanks for telling us' : 'Thanks for your feedback!'}</h2>
          ${
            low
              ? `<p style="font-size:15px;color:var(--color-text-secondary);line-height:1.6;margin-bottom:16px">We're sorry it wasn't a great experience. If something we fixed isn't right, it's covered by our 14-day guarantee.</p>
          <a href="/claims.html" style="display:flex;align-items:center;justify-content:center;min-height:48px;max-width:280px;margin:0 auto 28px;border:1.5px solid var(--border);border-radius:10px;text-decoration:none;font-weight:600;font-size:15px;color:var(--navy)">Report a problem</a>`
              : ''
          }
          <p style="font-size:15px;color:var(--color-text-secondary);line-height:1.6;margin-bottom:28px">
            Would you mind leaving a quick Google review? It helps other Sydney cyclists find us.
          </p>
          <div style="display:flex;flex-direction:column;gap:12px;max-width:280px;margin:0 auto">
            <a id="google-review-link" href="https://www.google.com.au/maps/place/Dr.+Bike+Sydney/@-33.8472348,150.602314,80533m/data=!3m1!1e3!4m8!3m7!1s0x6762fdefebf19285:0x52872725f8bdca88!8m2!3d-33.8482439!4d150.9319747!9m1!1b1!16s%2Fg%2F11nq1s1k4b" target="_blank" rel="noopener"
              style="display:flex;align-items:center;justify-content:center;gap:10px;background:var(--white);border:2px solid var(--border);border-radius:10px;padding:14px 20px;text-decoration:none;font-weight:600;font-size:15px;color:var(--gray)">
              <svg width="18" height="18" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
              Leave a Google Review
            </a>
            <a id="fb-share-link" href="https://www.facebook.com/drbikesydney" target="_blank" rel="noopener"
              style="display:flex;align-items:center;justify-content:center;gap:10px;background:#1877F2;border-radius:10px;padding:14px 20px;text-decoration:none;font-weight:600;font-size:15px;color:var(--white)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="var(--white)"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
              Share on Facebook
            </a>
            <button id="review-skip-home-btn" style="background:transparent;border:none;color:var(--color-text-secondary);font-size:13px;cursor:pointer;padding:8px">
              Skip — back to home
            </button>
          </div>
        </div>
      `;
    screen.querySelector('#google-review-link').addEventListener('click', () => {
      if (window.gtag) gtag('event', 'review_click', { platform: 'google' });
    });
    screen.querySelector('#fb-share-link').addEventListener('click', () => {
      if (window.gtag) gtag('event', 'review_click', { platform: 'facebook' });
    });
    screen
      .querySelector('#review-skip-home-btn')
      .addEventListener('click', () => router.navigate('home'));
    // No celebration over a low rating. The reviews grid still needs the
    // refresh thankYou() would have done on close.
    if (low) {
      try {
        window.drbikeReloadReviews?.();
      } catch (e) {
        console.warn('[review] could not refresh the reviews list:', e.message);
      }
      return;
    }
    thankYou('Would you share it on Google too? It helps other Sydney cyclists find us.');
  });

  screen.querySelector('#skip-btn').addEventListener('click', () => router.navigate('home'));
}

// ── Login ─────────────────────────────────────────────────────────────────────
async function renderLogin() {
  const screen = document.querySelector('[data-screen="login"]');
  if (!screen) return;

  const isSignup = _loginMode === 'signup';
  const isReset = _loginMode === 'reset';
  const eyeOpen = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
  const eyeClosed = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`;

  screen.innerHTML = `
    <div class="login-wrap">
      <div class="login-logo" style="letter-spacing:-0.3px;font-size:24px">
        <img src="images/logo-db.png" alt="Dr. Bike Sydney" height="32" style="width:auto;display:block">
        <span>Dr. <span style="color:var(--blue-text)">Bike</span> Sydney</span>
      </div>
      <p style="text-align:center;font-size:13px;font-weight:600;color:var(--blue-text);margin:0 0 12px">Healthy bikes, happy riders</p>
      <h2 class="login-title">${isReset ? 'Reset Password' : isSignup ? 'Create Account' : 'Welcome Back!'}</h2>
      <p class="login-sub text-secondary text-center">${isReset ? "Enter your email and we'll send you a reset link" : isSignup ? 'Join Dr. Bike Sydney' : 'Login to your account'}</p>
      ${
        isReset
          ? ''
          : `<button type="button" id="google-btn" class="google-btn" style="width:100%;padding:14px;min-height:48px;background:var(--white);border-radius:10px;color:var(--navy);font-size:15px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:16px">
        <svg width="20" height="20" viewBox="0 0 24 24">
          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
          <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
        </svg>
        Continue with Google
      </button>
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
        <div style="flex:1;height:1px;background:var(--color-border)"></div>
        <span style="color:var(--color-text-secondary);font-size:13px">or</span>
        <div style="flex:1;height:1px;background:var(--color-border)"></div>
      </div>`
      }
      <form class="login-form" id="login-form" novalidate>
        ${isSignup ? `<div class="form-field"><input type="text" id="login-name" class="form-input" placeholder="Full Name" aria-label="Full Name" autocomplete="name"></div>` : ''}
        <div class="form-field">
          <input type="email" id="login-email" class="form-input" placeholder="your@email.com" aria-label="Email address" autocomplete="email">
        </div>
        ${
          isReset
            ? ''
            : `<div class="form-field form-field--password">
          <input type="password" id="login-password" class="form-input" placeholder="Password" aria-label="Password" autocomplete="${isSignup ? 'new-password' : 'current-password'}">
          <button type="button" class="password-toggle" id="pwd-toggle" aria-label="Toggle password visibility">
            <span id="eye-icon">${eyeOpen}</span>
          </button>
        </div>`
        }
        ${!isSignup && !isReset ? `<div class="forgot-wrap" style="gap:14px"><button type="button" class="btn btn--ghost forgot-link" id="forgot-email-btn">Forgot your email?</button><button type="button" class="btn btn--ghost forgot-link" id="forgot-btn">Forgot Password?</button></div>` : ''}
        <div id="login-error" class="booking-error" hidden></div>
        <div id="login-info" class="booking-success" hidden></div>
        <button type="submit" class="btn btn--primary btn--full mt-4" id="login-submit">${isReset ? 'Send reset link' : isSignup ? 'Create Account' : 'Login'}</button>
      </form>
      <div class="login-footer">
        ${
          isReset
            ? `<button class="link-btn" id="toggle-mode">Back to sign in</button>`
            : isSignup
              ? `Already have an account? <button class="link-btn" id="toggle-mode">Sign in</button>`
              : `Don't have an account? <button class="link-btn" id="toggle-mode">Sign up</button>`
        }
      </div>
      ${
        isReset
          ? `<div style="text-align:center;margin-top:14px">
        <a href="https://wa.me/61433963250?text=${encodeURIComponent("Hi Dr. Bike! I can't remember which email I used to sign up - can you help me find my account?")}" target="_blank" rel="noopener" style="font-size:13px;color:var(--color-text-secondary)">Don't remember your email either? <span style="color:var(--blue-text);font-weight:600">WhatsApp us</span></a>
      </div>`
          : ''
      }
    </div>
    ${createBottomNav('profile')}
  `;

  const googleBtn = screen.querySelector('#google-btn');

  const pwdInput = screen.querySelector('#login-password');
  const eyeEl = screen.querySelector('#eye-icon');
  screen.querySelector('#pwd-toggle')?.addEventListener('click', () => {
    const show = pwdInput.type === 'password';
    pwdInput.type = show ? 'text' : 'password';
    eyeEl.innerHTML = show ? eyeClosed : eyeOpen;
  });

  screen.querySelector('#toggle-mode').addEventListener('click', () => {
    _loginMode = isReset ? 'signin' : _loginMode === 'signin' ? 'signup' : 'signin';
    renderLogin();
  });

  screen.querySelector('#forgot-btn')?.addEventListener('click', () => {
    _loginMode = 'reset';
    renderLogin();
  });

  // "I forgot which email I used." An address cannot be reset, only recalled,
  // so this asks for the phone on the account and texts the masked address
  // back. It never appears on screen: otherwise anyone could type numbers into
  // a form and harvest addresses.
  screen.querySelector('#forgot-email-btn')?.addEventListener('click', async () => {
    const phone = await confirmDialog({
      title: 'Forgot your email?',
      message:
        'Enter the mobile number on your account and we will text you the email you signed up with.',
      confirmLabel: 'Send it to me',
      cancelLabel: 'Cancel',
      prompt: { id: 'recover-phone', type: 'tel', placeholder: '0400 000 000' },
    });
    if (!phone) return;
    try {
      await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'recover-email', phone, lang: getLang() }),
      });
    } catch (e) {
      /* the message below is deliberately the same either way */
    }
    // Always the same answer, registered or not - the server works the same
    // way, and saying "no account with that number" would confirm to a
    // stranger which numbers are on file.
    showToast('If that number has an account, we just texted you the email', 'success');
  });

  googleBtn?.addEventListener('click', async () => {
    const errEl = screen.querySelector('#login-error');
    errEl.hidden = true;
    try {
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin + '/index.html' },
      });
      if (error) throw error;
    } catch (e) {
      errEl.textContent = translateValue(e.message || 'Google login failed. Please try again.');
      errEl.hidden = false;
    }
  });

  screen.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = screen.querySelector('#login-submit');
    const errEl = screen.querySelector('#login-error');
    const infoEl = screen.querySelector('#login-info');
    const email = screen.querySelector('#login-email').value.trim();
    errEl.hidden = true;
    infoEl.hidden = true;

    if (isReset) {
      if (!email) {
        errEl.textContent = 'Please enter your email.';
        errEl.hidden = false;
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Sending...';
      try {
        const resp = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: 'request-password-reset', email, lang: getLang() }),
        });
        if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error);
        renderResetSent(email);
      } catch (err) {
        errEl.textContent = translateValue(
          err.message || 'Could not send reset link. Please try again.'
        );
        errEl.hidden = false;
        btn.disabled = false;
        btn.textContent = 'Send reset link';
      }
      return;
    }

    const password = screen.querySelector('#login-password').value;
    const name = isSignup ? screen.querySelector('#login-name')?.value.trim() || '' : '';

    if (!email || !password) {
      errEl.textContent = 'Please fill in all fields.';
      errEl.hidden = false;
      return;
    }

    btn.disabled = true;
    btn.textContent = isSignup ? 'Creating account...' : 'Logging in...';

    try {
      if (isSignup) {
        await signUp(email, password, name);
        if (window.gtag) gtag('event', 'sign_up', { method: 'email' });
        if (window.fbq) fbq('track', 'Lead');
        showToast('Account created! Check your email to verify.', 'success');
      } else {
        await signIn(email, password);
        if (window.gtag) gtag('event', 'login', { method: 'email' });
        showToast('Welcome back!', 'success');
        _loginMode = 'signin';
        // Back to the booking they were sending us to sign in for, if any.
        goAfterLogin();
        return;
      }
      // Sign-up has no session until the email is verified, so there is
      // nothing to go back TO yet - sending them to the summary would just
      // bounce off the same check and land them back here.
      _loginMode = 'signin';
      router.navigate('home');
    } catch (err) {
      errEl.textContent = translateValue(err.message || 'Authentication failed. Please try again.');
      errEl.hidden = false;
      btn.disabled = false;
      btn.textContent = isSignup ? 'Create Account' : 'Login';
    }
  });
}

// ── Password reset: "check your email" confirmation ─────────────────────────
function renderResetSent(email) {
  const screen = document.querySelector('[data-screen="login"]');
  if (!screen) return;
  const mailIcon = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M3 7l9 6 9-6"></path></svg>`;

  screen.innerHTML = `
    <div class="login-wrap">
      <div class="reset-sent-icon">${mailIcon}</div>
      <h2 class="login-title" style="text-align:center">Check your email</h2>
      <p class="login-sub text-secondary text-center">We sent a password reset link to <strong style="color:var(--color-text)">${escapeHtml(email)}</strong></p>
      <p class="login-sub text-secondary text-center" style="margin-top:-8px">It can take a minute to arrive.</p>
      <button type="button" class="btn btn--secondary btn--full mt-4" id="resend-reset-btn">Resend email</button>
      <div class="login-footer">
        <button class="link-btn" id="back-to-signin-btn">Back to sign in</button>
      </div>
      <div style="text-align:center;margin-top:14px">
        <a href="https://wa.me/61433963250?text=${encodeURIComponent("Hi Dr. Bike! I can't remember which email I used to sign up - can you help me find my account?")}" target="_blank" rel="noopener" style="font-size:13px;color:var(--color-text-secondary)">Don't remember your email either? <span style="color:var(--blue-text);font-weight:600">WhatsApp us</span></a>
      </div>
    </div>
    ${createBottomNav('profile')}
  `;

  screen.querySelector('#back-to-signin-btn').addEventListener('click', () => {
    _loginMode = 'signin';
    renderLogin();
  });

  const resendBtn = screen.querySelector('#resend-reset-btn');
  resendBtn.addEventListener('click', async () => {
    resendBtn.disabled = true;
    resendBtn.textContent = 'Sending...';
    try {
      const resp = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'request-password-reset', email, lang: getLang() }),
      });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error);
      resendBtn.textContent = 'Link sent';
    } catch (err) {
      resendBtn.disabled = false;
      resendBtn.textContent = 'Resend email';
      showToast(
        translateValue(err.message || 'Could not send reset link. Please try again.'),
        'error'
      );
    }
  });
}

// ── Password recovery: Supabase redirects here with a recovery session and
// fires PASSWORD_RECOVERY instead of SIGNED_IN. Prompt for a new password
// rather than dropping the user on Home still holding their old one.
function promptNewPassword() {
  document.getElementById('reset-pw-modal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'reset-pw-modal';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:5000;display:flex;align-items:center;justify-content:center;padding:20px';
  modal.innerHTML = `
    <div style="background:var(--white);border-radius:16px;padding:24px;width:100%;max-width:360px">
      <div style="font-weight:700;color:var(--navy);font-size:15px;margin-bottom:6px">Set a new password</div>
      <div style="font-size:13px;color:var(--gray);margin-bottom:16px">Choose a new password for your account.</div>
      <input id="reset-pw-inp" type="password" placeholder="New password" aria-label="New password" autocomplete="new-password"
        style="width:100%;box-sizing:border-box;padding:12px 14px;font-size:15px;border:1.5px solid var(--border);border-radius:10px;font-family:inherit;margin-bottom:10px">
      <div id="reset-pw-err" style="display:none;color:var(--red-text);font-size:13px;margin-bottom:10px"></div>
      <button id="reset-pw-btn" class="btn btn--primary btn--full">Update password</button>
    </div>
  `;
  document.body.appendChild(modal);
  translateScreen(modal); // outside [data-screen], not covered by the router's auto-translate observer
  const inp = modal.querySelector('#reset-pw-inp');
  inp.focus();
  const errEl = modal.querySelector('#reset-pw-err');
  const btn = modal.querySelector('#reset-pw-btn');

  async function submit() {
    const password = inp.value;
    if (password.length < 6) {
      errEl.textContent = 'Password must be at least 6 characters.';
      errEl.style.display = 'block';
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Updating...';
    try {
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      modal.remove();
      showToast('Password updated - you are signed in.', 'success');
      router.navigate('home');
    } catch (e) {
      errEl.textContent = translateValue(
        e.message || 'Could not update password. Please try again.'
      );
      errEl.style.display = 'block';
      btn.disabled = false;
      btn.textContent = 'Update password';
    }
  }
  btn.addEventListener('click', submit);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
}

// ── My Bookings ───────────────────────────────────────────────────────────────
// ── Keeping the bookings list honest ─────────────────────────────────────────
// Diego, moving between the mechanic app and the client app during a real job:
// "apreto boton en ruta pero en la seccion booking de la spa sigue el servicio
// en confirmed... actualice la pagina y ahora aparece en ruta".
//
// He was right, and the cause was plain: this file subscribed to
// mechanic_locations and to the job chat, and to NOTHING on `bookings`. The
// list had no way of learning the status had moved. Only a reload could.
//
// Three ways in, because each covers a case the others miss:
//   - realtime, for the screen sitting open while the mechanic taps En route;
//   - coming back to the tab, which is exactly what Diego was doing;
//   - a slow poll, because realtime needs `bookings` to be in the
//     supabase_realtime publication, and that is a database setting no deploy
//     can guarantee (see scripts/enable-realtime-bookings.sql).
let _bookingsLiveChannel = null;
let _bookingsLiveTimer = null;

function stopBookingsLive() {
  if (_bookingsLiveChannel) {
    sb.removeChannel(_bookingsLiveChannel);
    _bookingsLiveChannel = null;
  }
  if (_bookingsLiveTimer) {
    clearInterval(_bookingsLiveTimer);
    _bookingsLiveTimer = null;
  }
}

// Never redraw the list out from under an open sheet: the client would be
// reading their booking and have it yanked away mid-sentence.
function bookingsCanRefresh() {
  return (
    router.current === 'my-bookings' && !document.hidden && !document.getElementById('detail-panel')
  );
}

function refreshBookingsIfIdle() {
  if (bookingsCanRefresh()) renderMyBookings();
}

async function startBookingsLive() {
  stopBookingsLive();
  try {
    const {
      data: { session },
    } = await sb.auth.getSession();
    if (!session) return; // a guest has no rows to watch
    _bookingsLiveChannel = sb
      .channel(`client-bookings-${session.user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'bookings',
          filter: `client_id=eq.${session.user.id}`,
        },
        refreshBookingsIfIdle
      )
      .subscribe();
  } catch (e) {
    console.warn('[bookings] realtime unavailable, falling back to polling:', e.message);
  }
  _bookingsLiveTimer = setInterval(refreshBookingsIfIdle, 30000);
}

document.addEventListener('visibilitychange', refreshBookingsIfIdle);

async function renderMyBookings() {
  const screen = document.querySelector('[data-screen="my-bookings"]');
  if (!screen) return;

  screen.innerHTML = `
    ${createHeader('My Bookings', false)}
    <div class="tabs-row">
      <button class="tab-btn${_bookingsTab === 'upcoming' ? ' active' : ''}" data-tab="upcoming">Upcoming</button>
      <button class="tab-btn${_bookingsTab === 'history' ? ' active' : ''}" data-tab="history">History</button>
    </div>
    <div id="bookings-list" class="bookings-list">
      <div class="loading-row"><div class="skeleton"></div><div class="skeleton"></div></div>
    </div>
    ${createBottomNav('my-bookings')}
  `;

  // null = not signed in, [] = signed in with none yet, throw = we could not
  // find out. Each one reads differently, and until 2026-07-28 all three
  // showed the same thing: two invented bookings.
  let allBookings;
  try {
    allBookings = await getMyBookings();
  } catch {
    screen.querySelector('#bookings-list').innerHTML = createEmptyState(
      `<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1 1l22 22"></path><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"></path><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"></path><path d="M10.71 5.05A16 16 0 0 1 22.58 9"></path><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"></path><path d="M8.53 16.11a6 6 0 0 1 6.95 0"></path><line x1="12" y1="20" x2="12.01" y2="20"></line></svg>`,
      navigator.onLine ? 'Could not load your bookings' : "You're offline",
      'Please check your connection and try again.'
    );
    translateScreen(screen);
    return;
  }
  if (allBookings === null) {
    screen.querySelector('#bookings-list').innerHTML =
      createEmptyState(
        '<div style="font-size:40px" aria-hidden="true">🔒</div>',
        'Sign in to see your bookings',
        'Your bookings will appear here'
      ) +
      '<div style="text-align:center;margin-top:4px"><a href="#login" class="btn btn--primary" style="text-decoration:none">Sign in</a></div>';
    translateScreen(screen);
    return;
  }
  const ACTIVE = new Set([
    'pending',
    'confirmed',
    'enroute',
    'en_route',
    'arrived',
    'in_progress',
    'inprogress',
  ]);
  const DONE = new Set(['completed', 'cancelled']);
  const calIcon = `<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`;

  function renderList(tab) {
    const list = screen.querySelector('#bookings-list');
    const filtered = allBookings.filter((b) =>
      tab === 'upcoming' ? ACTIVE.has(b.status) : DONE.has(b.status)
    );

    if (!filtered.length) {
      list.innerHTML = createEmptyState(
        calIcon,
        tab === 'upcoming' ? 'No upcoming bookings' : 'No booking history',
        tab === 'upcoming'
          ? 'Book your first service today!'
          : 'Completed services will appear here.'
      );
      return;
    }

    const truncatedNote =
      tab === 'history' && bookingsTruncated
        ? '<div style="text-align:center;padding:10px;font-size:12px;color:var(--gray)">Showing your most recent bookings</div>'
        : '';
    list.innerHTML = truncatedNote + filtered.map((b) => createBookingCard(b)).join('');

    list.querySelectorAll('.booking-card').forEach((card) => {
      card.style.cursor = 'pointer';
      card.addEventListener('click', () => {
        const booking = allBookings.find((b) => String(b.id) === card.dataset.bookingId);
        if (!booking) return;
        const STATUS_COLORS = {
          pending: '#B45309',
          confirmed: '#1E40AF',
          enroute: '#15803D',
          en_route: '#15803D',
          in_progress: '#15803D',
          inprogress: '#15803D',
          arrived: '#15803D',
          completed: '#64748B',
          cancelled: '#CF2020',
        };
        const STATUS_LABELS = {
          pending: 'Pending',
          confirmed: 'Confirmed',
          enroute: 'En Route',
          en_route: 'En Route',
          in_progress: 'In Progress',
          inprogress: 'In Progress',
          arrived: 'Arrived',
          completed: 'Completed',
          cancelled: 'Cancelled',
        };
        const canCancel = booking.status === 'pending' || booking.status === 'confirmed';
        const overlay = document.createElement('div');
        overlay.style.cssText =
          'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.6);display:flex;align-items:flex-end;justify-content:center';
        const sc = STATUS_COLORS[booking.status] || '#64748B';
        const sl = STATUS_LABELS[booking.status] || booking.status;
        overlay.innerHTML = `
          <div id="detail-panel" style="background:var(--white);border-radius:20px 20px 0 0;padding:24px;width:100%;max-width:480px;max-height:85vh;overflow-y:auto;box-shadow:var(--elevation-2)">
            <div style="width:36px;height:4px;background:var(--border);border-radius:4px;margin:0 auto 20px"></div>
            <div style="font-size:18px;font-weight:800;color:var(--navy);margin-bottom:4px">${escapeHtml(booking.service_name || 'Service')}</div>
            <div style="display:inline-block;font-size:11px;font-weight:600;color:${sc};background:${sc}1A;padding:3px 10px;border-radius:20px;margin-bottom:20px">${sl}</div>
            <div style="display:flex;flex-direction:column;gap:12px;margin-bottom:24px;background:var(--surface);border-radius:12px;padding:16px;border:1px solid var(--border)">
              <div style="display:flex;justify-content:space-between;font-size:15px"><span style="color:var(--gray)">Date</span><span style="font-weight:600;color:var(--navy)">${booking.scheduled_date || '--'}</span></div>
              <div style="display:flex;justify-content:space-between;font-size:15px"><span style="color:var(--gray)">Time</span><span style="font-weight:600;color:var(--navy)">${toDisplayTime(booking.scheduled_time) || '--'}</span></div>
              <div style="display:flex;justify-content:space-between;align-items:flex-start;font-size:15px"><span style="color:var(--gray)">Address</span><span style="font-weight:600;color:var(--navy);text-align:right;max-width:60%">${escapeHtml(booking.address || '--')}</span></div>
              <div style="display:flex;justify-content:space-between;font-size:15px"><span style="color:var(--gray)">Visit & diagnosis</span><span style="font-weight:600;color:var(--navy)">$${booking.callout_fee ?? 20}</span></div>
            </div>
            ${booking.status === 'cancelled' && booking.cancellation_reason ? `<div style="background:var(--red-lt);border:1px solid var(--red-edge);border-radius:12px;padding:14px 16px;margin-bottom:16px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--red-text);margin-bottom:4px">Cancellation reason</div><div style="font-size:15px;color:#7F1D1D">${escapeHtml(booking.cancellation_reason)}</div></div>` : ''}
            ${
              booking.status === 'completed' &&
              (booking.photo_before_url || booking.photo_after_url)
                ? `<div style="margin-bottom:16px">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--gray);margin-bottom:8px">Photos</div>
                    <div style="display:flex;gap:8px">
                      ${
                        booking.photo_before_url
                          ? `<a href="${escapeHtml(booking.photo_before_url)}" target="_blank" rel="noopener" style="flex:1;min-width:0;text-decoration:none">
                              <img src="${escapeHtml(booking.photo_before_url)}" alt="Before" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px;border:1px solid var(--border);display:block">
                              <div style="font-size:11px;color:var(--gray);text-align:center;margin-top:4px">Before</div>
                            </a>`
                          : ''
                      }
                      ${
                        booking.photo_after_url
                          ? `<a href="${escapeHtml(booking.photo_after_url)}" target="_blank" rel="noopener" style="flex:1;min-width:0;text-decoration:none">
                              <img src="${escapeHtml(booking.photo_after_url)}" alt="After" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px;border:1px solid var(--border);display:block">
                              <div style="font-size:11px;color:var(--gray);text-align:center;margin-top:4px">After</div>
                            </a>`
                          : ''
                      }
                    </div>
                  </div>`
                : ''
            }
            <div style="display:flex;flex-direction:column;gap:8px">
              ${booking.status === 'completed' ? '<button id="book-again-btn" class="btn btn--primary btn--full btn-press"><span aria-hidden="true">↻</span> <span>Book Again</span></button>' : ''}
              ${booking.status === 'enroute' || booking.status === 'en_route' || booking.status === 'in_progress' ? '<button id="track-live-btn" class="btn btn--primary btn--full btn-press">Track Live</button>' : ''}
              ${booking.tracking_token ? '<button id="share-track-btn" class="btn btn--secondary btn--full btn-press">Share tracking link</button>' : ''}
              ${canCancel ? '<button id="reschedule-btn" class="btn btn--secondary btn--full btn-press">Reschedule</button>' : ''}
              ${canCancel ? '<button id="cancel-booking-btn" class="btn btn--danger btn--full btn-press">Cancel booking</button>' : ''}
            </div>
            ${booking.mechanic_id ? '<div id="detail-mechanic-section"></div>' : ''}
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">
              <button id="close-detail-btn" class="btn btn--secondary btn--full">Close</button>
            </div>
          </div>
        `;
        screen.appendChild(overlay);
        overlay
          .querySelector('#close-detail-btn')
          .addEventListener('click', () => overlay.remove());
        overlay.addEventListener('click', (e) => {
          if (e.target === overlay) overlay.remove();
        });
        if (booking.mechanic_id) {
          fetch('/api/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role: 'public-track', tracking_token: booking.tracking_token }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              const p = data?.mechanic_profile;
              const sectionEl = overlay.querySelector('#detail-mechanic-section');
              if (!p?.name || !sectionEl) return;
              const initials = p.name
                .split(' ')
                .slice(0, 2)
                .map((w) => w[0])
                .join('')
                .toUpperCase();
              const avatarHTML = p.photo_url
                ? `<img src="${escapeHtml(p.photo_url)}" alt="${escapeHtml(p.name)}" style="width:44px;height:44px;border-radius:50%;object-fit:cover">`
                : `<div style="width:44px;height:44px;border-radius:50%;background:var(--blue-lt);display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;color:var(--blue-text)">${escapeHtml(initials)}</div>`;
              const metaParts = [];
              if (p.jobs_completed > 0) metaParts.push(`${p.jobs_completed} services`);
              if (p.rating) metaParts.push(`★ ${p.rating}`);
              sectionEl.style.cssText =
                'margin-top:16px;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden';
              sectionEl.innerHTML = `
                <div style="display:flex;align-items:center;gap:12px;padding:14px 16px">
                  ${avatarHTML}
                  <div style="min-width:0">
                    <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.04em">Your mechanic</div>
                    <div style="font-size:15px;font-weight:700;color:var(--navy)">${escapeHtml(p.name)}</div>
                    ${metaParts.length ? `<div style="font-size:13px;color:var(--gray)">${metaParts.join('  ·  ')}</div>` : ''}
                  </div>
                </div>
                ${renderReviewSection(booking)}
              `;
              wireRateMechanicButtons(sectionEl);
            })
            .catch(() => {});
        }
        overlay.querySelector('#book-again-btn')?.addEventListener('click', async () => {
          const btn = overlay.querySelector('#book-again-btn');
          btn.textContent = 'Loading...';
          btn.disabled = true;
          let services;
          try {
            services = await getServices();
          } catch {
            showToast('Could not load services', 'error');
            btn.innerHTML = '<span aria-hidden="true">↻</span> <span>Book Again</span>';
            btn.disabled = false;
            return;
          }
          const match = (services || []).find((s) => s.name === booking.service_name);
          if (!match) {
            showToast('That service is no longer available. Please pick a new one.', 'error');
            // Rebuild the split icon/text spans - textContent would flatten them
            // back into one node and break the i18n exact-match lookup.
            btn.innerHTML = '<span aria-hidden="true">↻</span> <span>Book Again</span>';
            btn.disabled = false;
            return;
          }
          applyServiceChange(window.appState, match);
          window.appState.location = booking.address || 'Home';
          window.appState.bikeId = null;
          window.appState.date = null;
          window.appState.time = null;
          overlay.remove();
          router.navigate('book-service');
        });
        overlay.querySelector('#track-live-btn')?.addEventListener('click', () => {
          window.appState.bookingId = booking.id;
          window.appState.trackingToken = booking.tracking_token || null;
          overlay.remove();
          router.navigate('tracking');
        });
        overlay.querySelector('#share-track-btn')?.addEventListener('click', async () => {
          const url = window.location.origin + '/track.html?token=' + booking.tracking_token;
          try {
            if (navigator.share) {
              await navigator.share({ title: 'Track my Dr. Bike service', url });
            } else {
              await navigator.clipboard.writeText(url);
              showToast('Tracking link copied!');
            }
          } catch {
            try {
              await navigator.clipboard.writeText(url);
              showToast('Tracking link copied!');
            } catch {}
          }
        });
        if (canCancel) {
          overlay.querySelector('#cancel-booking-btn').addEventListener('click', async () => {
            const {
              data: { user },
            } = await sb.auth.getUser();
            if (!user) return;
            const session = (await sb.auth.getSession()).data.session;
            if (!session) return;
            const btn = overlay.querySelector('#cancel-booking-btn');
            btn.textContent = 'Cancelling...';
            btn.disabled = true;
            const resp = await fetch('/api/auth', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                role: 'client-cancel',
                access_token: session.access_token,
                booking_id: booking.id,
                client_id: user.id,
              }),
            });
            if (!resp.ok) {
              const err = await resp.json().catch(() => ({}));
              showToast(err.error || 'Could not cancel booking.', 'error');
              btn.textContent = 'Cancel booking';
              btn.disabled = false;
              return;
            }
            booking.status = 'cancelled';
            overlay.remove();
            renderList(tab);
            showToast('Booking cancelled.');
          });

          overlay.querySelector('#reschedule-btn').addEventListener('click', () => {
            const panel = document.getElementById('detail-panel');
            const tmrw = new Date();
            tmrw.setDate(tmrw.getDate() + 1);
            const tomorrow = localDateStr(tmrw);
            panel.innerHTML = `
              <div style="font-size:18px;font-weight:700;margin-bottom:20px">📅 <span>Reschedule</span></div>
              <div style="margin-bottom:16px">
                <label for="resched-date" style="font-size:13px;color:var(--color-text-secondary);display:block;margin-bottom:6px">New date</label>
                <input id="resched-date" type="date" min="${tomorrow}" value="${escapeHtml(booking.scheduled_date || '')}"
                  style="width:100%;padding:10px;border:1px solid var(--color-border);border-radius:8px;font-size:15px;background:var(--color-bg);color:var(--color-text)">
              </div>
              <div style="margin-bottom:24px">
                <label for="resched-time" style="font-size:13px;color:var(--color-text-secondary);display:block;margin-bottom:6px">New time</label>
                <select id="resched-time" disabled style="width:100%;padding:10px;border:1px solid var(--color-border);border-radius:8px;font-size:15px;background:var(--color-bg);color:var(--color-text)">
                  <option>Loading available times...</option>
                </select>
                <div id="resched-time-err" style="display:none;font-size:13px;color:var(--color-error);margin-top:6px"></div>
              </div>
              <button id="confirm-resched-btn" class="btn btn--primary btn--full" style="margin-bottom:10px">Confirm reschedule</button>
              <button id="back-detail-btn" class="btn btn--secondary btn--full">Back</button>
            `;
            panel
              .querySelector('#back-detail-btn')
              .addEventListener('click', () => overlay.remove());

            // Real availability, same check the booking wizard uses - the old
            // fixed 8-slot list didn't know which times were actually taken.
            async function loadReschedTimes(date) {
              const timeSel = panel.querySelector('#resched-time');
              const errEl = panel.querySelector('#resched-time-err');
              if (!timeSel) return;
              errEl.style.display = 'none';
              timeSel.disabled = true;
              timeSel.innerHTML = '<option>Loading available times...</option>';
              try {
                const slots = await getAvailableSlots(date, null, booking.service_name);
                const anyAvailable = slots.some((s) => s.available);
                const lastStart = slots.find((s) => s.reason === 'long-service')?.until || '';
                // The option VALUE is the 24h time the endpoint validates
                // (`client-reschedule` rejects anything but HH:MM); the label
                // stays the 12-hour slot name the client already sees in the
                // booking wizard. Posting the label is what made every
                // reschedule fail with "Invalid time format (HH:MM)".
                timeSel.innerHTML = slots
                  .map((s) => {
                    const value = toDbTime(s.time);
                    const isCurrent = sameTime(s.time, booking.scheduled_time);
                    const why =
                      s.reason === 'long-service'
                        ? translateValue(' - latest start LASTSTART').replace(
                            'LASTSTART',
                            lastStart
                          )
                        : translateValue(' - unavailable');
                    return `<option value="${escapeHtml(value || '')}" ${!s.available ? 'disabled' : ''} ${isCurrent && s.available ? 'selected' : ''}>${escapeHtml(toDisplayTime(s.time) || s.time)}${!s.available ? why : ''}</option>`;
                  })
                  .join('');
                timeSel.disabled = !anyAvailable;
                if (lastStart && anyAvailable) {
                  errEl.textContent = translateValue(
                    'The latest start for this service is LASTSTART, due to the complexity of the job.'
                  ).replace('LASTSTART', lastStart);
                  errEl.style.display = 'block';
                }
                if (!anyAvailable) {
                  errEl.textContent = 'No times available that day - try another date.';
                  errEl.style.display = 'block';
                }
              } catch {
                timeSel.innerHTML = '<option>Could not load times</option>';
                errEl.textContent = 'Could not check availability. Try again.';
                errEl.style.display = 'block';
              }
            }
            panel
              .querySelector('#resched-date')
              .addEventListener('change', (e) => loadReschedTimes(e.target.value));
            loadReschedTimes(booking.scheduled_date || tomorrow);

            panel.querySelector('#confirm-resched-btn').addEventListener('click', async () => {
              const newDate = panel.querySelector('#resched-date').value;
              // Already 24h - the <option> values are built with toDbTime().
              // Converted again rather than trusted, so a slot the endpoint
              // would reject is caught here instead of after the round trip.
              const newTime = toDbTime(panel.querySelector('#resched-time').value);
              if (!newDate) {
                showToast('Select a date.', 'error');
                return;
              }
              if (!newTime) {
                showToast('Select a time.', 'error');
                return;
              }
              const {
                data: { user },
              } = await sb.auth.getUser();
              if (!user) return;
              const session = (await sb.auth.getSession()).data.session;
              if (!session) return;
              const btn = panel.querySelector('#confirm-resched-btn');
              btn.textContent = 'Saving...';
              btn.disabled = true;
              const resp = await fetch('/api/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  role: 'client-reschedule',
                  access_token: session.access_token,
                  booking_id: booking.id,
                  client_id: user.id,
                  scheduled_date: newDate,
                  scheduled_time: newTime,
                }),
              });
              if (!resp.ok) {
                const err = await resp.json().catch(() => ({}));
                showToast(err.error || 'Could not reschedule.', 'error');
                btn.textContent = 'Confirm reschedule';
                btn.disabled = false;
                return;
              }
              // The server's copy, not just the new time: a client's move goes
              // back to 'pending' until Diego confirms it, and the visit fee is
              // re-priced for the new day.
              const d = await resp.json().catch(() => ({}));
              Object.assign(
                booking,
                { scheduled_date: newDate, scheduled_time: newTime },
                d.booking
              );
              overlay.remove();
              renderList(tab);
              showToast('Booking rescheduled!');
            });
          });
        }
      });
    });

    if (tab === 'history') {
      list.querySelectorAll('.booking-card').forEach((card) => {
        const booking = filtered.find((b) => String(b.id) === card.dataset.bookingId);
        if (booking?.status === 'completed' && !booking.rating) {
          card.insertAdjacentHTML(
            'afterend',
            `<button class="btn btn--secondary btn--full" data-rebook style="margin-top:calc(-1 * var(--space-2))">Book Again</button>`
          );
        }
      });
      list.querySelectorAll('[data-rebook]').forEach((btn) => {
        btn.addEventListener('click', () => router.navigate('book-service'));
      });
    }
  }

  renderList(_bookingsTab);

  screen.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      screen.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      _bookingsTab = btn.dataset.tab;
      renderList(_bookingsTab);
    });
  });
}

// Converts the VAPID public key (base64url, from the server) into the raw byte
// array format pushManager.subscribe() expects.
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
}

// Requests notification permission, subscribes via the service worker's push
// manager, and saves the subscription on the client's profile so
// notifyClientOfMechanicMessage (api/auth.js) can reach them.
// Returns true only when a subscription was actually stored. Every path used
// to return undefined, so the caller could not tell "enabled" from "the user
// said no" - and it repainted the whole profile either way.
async function enablePushNotifications() {
  if (
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    showToast('Push notifications are not supported on this browser', 'error');
    return false;
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      showToast('Notification permission was not granted', 'error');
      return false;
    }
    const keyResp = await fetch('/api/auth?role=vapid-public-key');
    const { key } = await keyResp.json();
    if (!key) {
      showToast('Notifications are not set up yet - try again later', 'error');
      return false;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) return false;
    await sb
      .from('profiles')
      .update({ push_subscription: JSON.stringify(sub) })
      .eq('id', user.id);
    showToast('Notifications enabled!', 'success');
    return true;
  } catch (e) {
    showToast('Could not enable notifications: ' + e.message, 'error');
    return false;
  }
}

// ── Profile + Referral ────────────────────────────────────────────────
// The birthday campaign in api/send-cron.js has existed, been scheduled and
// been translated since before there was any way to fill this in. `profiles.
// birthday` was NULL for everyone, the cron's `.not('birthday','is',null)`
// matched zero rows, and it had therefore never sent a single email - found
// on 25-aug-2026, which was Diego's own birthday.
//
// Only the day and month are ever read (the cron splits the date and compares
// mm/dd), so the year is not asked for. It still has to go into a DATE column,
// so a sentinel year is stored. 1904 is deliberate: it is a leap year, so
// somebody born on 29 February can be saved.
const BIRTHDAY_SENTINEL_YEAR = 1904;

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

// True when today is this profile's birthday.
//
// The date comes from the DEVICE's local calendar via localDateStr, not from
// UTC - `.toISOString()` would put anyone in Sydney a day behind between
// midnight and 10am. The greeting therefore lands on the reader's own date,
// which for a birthday is the right one even if they are travelling. The
// EMAIL is a separate decision: that cron runs on the server's clock.
function isBirthdayToday(birthday) {
  if (!birthday) return false;
  const [, mm, dd] = String(birthday).split('-');
  if (!mm || !dd) return false;
  // localDateStr takes a Date - calling it bare throws, and that throw is
  // invisible: the caller is not awaited, so it becomes an unhandled
  // rejection and the greeting simply never appears.
  const [, tMm, tDd] = localDateStr(new Date()).split('-');
  return mm === tMm && dd === tDd;
}

async function renderProfile() {
  const screen = document.querySelector('[data-screen="profile"]');
  if (!screen) return;

  // On the mobile SPA, Profile is a root tab and the bottom nav is the way
  // out, so the header carries no back arrow. On landing.html the same screen
  // is a full-screen overlay AND css/main.css hides the bottom nav above
  // 768px - so with no arrow there is no visible way back at all. The browser
  // button works, because it is a hash change, but nobody should have to
  // discover that.
  const needsBack = document.body.dataset.surface === 'landing';

  // Painted before the first await, with the same header and nav the finished
  // screen uses: sb.auth.getUser() is a network round trip, and until it came
  // back this screen was an empty box. On a slow connection that is
  // indistinguishable from the app being broken.
  screen.innerHTML = `
    ${createHeader('Profile', needsBack)}
    ${createBrandLoader()}
    ${createBottomNav('profile')}
  `;

  let user = null;
  try {
    const { data } = await sb.auth.getUser();
    user = data?.user || null;
  } catch {}
  if (!user) {
    router.navigate('login');
    return;
  }

  const name = user.user_metadata?.full_name || user.email;
  const refCode = 'DBK' + (user.id || '').replace(/-/g, '').slice(0, 5).toUpperCase();

  let credits = 0,
    referralCount = 0,
    membershipStatus = null,
    membershipPlan = null,
    savedCardId = null,
    birthday = null;
  try {
    const { data: profile } = await sb
      .from('profiles')
      .select(
        'referral_code, referral_credits, referral_count, membership_status, membership_plan, membership_started_at, stripe_default_payment_method_id, birthday'
      )
      .eq('id', user.id)
      .single();
    if (profile) {
      credits = profile.referral_credits || 0;
      referralCount = profile.referral_count || 0;
      membershipStatus = profile.membership_status || null;
      membershipPlan = profile.membership_plan || null;
      savedCardId = profile.stripe_default_payment_method_id || null;
      birthday = profile.birthday || null;
      if (!profile.referral_code) {
        const { error: refCodeErr } = await sb
          .from('profiles')
          .update({ referral_code: refCode })
          .eq('id', user.id);
        if (refCodeErr)
          console.warn('[renderProfile] could not save referral_code:', refCodeErr.message);
      }
    }
  } catch {}

  // Stored as a DATE, but only the day and month are ever used - see
  // BIRTHDAY_SENTINEL_YEAR. Asking for the year would be more personal data
  // for no purpose.
  const [, bdayMmStr, bdayDdStr] = (birthday || '').split('-');
  const bdayMonth = Number(bdayMmStr) || 0;
  const bdayDay = Number(bdayDdStr) || 0;

  const shareMsg = encodeURIComponent(
    'Get $15 off your first Dr. Bike Sydney service! Use my code ' +
      refCode +
      ' at checkout. Book at https://drbikesydney.com.au'
  );

  let completedJobs = 0;
  try {
    const myBookings = await getMyBookings();
    completedJobs = (myBookings || []).filter((b) => b.status === 'completed').length;
  } catch {}
  const riderTier = getRiderTier(completedJobs);

  screen.innerHTML = `
    ${createHeader('Profile', needsBack)}
    <div class="profile-wrap">
      <div class="mechanic-avatar" style="width:72px;height:72px;margin:var(--space-6) auto var(--space-3)">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle>
        </svg>
      </div>
      <div class="fw-600 text-center">${name}</div>
      <div class="text-secondary text-sm text-center">${escapeHtml(user.email)}</div>

      <div style="background:var(--white);border:1px solid var(--border);border-radius:14px;padding:16px;margin-top:16px;box-shadow:var(--elevation-0)">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
          ${createTierBadge(riderTier, 'lg')}
          <div style="font-size:13px;color:var(--gray)"><span>${completedJobs}</span> <span>${completedJobs === 1 ? 'service completed' : 'services completed'}</span></div>
        </div>
        ${
          riderTier.nextAt
            ? `<div style="height:6px;background:var(--border-lt);border-radius:4px;overflow:hidden;margin-bottom:6px">
                 <div style="height:100%;width:${riderTier.progressPct}%;background:${riderTier.color};border-radius:4px;transition:width var(--motion-base)"></div>
               </div>
               <div style="font-size:13px;color:var(--gray)"><span>${riderTier.nextAt - completedJobs}</span> <span>${riderTier.nextAt - completedJobs === 1 ? 'more service to reach' : 'more services to reach'}</span> <span>${riderTier.nextLabel}</span></div>`
            : `<div style="font-size:13px;color:var(--gray)">You've reached our highest tier - thank you for riding with us!</div>`
        }
      </div>

      <div style="background:linear-gradient(135deg,var(--blue-dark),var(--blue2));border-radius:16px;padding:20px;margin:20px 0;text-align:center">
        <div style="font-size:11px;font-weight:700;color:rgba(255,255,255,0.7);letter-spacing:0.1em;text-transform:uppercase;margin-bottom:6px">Your referral code</div>
        <div id="ref-code-display" style="font-size:28px;font-weight:900;color:var(--white);letter-spacing:0.18em;margin-bottom:4px">${refCode}</div>
        <div style="font-size:13px;color:rgba(255,255,255,0.75);margin-bottom:16px">You and your friend each get $15 off</div>
        <div style="display:flex;gap:8px;justify-content:center">
          <button id="copy-code-btn" style="background:rgba(255,255,255,0.15);color:var(--white);border:1px solid rgba(255,255,255,0.3);border-radius:8px;padding:8px 16px;font-size:13px;font-weight:600;cursor:pointer">Copy code</button>
          <a href="https://wa.me/?text=${shareMsg}" target="_blank" style="background:var(--wa);color:var(--white);border:none;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:600;text-decoration:none;display:flex;align-items:center;gap:6px"><span aria-hidden="true">📱</span><span>Share</span></a>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:20px">
        <div style="background:var(--blue-lt);border-radius:12px;padding:16px;text-align:center;border:1px solid var(--blue-edge)">
          <div style="font-size:28px;font-weight:800;color:var(--blue-dark-text)">${referralCount}</div>
          <div style="font-size:13px;color:var(--gray);margin-top:2px;font-weight:600">Friends referred</div>
        </div>
        <div style="background:var(--green-lt);border-radius:12px;padding:16px;text-align:center;border:1px solid #BBF7D0">
          <div style="font-size:28px;font-weight:800;color:var(--green-text)">$${credits}</div>
          <div style="font-size:13px;color:var(--gray);margin-top:2px;font-weight:600">Credits earned</div>
        </div>
      </div>

      <div style="background:var(--surface);border-radius:12px;padding:16px;margin-bottom:20px;border:1px solid var(--border)">
        <div style="font-size:15px;font-weight:700;color:var(--navy);margin-bottom:10px">How it works</div>
        <div style="font-size:13px;color:var(--gray);line-height:1.8">
          1. Share your code with friends<br>
          2. They get $15 off their first service<br>
          3. You get $15 credit when they book
        </div>
      </div>

      ${
        membershipPlan &&
        membershipStatus &&
        !['cancelled', 'inactive', 'none'].includes(membershipStatus)
          ? (() => {
              const PLAN_COLORS = { basic: '#0A58CA', standard: '#2563EB', vip: '#7C3AED' };
              const planColor = PLAN_COLORS[membershipPlan] || '#2563EB';
              const planLabel = membershipPlan.charAt(0).toUpperCase() + membershipPlan.slice(1);
              const isPaused = membershipStatus === 'paused';
              const statusBadge = isPaused
                ? '<span style="background:rgba(255,255,255,0.2);color:var(--white);border-radius:20px;padding:3px 10px;font-size:11px;font-weight:700">Paused</span>'
                : '<span style="background:rgba(255,255,255,0.2);color:var(--white);border-radius:20px;padding:3px 10px;font-size:11px;font-weight:700;display:inline-flex;align-items:center;gap:5px"><span style="width:6px;height:6px;border-radius:50%;background:#4ADE80;display:inline-block"></span>Active</span>';
              return `<div style="margin-bottom:20px">
          <div style="background:linear-gradient(135deg,${planColor},var(--blue));border-radius:16px;padding:18px;color:var(--white);margin-bottom:10px;box-shadow:var(--elevation-1)">
            <div style="font-size:11px;font-weight:700;opacity:0.7;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:4px">Membership</div>
            <div style="font-size:20px;font-weight:800"><span>${planLabel}</span> <span>Plan</span></div>
            <div style="margin-top:8px">${statusBadge}</div>
          </div>
          <div style="display:flex;gap:8px">
            <button id="membership-toggle-btn" class="btn-press" style="flex:1;padding:10px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid ${isPaused ? '#15803D' : '#B45309'};color:${isPaused ? '#15803D' : '#B45309'};background:#fff">
              ${isPaused ? 'Resume membership' : 'Pause membership'}
            </button>
            <button id="membership-cancel-btn" class="btn-press" style="flex:1;padding:10px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid var(--border);color:var(--gray);background:var(--white)">Cancel</button>
          </div>
        </div>`;
            })()
          : ''
      }

      <div style="margin-bottom:20px">
        <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px">Language</div>
        <div style="display:flex;gap:8px" id="lang-switcher">
          ${LANGUAGES.map(
            (l) =>
              `<button data-lang="${l.code}" class="lang-btn" style="flex:1;padding:10px 8px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid ${l.code === getLang() ? '#2563EB' : '#E2E8F0'};background:${l.code === getLang() ? '#EFF6FF' : '#fff'};color:${l.code === getLang() ? '#2563EB' : '#475569'}">${l.label}</button>`
          ).join('')}
        </div>
      </div>

      <div style="margin-bottom:20px">
        <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px">Gift a service</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px">
          <div style="min-width:0">
            <div style="font-size:15px;font-weight:600;color:var(--navy)">🎁 <span>Send a gift card</span></div>
            <div style="font-size:13px;color:var(--gray);margin-top:2px">Any cyclist you know, delivered by email</div>
          </div>
          <button id="gift-open-btn" style="flex-shrink:0;min-height:44px;padding:0 16px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid var(--blue);color:var(--blue-text);background:var(--white);white-space:nowrap">Buy</button>
        </div>
      </div>

      <div style="margin-bottom:20px">
        <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px">Birthday</div>
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px">
          <div style="font-size:13px;color:var(--gray);margin-bottom:12px">Tell us the day and we'll send you something on it. We don't ask for the year.</div>
          <div style="display:flex;gap:8px;align-items:center">
            <select id="bday-day" aria-label="Day" style="flex:1;min-height:44px;padding:0 10px;border:1.5px solid var(--border);border-radius:8px;background:var(--white);color:var(--navy);font-size:15px;font-family:inherit">
              <option value="">${translateValue('Day')}</option>
              ${Array.from({ length: 31 }, (_, i) => i + 1)
                .map((d) => `<option value="${d}"${bdayDay === d ? ' selected' : ''}>${d}</option>`)
                .join('')}
            </select>
            <select id="bday-month" aria-label="Month" style="flex:2;min-height:44px;padding:0 10px;border:1.5px solid var(--border);border-radius:8px;background:var(--white);color:var(--navy);font-size:15px;font-family:inherit">
              <option value="">${translateValue('Month')}</option>
              ${MONTH_NAMES.map(
                (m, i) =>
                  `<option value="${i + 1}"${bdayMonth === i + 1 ? ' selected' : ''}>${translateValue(m)}</option>`
              ).join('')}
            </select>
            <button id="bday-save" style="flex-shrink:0;min-height:44px;padding:0 16px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid var(--blue);color:var(--blue-text);background:var(--white);white-space:nowrap">${translateValue('Save')}</button>
          </div>
          <div id="bday-status" style="display:${bdayDay && bdayMonth ? 'flex' : 'none'};align-items:center;gap:6px;margin-top:10px;font-size:13px;font-weight:600;color:var(--green-text)"><span aria-hidden="true">&#10003;</span><span>${translateValue('Saved')}</span></div>
        </div>
      </div>

      <div style="margin-bottom:20px">
        <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px">Payment Method</div>
        <div id="card-on-file-section" style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px">
          ${
            savedCardId
              ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
                <div style="min-width:0">
                  <div style="font-size:15px;font-weight:600;color:var(--navy)">💳 Card on file</div>
                  <div style="font-size:13px;color:var(--gray);margin-top:2px">Auto-charged when your mechanic completes a job</div>
                </div>
                <button id="remove-card-btn" style="flex-shrink:0;padding:9px 16px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid var(--red);color:var(--red-text);background:var(--white);white-space:nowrap">Remove</button>
              </div>`
              : `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
                <div style="min-width:0">
                  <div style="font-size:15px;font-weight:600;color:var(--navy)">No card saved</div>
                  <div style="font-size:13px;color:var(--gray);margin-top:2px">Save a card so your mechanic can charge you automatically instead of using EFTPOS</div>
                </div>
                <button id="add-card-btn" style="flex-shrink:0;padding:9px 16px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid var(--blue);color:var(--blue-text);background:var(--white);white-space:nowrap">Add card</button>
              </div>`
          }
        </div>
      </div>

      <div style="margin-bottom:20px">
        <div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px">Notifications</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px">
          <div style="min-width:0">
            <div style="font-size:15px;font-weight:600;color:var(--navy)">Mechanic messages</div>
            <div style="font-size:13px;color:var(--gray);margin-top:2px">Get a phone alert when your mechanic messages you</div>
          </div>
          ${
            typeof Notification !== 'undefined' && Notification.permission === 'granted'
              ? '<span style="flex-shrink:0;font-size:13px;font-weight:600;color:var(--green-text);white-space:nowrap">✓ <span>Enabled</span></span>'
              : '<button id="push-enable-btn" style="flex-shrink:0;padding:9px 16px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;border:1.5px solid var(--blue);color:var(--blue-text);background:var(--white);white-space:nowrap">Enable</button>'
          }
        </div>
      </div>

      <button class="btn btn--secondary btn--full" id="signout-btn">Sign Out</button>
      <div style="display:flex;gap:24px;justify-content:center;margin-top:24px;padding-top:20px;border-top:1px solid var(--color-border)">
        <a href="/terms.html" style="font-size:13px;color:var(--color-text-secondary);text-decoration:none">Terms &amp; Conditions</a>
        <a href="/privacy.html" style="font-size:13px;color:var(--color-text-secondary);text-decoration:none">Privacy Policy</a>
      </div>
    </div>
    ${createBottomNav('profile')}
  `;

  screen.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      // Paint the selected state immediately - the highlight used to wait for
      // the full renderProfile() round-trip (getUser + profile + bookings
      // queries), which lags well behind the instant text translation and
      // looked "stuck" until a second tap forced a re-render.
      const chosen = btn.dataset.lang;
      screen.querySelectorAll('.lang-btn').forEach((b) => {
        const active = b.dataset.lang === chosen;
        b.style.borderColor = active ? '#2563EB' : '#E2E8F0';
        b.style.background = active ? '#EFF6FF' : '#fff';
        b.style.color = active ? '#2563EB' : '#475569';
      });
      setLang(chosen);
      // Persist it on the profile too: the reminder/birthday/re-engagement
      // emails are sent by crons with no browser to ask what language this
      // client reads. Best-effort - a failure here must not block the switch.
      sb.from('profiles')
        .update({ preferred_lang: chosen })
        .eq('id', user.id)
        .then(({ error }) => {
          if (error) console.error('[lang] could not save preferred_lang:', error.message);
        });
      renderProfile();
    });
  });

  // The gift card lived only on landing.html until now - same modal, same
  // module, so the two surfaces cannot drift apart again.
  screen.querySelector('#gift-open-btn')?.addEventListener('click', openGiftCardModal);

  screen.querySelector('#bday-save')?.addEventListener('click', async () => {
    const btn = screen.querySelector('#bday-save');
    const d = Number(screen.querySelector('#bday-day').value);
    const m = Number(screen.querySelector('#bday-month').value);
    if (!d || !m) {
      showToast(translateValue('Pick a day and a month'), 'error');
      return;
    }
    // 31 April does not exist. Date rolls it over to 1 May silently, so the
    // check is explicit: build the date and see if it came back as the one
    // that was asked for.
    const probe = new Date(BIRTHDAY_SENTINEL_YEAR, m - 1, d);
    if (probe.getMonth() !== m - 1 || probe.getDate() !== d) {
      showToast(translateValue('That day does not exist in that month'), 'error');
      return;
    }
    btn.disabled = true;
    const value = `${BIRTHDAY_SENTINEL_YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const { error } = await sb.from('profiles').update({ birthday: value }).eq('id', user.id);
    btn.disabled = false;
    if (error) {
      // Not swallowed: the column is added by scripts/add-birthday-to-profiles.sql,
      // which is run by hand, so "column does not exist" is a real possibility
      // and the message is the only way anyone would find out.
      showToast(translateValue('Could not save your birthday') + ': ' + error.message, 'error');
      return;
    }
    showToast(translateValue('Saved - see you on the day'), 'success');
    // The toast was the only feedback and it disappears after 3 seconds, so
    // anyone who looked away could not tell whether the date had been stored
    // - the field looks identical either way. This mark stays.
    const status = screen.querySelector('#bday-status');
    if (status) status.style.display = 'flex';
  });

  // Changing either select means the shown date is no longer the saved one.
  ['#bday-day', '#bday-month'].forEach((sel) => {
    screen.querySelector(sel)?.addEventListener('change', () => {
      const status = screen.querySelector('#bday-status');
      if (status) status.style.display = 'none';
    });
  });

  screen.querySelector('#copy-code-btn').addEventListener('click', () => {
    navigator.clipboard
      .writeText(refCode)
      .then(() => showToast('Code copied!', 'success'))
      .catch(() => showToast(refCode + ' - copy manually', 'success'));
  });

  screen.querySelector('#signout-btn').addEventListener('click', async () => {
    await sb.auth.signOut().catch(() => {});
    showToast('Signed out successfully', 'success');
    router.navigate('home');
  });

  screen.querySelector('#add-card-btn')?.addEventListener('click', async () => {
    const section = screen.querySelector('#card-on-file-section');
    section.innerHTML = `
      <div style="background:var(--white);border:1px solid var(--border);border-radius:10px;padding:14px;margin-bottom:10px">
        <div id="new-card-element" class="card-element"></div>
      </div>
      <div id="add-card-error" class="booking-error" hidden style="margin-bottom:10px"></div>
      <div style="display:flex;gap:8px">
        <button id="add-card-cancel-btn" class="btn btn--secondary" style="flex:1">Cancel</button>
        <button id="add-card-save-btn" class="btn btn--primary" style="flex:1">Save card</button>
      </div>`;
    await createPaymentForm('new-card-element');
    section.querySelector('#add-card-cancel-btn').addEventListener('click', () => renderProfile());
    section.querySelector('#add-card-save-btn').addEventListener('click', async () => {
      const btn = section.querySelector('#add-card-save-btn');
      const errEl = section.querySelector('#add-card-error');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      errEl.hidden = true;
      try {
        const {
          data: { session },
        } = await sb.auth.getSession();
        if (!session) throw new Error('Please sign in again.');
        const setupResp = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            role: 'save-card-setup',
            access_token: session.access_token,
            client_id: session.user.id,
          }),
        });
        const setupData = await setupResp.json();
        if (!setupResp.ok) throw new Error(setupData.error || 'Could not start card setup');
        const setupIntent = await confirmCardSetup(setupData.clientSecret);
        const confirmResp = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            role: 'save-card-confirm',
            access_token: session.access_token,
            client_id: session.user.id,
            setup_intent_id: setupIntent.id,
          }),
        });
        const confirmData = await confirmResp.json();
        if (!confirmResp.ok) throw new Error(confirmData.error || 'Could not save card');
        showToast('Card saved', 'success');
        renderProfile();
      } catch (e) {
        errEl.textContent = translateValue(e.message || 'Could not save card. Please try again.');
        errEl.hidden = false;
        btn.disabled = false;
        btn.textContent = 'Save card';
      }
    });
  });

  screen.querySelector('#remove-card-btn')?.addEventListener('click', async () => {
    const btn = screen.querySelector('#remove-card-btn');
    btn.disabled = true;
    btn.textContent = 'Removing...';
    try {
      const {
        data: { session },
      } = await sb.auth.getSession();
      if (!session) throw new Error('Please sign in again.');
      await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: 'remove-card',
          access_token: session.access_token,
          client_id: session.user.id,
        }),
      });
      showToast('Card removed', 'success');
      renderProfile();
    } catch (e) {
      showToast(translateValue(e.message || 'Could not remove card'), 'error');
      btn.disabled = false;
      btn.textContent = 'Remove';
    }
  });

  screen.querySelector('#push-enable-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = translateValue('Enabling...');
    const granted = await enablePushNotifications();
    // renderProfile() ran unconditionally, and it repaints the screen as a
    // loading spinner first. So SAYING NO wiped the profile to a blank page
    // with an error toast floating over it - it read as a crash. Only the
    // success case has anything new to show.
    if (granted) {
      renderProfile();
      return;
    }
    btn.disabled = false;
    btn.textContent = translateValue('Enable');
  });

  // Membership pause/resume/cancel
  const toggleBtn = screen.querySelector('#membership-toggle-btn');
  const cancelBtn = screen.querySelector('#membership-cancel-btn');
  const isPaused = membershipStatus === 'paused';

  if (toggleBtn) {
    toggleBtn.addEventListener('click', async () => {
      toggleBtn.disabled = true;
      toggleBtn.textContent = isPaused ? 'Resuming...' : 'Pausing...';
      try {
        const {
          data: { session },
        } = await sb.auth.getSession();
        const endpoint = isPaused ? '/api/resume-subscription' : '/api/pause-subscription';
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ access_token: session?.access_token }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Failed');
        showToast(isPaused ? 'Membership resumed' : 'Membership paused', 'success');
        renderProfile();
      } catch (e) {
        showToast(translateValue(e.message || 'Something went wrong'), 'error');
        toggleBtn.disabled = false;
        toggleBtn.textContent = isPaused ? 'Resume membership' : 'Pause membership';
      }
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', async () => {
      const goAhead = await confirmDialog({
        title: 'Cancel your membership?',
        message: 'It will stay active until the end of the current billing period.',
        confirmLabel: 'Cancel membership',
        cancelLabel: 'Keep it',
        destructive: true,
      });
      if (!goAhead) return;
      cancelBtn.disabled = true;
      cancelBtn.textContent = 'Cancelling...';
      try {
        const {
          data: { session },
        } = await sb.auth.getSession();
        const resp = await fetch('/api/cancel-subscription', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ access_token: session?.access_token }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Failed');
        showToast('Membership will cancel at period end', 'success');
        renderProfile();
      } catch (e) {
        showToast(translateValue(e.message || 'Something went wrong'), 'error');
        cancelBtn.disabled = false;
        cancelBtn.textContent = 'Cancel';
      }
    });
  }
}

// ── My Bikes screen (task 1.3) ───────────────────────────────────────────────
async function renderMyBikes() {
  const screen = document.querySelector('[data-screen="my-bikes"]');
  if (!screen) return;

  // Same reason as renderProfile: two network calls run before the first line
  // of this screen's HTML exists.
  screen.innerHTML = `
    ${createHeader('My Bikes', false)}
    ${createBrandLoader()}
    ${createBottomNav('my-bikes')}
  `;

  let user = null;
  try {
    const { data } = await sb.auth.getUser();
    user = data?.user || null;
  } catch {}
  if (!user) {
    router.navigate('login');
    return;
  }

  // Service history is a Standard/VIP perk (Diego, 2026-07-22) - Basic and
  // non-members still get the bike list and Bike Health Score, just not the
  // per-service log. Fetched once here rather than per-bike-click.
  let hasHistoryAccess = false;
  try {
    const { data: profile } = await sb
      .from('profiles')
      .select('membership_plan, membership_status')
      .eq('id', user.id)
      .maybeSingle();
    hasHistoryAccess =
      ['standard', 'vip'].includes(profile?.membership_plan) &&
      profile?.membership_status === 'active';
  } catch {}

  screen.innerHTML = `
    ${createHeader('My Bikes', false)}
    <div class="profile-wrap">
      <div id="predicted-service-card" style="margin-bottom:16px"></div>
      <div id="bikes-list" style="margin-bottom:16px">
        <div style="text-align:center;padding:40px 0;color:var(--color-text-secondary)">
          <div style="width:88px;height:88px;border-radius:20px;background:var(--blue);display:flex;align-items:center;justify-content:center;margin:0 auto;opacity:0.5">
            <span style="display:inline-block;width:56px;height:38px;background-color:#fff;-webkit-mask:url('images/bike-icon.png') center/contain no-repeat;mask:url('images/bike-icon.png') center/contain no-repeat"></span>
          </div>
          <div style="margin-top:12px;font-size:15px">Loading bikes...</div>
        </div>
      </div>
      <button class="btn btn--primary btn--full" id="add-bike-btn">+ Add a Bike</button>

      <!-- Add bike form (hidden by default) -->
      <div id="add-bike-form" style="display:none;margin-top:20px;background:var(--color-surface);border-radius:16px;padding:20px;border:1px solid var(--color-border);box-shadow:var(--elevation-0)">
        <div style="font-size:15px;font-weight:700;margin-bottom:16px">New Bike</div>
        <div style="display:flex;flex-direction:column;gap:12px">
          <input id="bike-nickname" type="text" placeholder="Name (e.g. Red Trek)*" aria-label="Bike name" maxlength="60"
            style="background:var(--color-bg);border:1px solid var(--color-border);border-radius:10px;padding:12px 14px;color:var(--color-text);font-size:15px;outline:none"/>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <input id="bike-brand" type="text" placeholder="Brand" aria-label="Brand" maxlength="40"
              style="min-width:0;background:var(--color-bg);border:1px solid var(--color-border);border-radius:10px;padding:12px 14px;color:var(--color-text);font-size:15px;outline:none"/>
            <input id="bike-model" type="text" placeholder="Model" aria-label="Model" maxlength="40"
              style="min-width:0;background:var(--color-bg);border:1px solid var(--color-border);border-radius:10px;padding:12px 14px;color:var(--color-text);font-size:15px;outline:none"/>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <input id="bike-color" type="text" placeholder="Color" aria-label="Color" maxlength="30"
              style="min-width:0;background:var(--color-bg);border:1px solid var(--color-border);border-radius:10px;padding:12px 14px;color:var(--color-text);font-size:15px;outline:none"/>
            <input id="bike-year" type="number" placeholder="Year" aria-label="Year" min="1990" max="2030"
              style="min-width:0;background:var(--color-bg);border:1px solid var(--color-border);border-radius:10px;padding:12px 14px;color:var(--color-text);font-size:15px;outline:none"/>
          </div>
          <select id="bike-type" aria-label="Bike type"
            style="background:var(--color-bg);border:1px solid var(--color-border);border-radius:10px;padding:12px 14px;color:var(--color-text);font-size:15px;outline:none;appearance:none">
            <option value="">Type (optional)</option>
            <option value="road">Road</option>
            <option value="mtb">Mountain Bike</option>
            <option value="hybrid">Hybrid</option>
            <option value="ebike">E-Bike</option>
            <option value="cargo">Cargo</option>
            <option value="folding">Folding</option>
          </select>
          <div id="bike-form-error" style="font-size:13px;color:var(--color-error);min-height:16px"></div>
          <div style="display:flex;gap:10px">
            <button id="cancel-bike-btn" class="btn btn--secondary btn-press" style="flex:1">Cancel</button>
            <button id="save-bike-btn" class="btn btn--primary btn-press" style="flex:1">Save Bike</button>
          </div>
        </div>
      </div>
    </div>
    ${createBottomNav('my-bikes')}
  `;

  // Load bikes
  async function loadBikes() {
    const list = screen.querySelector('#bikes-list');
    try {
      const { data, error } = await sb
        .from('bikes')
        .select('id, name, brand, model, color, year, type, created_at')
        .eq('client_id', user.id)
        .order('created_at', { ascending: false });
      if (error) throw error;
      if (!data || data.length === 0) {
        list.innerHTML = `<div style="text-align:center;padding:40px 0;color:var(--color-text-secondary)">
          <div style="width:88px;height:88px;border-radius:20px;background:var(--blue);display:flex;align-items:center;justify-content:center;margin:0 auto">
            <span style="display:inline-block;width:56px;height:38px;background-color:#fff;-webkit-mask:url('images/bike-icon.png') center/contain no-repeat;mask:url('images/bike-icon.png') center/contain no-repeat"></span>
          </div>
          <div style="margin-top:14px;font-size:15px">No bikes added yet</div>
          <div style="font-size:13px;margin-top:4px;opacity:0.7">Add your first bike below</div>
        </div>`;
        return;
      }
      const TYPE_LABELS = {
        road: 'Road',
        mtb: 'MTB',
        hybrid: 'Hybrid',
        ebike: 'E-Bike',
        cargo: 'Cargo',
        folding: 'Folding',
      };
      list.innerHTML = data
        .map(
          (bike) => `
        <div data-bike-id="${bike.id}" class="bike-card" style="cursor:pointer;background:var(--white);border-radius:14px;padding:16px;margin-bottom:12px;border:1px solid var(--color-border);display:flex;align-items:center;gap:14px">
          <div style="width:44px;height:44px;border-radius:12px;background:var(--color-primary-alpha,rgba(10,88,202,0.12));display:flex;align-items:center;justify-content:center;flex-shrink:0">
            <span style="display:inline-block;width:26px;height:18px;background-color:var(--color-primary);-webkit-mask:url('images/bike-icon.png') center/contain no-repeat;mask:url('images/bike-icon.png') center/contain no-repeat"></span>
          </div>
          <div style="flex:1;min-width:0">
            <div style="font-weight:700;font-size:15px">${bike.name}</div>
            <div style="font-size:13px;color:var(--color-text-secondary);margin-top:2px">
              ${[bike.brand, bike.model, bike.color, bike.year, TYPE_LABELS[bike.type]].filter(Boolean).join(' · ') || 'No details'}
            </div>
          </div>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
        </div>
      `
        )
        .join('');
      list.querySelectorAll('[data-bike-id]').forEach((card) => {
        card.addEventListener('click', () => {
          const bikeId = card.dataset.bikeId;
          const bike = data.find((b) => String(b.id) === bikeId);
          if (!bike) return;
          const overlay = document.createElement('div');
          overlay.style.cssText =
            'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.6);display:flex;align-items:flex-end;justify-content:center';
          overlay.innerHTML = `
            <div style="background:var(--color-bg);border-radius:20px 20px 0 0;padding:24px;width:100%;max-width:480px;max-height:88vh;overflow-y:auto">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
                <div style="font-size:18px;font-weight:700">${bike.name}</div>
                <div style="font-size:11px;color:var(--color-text-secondary)">${TYPE_LABELS[bike.type] || ''}</div>
              </div>
              <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:20px">
                ${[
                  ['Brand', bike.brand],
                  ['Model', bike.model],
                  ['Color', bike.color],
                  ['Year', bike.year],
                ]
                  .filter((r) => r[1])
                  .map(
                    (r) =>
                      `<div style="display:flex;justify-content:space-between;font-size:15px"><span style="color:var(--color-text-secondary)">${r[0]}</span><span style="font-weight:500">${r[1]}</span></div>`
                  )
                  .join('')}
              </div>
              <div id="health-section" style="margin-bottom:20px">
                <div style="height:1px;background:var(--color-border);margin-bottom:16px"></div>
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-secondary);margin-bottom:12px">Bike Health Score</div>
                <div class="skeleton" style="height:44px"></div>
              </div>
              <div id="history-section" style="margin-bottom:20px">
                <div style="height:1px;background:var(--color-border);margin-bottom:16px"></div>
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-secondary);margin-bottom:12px">Service history</div>
                <div id="history-list"><div class="skeleton" style="height:36px;margin-bottom:6px"></div><div class="skeleton" style="height:36px"></div></div>
              </div>
              <button id="delete-bike-btn" class="btn btn--secondary btn--full" style="margin-bottom:10px;color:var(--color-error);border-color:var(--color-error)">Delete bike</button>
              <button id="close-bike-btn" class="btn btn--secondary btn--full">Close</button>
            </div>
          `;
          screen.appendChild(overlay);
          overlay
            .querySelector('#close-bike-btn')
            .addEventListener('click', () => overlay.remove());
          overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.remove();
          });

          // Per-bike service history (bookings linked via bike_id) - Standard/VIP only
          (async () => {
            const hEl = overlay.querySelector('#history-list');
            if (!hEl) return;
            if (!hasHistoryAccess) {
              hEl.style.textAlign = 'left';
              hEl.style.padding = '0';
              hEl.innerHTML = `
                <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px;display:flex;align-items:center;gap:12px">
                  <span style="font-size:20px" aria-hidden="true">🔒</span>
                  <div style="min-width:0">
                    <div style="font-size:13px;font-weight:600;color:var(--color-text)">Service history is a Standard/VIP perk</div>
                    <div style="font-size:13px;color:var(--color-text-secondary);margin-top:2px">Upgrade your membership to see every past service for this bike.</div>
                  </div>
                </div>`;
              return;
            }
            try {
              const { data: hist } = await sb
                .from('bookings')
                .select('service_name, scheduled_date, service_price, status')
                .eq('bike_id', bike.id)
                .eq('client_id', user.id)
                .neq('status', 'cancelled')
                .order('scheduled_date', { ascending: false })
                .limit(20);
              if (!hist || !hist.length) {
                hEl.innerHTML = 'No services yet for this bike';
                return;
              }
              const SC = {
                completed: '#475569',
                confirmed: '#0A58CA',
                pending: '#F59E0B',
                enroute: '#22C55E',
                in_progress: '#22C55E',
              };
              hEl.style.textAlign = 'left';
              hEl.style.padding = '0';
              hEl.innerHTML = hist
                .map(
                  (b) => `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--color-border)">
                  <div style="min-width:0">
                    <div style="font-size:13px;font-weight:600;color:var(--color-text)">${b.service_name || 'Service'}</div>
                    <div style="font-size:11px;color:var(--color-text-secondary);margin-top:2px">${b.scheduled_date || ''} · <span style="color:${SC[b.status] || '#475569'};font-weight:600">${(b.status || '').replace('_', ' ')}</span></div>
                  </div>
                  <div style="font-size:13px;font-weight:700;flex-shrink:0">$${b.service_price || 0}</div>
                </div>`
                )
                .join('');
            } catch (e) {
              hEl.innerHTML = 'Could not load history';
            }
          })();

          overlay.querySelector('#delete-bike-btn').addEventListener('click', async () => {
            const goAhead = await confirmDialog({
              title: 'Delete this bike?',
              message: 'This cannot be undone.',
              confirmLabel: 'Delete',
              cancelLabel: 'Cancel',
              destructive: true,
            });
            if (!goAhead) return;
            const { error } = await sb
              .from('bikes')
              .delete()
              .eq('id', bikeId)
              .eq('client_id', user.id);
            if (error) {
              showToast('Could not delete bike. Try again.', 'error');
              return;
            }
            overlay.remove();
            loadBikes();
          });

          // Load bike health score from most recent completed booking with a checklist
          (async () => {
            const healthEl = overlay.querySelector('#health-section');
            if (!healthEl) return;
            try {
              const { data: bkgs } = await sb
                .from('bookings')
                .select('pre_service_checklist, scheduled_date, service_name')
                .eq('client_id', user.id)
                .eq('status', 'completed')
                .not('pre_service_checklist', 'is', null)
                .order('scheduled_date', { ascending: false })
                .limit(1);

              if (!bkgs?.length || !bkgs[0].pre_service_checklist) {
                healthEl.querySelector('div:last-child').textContent = 'No service data yet';
                return;
              }
              let checklist;
              try {
                checklist = JSON.parse(bkgs[0].pre_service_checklist);
              } catch {
                return;
              }

              const COMP_LABELS = {
                brakes_front: 'Front brakes',
                brakes_rear: 'Rear brakes',
                chain: 'Chain',
                cassette: 'Cassette',
                chainring: 'Chainrings',
                cables: 'Cables',
                wheels: 'Wheels',
                tyres: 'Tyres',
                handlebar: 'Handlebar',
                seatpost: 'Seatpost',
                headset: 'Headset',
                bb: 'Bottom bracket',
                lights: 'Lights',
                general: 'Frame',
              };
              const SCORE = { ok: 100, warn: 50, critical: 0 };
              const COLOR = { ok: '#15803D', warn: '#B45309', critical: '#CF2020' };
              const LABEL = { ok: 'OK', warn: 'Warn', critical: 'Critical' };

              const scored = Object.entries(COMP_LABELS)
                .map(([id, lbl]) => ({ id, lbl, status: checklist[id] }))
                .filter((c) => c.status && SCORE[c.status] !== undefined);

              if (!scored.length) {
                healthEl.querySelector('div:last-child').textContent = 'No checklist data';
                return;
              }

              const avg = Math.round(
                scored.reduce((s, c) => s + SCORE[c.status], 0) / scored.length
              );
              const scoreColor = avg >= 75 ? '#15803D' : avg >= 50 ? '#B45309' : '#CF2020';
              const scoreLabel =
                avg >= 75 ? 'Good' : avg >= 50 ? 'Needs attention' : 'Critical issues';
              const lastDate = new Date(bkgs[0].scheduled_date).toLocaleDateString(dateLocale(), {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              });

              healthEl.innerHTML = `
                <div style="height:1px;background:var(--color-border);margin-bottom:16px"></div>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
                  <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-secondary)">Bike Health Score</div>
                  <div style="font-size:11px;color:var(--color-text-secondary)">Last service: ${lastDate}</div>
                </div>
                <div style="display:flex;align-items:center;gap:16px;margin-bottom:16px">
                  <div style="width:64px;height:64px;flex-shrink:0;position:relative">
                    <svg viewBox="0 0 36 36" style="width:64px;height:64px;transform:rotate(-90deg)">
                      <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--color-border)" stroke-width="3"/>
                      <circle cx="18" cy="18" r="15.9" fill="none" stroke="${scoreColor}" stroke-width="3"
                        stroke-dasharray="${avg} ${100 - avg}" stroke-dashoffset="0" stroke-linecap="round"/>
                    </svg>
                    <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;color:${scoreColor}">${avg}%</div>
                  </div>
                  <div>
                    <div style="font-size:18px;font-weight:700;color:${scoreColor}">${scoreLabel}</div>
                    <div style="font-size:13px;color:var(--color-text-secondary);margin-top:2px">${scored.length} components checked</div>
                  </div>
                </div>
                <div style="display:flex;flex-direction:column;gap:6px">
                  ${scored
                    .map(
                      (c) => `
                    <div style="display:flex;align-items:center;gap:10px">
                      <div style="width:8px;height:8px;border-radius:50%;background:${COLOR[c.status]};flex-shrink:0"></div>
                      <div style="flex:1;font-size:13px;color:var(--color-text)">${c.lbl}</div>
                      <div style="font-size:11px;font-weight:600;color:${COLOR[c.status]}">${LABEL[c.status]}</div>
                    </div>
                  `
                    )
                    .join('')}
                </div>
              `;
            } catch {
              healthEl.querySelector('div:last-child').textContent = 'Could not load health data';
            }
          })();
        });
      });
    } catch (e) {
      list.innerHTML = `<div style="text-align:center;padding:20px;color:var(--color-error);font-size:13px">Failed to load bikes</div>`;
    }
  }

  // Predictive maintenance: estimate the next service date as a fixed 3-month
  // interval from the client's last completed service - matches the 3-month
  // minimum on every subscription plan, rather than an actual-history average
  // (which reads as "we want you back sooner" when history is short/sparse).
  async function loadPredictedService() {
    const card = screen.querySelector('#predicted-service-card');
    if (!card) return;
    let bookings = [];
    try {
      bookings = await getMyBookings();
    } catch {
      return;
    }
    const completedDates = (bookings || [])
      .filter((b) => b.status === 'completed' && b.scheduled_date)
      .map((b) => new Date(b.scheduled_date))
      .sort((a, b) => a - b);

    if (completedDates.length < 1) return; // no service history yet

    const SERVICE_INTERVAL_DAYS = 90; // 3 months
    const lastDate = completedDates[completedDates.length - 1];
    const predicted = new Date(lastDate.getTime() + SERVICE_INTERVAL_DAYS * 86400000);
    const daysUntil = Math.round((predicted - new Date()) / 86400000);
    const dateLabel = predicted.toLocaleDateString(dateLocale(), {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    const overdue = daysUntil < 0;
    card.innerHTML = `
      <div style="background:${overdue ? '#FFFBEB' : '#EFF6FF'};border:1px solid ${overdue ? '#FCD34D' : '#BFDBFE'};border-radius:14px;padding:16px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
          <span style="font-size:18px">${overdue ? '⚠️' : '📊'}</span>
          <span style="font-size:13px;font-weight:700;color:var(--navy)">${overdue ? "You're likely due for a service" : 'Predicted next service'}</span>
        </div>
        <div style="font-size:13px;color:var(--gray);line-height:1.5">
          <span>We recommend a service roughly every 3 months.</span>
          <span>${overdue ? 'You were due around' : 'Your next one is around'}</span>
          <b>${dateLabel}</b>.
        </div>
      </div>`;
  }

  loadBikes();
  loadPredictedService();

  // Add bike form toggle
  screen.querySelector('#add-bike-btn').addEventListener('click', () => {
    screen.querySelector('#add-bike-form').style.display = 'block';
    screen.querySelector('#add-bike-btn').style.display = 'none';
    screen.querySelector('#bike-nickname').focus();
  });
  screen.querySelector('#cancel-bike-btn').addEventListener('click', () => {
    screen.querySelector('#add-bike-form').style.display = 'none';
    screen.querySelector('#add-bike-btn').style.display = 'block';
  });

  screen.querySelector('#save-bike-btn').addEventListener('click', async () => {
    const errEl = screen.querySelector('#bike-form-error');
    const nickname = (screen.querySelector('#bike-nickname').value || '').trim();
    if (!nickname) {
      errEl.textContent = translateValue('Nickname is required');
      return;
    }
    errEl.textContent = '';
    const btn = screen.querySelector('#save-bike-btn');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const { error } = await sb.from('bikes').insert({
        client_id: user.id,
        name: nickname.slice(0, 60),
        brand: (screen.querySelector('#bike-brand').value || '').trim().slice(0, 40) || null,
        model: (screen.querySelector('#bike-model').value || '').trim().slice(0, 40) || null,
        color: (screen.querySelector('#bike-color').value || '').trim().slice(0, 30) || null,
        year: parseInt(screen.querySelector('#bike-year').value) || null,
        type: screen.querySelector('#bike-type').value || null,
      });
      if (error) throw error;
      showToast('Bike added!', 'success');
      screen.querySelector('#add-bike-form').style.display = 'none';
      screen.querySelector('#add-bike-btn').style.display = 'block';
      // Reset form
      ['bike-nickname', 'bike-brand', 'bike-model', 'bike-color', 'bike-year'].forEach((id) => {
        screen.querySelector('#' + id).value = '';
      });
      screen.querySelector('#bike-type').value = '';
      loadBikes();
    } catch (e) {
      errEl.textContent = e?.message || 'Could not save bike. Try again.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Bike';
    }
  });
}

// The birthday greeting on the home screen.
//
// Diego's ask on his own birthday, the same day we found out the email
// campaign had never fired: "que lo salude la app por su cumpleaños por su
// nombre". The email does the discount; this is the app noticing.
//
// Shown once per year per device. Somebody who opens the app four times on
// their birthday should be greeted, not nagged.
// The birthday greeting.
//
// Six seconds after somebody lands, the page dims and a panel folds down from
// the top. It replaced an amber strip wedged under the header, which read as
// one more notification bar on the one day it is not.
//
// The email goes out WHEN THE PANEL OPENS, not on the cron's schedule. That
// cron fires at 09:00 UTC - 19:00 in Sydney - so the greeting arrived in the
// evening, and anyone who filled in their birthday after that got nothing.
// Now whoever visits is greeted on arrival and the cron only covers whoever
// does not. `birthday_promo_sent_year` is stamped by both, so it goes out once
// a year whichever gets there first (see handleBirthdayGreeting in api/auth.js).
const BIRTHDAY_SEEN_KEY = 'drbike-birthday-greeted-year';
const BIRTHDAY_DELAY_MS = 6000;
let _bdayChecked = false;

async function showBirthdayGreeting() {
  // Once per page load. The home route fires on every return to it, and a
  // second timer would open the panel again over the first.
  if (_bdayChecked) return;

  const year = new Date().getFullYear();
  try {
    if (localStorage.getItem(BIRTHDAY_SEEN_KEY) === String(year)) {
      _bdayChecked = true;
      return;
    }
  } catch {
    /* private mode: greet every time rather than not at all */
  }

  let session = null;
  try {
    const { data } = await sb.auth.getSession();
    session = data?.session || null;
  } catch {
    return;
  }
  // Deliberately WITHOUT setting the flag: somebody who lands signed out and
  // signs in a minute later returns to this route with a session, and burning
  // the one-shot on the anonymous pass would swallow their birthday.
  if (!session?.user) return;

  // From here the answer is settled for this page load either way.
  _bdayChecked = true;

  // Local pre-check so the server is asked once a year, not on every visit.
  // It is only a filter - handleBirthdayGreeting checks the date again, in
  // Sydney time, before it sends anything.
  let profile = null;
  try {
    const { data } = await sb
      .from('profiles')
      .select('full_name, birthday')
      .eq('id', session.user.id)
      .single();
    profile = data;
  } catch {
    return;
  }
  if (!isBirthdayToday(profile?.birthday)) return;

  const first = String(profile.full_name || session.user.email || '')
    .trim()
    .split(/[\s@]/)[0];

  setTimeout(() => openBirthdayModal(first, session.access_token, year), BIRTHDAY_DELAY_MS);
}

async function openBirthdayModal(first, accessToken, year) {
  // Sending and greeting are the same moment, so the copy can tell the truth
  // about the email instead of promising one.
  let emailSent = false;
  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'birthday-greeting', access_token: accessToken }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.greet) return;
    emailSent = Boolean(data.emailSent);
  } catch {
    // Offline on your birthday is not a reason to say nothing.
    emailSent = false;
  }

  showCelebration({
    emoji: '\u{1F382}',
    title: translateValue('Happy birthday, NAME!').replace('NAME', first),
    message: translateValue(
      emailSent
        ? 'Check your email - there is something from us in there.'
        : 'The whole Dr. Bike team wishes you a great one.'
    ),
    // Written on the way OUT, not on the way in: a greeting the client never
    // actually saw should come back next time they open the app.
    onClose: () => {
      try {
        localStorage.setItem(BIRTHDAY_SEEN_KEY, String(year));
      } catch {
        /* nothing to do - it just shows again next time */
      }
    },
  });
}

// La tienda le pide el catalogo a /api/shop con el token de la sesion. Se
// toma en el momento, no al arrancar: una sesion que se renueva cambia el
// token, y uno guardado en una variable envejece.
configureShop({
  getToken: async () => {
    const { data } = await sb.auth.getSession();
    return data?.session?.access_token || null;
  },
});

// La franja del inicio y el acceso a la tienda aparecen solo para quien tiene
// permiso. Que canSeeShop() diga que si no abre nada: el que decide es el
// servidor, y sin su catalogo la franja no se dibuja.
// Se resuelve sola, no colgada de updateHomeNav(): esa funcion busca los
// botones del menu del celular y hace return si no estan, que es justo lo que
// pasa en landing.html. La franja de escritorio no aparecia por eso.
async function initShopAccess() {
  try {
    const {
      data: { user },
    } = await sb.auth.getUser();
    refreshShopAccess(user);
  } catch (e) {
    // Sin sesion o sin red: la tienda no se muestra y no se avisa nada. Nadie
    // pidio ver una tienda que todavia no sabe si puede ver.
    refreshShopAccess(null);
  }
}

function refreshShopAccess(user) {
  const allowed = canSeeShop(user);
  document.querySelectorAll('[data-shop-tab]').forEach((el) => {
    el.hidden = !allowed;
  });
  if (allowed) mountShopBand();
}

async function updateHomeNav() {
  const targets = [
    { label: 'home-nav-auth-label', btn: 'home-nav-auth-btn' },
    { label: 'home-mobile-auth-label', btn: 'home-mobile-auth-btn' },
  ]
    .map((t) => ({
      labelEl: document.getElementById(t.label),
      btnEl: document.getElementById(t.btn),
    }))
    .filter((t) => t.btnEl);
  if (!targets.length) return;

  try {
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      refreshShopAccess(null);
      targets.forEach(({ labelEl, btnEl }) => {
        if (labelEl) labelEl.textContent = 'Sign In';
        btnEl.href = '#login';
      });
      return;
    }

    refreshShopAccess(user);

    const name = (user.user_metadata?.full_name || user.email || '').split('@')[0].split(' ')[0];

    // Text-only greeting - no tier icon/badge next to it (Diego: no photo or
    // logo beside "Hi, {name}" in the nav).
    targets.forEach(({ labelEl, btnEl }) => {
      if (labelEl) {
        labelEl.innerHTML = '';
        labelEl.append(document.createTextNode('Hi, '), document.createTextNode(name));
      }
      btnEl.href = '#profile';
    });
  } catch {}
}

// ── The net under every screen ────────────────────────────────────────────────
//
// index.html ships each screen as an EMPTY div and js/app.js is the only thing
// that fills it. So a render function that throws before its first
// `screen.innerHTML =` leaves a full-bleed white page with nothing to tap - the
// bottom nav is inside that innerHTML too. That is what a customer saw for a
// whole day (docs/PENDIENTES.md 81): one variable read above its own `const`,
// and the booking flow was a dead end with no error, no spinner and no way
// back.
//
// That specific cause is fixed and its whole class is blocked at build time by
// scripts/tdz-check.mjs. This is the net under the next one.
//
// Two rules, and the second is the one that makes it safe:
//
//   1. Only ever replace a screen that rendered NOTHING. A render that got its
//      HTML out and then failed while wiring a listener leaves a usable page;
//      wiping it for an error card would be a downgrade. Those get a toast.
//   2. Never swallow. Every failure reaches the console and Sentry with the
//      route name, so a screen that fails quietly for a customer is still
//      something we find out about.
function screenErrorHtml() {
  return `
  <div class="screen-error">
    <div class="screen-error__icon" aria-hidden="true">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="13"></line><line x1="12" y1="16.5" x2="12.01" y2="16.5"></line></svg>
    </div>
    <div class="screen-error__title">This screen did not load</div>
    <p class="screen-error__sub">Nothing you entered has been lost. Try again, or go back and come in from the home screen.</p>
    <div class="screen-error__actions">
      <button type="button" class="btn btn--primary" id="screen-error-retry">Try again</button>
      <a href="#home" class="btn btn--ghost">Back to home</a>
    </div>
  </div>`;
}

function handleScreenError(route, render, err) {
  console.error(`[render] ${route} failed:`, err);
  if (window.Sentry?.captureException) {
    window.Sentry.captureException(err, { tags: { screen: route } });
  }

  const screen = document.querySelector(`[data-screen="${route}"]`);
  if (!screen) return;

  // Rule 1: something rendered, so the page is still usable. Say so and leave
  // it alone.
  if (screen.innerHTML.trim()) {
    showToast(translateValue('Something on this screen did not load'));
    return;
  }

  screen.innerHTML = screenErrorHtml();
  translateScreen(screen);
  screen.querySelector('#screen-error-retry')?.addEventListener('click', () => {
    screen.innerHTML = '';
    runScreenRender(route, render);
  });
}

// Renders are a mix of sync and async, so a failure arrives as a throw OR as a
// rejected promise. Both have to land in the same place.
function runScreenRender(route, render) {
  try {
    const result = render();
    if (result && typeof result.catch === 'function') {
      result.catch((e) => handleScreenError(route, render, e));
    }
  } catch (e) {
    handleScreenError(route, render, e);
  }
}

// ── Screen event router ───────────────────────────────────────────────────────
document.addEventListener('screenchange', ({ detail }) => {
  if (window.gtag)
    gtag('event', 'page_view', { page_title: detail.route, page_location: '/#' + detail.route });
  if (detail.prev === 'tracking' && detail.route !== 'tracking') cleanupTracking();
  if (detail.route === 'my-bookings') startBookingsLive();
  else if (detail.prev === 'my-bookings') stopBookingsLive();
  if (detail.prev === 'payment' && detail.route !== 'payment') {
    destroyPaymentForm();
    if (window.appState.bookingId && detail.route !== 'tracking') {
      if (window.gtag)
        gtag('event', 'booking_abandoned', {
          currency: 'AUD',
          value: window.appState.service?.price || 0,
          items: [{ item_name: window.appState.service?.name }],
        });
    }
  }
  // Every one of these goes through the net above. None of them may be called
  // bare here again - tests/unit/screen-error-state.test.js enforces it.
  const RENDERERS = {
    'book-service': renderBookService,
    'service-summary': renderServiceSummary,
    'quote-sent': renderQuoteSent,
    payment: renderPayment,
    tracking: renderTracking,
    review: renderReview,
    login: renderLogin,
    'my-bookings': renderMyBookings,
    profile: renderProfile,
    'my-bikes': renderMyBikes,
    shop: renderShop,
    'shop-product': renderShopProduct,
    cart: renderCart,
    'shop-checkout': renderShopCheckout,
  };
  const render = RENDERERS[detail.route];
  if (render) runScreenRender(detail.route, render);
  if (detail.route === 'home') {
    updateHomeNav();
    showBirthdayGreeting();
  }
});

// ── AI Bike Diagnosis ────────────────────────────────────────────────────────
// `file`: a photo picked on the home instead of on this screen.
async function runAIDiagnosis(screen, file = screen.querySelector('#diag-photo')?.files?.[0]) {
  if (!file) return;
  const resultEl = screen.querySelector('#diag-result');
  resultEl.style.display = 'block';
  resultEl.innerHTML =
    '<div style="font-size:13px;color:var(--color-text-secondary)">&#128269; Analysing your photo...</div>';
  try {
    const dataUrl = await compressImageToBase64(file);
    const base64 = dataUrl.split(',')[1];
    const resp = await fetch('/api/chat?type=diagnose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: base64, mediaType: 'image/jpeg' }),
    });
    showDiagResult(screen, await resp.json());
  } catch {
    resultEl.innerHTML =
      '<div style="font-size:13px;color:var(--color-error)">Could not analyse photo. Please describe the problem instead.</div>';
  }
}

async function runAIDiagnosisText(screen) {
  const text = screen.querySelector('#diag-text')?.value?.trim() || '';
  if (!text) return;
  const resultEl = screen.querySelector('#diag-result');
  resultEl.style.display = 'block';
  resultEl.innerHTML =
    '<div style="font-size:13px;color:var(--color-text-secondary)">&#128269; Analysing...</div>';
  try {
    const resp = await fetch('/api/chat?type=diagnose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: text }),
    });
    showDiagResult(screen, await resp.json());
  } catch {
    resultEl.innerHTML =
      '<div style="font-size:13px;color:var(--color-error)">Could not process. Please select a service manually.</div>';
  }
}

// Every field of `data` is the AI's answer to text the client typed, so it is
// escaped like any other user input: a description that talks the model into
// answering with markup must not become markup on this screen.
function showDiagResult(screen, data) {
  const resultEl = screen.querySelector('#diag-result');
  if (!resultEl) return;
  const sev = String(data.severity || 'medium');
  const sevColor = sev === 'high' ? '#CF2020' : sev === 'low' ? '#15803D' : '#B45309';
  const urgColor =
    data.urgency === 'Urgent' ? '#CF2020' : data.urgency === 'Book soon' ? '#B45309' : '#15803D';
  const bookLabel = data.recommended_service_name
    ? 'Book ' +
      escapeHtml(data.recommended_service_name) +
      (data.recommended_service_price ? ' - $' + escapeHtml(data.recommended_service_price) : '') +
      ' →'
    : '';
  const bookHtml =
    data.recommended_service_id && bookLabel
      ? `<button id="diag-book-btn" style="width:100%;margin-top:10px;background:var(--color-primary);color:var(--white);border:none;border-radius:8px;padding:10px 14px;font-size:13px;font-weight:700;cursor:pointer;text-align:left">${bookLabel}</button>`
      : '';
  resultEl.innerHTML = `
    <div style="background:var(--color-bg);border-radius:8px;padding:12px;border:1px solid var(--color-border)">
      <div style="font-size:13px;font-weight:700;color:var(--color-text);margin-bottom:6px">&#129302; AI Recommendation</div>
      <div style="font-size:13px;color:var(--color-text);margin-bottom:8px">${escapeHtml(data.diagnosis || 'Bike issue detected')}</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span style="font-size:11px;color:${sevColor};font-weight:600">${escapeHtml(sev.charAt(0).toUpperCase() + sev.slice(1))} severity</span>
        <span style="color:var(--color-border)">&#183;</span>
        <span style="font-size:11px;color:${urgColor};font-weight:600">${escapeHtml(data.urgency || 'Book soon')}</span>
        ${data.details ? `<span style="color:var(--color-border)">&#183;</span><span style="font-size:11px;color:var(--color-text-secondary)">${escapeHtml(data.details)}</span>` : ''}
      </div>
      ${bookHtml}
    </div>`;
  const bookBtn = resultEl.querySelector('#diag-book-btn');
  if (bookBtn) {
    bookBtn.addEventListener('click', () => {
      const card = screen.querySelector(
        `.service-card[data-service-id="${data.recommended_service_id}"]`
      );
      // The click does the scrolling: the card's handler brings the questions it
      // unfolds to the top of the screen. A second scroll from here ('nearest')
      // would win over it and leave them behind the Continue bar.
      card?.click();
    });
  }
}

function autoSelectService(screen, serviceId) {
  const card = screen.querySelector(`.service-card[data-service-id="${serviceId}"]`);
  // The click does the scrolling (see showDiagResult above).
  card?.click();
}

// Auto-apply pending referral code after login; prompt for a new password
// when Supabase redirects back here from a password-reset email link.
sb.auth.onAuthStateChange(async (event, session) => {
  if (event === 'PASSWORD_RECOVERY') {
    promptNewPassword();
    return;
  }
  if (event !== 'SIGNED_IN' || !session) return;

  // Google takes the whole page and comes back at /, so the email form's own
  // goAfterLogin() never runs for that route. The key is only ever set when
  // the summary sent someone here to sign in, and it is consumed once, so
  // this cannot hijack an ordinary sign-in.
  if (localStorage.getItem(RETURN_TO_KEY)) goAfterLogin();

  const pendingRef = localStorage.getItem('dbs_pending_ref');
  if (!pendingRef) return;
  localStorage.removeItem('dbs_pending_ref');
  try {
    const resp = await fetch('/api/auth?role=apply-referral', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: session.access_token, referral_code: pendingRef }),
    });
    const data = await resp.json();
    if (resp.ok && data.ok)
      showToast('$' + data.credit + ' referral credit added to your account!', 'success');
  } catch {}
});

// ── Language control in the top bar ──────────────────────────────────────────
// The app already had a language picker, buried three taps deep in Profile.
// This is the same one landing.html carries in its header: one control that
// opens the three options, next to the sign-in button (Diego, 2026-07-28).
const SPA_LANG_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
const SPA_LANG_CARET =
  '<svg class="spa-lang__caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
const SPA_LANG_CHECK =
  '<svg class="spa-lang__check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

function renderSpaLangSwitcher() {
  const wrap = document.getElementById('spa-lang');
  if (!wrap) return;
  const code = getLang();
  const current = LANGUAGES.find((l) => l.code === code) || LANGUAGES[0];

  // Icon only. This bar also holds the wordmark and the sign-in button, and at
  // 375px any text here pushed "Iniciar Sesión" onto two lines - in Spanish
  // and Chinese, which are exactly the readers who need this control. The
  // globe is the standard mark for it, the menu spells all three out, and
  // aria-label carries the name for a screen reader.
  wrap.innerHTML = `
    <button type="button" class="spa-lang__toggle" id="spa-lang-toggle" aria-haspopup="listbox" aria-expanded="false" aria-controls="spa-lang-menu" aria-label="Language" title="${current.label}">
      ${SPA_LANG_ICON}
    </button>
    <div class="spa-lang__menu" id="spa-lang-menu" role="listbox" aria-label="Language" hidden>
      ${LANGUAGES.map(
        (l) =>
          `<button type="button" class="spa-lang__option" role="option" data-lang="${l.code}" aria-selected="${l.code === current.code}"><span>${l.label}</span>${SPA_LANG_CHECK}</button>`
      ).join('')}
    </div>`;

  const toggle = wrap.querySelector('#spa-lang-toggle');
  const menu = wrap.querySelector('#spa-lang-menu');
  const options = [...menu.querySelectorAll('.spa-lang__option')];

  // Bound on open, unbound on close: this re-renders on every language change,
  // so a listener left on document would pile up one per switch.
  const onOutside = (e) => {
    if (!wrap.contains(e.target)) closeMenu(false);
  };
  function openMenu(index) {
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside);
    const selected = options.findIndex((o) => o.getAttribute('aria-selected') === 'true');
    options[typeof index === 'number' ? index : Math.max(0, selected)].focus();
  }
  function closeMenu(refocus) {
    if (menu.hidden) return;
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside);
    document.removeEventListener('touchstart', onOutside);
    if (refocus) toggle.focus();
  }

  toggle.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu(true)));
  toggle.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      openMenu(0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openMenu(options.length - 1);
    }
  });
  options.forEach((opt, i) => {
    opt.addEventListener('click', () => {
      closeMenu(false);
      setLang(opt.dataset.lang);
      document.getElementById('spa-lang-toggle')?.focus();
    });
    opt.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        options[(i + 1) % options.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        options[(i - 1 + options.length) % options.length].focus();
      } else if (e.key === 'Tab') closeMenu(false);
    });
  });
}

// El diccionario ANTES de la primera pantalla.
//
// router.init() pinta y traduce. Sin esperar aca, un cliente en espanol o en
// chino veria la primera vista en ingles y la veria cambiar un instante
// despues - peor que tardar los 40ms que tarda el archivo, porque el
// parpadeo se nota y la demora no.
//
// Es un await de nivel superior en un modulo ES: retrasa la evaluacion de
// este archivo hasta que el diccionario llego. Para un visitante en INGLES no
// retrasa nada: ensureLang('en') resuelve de inmediato y no baja ningun
// archivo, que es el motivo entero de haber separado los diccionarios.
await ensureLang(getLang());

router.init();

// landing-inline.js is a classic script, not a module, so it cannot import
// this. One explicit handle beats a second copy of the modal - which is what
// the landing had, and why the SPA had no gift card at all.
//
// After router.init() on purpose: nothing added here should ever be able to
// run before the router is wired. A throw above that line leaves every
// navigation link changing the hash and nothing happening, with no error
// anyone would connect to the cause.
window.drbikeOpenGiftCard = openGiftCardModal;
// Every "See parts prices" link, on either surface and on screens the router
// paints later (the booking summary): one delegated listener, no inline
// handlers. terms.html cannot import this, so it links to /?view=parts-prices.
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-action="parts-prices"]')) return;
  e.preventDefault();
  openPartsPrices();
});
if (new URLSearchParams(window.location.search).get('view') === 'parts-prices') {
  window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  openPartsPrices();
}
document.dispatchEvent(new Event('routerinit'));
renderSpaLangSwitcher();
updateHomeNav();
// Una tienda abierta desde landing.html llega como ?view=shop, porque el hash
// no sobrevive ese salto. Se convierte en ruta antes de que el router mire la
// URL, y se limpia la query para que recargar no vuelva a forzarla.
(function shopViewToRoute() {
  const view = new URLSearchParams(window.location.search).get('view');
  if (!view || !/^(shop|shop-product|cart|shop-checkout)$/.test(view)) return;
  const params = new URLSearchParams(window.location.search);
  params.delete('view');
  const rest = params.toString();
  const hash = view + (rest ? '?' + rest : '');
  window.history.replaceState(null, '', window.location.pathname + '#' + hash);
})();

// ── Recent work: the photos Diego marks "On website" in Admin > Photos ──
// Admin publishes web-sized copies to the public `job-photos` bucket under
// showcase/, plus showcase/_order.json with the order he picked
// (api/_photo-gallery.js). Both index.html and landing.html carry the section
// and load this module, so it lives here once. Every photo shown is Supabase
// egress, the plan's tightest limit, so nothing is fetched until the visitor
// is near this part of the page, each photo loads only when it is shown, and
// the automatic advance runs once through the set while the carousel is on
// screen and then rests. With nothing published the section never appears.
function initRecentWork() {
  const section = document.getElementById('recent-work');
  const near = document.getElementById('reviews');
  if (!section || !near || !('IntersectionObserver' in window)) return;
  const BASE =
    'https://tgpipbloisahufaywhqb.supabase.co/storage/v1/object/public/job-photos/showcase/';
  const MAX = 12;
  const ADVANCE_MS = 6000;
  const NAME = /^(jobs|chat|reviews)_[0-9a-f-]{8,64}_[a-z0-9_]+\.[a-z0-9]+$/i;
  const img = document.getElementById('rw-img');
  const frame = section.querySelector('.rw-frame');
  const prev = document.getElementById('rw-prev');
  const next = document.getElementById('rw-next');
  const dots = document.getElementById('rw-dots');
  const count = document.getElementById('rw-count');
  let names = [];
  let at = 0;
  let timer = null;
  let advanced = 0;
  let onScreen = false;
  let held = false;
  let autoplay = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const show = (i) => {
    at = (i + names.length) % names.length;
    img.classList.add('rw-loading');
    // The alt text lives in the page as a hidden span so the language switch
    // translates it like any other text.
    img.alt = document.getElementById('rw-alt')?.textContent || '';
    img.src = BASE + encodeURIComponent(names[at]);
    count.textContent = `${at + 1} / ${names.length}`;
    [...dots.children].forEach((d, k) => d.classList.toggle('rw-dot-on', k === at));
  };
  const build = () => {
    const many = names.length > 1;
    prev.hidden = next.hidden = count.hidden = dots.hidden = !many;
    dots.innerHTML = names.map((_, k) => `<span class="rw-dot" data-i="${k}"></span>`).join('');
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const tick = () => {
    if (!onScreen || held || document.hidden) return;
    show(at + 1);
    advanced += 1;
    if (advanced >= names.length - 1) stop();
  };
  // Any move by the visitor ends the automatic advance for good.
  const go = (i) => {
    autoplay = false;
    stop();
    show(i);
  };

  img.addEventListener('load', () => img.classList.remove('rw-loading'));
  img.addEventListener('error', () => {
    console.warn('[recent-work] photo did not load, skipping it:', names[at]);
    names.splice(at, 1);
    if (!names.length) {
      stop();
      section.hidden = true;
      return;
    }
    build();
    show(at);
  });
  prev.addEventListener('click', () => go(at - 1));
  next.addEventListener('click', () => go(at + 1));
  dots.addEventListener('click', (e) => {
    const d = e.target.closest('.rw-dot');
    if (d) go(Number(d.dataset.i));
  });
  section.addEventListener('keydown', (e) => {
    if (names.length < 2) return;
    if (e.key === 'ArrowLeft') go(at - 1);
    else if (e.key === 'ArrowRight') go(at + 1);
  });
  frame.addEventListener('mouseenter', () => (held = true));
  frame.addEventListener('mouseleave', () => (held = false));
  section.addEventListener('focusin', () => (held = true));
  section.addEventListener('focusout', () => (held = false));
  let startX = null;
  frame.addEventListener('pointerdown', (e) => (startX = e.clientX));
  frame.addEventListener('pointercancel', () => (startX = null));
  frame.addEventListener('pointerup', (e) => {
    if (startX === null || names.length < 2) return;
    const dx = e.clientX - startX;
    startX = null;
    if (Math.abs(dx) > 40) go(dx < 0 ? at + 1 : at - 1);
  });

  const load = () =>
    fetch(BASE + '_order.json')
      // No file yet means nothing has been published: the section just stays
      // hidden. (Storage answers a missing object with 400, not 404.)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        names = (Array.isArray(d?.order) ? d.order : []).filter((n) => NAME.test(n)).slice(0, MAX);
        if (!names.length) return;
        build();
        section.hidden = false;
        show(0);
        new IntersectionObserver(
          (entries) => {
            onScreen = entries[0].isIntersecting;
            if (onScreen && autoplay && !timer && names.length > 1)
              timer = setInterval(tick, ADVANCE_MS);
          },
          { threshold: 0.6 }
        ).observe(frame);
      })
      .catch((e) => console.warn('[recent-work] could not read the photo list:', e.message));

  const watch = new IntersectionObserver(
    (entries) => {
      if (!entries[0].isIntersecting) return;
      watch.disconnect();
      load();
    },
    { rootMargin: '800px 0px' }
  );
  watch.observe(near);
}

initRecentWork();
initShopAccess();
// landing.html loads this module too (for the shared booking wizard) AND its
// own js/landing-inline.js, which wires this exact same button id to its own
// desktop-styled fee-check modal. Without this guard both handlers fire on
// one click, opening two overlapping modals at once (found in production,
// 2026-08-24 - looked like "2 tabs opening" and a mismatched oversized box).
// landing-inline.js sets window.__landingOwnsFeeCheck synchronously (its
// script tag runs before this module does), so it always wins there;
// index.html never loads landing-inline.js, so this always wins here.
if (!window.__landingOwnsFeeCheck) {
  document.getElementById('hero-fee-btn')?.addEventListener('click', openFeeCheckModal);
}

// index.html's "Do you come to my suburb?" box: the same check, already asked.
document.getElementById('home-suburb-btn')?.addEventListener('click', () => {
  openFeeCheckModal(document.getElementById('home-suburb-input').value);
});
document.getElementById('home-suburb-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('home-suburb-btn').click();
});

// index.html's "Not sure what your bike needs?" box asks nothing itself: Book a
// Service runs the same diagnosis, where the answer's Book button can select
// the service it names (renderStep1 picks the question up).
function openHomeDiag(handoff) {
  window.__pendingDiag = handoff;
  router.navigate('book-service');
}
document.getElementById('home-ai-btn')?.addEventListener('click', () => {
  const text = document.getElementById('home-ai-text').value.trim();
  document.getElementById('home-ai-err').hidden = !!text;
  if (text) openHomeDiag({ text });
});
document.getElementById('home-ai-text')?.addEventListener('input', () => {
  document.getElementById('home-ai-err').hidden = true;
});
document.getElementById('home-ai-photo')?.addEventListener('change', (e) => {
  const file = e.target.files[0];
  // Cleared so picking the same photo again still fires a change.
  e.target.value = '';
  if (file) openHomeDiag({ file });
});
if (window._pendingReview) {
  setTimeout(() => router.navigate('review'), 200);
}

// ── Los dos contadores de resenas ────────────────────────────────────────────
//
// Vive aca, y no en js/landing-inline.js ni en un modulo de index.html, porque
// landing.html carga js/app.js igual que index.html: una sola implementacion
// cubre las dos superficies, con los mismos ids en las dos.
//
// Antes eran cuatro numeros escritos a mano ("5.0" y "2 reviews on Google", en
// cada pagina). Nadie los iba a tocar: el dia de la tercera resena las dos iban
// a seguir diciendo dos.
//
// Sin dato NO se dibuja nada. Ni un cero, ni el numero de la semana pasada: los
// elementos arrancan `hidden` en el HTML y solo se muestran si el servidor
// mando algo. Si el fetch falla, la pagina queda como esta y el link a Google
// sigue andando, que es lo unico que no puede faltar.
(async function loadReviewStats() {
  const ratingEl = document.getElementById('google-rating');
  const starsEl = document.getElementById('google-stars');
  const ownEl = document.getElementById('own-stats');
  if (!ratingEl && !ownEl) return;

  let stats;
  try {
    const resp = await fetch('/api/chat?type=site-stats');
    if (!resp.ok) return;
    stats = await resp.json();
  } catch {
    return;
  }

  // Las estrellas siguen al promedio en vez de ser cinco fijas. Cinco estrellas
  // dibujadas al lado de un "4.7" son una afirmacion que el numero desmiente.
  const starsFor = (n) => {
    const full = Math.round(Number(n));
    return '★'.repeat(full) + '☆'.repeat(Math.max(0, 5 - full));
  };
  const show = (el, text) => {
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
  };
  const counted = (n, one, many) => translateValue(n === 1 ? one : many).replace('{n}', n);

  const g = stats?.google || {};
  if (g.rating) {
    show(ratingEl, g.rating);
    show(starsEl, starsFor(g.rating));
    if (starsEl) starsEl.setAttribute('aria-label', `${g.rating} out of 5 stars`);
  }
  // #google-count-link used to get "{n} reviews on Google" here. Gone, like the
  // count in the hero (Diego, 2026-11-20): "4 reviews on Google" read as weak.
  // The link keeps its static "Reviews on Google".

  // La misma prueba en la portada (#hero-proof, en las dos paginas). Pide el
  // promedio Y la cantidad: un "5.0" sin cuantas resenas lo respaldan no prueba
  // nada, y la linea arranca oculta hasta tener las dos.
  const proof = document.getElementById('hero-proof');
  if (proof && g.rating && g.count) {
    proof.querySelector('.hero-proof__stars').textContent = starsFor(g.rating);
    proof.querySelector('.hero-proof__rating').textContent = g.rating;
    // No "4 reviews on Google" next to it any more (Diego, 2026-11-20): a
    // small count read as weak, not as proof. The count still gates the line.
    proof.hidden = false;
  }
  // index.html carries it as the first cell of the data bar under the hero
  // buttons instead (#hero-rating). Same rule: both numbers, or nothing.
  const heroRating = document.getElementById('hero-rating');
  if (heroRating && g.rating && g.count) {
    heroRating.querySelector('.hero-rating__value').textContent = g.rating;
    // The label stays the static "Rating" - same reason as the landing above.
    heroRating.hidden = false;
  }

  const o = stats?.own || {};
  if (o.count) {
    show(
      ownEl,
      `${o.rating} ${starsFor(o.rating)} · ` +
        counted(o.count, '{n} review from our clients', '{n} reviews from our clients')
    );
  }
})();

// La linea "Next available" debajo del boton de reservar (#hero-next, en las
// dos paginas). El turno lo elige el servidor con las reglas del calendario
// (handleNextAvailable en api/auth.js); aca solo se escribe. Oculta si falla
// o si no hay nada libre en dos semanas - nunca un turno inventado.
(async function loadNextAvailable() {
  const el = document.getElementById('hero-next');
  if (!el) return;
  let next;
  try {
    const resp = await fetch('/api/auth?role=next-available');
    if (!resp.ok) return;
    next = await resp.json();
  } catch {
    return;
  }
  const mins = timeToMinutes(next?.time);
  const [y, m, d] = String(next?.date || '')
    .split('-')
    .map(Number);
  if (!y || !m || !d || mins === null) return;
  const at = new Date(y, m - 1, d, Math.floor(mins / 60), mins % 60);
  const time = at.toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' });
  // "Today" is Sydney's today, wherever the visitor's clock is.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(
    new Date()
  );
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  let text;
  if (next.date === today) text = translateValue('Next available: today at {time}');
  else if (next.date === tomorrow.toISOString().slice(0, 10))
    text = translateValue('Next available: tomorrow at {time}');
  else
    text = translateValue('Next available: {day} at {time}').replace(
      '{day}',
      at.toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'short' })
    );
  el.querySelector('.hero-next__text').textContent = text.replace('{time}', time);
  el.hidden = false;
})();

// Published for the non-module scripts on the page (js/live-prices.js needs
// sourceOf to map a translated service-card heading back to its English name).
// Object.assign because landing.html's own inline module publishes the same
// global and load order between the two is not guaranteed.
window.__drbikeI18n = Object.assign(window.__drbikeI18n || {}, {
  getLang,
  setLang,
  translateScreen,
  translateValue,
  dateLocale,
  sourceOf,
});

// i18n: translate every screen whenever its content changes, instead of
// threading a translateScreen() call through every render function. Also
// re-translates all screens immediately when the user switches language.
document.querySelectorAll('[data-screen]').forEach((screen) => {
  translateScreen(screen);
  const observer = new MutationObserver(() => translateScreen(screen));
  observer.observe(screen, { childList: true, subtree: true });
});
document.addEventListener('langchange', () => {
  document.querySelectorAll('[data-screen]').forEach((screen) => translateScreen(screen));
  renderSpaLangSwitcher();
});
