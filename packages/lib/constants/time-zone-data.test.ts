import { DateTime, IANAZone } from 'luxon';
import { describe, expect, it } from 'vitest';

import { toRuntimeTimeZone, validateTimeZone } from '../utils/time-zone';
import { CANONICAL_TIME_ZONE_NAMES, TIME_ZONE_ALIASES, TIME_ZONE_DATA_VERSION } from './time-zone-data';
import { TIME_ZONES } from './time-zones';

const CANONICAL = new Set(CANONICAL_TIME_ZONE_NAMES);
const ALL_TABLE_NAMES = [...CANONICAL_TIME_ZONE_NAMES, ...Object.keys(TIME_ZONE_ALIASES)];

/** Java-era ids that ICU accepts but that are not tzdata names (round 2 finding M-1). */
const JAVA_ERA_IDS = [
  'ACT',
  'AET',
  'AGT',
  'ART',
  'AST',
  'BET',
  'BST',
  'CAT',
  'CNT',
  'CST',
  'CTT',
  'EAT',
  'ECT',
  'IET',
  'IST',
  'JST',
  'MIT',
  'NET',
  'NST',
  'PLT',
  'PNT',
  'PRT',
  'PST',
  'SST',
  'VST',
];

/** Removed from tzdata (SystemV in 2020b, the others earlier); old ICU builds still knew some. */
const REMOVED_IDS = [
  'SystemV/AST4',
  'SystemV/AST4ADT',
  'SystemV/CST6',
  'SystemV/CST6CDT',
  'SystemV/EST5',
  'SystemV/EST5EDT',
  'SystemV/HST10',
  'SystemV/MST7',
  'SystemV/MST7MDT',
  'SystemV/PST8',
  'SystemV/PST8PDT',
  'SystemV/YST9',
  'SystemV/YST9YDT',
  'US/Pacific-New',
  'Canada/East-Saskatchewan',
];

