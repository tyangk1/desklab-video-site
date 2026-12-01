import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const cookieName = 'dlv_session';
const sessionSeconds = 30 * 24 * 60 * 60;
const lockWindow = 15 * 60 * 1000;

export function loadSecret(directory) {
  const path = join(directory, 'secret.key');
  try { return checkedSecret(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = join(directory, `.secret-${randomBytes(12).toString('hex')}`);
  writeFileSync(temporary, randomBytes(32), { mode: 0o600, flag: 'wx' });
  try {
    try { linkSync(temporary, path); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    return checkedSecret(path);
  } finally {
    unlinkSync(temporary);
  }
}

function checkedSecret(path) {
  const key = readFileSync(path);
  if (key.length !== 32) throw new Error('Invalid session key length');
  return key;
}

function secureCookie(req, environment) {
  const loopback = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
  const localPeer = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress);
  const localHttp = localPeer && loopback.test(req.headers.host) && !req.headers['x-forwarded-proto'] && !req.socket.encrypted;
  return environment !== 'test' && !localHttp;
}

export function createAuth(directory, password, environment) {
  const secret = loadSecret(directory);
  const expected = password ? scryptSync(password, secret, 32) : null;
  const failures = new Map();
  const sign = token => createHmac('sha256', secret).update(expected).update(token).digest('base64url');

  function cookie(req, value, maxAge) {
    return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookie(req, environment) ? '; Secure' : ''}`;
  }

  function check(req, candidate) {
    const now = Date.now();
    for (const [ip, entry] of failures) {
      if ((entry.lockedUntil ?? entry.since + lockWindow) <= now) failures.delete(ip);
    }
    const ip = req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress; // last hop = what our proxy (Traefik) added
    const entry = failures.get(ip) ?? { since: now, count: 0 };
    if (entry.lockedUntil) return { retryAfter: Math.ceil((entry.lockedUntil - now) / 1000) };
    if (timingSafeEqual(scryptSync(candidate, secret, 32), expected)) {
      failures.delete(ip);
      const token = `${Math.floor(now / 1000) + sessionSeconds}.${randomBytes(24).toString('base64url')}`;
      return { cookie: cookie(req, `${token}.${sign(token)}`, sessionSeconds) };
    }
    entry.count += 1;
    failures.set(ip, entry);
    if (entry.count >= 5) {
      entry.lockedUntil = now + lockWindow;
      return { retryAfter: lockWindow / 1000 };
    }
    return {};
  }

  function session(req) {
    if (!expected) return null;
    const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`));
    const match = /^(\d{1,12})\.([\w-]{32})\.([\w-]{43})$/.exec(value?.slice(cookieName.length + 1) ?? '');
    if (!match || Number(match[1]) <= Date.now() / 1000) return null;
    return timingSafeEqual(Buffer.from(match[3]), Buffer.from(sign(`${match[1]}.${match[2]}`))) ? match[2] : null;
  }

  return { configured: Boolean(expected), check, session, valid: req => Boolean(session(req)), clear: req => cookie(req, '', 0) };
}
