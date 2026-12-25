// The one place conductor asks the network anything itself: what the public
// npm registry says is published for the four family packages (issue 185).
//
// REACHED FROM src/doctor.ts ONLY, which src/cli.ts loads with import() inside
// the doctor command. `conductor run`, `conductor init` and the hook never
// load this file (tests/doctor-import-graph.test.ts).
//
// The request is the package name and nothing else. It is made with fetch and
// not through npm or pnpm, which would attach the user's credentials and
// follow a private registry's configuration; no .npmrc is read.
//
// THE ANSWER IS UNTRUSTED. A version or a date from it is used only after it
// matched a strict shape, and an answer that does not match is a failed
// lookup. No other text from it leaves this file.

const REGISTRY = 'https://registry.npmjs.org/';

/** The four packages, by the name of the tool. The only names ever looked up. */
export const FAMILY_PACKAGES = {
  conductor: '@vaultcompass/conductor',
  'dep-guard': '@vaultcompass/dep-guard',
  'vault-guard': '@vaultcompass/vault-guard',
  'intent-guard': '@vaultcompass/intent-guard',
} as const;

export type FamilyTool = keyof typeof FAMILY_PACKAGES;

/**
 * Doctor's own window: how many days a release has to have been on npm before
 * doctor compares with it or recommends it. A constant, with no option, and
 * NOT dep-guard's `minAgeDays` setting, which is about a repository's
 * dependencies and is never read here: conductor never reads a gate's own
 * config.
 */
export const MINIMUM_RELEASE_AGE_DAYS = 7;

const WINDOW_MS = MINIMUM_RELEASE_AGE_DAYS * 24 * 60 * 60 * 1000;

const CLOCK_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/** The whole lookup, body included, for one package. */
export const LOOKUP_TIMEOUT_MS = 10_000;

/** A family document is well under one megabyte; anything over this is not one. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export interface RequestShape {
  method: 'GET';
  headers: Record<string, string>;
  redirect: 'error';
  credentials: 'omit';
  signal: AbortSignal;
}

export type FetchLike = (url: string, init: RequestShape) => Promise<Response>;

export type LookupFailureReason =
  | 'timed-out'
  | 'unreachable'
  | 'bad-status'
  | 'too-large'
  | 'unexpected-body'
  | 'invalid-version'
  | 'missing-publish-time'
  | 'clock-or-registry-time-wrong'
  | 'no-version-old-enough';

export interface Release {
  version: string;
  publishedAt: string;
}

/** The newest release that is not deprecated, when it is still inside the window. */
export interface InsideWindow extends Release {
  clearsAt: string;
}

export type Lookup =
  | {
      ok: true;
      published: Release;
      insideWindow: InsideWindow | null;
      /** Every stable version that is not deprecated and is still inside the window. */
      younger: string[];
      /** Every stable version that is deprecated, whatever its age. */
      deprecated: string[];
      /** The newest stable version there is, deprecated or not. */
      newestOfAll: string;
    }
  | { ok: false; reason: LookupFailureReason; detail: string; insideWindow: InsideWindow | null };

class LookupError extends Error {
  constructor(
    readonly reason: LookupFailureReason,
    detail: string
  ) {
    super(detail);
  }
}

// Semantic Versioning 2.0.0, with the three numbers held to nine digits so
// they compare exactly as numbers.
const SEMVER =
  /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

interface ParsedVersion {
  numbers: [number, number, number];
  prerelease: string[];
}

function parseVersion(text: string): ParsedVersion | null {
  const match = text.length > 64 ? null : SEMVER.exec(text);
  return match === null
    ? null
    : {
        numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
        prerelease: match[4] === undefined ? [] : match[4].split('.'),
      };
}

export function isSemver(text: string): boolean {
  return parseVersion(text) !== null;
}

/** Whether a valid version (`isSemver`) is a prerelease, by its own text. */
export function isPrerelease(text: string): boolean {
  return (parseVersion(text)?.prerelease.length ?? 0) > 0;
}

function compareIdentifiers(a: string, b: string): number {
  const numericA = /^\d+$/.test(a);
  const numericB = /^\d+$/.test(b);
  if (numericA && numericB) {
    // No leading zeros, so the longer one is the larger one.
    return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
  }
  if (numericA !== numericB) {
    return numericA ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Semver precedence. Both must be valid (`isSemver`); build metadata does not count. */
export function compareSemver(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === null || b === null) {
    throw new Error('compareSemver was handed a version that is not semver');
  }
  for (const index of [0, 1, 2] as const) {
    if (a.numbers[index] !== b.numbers[index]) {
      return a.numbers[index] - b.numbers[index];
    }
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    // A release outranks its own prereleases.
    return b.prerelease.length - a.prerelease.length;
  }
  for (let index = 0; index < Math.min(a.prerelease.length, b.prerelease.length); index += 1) {
    const order = compareIdentifiers(a.prerelease[index]!, b.prerelease[index]!);
    if (order !== 0) {
      return order;
    }
  }
  return a.prerelease.length - b.prerelease.length;
}

/** Milliseconds of a registry publish time, or null for anything but a real UTC instant in its one form. */
function publishTime(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return null;
  }
  const time = Date.parse(value);
  // February 31 parses to a day in March in some engines: the round trip refuses it.
  return Number.isNaN(time) || new Date(time).toISOString() !== value ? null : time;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unexpectedBody(): LookupError {
  return new LookupError('unexpected-body', 'the answer was not the registry document expected');
}

async function readCapped(response: Response): Promise<string> {
  if (response.body === null) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return Buffer.concat(chunks).toString('utf8');
    }
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      throw new LookupError('too-large', 'the answer was larger than conductor reads');
    }
    chunks.push(value);
  }
}