describe(`bundled zone table (tzdata ${TIME_ZONE_DATA_VERSION})`, () => {
  it('has a tzdata version', () => {
    expect(TIME_ZONE_DATA_VERSION).toMatch(/^20\d\d[a-z]$/);
  });

  it('holds every zone the app offers, as canonical', () => {
    const missing = TIME_ZONES.filter((zone) => !CANONICAL.has(zone) || validateTimeZone(zone) !== zone);

    expect(missing).toEqual([]);
  });

  it('holds the fixed-offset zones tzdata has (Etc/GMT-14 .. Etc/GMT+12), and no others', () => {
    for (let hours = 1; hours <= 14; hours++) {
      expect(validateTimeZone(`Etc/GMT-${hours}`)).toBe(`Etc/GMT-${hours}`);
    }

    for (let hours = 1; hours <= 12; hours++) {
      expect(validateTimeZone(`Etc/GMT+${hours}`)).toBe(`Etc/GMT+${hours}`);
    }

    for (const zone of ['Etc/GMT+13', 'Etc/GMT+14', 'Etc/GMT-15', 'Etc/GMT+1.5']) {
      expect(validateTimeZone(zone), zone).toBeNull();
    }

    // The zero offsets are spellings of UTC.
    for (const zone of ['Etc/GMT', 'Etc/GMT+0', 'Etc/GMT-0', 'Etc/GMT0', 'GMT', 'GMT0', 'Greenwich', 'Etc/Greenwich']) {
      expect(validateTimeZone(zone), zone).toBe('Etc/UTC');
    }
  });

  it('points every alias at a canonical name; no name is both', () => {
    for (const [from, to] of Object.entries(TIME_ZONE_ALIASES)) {
      expect(CANONICAL.has(to), `${from} -> ${to}`).toBe(true);
      expect(CANONICAL.has(from), from).toBe(false);
    }
  });

  it('has no two names that differ only in letter case', () => {
    const lowerCase = ALL_TABLE_NAMES.map((name) => name.toLowerCase());

    expect(new Set(lowerCase).size).toBe(lowerCase.length);
  });

  it('refuses the Java-era ids, although this runtime ICU may accept them', () => {
    for (const id of JAVA_ERA_IDS) {
      expect(validateTimeZone(id), id).toBeNull();
      expect(validateTimeZone(id.toLowerCase()), id).toBeNull();
    }
  });

  it('refuses SystemV and other removed ids', () => {
    for (const id of REMOVED_IDS) {
      expect(validateTimeZone(id), id).toBeNull();
    }
  });

  it('accepts the real tzdata names among the short ones (tzdata 2024b links)', () => {
    expect(validateTimeZone('EST')).toBe('America/Panama');
    expect(validateTimeZone('MST')).toBe('America/Phoenix');
    expect(validateTimeZone('HST')).toBe('Pacific/Honolulu');
    expect(validateTimeZone('CET')).toBe('Europe/Brussels');
    expect(validateTimeZone('MET')).toBe('Europe/Brussels');
    expect(validateTimeZone('EET')).toBe('Europe/Athens');
    expect(validateTimeZone('WET')).toBe('Europe/Lisbon');
    expect(validateTimeZone('CST6CDT')).toBe('America/Chicago');
    expect(validateTimeZone('EST5EDT')).toBe('America/New_York');
    expect(validateTimeZone('MST7MDT')).toBe('America/Denver');
    expect(validateTimeZone('PST8PDT')).toBe('America/Los_Angeles');
  });

  it.each([
    ['Asia/Calcutta', 'Asia/Kolkata'],
    ['Europe/Kiev', 'Europe/Kyiv'],
    ['America/Thunder_Bay', 'America/Toronto'],
    ['America/Nipigon', 'America/Toronto'],
    ['America/Rainy_River', 'America/Winnipeg'],
    ['America/Pangnirtung', 'America/Iqaluit'],
    ['America/Yellowknife', 'America/Edmonton'],
    ['Asia/Choibalsan', 'Asia/Ulaanbaatar'],
    ['Australia/Currie', 'Australia/Hobart'],
    ['America/Montreal', 'America/Toronto'],
    ['America/Santa_Isabel', 'America/Tijuana'],
    ['Pacific/Johnston', 'Pacific/Honolulu'],
    ['US/Eastern', 'America/New_York'],
    ['US/East-Indiana', 'America/Indiana/Indianapolis'],
    ['UTC', 'Etc/UTC'],
    ['Zulu', 'Etc/UTC'],
    ['America/Argentina/ComodRivadavia', 'America/Argentina/Catamarca'],
    // Same place, not only the same clocks: tzdata links these to another country's zone.
    ['Iceland', 'Atlantic/Reykjavik'],
    ['Africa/Asmera', 'Africa/Asmara'],
    ['Pacific/Truk', 'Pacific/Chuuk'],
  ])('maps %s to %s, in any letter case', (from, to) => {
    expect(validateTimeZone(from)).toBe(to);
    expect(validateTimeZone(from.toLowerCase())).toBe(to);
    expect(validateTimeZone(from.toUpperCase())).toBe(to);
    expect(validateTimeZone(` ${from} `)).toBe(to);
  });

  it('is idempotent on every table name', () => {
    for (const name of ALL_TABLE_NAMES) {
      const canonical = validateTimeZone(name);

      expect(canonical, name).not.toBeNull();
      expect(validateTimeZone(canonical), name).toBe(canonical);
    }
  });
});

describe(`the table and this Node agree (Node ${process.versions.node}, ICU ${process.versions.icu}, tzdata ${process.versions.tz})`, () => {
  it('this Node can compute every canonical zone with its own name (stamps use it as it is)', () => {
    const notComputable = CANONICAL_TIME_ZONE_NAMES.filter(
      (zone) => !IANAZone.isValidZone(zone) || toRuntimeTimeZone(zone) !== zone,
    );

    expect(notComputable).toEqual([]);
  });

  it('every alias has the same clocks as its canonical zone in this Node, in winter and summer', () => {
    const instants = ['2026-01-15T12:00:00Z', '2026-07-15T12:00:00Z'].map((iso) => DateTime.fromISO(iso));

    const different = Object.entries(TIME_ZONE_ALIASES).filter(([from, to]) => {
      if (!IANAZone.isValidZone(from)) {
        // Not every alias is known to every ICU; only the canonical name is needed.
        return false;
      }

      return instants.some((instant) => instant.setZone(from).offset !== instant.setZone(to).offset);
    });

    expect(different).toEqual([]);
  });
});
