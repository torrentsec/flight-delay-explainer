import { explain } from '../core/explain';
import { DEMO_FIXTURE, DEMO_NOW } from '../fixtures/demo';
import { AdsbLolProvider } from '../providers/adsblol';
import { AeroApiProvider } from '../providers/aeroapi';
import { AwcWeatherProvider } from '../providers/awc';
import { fixtureProviders } from '../providers/fixture';
import type { Providers, TrackProvider } from '../providers/interfaces';
import { OpenSkyProvider } from '../providers/opensky';
import {
  authConfigured,
  clearFailures,
  clearedCookie,
  createSession,
  loginPage,
  readCookie,
  recordFailure,
  safeNext,
  SESSION_COOKIE,
  sessionCookie,
  tooManyFailures,
  verifyPassword,
  verifySession,
} from './auth';
import { CachedFetcher } from './cache';
import { recordUsage } from './quota';
import { FlightStore } from './store';
import { RETAIN_MS, StoredFlightData } from './stored';

export interface Env {
  ASSETS: Fetcher;
  CACHE?: KVNamespace;
  /** Flight legs, stored once each. Without it, raw responses are cached in KV instead. */
  DB?: D1Database;
  AUTH_USERNAME?: string;
  AUTH_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
  AEROAPI_KEY?: string;
  OPENSKY_CLIENT_ID?: string;
  OPENSKY_CLIENT_SECRET?: string;
  AEROAPI_DAILY_BUDGET?: string;
  OPENSKY_DAILY_CREDITS?: string;
  ADSBLOL_DAILY_BUDGET?: string;
  AWC_DAILY_BUDGET?: string;
}

/** A /flights/* query over past days costs 30 OpenSky credits. */
const OPENSKY_CREDITS_PER_CALL = 30;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

function todayIn(tz = 'UTC') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
}

async function handleExplain(url: URL, env: Env): Promise<Response> {
  const flight = (url.searchParams.get('flight') ?? '').toUpperCase().replace(/\s+/g, '');
  const date = url.searchParams.get('date') || todayIn();
  const newTime = url.searchParams.get('newTime') || undefined;
  const demo = url.searchParams.get('demo') === '1';

  if (!/^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/.test(flight)) return json({ error: 'Enter a flight number like BA117.' }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'The date must look like 2026-12-04.' }, 400);
  if (newTime && !/^\d{2}:\d{2}$/.test(newTime)) return json({ error: 'The new time must look like 21:00.' }, 400);

  if (demo) {
    const report = await explain({ flight, date, newTime }, fixtureProviders(DEMO_FIXTURE), { now: Date.parse(DEMO_NOW) });
    report.warnings.push('Demo mode: recorded data for demo flight XX303 on 4 December 2026, not live data.');
    return json(report, report.found ? 200 : 404);
  }

  if (!env.AEROAPI_KEY) {
    return json({ error: 'AEROAPI_KEY is not set. Run `npx wrangler secret put AEROAPI_KEY`, or add it to .dev.vars for local dev.' }, 503);
  }

  const fetcher = new CachedFetcher(env.CACHE);
  const tracks: TrackProvider[] = [new AdsbLolProvider(fetcher)];
  if (env.OPENSKY_CLIENT_ID && env.OPENSKY_CLIENT_SECRET) {
    tracks.push(new OpenSkyProvider(env.OPENSKY_CLIENT_ID, env.OPENSKY_CLIENT_SECRET, fetcher));
  }
  // With D1, legs are stored individually and only missing ranges are fetched. Without it, fall back to KV.
  const aeroapi = new AeroApiProvider(env.AEROAPI_KEY, fetcher, { kvCache: !env.DB });
  const providers: Providers = {
    flights: env.DB ? new StoredFlightData(aeroapi, new FlightStore(env.DB), fetcher.calls) : aeroapi,
    tracks,
    weather: new AwcWeatherProvider(fetcher),
  };

  const report = await explain({ flight, date, newTime }, providers);
  if (!env.DB) report.warnings.push('The flight store (D1) is not set up, so more FlightAware calls are made than needed. See the README.');
  if (!env.OPENSKY_CLIENT_ID) report.gaps.push('OpenSky is not configured, so past ADS-B tracks were not checked.');
  report.sources = fetcher.calls;
  if (fetcher.calls.some((c) => c.stale)) {
    report.warnings.push('Some sources failed or hit a rate limit, so older cached data was used. Check the sources list for times.');
  }
  const budgets = [
    { source: 'FlightAware AeroAPI', daily: Number(env.AEROAPI_DAILY_BUDGET ?? 60) },
    { source: 'OpenSky Network', daily: Number(env.OPENSKY_DAILY_CREDITS ?? 4000) / OPENSKY_CREDITS_PER_CALL },
    { source: 'adsb.lol', daily: Number(env.ADSBLOL_DAILY_BUDGET ?? 500) },
    { source: 'aviationweather.gov', daily: Number(env.AWC_DAILY_BUDGET ?? 1000) },
  ];
  console.log(`[calls] ${flight} ${date}: ${JSON.stringify(fetcher.counts)}`);
  report.warnings.push(...(await recordUsage(env.CACHE, fetcher.counts, budgets)));
  return json(report, report.found ? 200 : 404);
}

