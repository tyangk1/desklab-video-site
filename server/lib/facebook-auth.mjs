import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const derive = (secret, info) => hkdfSync('sha256', secret, Buffer.alloc(0), info, 32);
export const stateLifetime = 10 * 60_000;

export function tokenVault(secret) {
  const key = derive(secret, 'dlv-tokens');
  return {
    encrypt(token) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
    },
    decrypt(value) {
      const bytes = Buffer.from(value, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

export function oauthState(secret, now = Date.now, provider = 'facebook') {
  const key = derive(secret, `dlv-${provider}-state`);
  const outstanding = new Map();
  const sign = (session, value) => createHmac('sha256', key).update(session).update('.').update(value).digest('base64url');
  return {
    create(session) {
      for (const [owner, { expires }] of outstanding) if (expires <= now()) outstanding.delete(owner);
      const expires = now() + stateLifetime;
      const value = `${expires}.${randomBytes(24).toString('base64url')}`;
      outstanding.set(session, { value, expires });
      return `${value}.${sign(session, value)}`;
    },
    consume(session, state) {
      const match = /^(\d{1,13}\.[\w-]{32})\.([\w-]{43})$/.exec(state ?? '');
      const entry = outstanding.get(session);
      if (!match || !entry || entry.value !== match[1] || entry.expires <= now()) return false;
      if (!timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(session, match[1])))) return false;
      outstanding.delete(session);
      return true;
    },
    clear() { outstanding.clear(); },
  };
}
