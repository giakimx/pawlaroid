import { BlobError, BlobNotFoundError, del, get, head, list, put, setTtl } from '@vercel/blob';
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';
import { InvalidArtwork } from './order-artwork.mjs';

export function blobOrderStorage(token, mode) {
  const key = path => `checkout/${mode}/${path}`;
  const options = { token, access: 'private' };

  async function exists(path) {
    try {
      return await head(key(path), { token });
    } catch (error) {
      if (error instanceof BlobNotFoundError) return false;
      throw error;
    }
  }

  return {
    async has(path) { return Boolean(await exists(path)); },
    async listNames(prefix) {
      const names = [];
      let cursor;
      do {
        const page = await list({ token, prefix: key(prefix), cursor });
        names.push(...page.blobs.map(blob => blob.pathname.slice(key(prefix).length)));
        cursor = page.cursor;
      } while (cursor);
      return names;
    },
    async read(path, maxBytes = 256 * 1024) {
      const result = await get(key(path), { ...options, useCache: false });
      if (!result) return null;
      if (result.blob.size > maxBytes) {
        await result.stream.cancel();
        throw new InvalidArtwork('An order file is too large.');
      }
      return Buffer.from(await new Response(result.stream).arrayBuffer());
    },
    async writeOnce(path, content) {
      try {
        await put(key(path), content, { ...options, addRandomSuffix: false, allowOverwrite: false });
        return true;
      } catch (error) {
        // Another request may have already stored this immutable order file.
        if (!(error instanceof BlobError) || !await exists(path)) throw error;
        return false;
      }
    },
    async write(path, content) {
      await put(key(path), content, { ...options, addRandomSuffix: false, allowOverwrite: true });
    },
    async remove(paths) {
      if (paths.length) await del(paths.map(key), { token });
    },
    async protectStaged(paths) {
      // Blob TTLs are measured from upload, so extend only files with less than a week left.
      const day = 86_400_000;
      const now = Date.now();
      const extensions = new Map();
      await Promise.all(paths.map(async path => {
        const blob = await exists(path);
        if (!blob || (blob.expiresAt && Number(blob.expiresAt) <= now)) {
          throw new InvalidArtwork('An order image has expired. Try placing the order again.');
        }
        if (!blob.expiresAt || Number(blob.expiresAt) >= now + 7 * day) return;
        const ttl = Math.ceil((now - Number(blob.uploadedAt)) / day) + 14;
        if (!extensions.has(ttl)) extensions.set(ttl, []);
        extensions.get(ttl).push(key(path));
      }));
      await Promise.all([...extensions].map(async ([ttlDays, paths]) => {
        const results = await setTtl(paths, { token, ttlDays });
        if (results.some(result => 'error' in result)) throw new Error('Could not protect a pending order upload.');
      }));
    },
    async uploadTicket(path, size) {
      if (await exists(path)) return null;
      const pathname = key(path);
      const uploadToken = await generateClientTokenFromReadWriteToken({
        token, pathname, maximumSizeInBytes: size,
        allowedContentTypes: ['application/octet-stream'],
        validUntil: Date.now() + 10 * 60 * 1000,
        addRandomSuffix: false, allowOverwrite: false,
        ttlDays: 2,
      });
      return { pathname, token: uploadToken };
    },
  };
}
