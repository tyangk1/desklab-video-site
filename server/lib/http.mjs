import { open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif',
}));
const maxBody = 64 * 1024;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

export const json = (res, status, data) => send(res, status, JSON.stringify(data), 'application/json; charset=utf-8');

export function redirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

export async function readBody(req, type) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type) {
    req.resume();
    throw new HttpError(415, 'Định dạng dữ liệu không được hỗ trợ.');
  }
  if (Number(req.headers['content-length']) > maxBody) {
    req.resume();
    throw new HttpError(413, 'Dữ liệu vượt quá 64 KB.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBody) {
      req.resume();
      throw new HttpError(413, 'Dữ liệu vượt quá 64 KB.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

export async function readJson(req) {
  const body = await readBody(req, 'application/json');
  let value;
  try { value = JSON.parse(body); } catch { throw new HttpError(400, 'Dữ liệu JSON không hợp lệ.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Dữ liệu JSON phải là một đối tượng.');
  }
  return value;
}

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || size === 0) return null;
  const [, first, last] = match;
  if (!first) {
    const suffix = Number(last);
    return suffix > 0 ? [Math.max(size - suffix, 0), size - 1] : null;
  }
  const start = Number(first);
  const end = last ? Math.min(Number(last), size - 1) : size - 1;
  return start <= end ? [start, end] : null;
}

export async function serveFile(req, res, root, encodedPath, media = false) {
  let parts;
  try { parts = encodedPath.split('/').map(part => decodeURIComponent(part)); }
  catch { throw new HttpError(404, 'Không tìm thấy tệp.'); }
  if (parts.some(part => !part || part === '.' || part === '..' || /[/\\:\0]/.test(part))) {
    throw new HttpError(404, 'Không tìm thấy tệp.');
  }
  let file;
  let target;
  try {
    const directory = await realpath(root);
    target = await realpath(resolve(directory, ...parts));
    const path = relative(directory, target);
    if (!path || isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) {
      throw new HttpError(404, 'Không tìm thấy tệp.');
    }
    file = await open(target, 'r');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(error.code)) {
      throw new HttpError(404, 'Không tìm thấy tệp.');
    }
    throw error;
  }
  try {
    const { size, mode } = await file.stat();
    if ((mode & 0o170000) !== 0o100000) throw new HttpError(404, 'Không tìm thấy tệp.');
    res.setHeader('Content-Type', types.get(extname(target).toLowerCase()) ?? 'application/octet-stream');
    let range;
    if (media) {
      res.setHeader('Accept-Ranges', 'bytes');
      if (req.headers.range) {
        range = byteRange(req.headers.range, size);
        if (!range) {
          res.setHeader('Content-Range', `bytes */${size}`);
          return send(res, 416, 'Khoảng byte không hợp lệ.');
        }
      }
      res.setHeader('Cache-Control', 'public, max-age=604800');
    }
    if (range) {
      const [start, end] = range;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', end - start + 1);
    } else {
      res.setHeader('Content-Length', size);
    }
    res.writeHead(range ? 206 : 200);
    if (req.method === 'HEAD' || size === 0) return res.end();
    await pipeline(file.createReadStream(range ? { start: range[0], end: range[1] } : {}), res);
  } finally {
    await file.close();
  }
}
