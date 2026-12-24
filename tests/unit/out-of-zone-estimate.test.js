// tests/unit/out-of-zone-estimate.test.js
//
// Past the 45-minute perimeter the customer now sees $1.70 per km of road,
// one way, from the base to their address (Diego, 2026-12-06). The rules that
// must hold: the number is the server's, it never goes below the top band, an
// address we could not place gets no number, and nothing ever charges it.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  estimateOutOfZoneFee,
  OUT_OF_ZONE_RATE_PER_KM,
  OUT_OF_ZONE_MIN_FEE,
  FEE_BANDS,
  VALID_FEES,
} from '../../api/_coverage.js';

const read = (p) => fs.readFileSync(path.join(import.meta.dirname, '../../', p), 'utf8');

describe('estimateOutOfZoneFee - $1.70 per km, one way', () => {
  it('is the rate Diego set', () => {
    expect(OUT_OF_ZONE_RATE_PER_KM).toBe(1.7);
  });

  it('multiplies road km by the rate, in whole dollars', () => {
    expect(estimateOutOfZoneFee(62)).toBe(105); // $105.40
    expect(estimateOutOfZoneFee(110)).toBe(187);
  });

  it('rounds .50 and under down, anything above up (Diego, 2026-12-24)', () => {
    expect(estimateOutOfZoneFee(36)).toBe(61); // $61.20
    expect(estimateOutOfZoneFee(93)).toBe(158); // $158.10
    expect(estimateOutOfZoneFee(45)).toBe(76); // $76.50 - exactly half goes down
    expect(estimateOutOfZoneFee(41)).toBe(70); // $69.70
    expect(estimateOutOfZoneFee(38)).toBe(65); // $64.60
  });

  it('never comes in under the top in-perimeter band', () => {
    // 30 km x 1.70 = $51, less than a 40-minute address pays inside the zone.
    expect(OUT_OF_ZONE_MIN_FEE).toBe(FEE_BANDS[FEE_BANDS.length - 1].fee);
    expect(estimateOutOfZoneFee(30)).toBe(OUT_OF_ZONE_MIN_FEE);
  });

  it('gives no figure when there is no distance to multiply', () => {
    for (const km of [null, undefined, '', 0, -5, NaN, 'far'])
      expect(estimateOutOfZoneFee(km), String(km)).toBeNull();
  });

  it('is never a fee a card payment can be accepted at', () => {
    // A $105 payment arriving at create-booking must be refused: the
    // estimate is shown, never charged.
    expect(VALID_FEES).not.toContain(estimateOutOfZoneFee(62));
  });
});

describe('the server hands the estimate out, only for a known "out"', () => {
  const auth = read('api/auth.js');

  it('both public coverage endpoints include it', () => {
    const uses = auth.match(/\.\.\.outOfZoneEstimate\(r\)/g) || [];
    expect(uses.length).toBe(2);
  });

  it('an unplaced address ("unknown") gets no figure', () => {
    expect(auth).toMatch(/estimatedFee: r\.covered === 'out' \? estimateOutOfZoneFee\(r\.km\) : null/);
  });

  it("Diego's WhatsApp says which figure the customer saw", () => {
    expect(auth).toContain('Tarifa estimada que me mostro');
  });
});

describe('the browser only draws it', () => {
  const app = read('js/app.js');

  it('reads estimatedFee from the server and never multiplies a rate itself', () => {
    const fn = app.match(/function ozCalcHtml\(info\) \{[\s\S]*?\n\}\n/)?.[0] || '';
    expect(fn).toContain('info?.estimatedFee');
    expect(fn).not.toMatch(/km \* rate(?! <)/);
  });

  it('shows the server figure with no cents', () => {
    const fn = app.match(/function ozCalcHtml\(info\) \{[\s\S]*?\n\}\n/)?.[0] || '';
    expect(fn).toContain('data-oz-dec="0"');
    expect(fn).not.toContain('fee.toFixed(2)');
    expect(app).not.toMatch(/estimatedFee\)\.toFixed\(2\)/);
  });

  it('the desktop checker uses the same card', () => {
    expect(read('js/landing-inline.js')).toContain('window.__drbikeOzCalc.html(data)');
  });
});

describe('the chatbot knows the rule but does not do the maths', () => {
  const chat = read('api/chat.js');
  it('quotes the rate from the same constant', () => {
    expect(chat).toContain('${OUT_OF_ZONE_RATE_PER_KM.toFixed(2)} per km');
    expect(chat).toContain('never multiply it out yourself');
  });
});
