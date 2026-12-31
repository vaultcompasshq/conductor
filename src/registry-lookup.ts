// The one place conductor talks to a network: the public npm registry, for
// "conductor doctor" (issue 185).
//
// IMPORTED ONLY BY src/doctor.ts, which src/cli.ts loads with a dynamic
// import inside the doctor command's action and nowhere else. "conductor run"
// and "conductor init" therefore never load this file, let alone call it:
// a run stays a function of the repository and the installed tools
// (tests/doctor-import-graph.test.ts holds that by parsing the imports).
//
// What leaves the machine is a GET of at most four fixed URLs, one per
// package name in FAMILY_PACKAGES. No version, no path, no repository data, no header
// beyond what fetch itself sends, and no redirect is followed, so a name is
// never sent anywhere but REGISTRY_ORIGIN. A registry setting (.npmrc,
// npm_config_registry) is deliberately NOT read: honouring one would send
// the names wherever a file in the repository says. A private mirror is a
// documented limit of this command, not a flag.
//
// What comes back is untrusted. The document is capped in size, parsed as
// JSON, and only three things are taken out of it: version keys that match a
// strict x.y.z shape, publish times that match a strict UTC timestamp, and
// whether a version is marked deprecated (never the words of the mark). One
// response header is read, Date, and only to compare it with this machine's
// clock (clockDisagrees). None of it is printed as received: a version is
// re-rendered from its three numbers and a time from its parsed instant, so
// nothing in the document can put a character of its own on a line this
// command prints.

/** The registry asked. Fixed: see the header for why no setting changes it. */
export const REGISTRY_ORIGIN = 'https://registry.npmjs.org';

/** The four packages, by the short name doctor prints. The values are the only names ever sent. */
export const FAMILY_PACKAGES = {
  conductor: '@vaultcompass/conductor',
  'dep-guard': '@vaultcompass/dep-guard',
  'vault-guard': '@vaultcompass/vault-guard',
  'intent-guard': '@vaultcompass/intent-guard',
} as const;

export type FamilyName = keyof typeof FAMILY_PACKAGES;

export const FAMILY_NAMES = Object.keys(FAMILY_PACKAGES) as FamilyName[];

/** A package name as one path segment: every slash encoded the way the npm client encodes the scope's. */
export function encodePackageName(name: string): string {
  return name.replaceAll('/', '%2f');
}

/** The package document's URL. */
export function registryUrl(name: FamilyName): string {
  return REGISTRY_ORIGIN + '/' + encodePackageName(FAMILY_PACKAGES[name]);
}

/** The largest package document read. A larger one is a failed lookup (too-large), never a partial read. */
export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

/** How long one lookup may take, connection and body together. */
export const DEFAULT_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * Doctor's own window: how many days a release has to have been on npm before
 * doctor compares with it or recommends it. A constant, with no option, and
 * NOT dep-guard's minAgeDays setting, which is about a repository's
 * dependencies and is never read here: conductor never reads a gate's own
 * config.
 */
export const MINIMUM_RELEASE_AGE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far the registry's Date header may be from this machine's clock, and how far ahead of it a publish time may be. */
const CLOCK_TOLERANCE_MS = DAY_MS;

/** A release version, as three numbers. Never a prerelease: those are not counted as published. */
export interface ReleaseVersion {
  major: number;
  minor: number;
  patch: number;
}

/**
 * x.y.z and nothing else: no leading v, no leading zero, no prerelease, no
 * build metadata, at most nine digits a component so each is an exact number.
 */
