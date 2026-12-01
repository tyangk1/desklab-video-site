import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/server.mjs';

export const password = 'local-test-password';
export const catalog = globalThis.DESKLAB_MANAGER;

export async function fixture(overrides = {}, { localPublic = false } = {}) {
  const testDirectory = dirname(fileURLToPath(import.meta.url));
  const root = await mkdtemp(join(testDirectory, '.dlv-'));
  if (dirname(root) !== testDirectory || !basename(root).startsWith('.dlv-')) throw new Error('Unexpected fixture directory');
  const DATA_DIR = join(root, 'test-data');
  const MEDIA_DIR = join(root, 'test-files');
  let server;
  try {
    await mkdir(MEDIA_DIR);
    let port = 0;
    let publicUrl;
    if (localPublic) {
      const listener = createServer().listen(0, '127.0.0.1');
      await once(listener, 'listening');
      port = listener.address().port;
      await new Promise(resolve => listener.close(resolve));
      publicUrl = `http://127.0.0.1:${port}`;
    }
    server = createApp({ NODE_ENV: 'test', DATA_DIR, MEDIA_DIR, MANAGER_PASSWORD: password, PUBLIC_BASE_URL: publicUrl, ...overrides });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    server?.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    DATA_DIR, MEDIA_DIR, base,
    async close() {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await rm(root, { recursive: true, force: true });
    },
  };
}

export function login(base, candidate = password, headers = {}) {
  return fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers, body: new URLSearchParams({ password: candidate }),
  });
}

export async function fakeUmami(reply) {
  const calls = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const call = {
        path: req.url, method: req.method, auth: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
      calls.push(call);
      const defaults = req.url === '/api/auth/login' ? { token: 'fake-token' } : { utm_content: [] };
      const [status, data] = await reply(call) ?? [200, defaults];
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    env: { UMAMI_URL: `http://127.0.0.1:${server.address().port}`, UMAMI_USERNAME: 'fake-user', UMAMI_PASSWORD: 'fake-pass' },
    calls,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
