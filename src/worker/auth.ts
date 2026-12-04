/**
 * Single-user login. Credentials live only in Worker secrets:
 *   AUTH_USERNAME       the username
 *   AUTH_PASSWORD_HASH  pbkdf2-sha256:<iterations>:<salt b64>:<hash b64>  (see scripts/hash-password.mjs)
 *   SESSION_SECRET      random key that signs session cookies
 * A session is an HMAC-signed cookie, so no server-side session store is needed.
 */

export interface AuthEnv {
  AUTH_USERNAME?: string;
  AUTH_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
  CACHE?: KVNamespace;
}

export const SESSION_COOKIE = '__Host-fde_session';
export const SESSION_TTL_S = 30 * 24 * 3600;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_S = 15 * 60;

const enc = new TextEncoder();

const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (bytes: ArrayBuffer) => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Compares two byte strings in time that depends only on their length. */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function authConfigured(env: AuthEnv): boolean {
  return !!(env.AUTH_USERNAME && env.AUTH_PASSWORD_HASH && env.SESSION_SECRET);
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

/** Workers cap PBKDF2 at 100,000 iterations. */
export async function hashPassword(password: string, iterations = 100_000, salt = crypto.getRandomValues(new Uint8Array(16))) {
  return `pbkdf2-sha256:${iterations}:${b64(salt)}:${b64(await pbkdf2(password, salt, iterations))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iter, salt, hash] = stored.split(':');
  const iterations = Number(iter);
  if (scheme !== 'pbkdf2-sha256' || !salt || !hash || !Number.isInteger(iterations) || iterations < 1) return false;
  return equalBytes(await pbkdf2(password, unb64(salt), iterations), unb64(hash));
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

export async function createSession(env: AuthEnv, now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + SESSION_TTL_S;
  return `${exp}.${await hmac(env.SESSION_SECRET!, `v1.${exp}.${env.AUTH_USERNAME}`)}`;
}

export async function verifySession(env: AuthEnv, value: string | undefined, now = Date.now()): Promise<boolean> {
  if (!value || !authConfigured(env)) return false;
  const [expStr, sig] = value.split('.');
  const exp = Number(expStr);
  if (!sig || !Number.isInteger(exp) || exp * 1000 <= now) return false;
  // Signing with the username means changing it, or SESSION_SECRET, signs everyone out.
  const expected = await hmac(env.SESSION_SECRET!, `v1.${exp}.${env.AUTH_USERNAME}`);
  return equalBytes(enc.encode(sig), enc.encode(expected));
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export const sessionCookie = (value: string) =>
  `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${SESSION_TTL_S}; HttpOnly; Secure; SameSite=Lax`;
export const clearedCookie = () => `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/** Only same-site paths, so the login form can't be used as an open redirect. */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

const failKey = (ip: string) => `login-fail:${ip}`;

export async function tooManyFailures(env: AuthEnv, ip: string): Promise<boolean> {
  if (!env.CACHE) return false;
  return Number((await env.CACHE.get(failKey(ip))) ?? 0) >= MAX_FAILURES;
}

export async function recordFailure(env: AuthEnv, ip: string): Promise<void> {
  if (!env.CACHE) return;
  const n = Number((await env.CACHE.get(failKey(ip))) ?? 0) + 1;
  await env.CACHE.put(failKey(ip), String(n), { expirationTtl: FAILURE_WINDOW_S });
}

export async function clearFailures(env: AuthEnv, ip: string): Promise<void> {
  await env.CACHE?.delete(failKey(ip));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function loginPage(opts: { next: string; error?: string; status?: number }): Response {
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <meta name="robots" content="noindex" />
    <title>Sign in · Delay explainer</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <header class="topbar">
      <span class="brand">
        <svg class="brand-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" /></svg>
        <span>Delay explainer</span>
      </span>
    </header>
    <main id="main" class="signin">
      <div class="intro">
        <h1 id="login-title">Sign in</h1>
        <p class="lede">This is a private tool. Sign in to look up a flight.</p>
      </div>
      <form method="post" action="/login" class="panel" aria-labelledby="login-title">
        <input type="hidden" name="next" value="${esc(opts.next)}" />
        ${opts.error ? `<div class="callout tone-bad" role="alert" style="margin:0 0 var(--s5)"><p>${esc(opts.error)}</p></div>` : ''}
        <div class="field">
          <label for="username">Username</label>
          <input id="username" name="username" class="input" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required ${opts.error ? '' : 'autofocus'} />
        </div>
        <div class="field">
          <label for="password">Password</label>
          <input id="password" name="password" class="input" type="password" autocomplete="current-password" required ${opts.error ? 'autofocus' : ''} />
        </div>
        <button type="submit" class="button button-primary">Sign in</button>
      </form>
    </main>
  </body>
</html>`;
  return new Response(html, {
    status: opts.status ?? 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'; form-action 'self'",
      'referrer-policy': 'same-origin',
    },
  });
}
