import { afterEach, describe, expect, it } from '@jest/globals';

import {
  DEFAULT_LOOKUP_TIMEOUT_MS,
  DEFAULT_MIN_AGE_DAYS,
  FAMILY_NAMES,
  FAMILY_PACKAGES,
  MAX_DOCUMENT_BYTES,
  compareReleaseVersions,
  fetchGet,
  lookupPublished,
  parseReleaseVersion,
  registryUrl,
  selectPublished,
} from '../src/registry-lookup.js';
import type { HttpGet, HttpResponse, Lookup } from '../src/registry-lookup.js';

// No test here reaches a network: every lookup is handed a fake, and the one
// test of the real call replaces the global fetch for its own duration.

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function daysAgo(days: number, extraMs = 0): string {
  return new Date(NOW - days * DAY + extraMs).toISOString();
}

interface Release {
  /** A publish time, or null to leave the version out of the time map. */
  time?: unknown;
  deprecated?: unknown;
}

function document(releases: Record<string, Release>, name: string = FAMILY_PACKAGES['dep-guard']): Record<string, unknown> {
  const versions: Record<string, unknown> = {};
  const time: Record<string, unknown> = { created: daysAgo(400), modified: daysAgo(1) };
  for (const [version, release] of Object.entries(releases)) {
    versions[version] = { name, version, ...(release.deprecated === undefined ? {} : { deprecated: release.deprecated }) };
    if (release.time !== null) {
      time[version] = release.time ?? daysAgo(100);
    }
  }
  return { name, 'dist-tags': { latest: Object.keys(releases).pop() }, versions, time };
}

function select(releases: Record<string, Release>, minAgeDays = 7): Lookup {
  return selectPublished(document(releases), 'dep-guard', NOW, minAgeDays);
}

async function* chunksOf(text: string, size = 1024): AsyncGenerator<Uint8Array> {
  const bytes = Buffer.from(text, 'utf8');
  for (let at = 0; at < bytes.length; at += size) {
    yield bytes.subarray(at, at + size);
  }
}

