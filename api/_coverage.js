// Whether we go to an address, and what the trip costs.
//
// This replaces a suburb-name whitelist that decided both. That design failed
// in both directions at once (measured 2026-08-24): of the 92 suburbs priced
// in `callout_zones`, 59 had no matching row in `van_zones` and were REJECTED
// after being quoted a price - Parramatta, Castle Hill, Hornsby, Newport. And
// 13 suburbs in `van_zones` were missing from `callout_zones`, so Balmain,
// Potts Point, North Sydney and Maroubra were served at the $20 fallback
// instead of their real $45. Two hand-typed lists that had to agree, and did
// not.
//
// The rule now: DRIVING TIME from the base decides. Diego's own prices were
// already a time ladder (Northern Beaches $35 is 10 min away, the CBD $60 is
// 40 min across the Spit) - they just were not being computed that way. A
// straight-line distance would have broken them: Hornsby and the CBD are both
// ~15 km out, but one is 30 minutes of motorway and the other 40 of bridge.
//
// Three layers, and the last one is the point: NOTHING is rejected because a
// lookup failed. A person in Dee Why who types "154 pacific pde" must not be
// turned away because a geocoder did not recognise the street.

// Where the van starts its day. Every time below is measured from here. When
// a second van gets its own base, this becomes a list and the nearest base
// wins; the arithmetic does not change.
//
// Bondi Junction since 7-dec-2026. Until then it was Curl Curl, on the
// Northern Beaches; Diego moved, and drew the new base on a map as the box
// from Rose Bay down to Bondi Junction: "pon que la base es esta area ...
// dentro de ese cuadro, que salga $35 el fee". Bondi Junction is the middle of
// that box, and every suburb in it measured 10 real minutes or less, so all of
// it is in the first band.
//
// The base is NEVER named in anything a customer reads. Diego, same day:
// customers near a stated base assume it is cheaper there, and he has
// customers all over Sydney now. The fee follows the clock; the copy says
// "Sydney" and nothing narrower.
export const BASE = { suburb: 'Bondi Junction', lat: -33.8915, lng: 151.2502 };

// ── The clock ─────────────────────────────────────────────────────────────
//
// OSRM's public server routes on free-flow speeds: it assumes empty roads. It
// is not wrong, it is answering a different question than the one Diego asks
// himself when he decides whether a job is worth driving to.
//
// Calibrated against Google on the one route we have both numbers for
// (25-aug-2026, Curl Curl to Palm Beach): Google 46 min, OSRM 36 min. So the
// router runs about 28% fast. Every threshold below is written in REAL
// minutes - the ones Diego means when he says "45 minutes maximum" - and the
// router's answer is converted once, here, on the way in.
//
// This is ONE measured point. If a second Google/OSRM pair ever gets
// recorded, average them and update this number - do not add a second factor
// somewhere else.
export const TRAFFIC_FACTOR = 1.28;

export function toRealMinutes(routerMinutes) {
  if (!Number.isFinite(routerMinutes)) return null;
  return routerMinutes * TRAFFIC_FACTOR;
}

// Diego's hard limit, in real minutes with traffic. Past this an on-demand
// visit costs more than it earns: a 130 km round trip is $96 out of pocket
// (diesel at $2.47/L over 11 km/L, plus tyres, servicing, depreciation,
// insurance) or $114 on the ATO's per-km rate, plus motorway tolls - against
// a $45 call-out. And that ignores the unpaid driving hours, which is the
// larger loss: the same hours do three jobs near the base.
//
// He set it knowing it stretches: "con trafico las zonas a 45 min seran de 1
// hora". 45 is the planning number, not the worst case.
export const PERIMETER_MAX_MINUTES = 45;