/** Served without a session so the login page can be styled. */
const PUBLIC_ASSETS = new Set(['/styles.css']);

const redirect = (location: string, cookie?: string) =>
  new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) } });

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET') return loginPage({ next: safeNext(url.searchParams.get('next')) });
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'Cross-site sign-in refused' }, 403);

  const form = await request.formData();
  const next = safeNext(String(form.get('next') ?? ''));
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (await tooManyFailures(env, ip)) {
    return loginPage({ next, error: 'Too many failed attempts. Try again in 15 minutes.', status: 429 });
  }

  const username = String(form.get('username') ?? '');
  const password = String(form.get('password') ?? '');
  // Always run the password check so a wrong username takes as long as a wrong password.
  const passwordOk = await verifyPassword(password, env.AUTH_PASSWORD_HASH!);
  if (!passwordOk || username !== env.AUTH_USERNAME) {
    await recordFailure(env, ip);
    return loginPage({ next, error: 'Wrong username or password.', status: 401 });
  }
  await clearFailures(env, ip);
  return redirect(next, sessionCookie(await createSession(env)));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (!authConfigured(env)) {
        return new Response('Sign-in is not configured. Set AUTH_USERNAME, AUTH_PASSWORD_HASH and SESSION_SECRET.', { status: 503 });
      }
      if (url.pathname === '/login') return await handleLogin(request, env);
      if (url.pathname === '/logout') return redirect('/login', clearedCookie());
      if (PUBLIC_ASSETS.has(url.pathname)) return env.ASSETS.fetch(request);

      if (!(await verifySession(env, readCookie(request, SESSION_COOKIE)))) {
        if (url.pathname.startsWith('/api/')) return json({ error: 'Sign in first.' }, 401);
        return redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
      }

      if (!url.pathname.startsWith('/api/')) {
        const res = await env.ASSETS.fetch(request);
        const out = new Response(res.body, res);
        out.headers.set('cache-control', 'private, no-cache');
        return out;
      }
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      if (url.pathname === '/api/explain') return await handleExplain(url, env);
      if (url.pathname === '/api/health') return json({ ok: true, aeroapi: !!env.AEROAPI_KEY, opensky: !!env.OPENSKY_CLIENT_ID, kv: !!env.CACHE, store: !!env.DB });
      return json({ error: 'Not found' }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: 'Something went wrong working this out. Try again in a minute.' }, 500);
    }
  },

  /** Daily: drop stored legs older than the history window needs. */
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    if (env.DB) await new FlightStore(env.DB).prune(Date.now() - RETAIN_MS);
  },
} satisfies ExportedHandler<Env>;
