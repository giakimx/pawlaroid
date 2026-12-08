import { BlobError, BlobNotFoundError, get, head, list, put } from '@vercel/blob';
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';
import { InvalidArtwork } from './order-artwork.mjs';

export function blobOrderStorage(token, mode) {
  const key = path => `checkout/${mode}/${path}`;
  const options = { token, access: 'private' };

  async function exists(path) {
    try {
      await head(key(path), { token });
      return true;
    } catch (error) {
      if (error instanceof BlobNotFoundError) return false;
      throw error;
    }
  }

  return {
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