function clockWrong(): LookupError {
  return new LookupError(
    'clock-or-registry-time-wrong',
    'the clock of this machine and the times from the registry do not agree'
  );
}

/**
 * Refuses an answer whose Date header is more than a day from this machine's
 * clock: every age here is measured from that clock, and one that is ahead
 * would let a release out of the window early. A header that is missing or is
 * no date proves nothing, and the lookup goes on. Its text is never printed.
 */
function refuseWrongClock(response: Response, now: number): void {
  const said = Date.parse(response.headers.get('date') ?? '');
  if (!Number.isNaN(said) && Math.abs(said - now) > CLOCK_TOLERANCE_MS) {
    throw clockWrong();
  }
}

async function requestDocument(name: string, fetchLike: FetchLike, signal: AbortSignal, now: number): Promise<string> {
  let response: Response;
  try {
    response = await fetchLike(`${REGISTRY}${name.replaceAll('/', '%2f')}`, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': 'conductor' },
      redirect: 'error',
      credentials: 'omit',
      signal,
    });
    if (response.status === 200) {
      refuseWrongClock(response, now);
      return await readCapped(response);
    }
  } catch (error) {
    if (error instanceof LookupError) {
      throw error;
    }
    // The error's own text is not repeated; a system error code is a word.
    const code = ((error as { cause?: { code?: unknown } } | null)?.cause ?? {}).code;
    const named = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : '';
    throw new LookupError('unreachable', `the registry could not be reached${named}`);
  }
  throw new LookupError('bad-status', `the registry answered with HTTP status ${Number(response.status)}`);
}

interface PublishedVersion extends Release {
  time: number;
  deprecated: boolean;
}

/**
 * The stable versions in a registry document, newest first, the deprecated
 * ones marked. A `deprecated` that is not text fails the lookup, and the text
 * itself goes nowhere.
 *
 * From `versions`, never from `time`, which keeps the entry of a version that
 * was unpublished; and never from `dist-tags`, which is what somebody pointed
 * at rather than what is old enough.
 */
function releasesIn(text: string, name: string, now: number): PublishedVersion[] {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw unexpectedBody();
  }
  if (!isRecord(document) || document.name !== name || !isRecord(document.versions)) {
    throw unexpectedBody();
  }
  const times = isRecord(document.time) ? document.time : {};
  const releases: PublishedVersion[] = [];
  for (const [version, entry] of Object.entries(document.versions)) {
    const parsed = parseVersion(version);
    if (parsed === null) {
      throw new LookupError('invalid-version', 'the answer lists a version that is not a semantic version');
    }
    if (parsed.prerelease.length > 0) {
      continue;
    }
    const time = Object.hasOwn(times, version) ? publishTime(times[version]) : null;
    if (time === null) {
      throw new LookupError('missing-publish-time', 'the answer has no usable publish time for a version');
    }
    if (time > now) {
      throw clockWrong();
    }
    const deprecated = isRecord(entry) && Object.hasOwn(entry, 'deprecated') ? entry.deprecated : '';
    if (!isRecord(entry) || typeof deprecated !== 'string') {
      throw unexpectedBody();
    }
    releases.push({ version, publishedAt: new Date(time).toISOString(), time, deprecated: deprecated !== '' });
  }
  return releases.sort((a, b) => compareSemver(b.version, a.version));
}

/**
 * What is published for one family package, `now` being the instant ages are
 * measured from. Never throws: every way it can go wrong is an `ok: false`.
 */
export async function lookupPublished(
  tool: FamilyTool,
  options: { fetch: FetchLike; now: number; lookupTimeoutMs?: number }
): Promise<Lookup> {
  const name = FAMILY_PACKAGES[tool];
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  // Raced, not only aborted, so the limit holds whatever the fetch does.
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new LookupError('timed-out', 'the registry did not answer in time')),
      options.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS
    );
  });
  try {
    const text = await Promise.race([requestDocument(name, options.fetch, controller.signal, options.now), deadline]);
    const all = releasesIn(text, name, options.now);
    const releases = all.filter((release) => !release.deprecated);
    const oldEnough = (release: PublishedVersion): boolean => options.now - release.time >= WINDOW_MS;
    const newest = releases[0];
    const insideWindow =
      newest === undefined || oldEnough(newest)
        ? null
        : {
            version: newest.version,
            publishedAt: newest.publishedAt,
            clearsAt: new Date(newest.time + WINDOW_MS).toISOString(),
          };
    const published = releases.find(oldEnough);
    if (published === undefined) {
      return {
        ok: false,
        reason: 'no-version-old-enough',
        detail: `no published version is both at least ${MINIMUM_RELEASE_AGE_DAYS} days old and not deprecated`,
        insideWindow,
      };
    }
    return {
      ok: true,
      published: { version: published.version, publishedAt: published.publishedAt },
      insideWindow,
      younger: releases.filter((release) => !oldEnough(release)).map((release) => release.version),
      deprecated: all.filter((release) => release.deprecated).map((release) => release.version),
      newestOfAll: all[0]!.version,
    };
  } catch (error) {
    const failure = error instanceof LookupError ? error : unexpectedBody();
    return { ok: false, reason: failure.reason, detail: failure.message, insideWindow: null };
  } finally {
    clearTimeout(timer);
    // Ends a request or a body still open after a timeout, a bad status or the size cap.
    controller.abort();
  }
}