const RELEASE_SHAPE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function parseReleaseVersion(text: string): ReleaseVersion | null {
  const match = RELEASE_SHAPE.exec(text);
  return match === null ? null : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** Numeric, component by component: 1.10.0 is above 1.9.0. Negative, zero or positive, like a sort comparator. */
export function compareReleaseVersions(a: ReleaseVersion, b: ReleaseVersion): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/** Rendered from the numbers, so the text is this file's and not the document's. */
export function renderReleaseVersion(version: ReleaseVersion): string {
  return version.major + '.' + version.minor + '.' + version.patch;
}

/** A newer release that was not chosen, and why. */
export interface NewerRelease {
  version: string;
  /** younger: still inside the window (MINIMUM_RELEASE_AGE_DAYS). age-unknown: no usable publish time (publishTime). */
  reason: 'younger' | 'age-unknown';
  /** ISO 8601, UTC; null when the reason is age-unknown. */
  publishedAt: string | null;
}

export type LookupFailure =
  | { kind: 'network-error' }
  | { kind: 'timeout'; seconds: number }
  | { kind: 'http-status'; status: number }
  | { kind: 'too-large' }
  | { kind: 'unparseable' }
  | { kind: 'no-eligible-version' }
  /** The answer's Date header is more than a day from this machine's clock, so no age can be trusted. */
  | { kind: 'clock-mismatch' }
  /**
   * The installed version is newer than the published one and the registry
   * lists it with no usable publish time. Set by src/doctor.ts, which
   * knows what is installed; never by lookupPublished.
   */
  | { kind: 'installed-age-unknown' };

export type Lookup =
  | {
      ok: true;
      /** The newest release at least the minimum age old, not deprecated, not a prerelease. */
      version: string;
      /** ISO 8601, UTC. */
      publishedAt: string;
      /** The newest release above version that was not chosen, or null. */
      newer: NewerRelease | null;
      /** Every release that is not deprecated and is still inside the window. */
      younger: string[];
      /** Every release that is not deprecated and has no usable publish time. */
      undated: string[];
      /** Every release that is deprecated, whatever its age. */
      deprecated: string[];
    }
  | { ok: false; failure: LookupFailure };

export interface HttpResponse {
  status: number;
  /** The Date header as received, or null for none. Compared with the clock and never printed. */
  date: string | null;
  body: AsyncIterable<Uint8Array> | null;
}

/**
 * The network call, as a parameter. The lookup is handed one; tests hand it a
 * fake, and only the doctor command hands it fetchGet.
 */
export type HttpGet = (url: string, signal: AbortSignal) => Promise<HttpResponse>;

/**
 * The real call. The URL, an abort signal and "do not follow a redirect":
 * no headers, no body, no credentials.
 */
export const fetchGet: HttpGet = async (url, signal) => {
  const response = await fetch(url, { signal, redirect: 'error' });
  return {
    status: response.status,
    date: response.headers.get('date'),
    body: response.body as AsyncIterable<Uint8Array> | null,
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 2026-01-02T03:04:05.678Z, the form the registry writes. Anything else is no time at all. */
const TIME_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * A version's publish time, or null when there is none to use: missing, not
 * of the one shape, or more than a day in the future. Nothing was published
 * tomorrow, so such a time says nothing about the release's age; within the
 * day it is a difference between two clocks, and the release is young.
 */
function publishTime(time: unknown, key: string, nowMs: number): number | null {
  if (!isRecord(time) || !Object.hasOwn(time, key)) {
    return null;
  }
  const value = time[key];
  if (typeof value !== 'string' || !TIME_SHAPE.test(value)) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed - nowMs <= CLOCK_TOLERANCE_MS ? parsed : null;
}

/** npm writes a non-empty string; anything set at all, other than false or '', is read as deprecated. */
function isDeprecated(entry: Record<string, unknown>): boolean {
  const value = entry.deprecated;
  return value !== undefined && value !== null && value !== false && value !== '';
}

/**
 * What "published" means, from a parsed package document. PURE.
 *
 * Counted: an own key of "versions" that is a plain x.y.z release, whose
 * entry is an object that is not marked deprecated. A prerelease, a key of
 * any other shape and a deprecated version are not counted at all.
 *
 * Of those, the newest one whose publish time in the "time" map is usable
 * (publishTime) and at least MINIMUM_RELEASE_AGE_DAYS old (exactly that age
 * counts) is the answer. A counted release above it that is younger, or has
 * no usable time, is named as "newer" and is never the answer: an age that
 * is not known is not an age that was met.
 *
 * The three lists say what the registry knows about a version that is NOT
 * the answer, so an installed version newer than the answer can be told
 * apart (src/doctor.ts). Each entry is re-rendered from its numbers. A
 * deprecated version is in its own list alone.
 */
export function selectPublished(document: unknown, name: FamilyName, nowMs: number): Lookup {
  if (!isRecord(document) || document.name !== FAMILY_PACKAGES[name] || !isRecord(document.versions)) {
    return { ok: false, failure: { kind: 'unparseable' } };
  }
  const oldEnough = nowMs - MINIMUM_RELEASE_AGE_DAYS * DAY_MS;
  let chosen: { version: ReleaseVersion; at: number } | null = null;
  let held: { version: ReleaseVersion; at: number | null } | null = null;
  const younger: string[] = [];
  const undated: string[] = [];
  const deprecated: string[] = [];
  for (const key of Object.keys(document.versions)) {
    const version = parseReleaseVersion(key);
    const entry = document.versions[key];
    if (version === null || !isRecord(entry)) {
      continue;
    }
    if (isDeprecated(entry)) {
      deprecated.push(renderReleaseVersion(version));
      continue;
    }
    const at = publishTime(document.time, key, nowMs);
    if (at !== null && at <= oldEnough) {
      if (chosen === null || compareReleaseVersions(version, chosen.version) > 0) {
        chosen = { version, at };
      }
      continue;
    }
    (at === null ? undated : younger).push(renderReleaseVersion(version));
    if (held === null || compareReleaseVersions(version, held.version) > 0) {
      held = { version, at };
    }
  }
  if (chosen === null) {
    return { ok: false, failure: { kind: 'no-eligible-version' } };
  }
  const newer: NewerRelease | null =
    held !== null && compareReleaseVersions(held.version, chosen.version) > 0
      ? {
          version: renderReleaseVersion(held.version),
          reason: held.at === null ? 'age-unknown' : 'younger',
          publishedAt: held.at === null ? null : new Date(held.at).toISOString(),
        }
      : null;
  return {
    ok: true,
    version: renderReleaseVersion(chosen.version),
    publishedAt: new Date(chosen.at).toISOString(),
    newer,
    younger,
    undated,
    deprecated,
  };
}

export interface LookupOptions {
  httpGet: HttpGet;
  /** The current time in milliseconds, injected so the age rule is testable. */
  nowMs: number;
  /** The limit on this lookup, not on a gate: a gate's limit is resolveTimeLimit's (src/gate-runner.ts). */
  lookupTimeoutMs?: number;
  maxBytes?: number;
}

/**
 * Whether an answer's Date header is more than a day from this machine's
 * clock. Every age here is measured from that clock, and one that is ahead
 * would let a release out of the window early. A header that is missing or is
 * no date proves nothing, and the lookup goes on.
 */
function clockDisagrees(date: string | null, nowMs: number): boolean {
  const said = Date.parse(date ?? '');
  return !Number.isNaN(said) && Math.abs(said - nowMs) > CLOCK_TOLERANCE_MS;
}

async function readCapped(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * One package's lookup. TOTAL: every way it can go wrong comes back as a
 * failure of a named kind, so one package's failure cannot take another's
 * result with it, and none of them can be read as "current".
 */
export async function lookupPublished(name: FamilyName, options: LookupOptions): Promise<Lookup> {
  const lookupTimeoutMs = options.lookupTimeoutMs ?? DEFAULT_LOOKUP_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_DOCUMENT_BYTES;
  const controller = new AbortController();
  const timedOut: Lookup = { ok: false, failure: { kind: 'timeout', seconds: lookupTimeoutMs / 1000 } };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Lookup>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(timedOut);
    }, lookupTimeoutMs);
  });
  const work = (async (): Promise<Lookup> => {
    let text: string | null;
    try {
      const response = await options.httpGet(registryUrl(name), controller.signal);
      if (response.status !== 200) {
        const status = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599;
        return { ok: false, failure: status ? { kind: 'http-status', status: response.status } : { kind: 'network-error' } };
      }
      if (clockDisagrees(response.date, options.nowMs)) {
        return { ok: false, failure: { kind: 'clock-mismatch' } };
      }
      if (response.body === null) {
        return { ok: false, failure: { kind: 'unparseable' } };
      }
      text = await readCapped(response.body, maxBytes);
    } catch {
      return controller.signal.aborted ? timedOut : { ok: false, failure: { kind: 'network-error' } };
    }
    if (text === null) {
      return { ok: false, failure: { kind: 'too-large' } };
    }
    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch {
      return { ok: false, failure: { kind: 'unparseable' } };
    }
    return selectPublished(document, name, options.nowMs);
  })();
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    // Ends a body still arriving (a non-200, an oversized document): nothing more is read.
    controller.abort();
  }
}
