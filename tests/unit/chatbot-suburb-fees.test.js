// tests/unit/chatbot-suburb-fees.test.js - asked "how much to Bondi?" on
// 5-nov-2026 the chatbot said $35 ($154 in total): it knew the fee bands but
// not how far Bondi is, and guessed from "Eastern Suburbs". Bondi Beach was 44
// minutes, $60. The bot now gets measured minutes, and the fee for each
// comes from the same function the booking charges with.
//
// The base moved from Curl Curl to Bondi Junction on 7-dec-2026 and every
// suburb was measured again; the expectations below are the new minutes.
//
// With that list in the prompt (#590) it STILL said "Bondi Beach is $35 ...
// about 44 minutes" three times out of three, so the suburbs a customer names
// are now looked up in code and handed to the model as facts.
// Run: npm test

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import {
  formatSuburbFees,
  formatFeeBands,
  suburbFactsFor,
  MEASURED_MINUTES,
} from '../../api/chat.js';
import { FEE_BANDS, feeForMinutes } from '../../api/_coverage.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const chat = readFileSync(join(root, 'api/chat.js'), 'utf8');
const lineFor = (block, name) => block.split('\n').find((l) => l.startsWith(`- ${name}:`));

describe('the chatbot quotes suburbs from measured driving time', () => {
  const block = formatSuburbFees();

  it('Bondi and Bondi Beach are the first band', () => {
    expect(lineFor(block, 'Bondi Beach')).toBe('- Bondi Beach: 8 min - visit & diagnosis fee $35');
    expect(lineFor(block, 'Bondi')).toMatch(new RegExp(`fee \\$${FEE_BANDS[0].fee}$`));
  });

  it('Manly and Mosman are the middle band', () => {
    expect(lineFor(block, 'Manly')).toMatch(new RegExp(`fee \\$${FEE_BANDS[1].fee}$`));
    expect(lineFor(block, 'Mosman')).toMatch(new RegExp(`fee \\$${FEE_BANDS[1].fee}$`));
  });

  it('Mona Vale is outside the same-day area, with no price', () => {
    expect(lineFor(block, 'Mona Vale')).toMatch(
      /outside the same-day area, by arrangement, no fixed price$/
    );
  });

  // Measured without a postcode (5-nov), "Randwick NSW" was the council area:
  // the bot said outside while a Randwick address booked at $60. With the
  // postcode it is the suburb a customer types.
  it('Randwick is measured as the suburb a customer types, not the council', () => {
    expect(lineFor(block, 'Randwick')).toBe('- Randwick: 9 min - visit & diagnosis fee $35');
  });

  it('every listed suburb gets exactly the fee the booking would charge', () => {
    for (const [name, minutes] of MEASURED_MINUTES) {
      const fee = feeForMinutes(minutes);
      const line = lineFor(block, name);
      if (fee === null) expect(line, name).toMatch(/outside the same-day area/);
      else expect(line, name).toMatch(new RegExp(`fee \\$${fee}$`));
    }
  });

  // The Terrey Hills flat fee went on 5-nov-2026; it pays by the clock now,
  // and from Bondi Junction the clock puts it past the perimeter.
  it('no flat fee for Terrey Hills any more', () => {
    expect(formatFeeBands()).not.toContain('Terrey Hills');
    expect(lineFor(block, 'Terrey Hills')).toMatch(/outside the same-day area/);
  });

  // The far peninsula lost its flat fee on 7-dec-2026, so it is listed by
  // minutes like anywhere else.
  it('the far peninsula is listed by the clock, outside the same-day area', () => {
    for (const name of ['Newport', 'Avalon Beach', 'Palm Beach']) {
      expect(lineFor(block, name), name).toMatch(/outside the same-day area/);
    }
    expect(formatFeeBands()).not.toMatch(/Palm Beach|flat/);
  });

  // A "Bondi Junction: 1 min" line would tell the model, and through it the
  // customer, where the base is.
  it('the base suburb is not in the list', () => {
    expect(lineFor(block, 'Bondi Junction')).toBeUndefined();
  });

  it('the prompt carries the list and no longer names Randwick as covered', () => {
    expect(chat).toContain('${formatSuburbFees()}');
    expect(chat).not.toContain('Eastern Suburbs (Bondi, Paddington, Randwick)');
  });
});

describe('the suburbs a customer names are looked up, not left to the model', () => {
  it('the exact question that got $35', () => {
    expect(suburbFactsFor('How much is the visit fee to Bondi?')).toBe(
      '- Bondi: 5 min - visit & diagnosis fee $35'
    );
  });

  it('Bondi Junction never produces a line of its own', () => {
    expect(suburbFactsFor("I'm in Bondi Junction")).not.toContain('Bondi Junction');
  });

  it('several suburbs, any case', () => {
    const facts = suburbFactsFor('newtown or MANLY, whichever is cheaper');
    expect(facts).toContain('- Manly: 35 min');
    expect(facts).toContain('- Newtown: 20 min');
  });

  it('an outside suburb gets no price', () => {
    expect(suburbFactsFor('Do you come to Mona Vale?')).toMatch(/^- Mona Vale: 55 min - outside/);
  });

  it('CBD and "the city" are the CBD', () => {
    expect(suburbFactsFor('how much in the CBD')).toMatch(/^- Sydney CBD: 13 min/);
    expect(suburbFactsFor('I work in the city')).toMatch(/^- Sydney CBD: 13 min/);
  });

  it('no suburb, no facts - and no false hit inside another word', () => {
    expect(suburbFactsFor('How much is a Tune-Up?')).toBe('');
    expect(suburbFactsFor('My bike is a Ryder')).toBe('');
  });

  it('the handler puts the facts in the prompt', () => {
    expect(chat).toContain('THE CUSTOMER HAS NAMED THESE SUBURBS');
    expect(chat).toContain('${suburbFacts}');
  });
});
