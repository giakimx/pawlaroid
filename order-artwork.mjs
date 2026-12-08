import { createHash, randomUUID } from 'node:crypto';
import { access, link, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { product } from './src/config.js';
import { mapCheckoutLines } from './src/checkout-batches.js';
import { dimensions, frameFor, isHeif } from './src/image.js';

export const attemptPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png' };

export class InvalidArtwork extends Error {}

const digestOf = bytes => createHash('sha256').update(bytes).digest('hex');
export const maxArtworkBytes = kind => ({ original: product.upload.bytes, print: 8 * 1024 * 1024, preview: 2 * 1024 * 1024 })[kind];
export const designNumber = index => String(index + 1).padStart(2, '0');

async function storeOnce(path, bytes) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
    await link(temporary, path);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return false;
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

function checkedFormat(bytes, kind) {
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const header = dimensions(data);
  if (kind === 'original' && !header && isHeif(data)) return 'heic';
  if (!header || header.width < 1 || header.height < 1 ||
      Math.max(header.width, header.height) > product.upload.edge ||
      header.width * header.height > product.upload.pixels ||
      (kind !== 'original' && header.mime !== 'image/png')) {
    throw new InvalidArtwork('Upload a valid original photo, PNG print file, and PNG tee preview.');
  }
  if (kind === 'preview' && (header.width !== product.mockup.archivePixels || header.height !== product.mockup.archivePixels)) {
    throw new InvalidArtwork('The tee preview has an invalid size. Reload the cart and try again.');
  }
  return extensions[header.mime];
}

export function stagePath(attempt, kind, file) {
  return `.staged/${attempt}/${kind}-${file.digest}.${file.extension}`;
}

export async function stageArtwork(storage, attempt, kind, bytes) {
  const file = { digest: digestOf(bytes), extension: checkedFormat(bytes, kind) };
  await storage.writeOnce(stagePath(attempt, kind, file), bytes);
  return file;
}

export function artworkReference(file, kind) {
  const allowed = kind === 'original' ? ['jpg', 'png', 'heic'] : ['png'];
  if (!file || typeof file.digest !== 'string' || !digestPattern.test(file.digest) ||
      !allowed.includes(file.extension)) {
    throw new InvalidArtwork('The original photo, print file, and tee preview are required.');
  }
  return { digest: file.digest, extension: file.extension };
}

async function linkFile(source, destination) {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  try {
    await link(source, destination);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

export function filesystemOrderStorage(directory) {
  return {
    async has(path) {
      try {
        await access(join(directory, path));
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    },
    async listNames(prefix) {
      try {
        return await readdir(join(directory, prefix));
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
    },
    async read(path) {
      try {
        return await readFile(join(directory, path));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    writeOnce(path, bytes) { return storeOnce(join(directory, path), bytes); },
    async write(path, bytes) {
      const target = join(directory, path);
      const temporary = target + '.' + randomUUID() + '.tmp';
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
        await rename(temporary, target);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    },
    async remove(paths) {
      await Promise.all(paths.map(path => unlink(join(directory, path)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      })));
    },
    async archiveOriginal(from, to) {
      try {
        await linkFile(join(directory, from), join(directory, to));
      } catch (error) {
        if (error.code === 'ENOENT') throw new InvalidArtwork('An order image is missing. Try placing the order again.');
        throw error;
      }
    },
  };
}

async function readStagedArtwork(storage, path, file, kind) {
  const bytes = await storage.read(path, maxArtworkBytes(kind));
  if (!bytes) throw new InvalidArtwork('An order image is missing. Try placing the order again.');
  if (digestOf(bytes) !== file.digest || checkedFormat(bytes, kind) !== file.extension) {
    throw new InvalidArtwork('An order image did not match its upload. Try placing the order again.');
  }
  return bytes;
}

function printDensityChunk(dpi) {
  const chunk = Buffer.alloc(21);
  chunk.writeUInt32BE(9);
  chunk.write('pHYs', 4);
  const pixelsPerMeter = Math.round(dpi / 0.0254);
  chunk.writeUInt32BE(pixelsPerMeter, 8);
  chunk.writeUInt32BE(pixelsPerMeter, 12);
  chunk[16] = 1;
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, 17)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 17);
  return chunk;
}

function preparePrint(png, orientation) {
  const frame = frameFor(orientation);
  const { dpi } = product.print;
  const width = Math.round(frame.width * dpi);
  const height = Math.round(frame.height * dpi);
  if (png.length < 33 || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
    throw new InvalidArtwork('Reopen the design and save it again to create the full resolution print file.');
  }
  const chunks = [png.subarray(0, 8)];
  let imageData = false;
  for (let offset = 8; offset + 12 <= png.length;) {
    const next = offset + 12 + png.readUInt32BE(offset);
    if (next > png.length) break;
    const type = png.toString('ascii', offset + 4, offset + 8);
    if (type !== 'pHYs') chunks.push(png.subarray(offset, next));
    if (type === 'IHDR') chunks.push(printDensityChunk(dpi));
    if (type === 'IDAT') imageData = true;
    if (type === 'IEND' && imageData) return { bytes: Buffer.concat(chunks), width, height, dpi };
    offset = next;
  }
  throw new InvalidArtwork('The print PNG is incomplete.');
}

export function stagedArtworkPaths(attempt, items) {
  return [...new Set(items.flatMap(item => ['original', 'print', 'preview'].map(kind => stagePath(attempt, kind, item[kind]))))];
}

export async function validateStagedArtwork(storage, attempt, items) {
  await mapCheckoutLines(items, async ({ original, print, preview, orientation }) => {
    const [, rawPrint] = await Promise.all([
      readStagedArtwork(storage, stagePath(attempt, 'original', original), original, 'original'),
      readStagedArtwork(storage, stagePath(attempt, 'print', print), print, 'print'),
      readStagedArtwork(storage, stagePath(attempt, 'preview', preview), preview, 'preview'),
    ]);
    preparePrint(rawPrint, orientation);
  });
}

export async function archiveArtwork(storage, folder, attempt, items) {
  return mapCheckoutLines(items, async ({ original, print, preview, ...item }, index) => {
    const prefix = 'line-' + designNumber(index);
    const originalPath = folder + '/' + prefix + '-original.' + original.extension;
    const printPath = folder + '/' + prefix + '-print.png';
    const previewPath = folder + '/' + prefix + '-preview.png';
    const stagedOriginal = stagePath(attempt, 'original', original);
    const [rawPrint, previewBytes, originalBytes] = await Promise.all([
      readStagedArtwork(storage, stagePath(attempt, 'print', print), print, 'print'),
      readStagedArtwork(storage, stagePath(attempt, 'preview', preview), preview, 'preview'),
      storage.archiveOriginal ? null : readStagedArtwork(storage, stagedOriginal, original, 'original'),
    ]);
    const { bytes, ...printDimensions } = preparePrint(rawPrint, item.orientation);
    await Promise.all([
      storage.archiveOriginal
        ? storage.archiveOriginal(stagedOriginal, originalPath)
        : storage.writeOnce(originalPath, originalBytes),
      storage.writeOnce(printPath, bytes),
      storage.writeOnce(previewPath, previewBytes),
    ]);
    return {
      ...item,
      original: { ...original, path: originalPath },
      print: { ...printDimensions, path: printPath, digest: digestOf(bytes) },
      preview: { path: previewPath, width: product.mockup.archivePixels, height: product.mockup.archivePixels },
    };
  });
}
