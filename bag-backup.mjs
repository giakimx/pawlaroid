import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { get, head } from '@vercel/blob';
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';

const sessionName = '__Host-pawlaroid-bag-session';
const backupName = '__Host-pawlaroid-bag-backup';
const backupMarker = '__Host-pawlaroid-bag-saved';
const lifetimeDays = 2;
const maxBytes = 256 * 1024 * 1024;
const sessionPattern = /^[a-f0-9]{48}$/;
const revisionPattern = /^[a-f0-9-]{36}$/;
const boundaryPattern = /^[a-zA-Z0-9_-]{1,100}$/;
const cookie = (name, value) =>
  `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${lifetimeDays * 86400}`;

function cookies(request) {
  return Object.fromEntries((request.headers.cookie ?? '').split(';').map(pair => pair.trim().split('=', 2)));
}

const blobPath = (session, revision) => `bag-backups/${session}/${revision}`;

function reply(response, status, data) {
  response.writeHead(status, { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' });
  response.end(data === undefined ? undefined : JSON.stringify(data));
}

export async function readBagBackup(request, response, token) {
  const values = cookies(request);
  const session = values[sessionName];
  const [revision, timestamp, boundary] = (values[backupName] ?? '').split('.');
  if (!sessionPattern.test(session ?? '') || !revisionPattern.test(revision) ||
      !/^\d{13}$/.test(timestamp ?? '') || !boundaryPattern.test(boundary ?? '')) {
    return reply(response, 204);
  }
  const stored = await get(blobPath(session, revision), { token, access: 'private', useCache: false });
  if (!stored || stored.blob.size > maxBytes) return reply(response, 204);
  response.writeHead(200, {
    'Cache-Control': 'private, no-store',
    'Content-Type': `multipart/form-data; boundary=${boundary}`,
    'X-Pawlaroid-Saved-At': timestamp,
  });
  await pipeline(Readable.fromWeb(stored.stream), response);
}

export async function writeBagBackup(request, response, token, input) {
  const existing = cookies(request)[sessionName];
  if (input?.action === 'ticket') {
    if (!Number.isInteger(input.size) || input.size > maxBytes || input.size < 1) {
      return reply(response, 400, { error: 'The bag is too large to back up.' });
    }
    const session = sessionPattern.test(existing ?? '') ? existing : randomBytes(24).toString('hex');
    const revision = randomUUID();
    const pathname = blobPath(session, revision);
    const uploadToken = await generateClientTokenFromReadWriteToken({
      token, pathname, maximumSizeInBytes: input.size,
      allowedContentTypes: ['application/octet-stream'],
      validUntil: Date.now() + 10 * 60_000, ttlDays: lifetimeDays,
      addRandomSuffix: false, allowOverwrite: false,
    });
    response.setHeader('Set-Cookie', cookie(sessionName, session));
    return reply(response, 200, { pathname, revision, token: uploadToken });
  }
  if (input?.action !== 'commit' || !sessionPattern.test(existing ?? '') ||
      typeof input.revision !== 'string' || !revisionPattern.test(input.revision) ||
      !boundaryPattern.test(input.boundary ?? '') || !Number.isSafeInteger(input.savedAt) ||
      Math.abs(Date.now() - input.savedAt) > lifetimeDays * 86400_000) {
    return reply(response, 400, { error: 'Invalid bag backup.' });
  }
  const { size } = await head(blobPath(existing, input.revision), { token });
  if (size < 1 || size > maxBytes) return reply(response, 400, { error: 'Invalid bag backup.' });
  response.setHeader('Set-Cookie', [
    cookie(backupName, `${input.revision}.${input.savedAt}.${input.boundary}`),
    cookie(backupMarker, '1').replace('; HttpOnly', ''),
  ]);
  return reply(response, 204);
}
