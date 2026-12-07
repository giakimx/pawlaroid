import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { product } from './src/config.js';
import { dimensions, frameFor, isHeif } from './src/image.js';

export const attemptPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png' };

export class InvalidArtwork extends Error {}

const digestOf = bytes => createHash('sha256').update(bytes).digest('hex');

export async function storeOnce(path, bytes) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
    await link(temporary, path).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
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
      (kind === 'print' && header.mime !== 'image/png')) {
    throw new InvalidArtwork('Upload a valid original photo and a PNG print file.');
  }
  return extensions[header.mime];
}

function stagePath(directory, attempt, kind, file) {
  return join(directory, '.staged', attempt, kind + '-' + file.digest + '.' + file.extension);
}

export async function stageArtwork(directory, attempt, kind, bytes) {
  const file = { digest: digestOf(bytes), extension: checkedFormat(bytes, kind) };
  await storeOnce(stagePath(directory, attempt, kind, file), bytes);
  return file;
}

export function artworkReference(file, kind) {
  const allowed = kind === 'print' ? ['png'] : ['jpg', 'png', 'heic'];
  if (!file || typeof file.digest !== 'string' || !digestPattern.test(file.digest) ||
      !allowed.includes(file.extension)) {
    throw new InvalidArtwork('Both the original photo and the print file are required.');
  }
  return { digest: file.digest, extension: file.extension };
}

async function linkFile(source, destination) {
  try {
    await link(source, destination);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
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

export async function archiveArtwork(directory, id, attempt, items) {
  const folder = join(directory, id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const archived = [];
  for (const [index, { original, print, ...item }] of items.entries()) {
    const prefix = 'line-' + String(index + 1).padStart(2, '0');
    const originalPath = prefix + '-original.' + original.extension;
    const printPath = prefix + '-print.png';
    try {
      const rawPrint = await readFile(stagePath(directory, attempt, 'print', print));
      const { bytes, ...printDimensions } = preparePrint(rawPrint, item.orientation);
      await linkFile(stagePath(directory, attempt, 'original', original), join(folder, originalPath));
      await storeOnce(join(folder, printPath), bytes);
      archived.push({
        ...item,
        original: { ...original, path: id + '/' + originalPath },
        print: { ...printDimensions, path: id + '/' + printPath, digest: digestOf(bytes) },
      });
    } catch (error) {
      if (error.code === 'ENOENT') throw new InvalidArtwork('An order image is missing. Try placing the order again.');
      throw error;
    }
  }
  return archived;
}
