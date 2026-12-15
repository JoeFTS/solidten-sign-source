#!/usr/bin/env node
/**
 * Solid Ten Sign: writes `time-zone-data.ts`, the bundled zone table that decides which time zone
 * names are valid and how old names map to current ones. Server and browser use the same table, so
 * the answer never depends on the zone data of a runtime.
 *
 * Source: a tzdata `tzdata.zi` file in the MAIN format (zic input; one `Z name ...` line per zone and
 * one `L target name` line per link, which includes the `backward` file). The rearguard format is
 * refused: it keeps CST6CDT, EST5EDT, MST7MDT and PST8PDT as zones, which tzdata 2024b made links.
 * Plus the app's offered list (`@vvo/tzdb` time-zones-names.json, as in `time-zones.ts`).
 *
 * Run from the repository root (no network, no packages):
 *   node packages/lib/constants/generate-time-zone-data.mjs [path/to/tzdata.zi]
 * Default path: /usr/share/zoneinfo.default/tzdata.zi (macOS main format), then
 * /usr/share/zoneinfo/tzdata.zi. On Linux, `tzdata.zi` ships in /usr/share/zoneinfo; or build it
 * from the IANA tzdata tarball with `make tzdata.zi`.
 *
 * Rules for the table
 * - Canonical names: every name in the app's offered list (`TIME_ZONES`), every tzdata zone that is
 *   not offered (the fixed-offset zones Etc/GMT-14 .. Etc/GMT+12), minus `Factory`, minus the GMT
 *   names below.
 * - Aliases: every other tzdata name (links, mostly from `backward`) maps to a canonical name of the
 *   same tzdata zone. An offered name is never an alias, even when tzdata made it a link
 *   ("Europe/Amsterdam" stays itself and does not become "Europe/Brussels").
 * - Same place first: tzdata links an old name to any zone with the same clocks since 1970, so
 *   "Iceland" points at Africa/Abidjan and "Africa/Asmera" at Africa/Nairobi. The `backward` file
 *   names the better target only in comments, which tzdata.zi drops. So the script asks the ICU of
 *   the Node that runs it (Unicode CLDR keeps one id per place): when ICU names an offered zone of
 *   the SAME tzdata zone ("Iceland" -> Atlantic/Reykjavik, "Africa/Asmera" -> Africa/Asmara), that
 *   name is used. Otherwise the tzdata target is used. ICU is used only here, when the file is
 *   made, never when the app runs.
 * - The GMT spellings (Etc/GMT, GMT, GMT0, Greenwich, ...) map to Etc/UTC, as the UTC spellings do.
 *   Same offset, and the stamps print "UTC" for every one.
 * - Names that are not tzdata names (Java-era ids such as "BST" or "IST", "SystemV/EST5") are not
 *   in the table, so they are not valid anywhere, whatever a runtime's ICU accepts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(here, '../../..');

const DEFAULT_SOURCES = ['/usr/share/zoneinfo.default/tzdata.zi', '/usr/share/zoneinfo/tzdata.zi'];

const sourcePath = process.argv[2] ?? DEFAULT_SOURCES.find((candidate) => fs.existsSync(candidate));

if (!sourcePath || !fs.existsSync(sourcePath)) {
  console.error('No tzdata.zi found. Give its path as the first argument.');
  process.exit(1);
}

const source = fs.readFileSync(sourcePath, 'utf8');

const versionLine = /^# version (\S+)/m.exec(source);

if (!versionLine) {
  console.error(`${sourcePath} has no "# version" line; it is not a tzdata.zi file.`);
  process.exit(1);
}

const tzdataVersion = versionLine[1];

if (tzdataVersion.includes('rearguard')) {
  console.error(`${sourcePath} is in the rearguard format (${tzdataVersion}). Use a main-format tzdata.zi.`);
  process.exit(1);
}

const zones = new Set();
const links = new Map();

for (const line of source.split('\n')) {
  const fields = line.trim().split(/\s+/);

  if (fields[0] === 'Z') {
    zones.add(fields[1]);
  }

  if (fields[0] === 'L') {
    links.set(fields[2], fields[1]);
  }
}

const offered = [
  'Etc/UTC',
  ...JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'node_modules/@vvo/tzdb/time-zones-names.json'), 'utf8')),
];
const offeredSet = new Set(offered);

const UTC_ZONE = 'Etc/UTC';
const GMT_NAMES = new Set(['Etc/GMT', 'Etc/GMT+0', 'Etc/GMT-0', 'Etc/GMT0', 'Etc/Greenwich']);
const isGmtName = (name) => GMT_NAMES.has(name) || links.get(name) === 'Etc/GMT';

const problems = [];

for (const name of offered) {
  if (!zones.has(name) && !links.has(name)) {
    problems.push(`offered zone ${name} is not a tzdata name`);
  }
}

const canonical = new Set(offered);

for (const zone of zones) {
  if (zone !== 'Factory' && !isGmtName(zone)) {
    canonical.add(zone);
  }
}

const canonicalOf = (name) => {
  if (offeredSet.has(name)) {
    return name;
  }

  if (name === UTC_ZONE || isGmtName(name)) {
    return UTC_ZONE;
  }

  if (zones.has(name)) {
    return name;
  }

  const target = links.get(name);

  return target === undefined ? undefined : canonicalOf(target);
};

/** The tzdata zone a name ends at (links followed), for the same-zone check. */
const tzdataZoneOf = (name) => {
  let current = name;

  for (let step = 0; step < 5 && links.has(current); step++) {
    current = links.get(current);
  }

  return zones.has(current) ? current : undefined;
};

