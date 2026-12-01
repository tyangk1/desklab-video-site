import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/server.mjs';

export const password = 'local-test-password';
export const catalog = globalThis.DESKLAB_MANAGER;

export async function fixture(overrides = {}) {
  const testDirectory = dirname(fileURLToPath(import.meta.url));
  const root = await mkdtemp(join(testDirectory, '.dlv-'));
  if (dirname(root) !== testDirectory || !basename(root).startsWith('.dlv-')) throw new Error('Unexpected fixture directory');
  const DATA_DIR = join(root, 'test-data');
  const MEDIA_DIR = join(root, 'test-files');
  let server;
  try {
    await mkdir(MEDIA_DIR);
    server = createApp({ NODE_ENV: 'test', DATA_DIR, MEDIA_DIR, MANAGER_PASSWORD: password, ...overrides });
    server.listen(0, '127.0.0.1');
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
