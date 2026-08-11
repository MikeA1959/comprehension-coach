import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '@/lib/db';

// Lightweight signed-cookie sessions - no extra auth library needed. The
// cookie holds a base64url JSON payload plus an HMAC signature, so it can't
// be forged or tampered with without knowing SESSION_SECRET, and we never
// need to look sessions up in a table (they're self-contained/stateless).
const SESSION_COOKIE_NAME = 'session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

function secret() {
  const value = process.env.SESSION_SECRET;
  if (!value) {
    throw new Error('SESSION_SECRET is not set - add it to .env.local');
  }
  return value;
}

function sign(payloadB64) {
  return createHmac('sha256', secret()).update(payloadB64).digest('base64url');
}

function createSessionCookieValue(userId) {
  const payload = JSON.stringify({
    userId,
    exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
  });
  const payloadB64 = Buffer.from(payload).toString('base64url');
  const signature = sign(payloadB64);
  return `${payloadB64}.${signature}`;
}

function verifySessionCookieValue(value) {
  if (!value) return null;
  const [payloadB64, signature] = value.split('.');
  if (!payloadB64 || !signature) return null;

  const expected = sign(payloadB64);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload.userId || !payload.exp || payload.exp < Date.now()) return null;
    return payload.userId;
  } catch {
    return null;
  }
}

// Reads + verifies the session cookie straight off the incoming request and
// resolves it to the logged-in user (password hash stripped out), or null.
export async function getUserFromRequest(request) {
  const raw = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const userId = verifySessionCookieValue(raw);
  if (!userId) return null;

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return null;

  const { passwordHash, ...safeUser } = user;
  return safeUser;
}

export function setSessionCookie(response, userId) {
  response.cookies.set(SESSION_COOKIE_NAME, createSessionCookieValue(userId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(response) {
  response.cookies.set(SESSION_COOKIE_NAME, '', { path: '/', maxAge: 0 });
}