const icuIdOf = (name) => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

/** ICU's id for each offered name -> the offered name ("Africa/Asmera" -> "Africa/Asmara"). */
const offeredByIcuId = new Map();

for (const name of offered) {
  const icuId = icuIdOf(name);

  if (icuId !== undefined && icuId !== 'UTC' && !offeredByIcuId.has(icuId)) {
    offeredByIcuId.set(icuId, name);
  }
}

const samePlaceChoices = [];

/** The offered name ICU gives for an old name, when it is the same tzdata zone; else undefined. */
const samePlaceOffered = (name) => {
  const icuId = icuIdOf(name);

  if (icuId === undefined) {
    return undefined;
  }

  const candidate = offeredSet.has(icuId) ? icuId : offeredByIcuId.get(icuId);

  if (candidate === undefined || tzdataZoneOf(candidate) !== tzdataZoneOf(name)) {
    return undefined;
  }

  return candidate;
};

const aliases = new Map();

for (const name of [...links.keys(), ...GMT_NAMES]) {
  if (canonical.has(name)) {
    continue;
  }

  const tzdataTarget = canonicalOf(name);
  const samePlace = isGmtName(name) ? undefined : samePlaceOffered(name);
  const target = samePlace ?? tzdataTarget;

  if (samePlace !== undefined && samePlace !== tzdataTarget) {
    samePlaceChoices.push(`${name}: ${samePlace} (tzdata link target: ${tzdataTarget})`);
  }

  if (target === undefined || !canonical.has(target)) {
    problems.push(`alias ${name} has no canonical target`);
    continue;
  }

  aliases.set(name, target);
}

const lowerCaseNames = new Map();

for (const name of [...canonical, ...aliases.keys()]) {
  const lowerCase = name.toLowerCase();

  if (lowerCaseNames.has(lowerCase)) {
    problems.push(`${name} and ${lowerCaseNames.get(lowerCase)} differ only in letter case`);
  }

  lowerCaseNames.set(lowerCase, name);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}

/** An object key as the repository's formatter writes it: quoted only when it must be. */
const toObjectKey = (name) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : `'${name}'`);

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const canonicalList = [...canonical].sort(byName);
const aliasList = [...aliases].sort(([a], [b]) => byName(a, b));

const output = `// GENERATED FILE. Do not edit by hand.
// Made by generate-time-zone-data.mjs (next to this file) from tzdata ${tzdataVersion} (tzdata.zi, main format)
// and the app's offered list (@vvo/tzdb time-zones-names.json); same-place choices from the ICU of
// Node ${process.versions.node} (ICU ${process.versions.icu}, tzdata ${process.versions.tz}). Rules: see that script.

/** The tzdata release the table was made from. */
export const TIME_ZONE_DATA_VERSION = '${tzdataVersion}';

/**
 * Every valid zone name in its canonical spelling: the offered list (TIME_ZONES) plus the tzdata
 * fixed-offset zones (Etc/GMT-14 .. Etc/GMT+12).
 */
export const CANONICAL_TIME_ZONE_NAMES: readonly string[] = [
${canonicalList.map((name) => `  '${name}',`).join('\n')}
];

/**
 * Old and other tzdata names (links, mostly from tzdata \`backward\`) and the canonical name each
 * maps to. Every target is in CANONICAL_TIME_ZONE_NAMES.
 */
export const TIME_ZONE_ALIASES: Readonly<Record<string, string>> = {
${aliasList.map(([from, to]) => `  ${toObjectKey(from)}: '${to}',`).join('\n')}
};
`;

for (const choice of samePlaceChoices) {
  console.log(`same place: ${choice}`);
}

const outputPath = path.join(here, 'time-zone-data.ts');

fs.writeFileSync(outputPath, output);

console.log(
  `Wrote ${path.relative(repositoryRoot, outputPath)}: tzdata ${tzdataVersion}, ${canonicalList.length} canonical names, ${aliasList.length} aliases.`,
);