// Two bands, in real minutes. This replaces a three-band ladder whose middle
// step ($35 up to 32 ROUTER minutes) silently repriced the whole middle ring:
// the CBD measures 25 router minutes, so it was being charged $35 when
// `callout_zones` - and this file's own comment - said $45. Same for North
// Sydney, Chatswood, Bondi Junction and Lane Cove.
//
// +$10 on every fee from 24-oct-2026 (Diego: "a la visita tambien"): 25/45
// became 35/55, and the peninsula and north-corridor fees below moved with
// them. So did every `callout_zones` row (scripts/raise-prices-10.sql) - that
// table is layer 2 of resolveCoverage() and has to stay on the same ladder,
// or a booking made while routing is down is priced on the old one.
//
// Three bands again from 5-nov-2026, set by Diego: "35 hasta 20 min nomas,
// despues de 20 a 35 min manejando 45 aus y 35 min a 45 min a 60 aus". Until
// then it was $35 up to 25 minutes and $60 from 25 to 45, so the whole Lower
// North Shore, Chatswood and the CBD paid the same as Bondi.
export const FEE_BANDS = [
  { maxMinutes: 20, fee: 35 },
  { maxMinutes: 35, fee: 45 },
  { maxMinutes: PERIMETER_MAX_MINUTES, fee: 60 },
];

// The far peninsula (removed 7-dec-2026): Newport to Palm Beach used to pay a
// flat fee whatever the clock said, because from Curl Curl it was the home
// corridor. From Bondi Junction it is 60 to 81 minutes away, so it pays what
// the clock says, like everyone else - past 45 minutes that is the per-km
// estimate below and a quote, not a card.

// The fees a booking is ever allowed to be charged. Used to sanity-check a
// payment that arrives while the address cannot be re-resolved (see
// handleCreateBooking): anything not on this list is refused.
export const VALID_FEES = [...new Set(FEE_BANDS.map((b) => b.fee))].sort((a, b) => a - b);

// ── Past the perimeter: a per-kilometre estimate ──────────────────────────
//
// Beyond 45 minutes there is no band, so until 2026-12-06 the customer saw
// "we quote that area case by case" and no number at all. Diego, that day:
// "calcule 1.7 dollar por kilometro recorrido y asi pueden saber cuanto les
// saldra el fee hasta su casa".
//
// It is an ESTIMATE that is shown, never charged. These bookings still end
// on "Ask for my price" with no card, and Diego confirms the figure when he
// replies. Nothing on the payment path reads this, and it is deliberately NOT
// in VALID_FEES: a card payment for it would be refused.
//
// - Kilometres are ONE WAY, base to the address ("hasta su casa"), by road:
//   the same `km` the router already returns for the message to Diego.
// - Never below the top band. A 46-minute address only 30 km out would
//   otherwise come to $51, cheaper than the $60 a 40-minute one pays.
// - Whole dollars, no cents (Diego, 2026-12-24): up to .50 rounds down, above
//   it rounds up. 36 km is $61.20 -> $61, 41 km is $69.70 -> $70, and 45 km
//   is $76.50 -> $76. Worked in integer cents so 1.7's float error can't tip
//   an exact .50 the wrong way.
export const OUT_OF_ZONE_RATE_PER_KM = 1.7;
export const OUT_OF_ZONE_MIN_FEE = FEE_BANDS[FEE_BANDS.length - 1].fee;

export function estimateOutOfZoneFee(km) {
  // Number(null) is 0, so null/'' fall out at the `<= 0` with no special case.
  const d = Number(km);
  if (!Number.isFinite(d) || d <= 0) return null;
  const cents = Math.round(d * OUT_OF_ZONE_RATE_PER_KM * 100);
  const dollars = Math.floor(cents / 100) + (cents % 100 > 50 ? 1 : 0);
  return Math.max(dollars, OUT_OF_ZONE_MIN_FEE);
}

// There used to be a second hand-drawn zone here: Terrey Hills, Duffys Forest,
// Cottage Point and Ingleside at the first band's fee, because at 26 minutes
// the two-band ladder priced them like the CBD. With the middle band back
// (5-nov-2026) Diego chose "según minutos": they pay what the clock says,
// like everyone else, so the zone is gone.

export function feeForMinutes(minutes) {
  const band = FEE_BANDS.find((b) => minutes <= b.maxMinutes);
  return band ? band.fee : null;
}