function answering(body: unknown, status = 200): { get: HttpGet; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const get: HttpGet = async (...args) => {
    calls.push(args);
    return { status, body: chunksOf(typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  return { get, calls };
}

function lookup(get: HttpGet, extra: { timeoutMs?: number; maxBytes?: number } = {}): Promise<Lookup> {
  return lookupPublished('dep-guard', { httpGet: get, nowMs: NOW, minAgeDays: 7, ...extra });
}

describe('the four fixed registry URLs', () => {
  it('asks the public registry for the four package names and nothing else', () => {
    expect(FAMILY_NAMES).toEqual(['conductor', 'dep-guard', 'vault-guard', 'intent-guard']);
    expect(FAMILY_NAMES.map(registryUrl)).toEqual([
      'https://registry.npmjs.org/@vaultcompass%2fconductor',
      'https://registry.npmjs.org/@vaultcompass%2fdep-guard',
      'https://registry.npmjs.org/@vaultcompass%2fvault-guard',
      'https://registry.npmjs.org/@vaultcompass%2fintent-guard',
    ]);
  });

  it('defaults to seven days, a ten second limit and an eight mebibyte cap', () => {
    expect(DEFAULT_MIN_AGE_DAYS).toBe(7);
    expect(DEFAULT_LOOKUP_TIMEOUT_MS).toBe(10_000);
    expect(MAX_DOCUMENT_BYTES).toBe(8 * 1024 * 1024);
  });
});

describe('release versions are compared as numbers', () => {
  it('puts 1.10.0 above 1.9.0, and 2.0.0 above 1.99.99', () => {
    const order = (a: string, b: string): number => {
      const left = parseReleaseVersion(a);
      const right = parseReleaseVersion(b);
      if (left === null || right === null) {
        throw new Error('not a release version');
      }
      return Math.sign(compareReleaseVersions(left, right));
    };
    expect(order('1.10.0', '1.9.0')).toBe(1);
    expect(order('1.9.0', '1.10.0')).toBe(-1);
    expect(order('2.0.0', '1.99.99')).toBe(1);
    expect(order('0.9.10', '0.9.9')).toBe(1);
    expect(order('1.2.3', '1.2.3')).toBe(0);
  });

  it('accepts x.y.z only', () => {
    for (const text of ['1.2', '1.2.3.4', 'v1.2.3', '01.2.3', '1.2.3-rc.1', '1.2.3+build', ' 1.2.3', '1.2.3\n', '1.2.x', '', '1.2.9999999999']) {
      expect(parseReleaseVersion(text)).toBeNull();
    }
    expect(parseReleaseVersion('0.0.0')).toEqual({ major: 0, minor: 0, patch: 0 });
  });
});

describe('what counts as published: the age rule', () => {
  it('chooses the newest release that is old enough, and names a younger one without choosing it', () => {
    expect(select({ '1.8.0': { time: daysAgo(90) }, '1.9.0': { time: daysAgo(30) }, '1.10.0': { time: daysAgo(2) } })).toEqual({
      ok: true,
      version: '1.9.0',
      publishedAt: daysAgo(30),
      newer: { version: '1.10.0', reason: 'younger', publishedAt: daysAgo(2) },
    });
  });

  it('chooses numerically: 1.10.0 over 1.9.0 when both are old enough, whatever order the document lists them in', () => {
    expect(select({ '1.10.0': { time: daysAgo(30) }, '1.9.0': { time: daysAgo(20) } })).toMatchObject({ version: '1.10.0', newer: null });
    expect(select({ '1.9.0': { time: daysAgo(20) }, '1.10.0': { time: daysAgo(30) } })).toMatchObject({ version: '1.10.0', newer: null });
  });

  it('counts a release published exactly the minimum age ago, and not one a millisecond younger', () => {
    expect(select({ '1.0.0': {}, '1.1.0': { time: daysAgo(7) } })).toMatchObject({ version: '1.1.0', newer: null });
    expect(select({ '1.0.0': {}, '1.1.0': { time: daysAgo(7, 1) } })).toMatchObject({
      version: '1.0.0',
      newer: { version: '1.1.0', reason: 'younger' },
    });
  });

  it('takes the age as an option: zero days counts a release published this instant', () => {
    expect(select({ '1.0.0': {}, '1.1.0': { time: daysAgo(0) } }, 0)).toMatchObject({ version: '1.1.0', newer: null });
    expect(select({ '1.0.0': {}, '1.1.0': { time: daysAgo(20) } }, 30)).toMatchObject({
      version: '1.0.0',
      newer: { version: '1.1.0', reason: 'younger' },
    });
  });

  it('never chooses a release with no entry in the time map, and says its age is unknown', () => {
    expect(select({ '1.0.0': {}, '1.1.0': { time: null } })).toEqual({
      ok: true,
      version: '1.0.0',
      publishedAt: daysAgo(100),
      newer: { version: '1.1.0', reason: 'age-unknown', publishedAt: null },
    });
  });

  it('reads a malformed time as no time at all', () => {
    for (const time of ['yesterday', '2026-06-01', '2026-06-01 10:00:00', 1780000000000, null, { at: daysAgo(30) }, daysAgo(30) + '\n', '2026-13-45T99:99:99.000Z']) {
      const result = selectPublished(
        { ...document({ '1.0.0': {} }), versions: { '1.0.0': {}, '1.1.0': {} }, time: { '1.0.0': daysAgo(100), '1.1.0': time } },
        'dep-guard',
        NOW,
        7
      );
      expect(result).toMatchObject({ ok: true, version: '1.0.0', newer: { version: '1.1.0', reason: 'age-unknown' } });
    }
  });

  it('is a failed lookup, never a version, when nothing is old enough or the time map is missing', () => {
    expect(select({ '1.0.0': { time: daysAgo(1) } })).toEqual({ ok: false, failure: { kind: 'no-eligible-version' } });
    const noTimes = document({ '1.0.0': {} });
    delete noTimes.time;
    expect(selectPublished(noTimes, 'dep-guard', NOW, 7)).toEqual({ ok: false, failure: { kind: 'no-eligible-version' } });
    expect(selectPublished({ ...noTimes, time: 'soon' }, 'dep-guard', NOW, 7)).toEqual({
      ok: false,
      failure: { kind: 'no-eligible-version' },
    });
  });

  it('does not count a prerelease, old or new', () => {
    expect(select({ '1.0.0': {}, '1.1.0-rc.1': { time: daysAgo(50) }, '2.0.0-beta.3': { time: daysAgo(1) } })).toEqual({
      ok: true,
      version: '1.0.0',
      publishedAt: daysAgo(100),
      newer: null,
    });
  });

  it('does not count a deprecated version, and counts one whose deprecation was cleared', () => {
    expect(select({ '1.0.0': {}, '1.1.0': { deprecated: 'published by mistake' }, '1.2.0': { time: daysAgo(1), deprecated: true } })).toEqual({
      ok: true,
      version: '1.0.0',
      publishedAt: daysAgo(100),
      newer: null,
    });
    expect(select({ '1.0.0': {}, '1.1.0': { deprecated: '' } })).toMatchObject({ version: '1.1.0' });
    expect(select({ '1.0.0': {}, '1.1.0': { deprecated: false } })).toMatchObject({ version: '1.1.0' });
  });

  it('ignores every key that is not a plain release version', () => {
    const hostile = document({ '1.0.0': {} });
    const versions = hostile.versions as Record<string, unknown>;
    const time = hostile.time as Record<string, unknown>;
    for (const key of ['latest', '9.9', 'v9.9.9', '09.9.9', '9.9.9\n', '9.9.9\x1b[31m', '9.9.9 behind', '9.9.99999999999', 'constructor', '9.9.9-0']) {
      versions[key] = {};
      time[key] = daysAgo(100);
    }
    // A version whose entry is not an object is not counted either.
    versions['8.0.0'] = 'yes';
    time['8.0.0'] = daysAgo(100);
    expect(selectPublished(hostile, 'dep-guard', NOW, 7)).toEqual({
      ok: true,
      version: '1.0.0',
      publishedAt: daysAgo(100),
      newer: null,
    });
  });

  it('refuses a document that is not this package or has no versions object', () => {
    const unparseable = { ok: false, failure: { kind: 'unparseable' } };
    expect(selectPublished(document({ '1.0.0': {} }, '@vaultcompass/conductor'), 'dep-guard', NOW, 7)).toEqual(unparseable);
    for (const value of [null, 'text', 7, [], { name: FAMILY_PACKAGES['dep-guard'] }, { name: FAMILY_PACKAGES['dep-guard'], versions: ['1.0.0'] }]) {
      expect(selectPublished(value, 'dep-guard', NOW, 7)).toEqual(unparseable);
    }
  });
});

describe('one lookup', () => {
  it('makes one request: the fixed URL and an abort signal, and nothing else', async () => {
    const { get, calls } = answering(document({ '1.0.0': {} }));

    expect(await lookup(get)).toMatchObject({ ok: true, version: '1.0.0' });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    expect(calls[0]?.[0]).toBe('https://registry.npmjs.org/@vaultcompass%2fdep-guard');
    expect(calls[0]?.[1]).toBeInstanceOf(AbortSignal);
  });

  it('is network-error when the call rejects, whatever it rejects with', async () => {
    for (const thrown of [new TypeError('fetch failed'), new Error('getaddrinfo ENOTFOUND'), 'a string', undefined]) {
      const get: HttpGet = async () => {
        throw thrown;
      };
      expect(await lookup(get)).toEqual({ ok: false, failure: { kind: 'network-error' } });
    }
  });

  it('is http-status for every answer that is not 200, with the body unread', async () => {
    for (const status of [404, 429, 500, 503, 301, 204]) {
      let read = false;
      const get: HttpGet = async () => ({
        status,
        body: (async function* () {
          read = true;
          yield Buffer.from(JSON.stringify(document({ '1.0.0': {} })));
        })(),
      });
      expect(await lookup(get)).toEqual({ ok: false, failure: { kind: 'http-status', status } });
      expect(read).toBe(false);
    }
  });

  it('is unparseable for a body that is not JSON, is empty, or is absent', async () => {
    for (const body of ['<html>busy</html>', '', '{"name":', 'null']) {
      expect(await lookup(answering(body).get)).toEqual({ ok: false, failure: { kind: 'unparseable' } });
    }
    const none: HttpGet = async () => ({ status: 200, body: null });
    expect(await lookup(none)).toEqual({ ok: false, failure: { kind: 'unparseable' } });
  });

  it('is network-error when the body breaks off while it is read', async () => {
    const get: HttpGet = async () => ({
      status: 200,
      body: (async function* () {
        yield Buffer.from('{"name":');
        throw new Error('socket hang up');
      })(),
    });
    expect(await lookup(get)).toEqual({ ok: false, failure: { kind: 'network-error' } });
  });

  it('is too-large past the cap, and stops reading there', async () => {
    let produced = 0;
    const endless: HttpGet = async () => ({
      status: 200,
      body: (async function* () {
        const chunk = Buffer.alloc(1024 * 1024, 0x20);
        for (;;) {
          produced += 1;
          yield chunk;
        }
      })(),
    });
    expect(await lookup(endless)).toEqual({ ok: false, failure: { kind: 'too-large' } });
    // Eight mebibytes are allowed; the ninth chunk is the one that goes over.
    expect(produced).toBe(9);

    const text = JSON.stringify(document({ '1.0.0': {} }));
    const size = Buffer.byteLength(text);
    expect(await lookup(answering(text).get, { maxBytes: size })).toMatchObject({ ok: true });
    expect(await lookup(answering(text).get, { maxBytes: size - 1 })).toEqual({ ok: false, failure: { kind: 'too-large' } });
  });

  it('is timeout when no answer comes, and aborts the request', async () => {
    let signalSeen: AbortSignal | undefined;
    const silent: HttpGet = (_url, signal) => {
      signalSeen = signal;
      return new Promise<HttpResponse>(() => {});
    };
    expect(await lookup(silent, { timeoutMs: 40 })).toEqual({ ok: false, failure: { kind: 'timeout', seconds: 0.04 } });
    expect(signalSeen?.aborted).toBe(true);
  });

  it('is timeout when the call rejects because it was aborted, and when the body stalls', async () => {
    const aborting: HttpGet = (_url, signal) =>
      new Promise<HttpResponse>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    expect(await lookup(aborting, { timeoutMs: 40 })).toEqual({ ok: false, failure: { kind: 'timeout', seconds: 0.04 } });

    const stalling: HttpGet = async () => ({
      status: 200,
      body: (async function* () {
        yield Buffer.from('{');
        await new Promise<void>(() => {});
      })(),
    });
    expect(await lookup(stalling, { timeoutMs: 40 })).toEqual({ ok: false, failure: { kind: 'timeout', seconds: 0.04 } });
  });

  it('aborts its signal once it has an answer, so nothing more is read', async () => {
    let signalSeen: AbortSignal | undefined;
    const get: HttpGet = async (_url, signal) => {
      signalSeen = signal;
      return { status: 503, body: chunksOf('busy') };
    };
    await lookup(get);
    expect(signalSeen?.aborted).toBe(true);
  });
});

describe('the real call', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('hands fetch the URL, the signal and redirect: error, and no header, method or body', async () => {
    const seen: unknown[][] = [];
    globalThis.fetch = (async (...args: unknown[]) => {
      seen.push(args);
      return new Response('{"ok":true}', { status: 203 });
    }) as typeof fetch;
    const controller = new AbortController();

    const response = await fetchGet('https://registry.npmjs.org/@vaultcompass%2fdep-guard', controller.signal);

    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(2);
    expect(seen[0]?.[0]).toBe('https://registry.npmjs.org/@vaultcompass%2fdep-guard');
    const init = seen[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(init).sort()).toEqual(['redirect', 'signal']);
    expect(init.redirect).toBe('error');
    expect(init.signal).toBe(controller.signal);
    expect(response.status).toBe(203);
    const parts: Buffer[] = [];
    for await (const chunk of response.body ?? []) {
      parts.push(Buffer.from(chunk));
    }
    expect(Buffer.concat(parts).toString('utf8')).toBe('{"ok":true}');
  });
});
