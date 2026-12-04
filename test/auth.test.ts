import { describe, expect, it } from 'vitest';
import { createSession, hashPassword, safeNext, SESSION_COOKIE, verifyPassword, verifySession } from '../src/worker/auth';
import worker, { type Env } from '../src/worker/index';

const FAST = 1000; // keep tests quick; production uses 100,000 iterations

async function makeEnv(): Promise<Env> {
  const kv = new Map<string, string>();
  return {
    AUTH_USERNAME: 'alice',
    AUTH_PASSWORD_HASH: await hashPassword('correct horse', FAST),
    SESSION_SECRET: 'test-secret',
    CACHE: {
      get: async (k: string) => kv.get(k) ?? null,
      put: async (k: string, v: string) => void kv.set(k, v),
      delete: async (k: string) => void kv.delete(k),
    } as unknown as KVNamespace,
    ASSETS: { fetch: async () => new Response('<h1>app</h1>', { headers: { 'content-type': 'text/html' } }) } as unknown as Fetcher,
  };
}

const URL_BASE = 'https://app.example';
const login = (env: Env, username: string, password: string, extra: Record<string, string> = {}) =>
  worker.fetch(
    new Request(`${URL_BASE}/login`, {
      method: 'POST',
      body: new URLSearchParams({ username, password, next: '/#XX303', ...extra }),
      headers: { origin: URL_BASE, 'cf-connecting-ip': '203.0.113.9' },
    }),
    env,
  );
const cookieFrom = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!;

describe('password hashing', () => {
  it('accepts the right password and rejects others', async () => {
    const h = await hashPassword('s3cret', FAST);
    expect(h).toMatch(/^pbkdf2-sha256:1000:/);
    expect(await verifyPassword('s3cret', h)).toBe(true);
    expect(await verifyPassword('s3cret!', h)).toBe(false);
    expect(await verifyPassword('s3cret', 'garbage')).toBe(false);
  });
});

describe('sessions', () => {
  it('verifies its own cookie and rejects tampering, expiry and a changed secret', async () => {
    const env = await makeEnv();
    const s = await createSession(env, Date.now());
    expect(await verifySession(env, s)).toBe(true);
    expect(await verifySession(env, s.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).toBe(false);
    expect(await verifySession(env, `${Number(s.split('.')[0]) + 10}.${s.split('.')[1]}`)).toBe(false);
    expect(await verifySession(env, s, Date.now() + 31 * 24 * 3600 * 1000)).toBe(false);
    expect(await verifySession({ ...env, SESSION_SECRET: 'rotated' }, s)).toBe(false);
  });

  it('only redirects to same-site paths', () => {
    expect(safeNext('/x?y=1')).toBe('/x?y=1');
    expect(safeNext('//evil.example')).toBe('/');
    expect(safeNext('https://evil.example')).toBe('/');
    expect(safeNext('/\\evil.example')).toBe('/');
  });
});

describe('the Worker behind the login', () => {
  it('redirects pages and refuses the API without a session', async () => {
    const env = await makeEnv();
    const page = await worker.fetch(new Request(`${URL_BASE}/`), env);
    expect(page.status).toBe(303);
    expect(page.headers.get('location')).toBe('/login?next=%2F');
    const api = await worker.fetch(new Request(`${URL_BASE}/api/explain?flight=XX303&demo=1`), env);
    expect(api.status).toBe(401);
  });

  it('serves the stylesheet and the login page without a session', async () => {
    const env = await makeEnv();
    expect((await worker.fetch(new Request(`${URL_BASE}/styles.css`), env)).status).toBe(200);
    const res = await worker.fetch(new Request(`${URL_BASE}/login`), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('autocomplete="current-password"');
  });

  it('signs in with the right credentials and then serves the app and API', async () => {
    const env = await makeEnv();
    const res = await login(env, 'alice', 'correct horse');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/#XX303');
    const setCookie = res.headers.get('set-cookie')!;
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const cookie = cookieFrom(res);
    const page = await worker.fetch(new Request(`${URL_BASE}/`, { headers: { cookie } }), env);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('private, no-cache');
    const api = await worker.fetch(new Request(`${URL_BASE}/api/explain?flight=XX303&date=2026-12-04&demo=1`, { headers: { cookie } }), env);
    expect(api.status).toBe(200);
  });

  it('rejects a wrong password or username, and a cross-site post', async () => {
    const env = await makeEnv();
    expect((await login(env, 'alice', 'wrong')).status).toBe(401);
    expect((await login(env, 'bob', 'correct horse')).status).toBe(401);
    const cross = await worker.fetch(
      new Request(`${URL_BASE}/login`, { method: 'POST', body: new URLSearchParams({ username: 'alice', password: 'correct horse' }), headers: { origin: 'https://evil.example' } }),
      env,
    );
    expect(cross.status).toBe(403);
  });

  it('locks out an address after 10 failures', async () => {
    const env = await makeEnv();
    for (let i = 0; i < 10; i++) await login(env, 'alice', 'wrong');
    expect((await login(env, 'alice', 'correct horse')).status).toBe(429);
  });

  it('fails closed when sign-in is not configured', async () => {
    const env = { ...(await makeEnv()), SESSION_SECRET: undefined };
    expect((await worker.fetch(new Request(`${URL_BASE}/`), env)).status).toBe(503);
  });

  it('signs out by clearing the cookie', async () => {
    const res = await worker.fetch(new Request(`${URL_BASE}/logout`), await makeEnv());
    expect(res.headers.get('location')).toBe('/login');
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