// "1h 5min" rather than "65 min" - Diego reads these on a phone while deciding
// whether a job is worth the drive, and hours are what he thinks in.
export function formatMinutes(minutes) {
  // Number(null) is 0, not NaN, so a missing value has to be rejected BEFORE
  // the conversion - otherwise "no route" renders as "0min" in a message to
  // Diego, which reads like the job is next door.
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return '';
  const m = Math.round(minutes);
  if (m < 60) return `${m}min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}h ${rest}min` : `${h}h`;
}

// Decides coverage from whatever the lookups managed to return. Pure, so the
// rules can be tested without a network or a database.
//
//   minutes - real driving minutes from BASE, or null if routing failed
//   zone    - a `callout_zones` match ({ calloutFee, zoneName }), or null
//   km      - road distance, for the message to Diego. Never affects the price.
//
// Returns { covered, calloutFee, minutes, km, zoneName, basis }.
// `covered` is deliberately three-valued: 'in' | 'out' | 'unknown'.
// 'unknown' does NOT mean rejected: the person keeps their booking and ends
// on a free quote request, exactly like an out-of-perimeter address.
export function resolveCoverage({ minutes = null, zone = null, km = null } = {}) {
  // `minutes` arrives from the router, which assumes empty roads. Everything
  // below - the bands, the perimeter, the number Diego reads in his WhatsApp
  // message - is in REAL minutes. Converted once, here.
  const real = toRealMinutes(minutes);
  const mins = real === null ? null : Math.round(real);
  const distanceKm = Number.isFinite(km) ? Math.round(km) : null;

  // Layer 1: real driving time. The only measure that matches what the trip
  // actually costs, so it wins whenever it is available.
  if (mins !== null) {
    if (mins > PERIMETER_MAX_MINUTES) {
      return {
        covered: 'out',
        calloutFee: null,
        minutes: mins,
        km: distanceKm,
        zoneName: zone?.zoneName ?? null,
        basis: 'driving-time',
      };
    }
    return {
      covered: 'in',
      calloutFee: feeForMinutes(mins),
      minutes: mins,
      km: distanceKm,
      zoneName: zone?.zoneName ?? null,
      basis: 'driving-time',
    };
  }

  // Layer 2: routing was unavailable, but the suburb is one we have priced.
  // The fee is trusted as-is. Whether it is inside the perimeter is inferred
  // from that fee: the bands above stop at $60 ($55 before 3-nov-2026, $45
  // before 24-oct-2026), so a
  // zone priced higher was always a trip beyond the 45-minute line.
  if (zone && Number.isFinite(Number(zone.calloutFee))) {
    const fee = Number(zone.calloutFee);
    const maxInPerimeterFee = FEE_BANDS[FEE_BANDS.length - 1].fee;
    if (fee > maxInPerimeterFee) {
      return {
        covered: 'out',
        calloutFee: null,
        minutes: null,
        km: null,
        zoneName: zone.zoneName ?? null,
        basis: 'zone-fee',
      };
    }
    return {
      covered: 'in',
      calloutFee: fee,
      minutes: null,
      km: null,
      zoneName: zone.zoneName ?? null,
      basis: 'zone-fee',
    };
  }

  // Layer 3: nothing resolved. A typo, a new estate, a geocoder that was down,
  // an address written in a way nobody anticipated.
  //
  // No fee is quoted and NOTHING is charged. Diego's rule, and the right one:
  // if we cannot work out what the trip costs, we do not take the customer's
  // money on a guess - we ask. An earlier draft charged the cheapest band and
  // confirmed by hand, which risked billing $35 for a trip to Katoomba and
  // then having to refund it.
  //
  // This is still NOT a rejection. The person keeps their whole booking and
  // ends on the same quote request as an out-of-perimeter address: their
  // details reach Diego, he answers personally. Nobody is turned away.
  return {
    covered: 'unknown',
    calloutFee: null,
    minutes: null,
    km: null,
    zoneName: null,
    basis: 'unresolved',
  };
}

// True when the booking should ask for a quote instead of taking a card.
// Covers BOTH "we know it is too far" and "we could not work out where it is":
// in either case we do not know what the trip costs, so we do not charge for
// it. The customer's experience is the same - no card, a message to Diego.
export function needsQuote(resolution) {
  return resolution?.covered === 'out' || resolution?.covered === 'unknown';
}
