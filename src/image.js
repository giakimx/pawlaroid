import { product } from './config.js';
import { applyFlashPreset, flashPresetVersion } from './flash-preset.js';

export const centered = { x: 0.5, y: 0.5, zoom: 1 };
export const ratios = { horizontal: 4 / 3, vertical: 3 / 4 };
export const frontMockup = '/assets/mockups/white-tee-blank-front.webp';

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

export function cropFor(source, orientation, transform) {
  const aspect = ratios[orientation];
  const zoom = clamp(transform.zoom, 1, product.maxZoom);
  const width = Math.min(1, source.height * aspect / source.width) / zoom;
  const height = Math.min(1, source.width / aspect / source.height) / zoom;
  const x = clamp(transform.x, width / 2, 1 - width / 2);
  const y = clamp(transform.y, height / 2, 1 - height / 2);
  return { x, y, width, height, zoom };
}

export function frameFor(orientation) {
  const { side, top, bottom } = product.frame;
  const width = 1 + 2 * side;
  const height = 1 / ratios[orientation] + top + bottom;
  const scale = Math.min(product.print.width / width, product.print.height / height);
  return { width: width * scale, height: height * scale, photoWidth: scale, photoHeight: scale / ratios[orientation], side: side * scale, top: top * scale };
}

export function mockupPlacement(frame) {
  const { x, y, width, height } = product.mockup;
  return { x, y, width: width * frame.width / product.print.width, height: height * frame.height / product.print.height };
}

export function dimensions(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
      && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
    return { mime: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
  let offset = 2;
  while (offset + 3 < view.byteLength && view.getUint8(offset++) === 255) {
    while (offset < view.byteLength && view.getUint8(offset) === 255) offset++;
    if (offset + 2 >= view.byteLength) break;
    const marker = view.getUint8(offset++);
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength || marker === 0xda) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8) {
      return { mime: 'image/jpeg', width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }
    offset += length;
  }
  return null;
}

export function isHeif(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 16 || view.getUint32(4) !== 0x66747970) return false; // ftyp
  const boxSize = view.getUint32(0);
  if (boxSize < 16 || boxSize > Math.min(4096, view.byteLength)) return false;

  const bytes = new Uint8Array(buffer);
  const brandAt = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const brands = [brandAt(8)];
  for (let offset = 16; offset + 4 <= boxSize; offset += 4) brands.push(brandAt(offset));
  const heicBrands = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'];
  return brands.some(brand => heicBrands.includes(brand))
    || (brands.includes('mif1') && !brands.some(brand => brand === 'avif' || brand === 'avis'));
}

function allowedDimensions(width, height) {
  return width > 0 && height > 0
    && Math.max(width, height) <= product.upload.edge && width * height <= product.upload.pixels;
}

export async function readPhoto(file) {
  if (file.size > product.upload.bytes) throw new Error(`Choose a photo under ${product.upload.bytes / 1048576} MB.`);
  const buffer = await file.arrayBuffer();
  let header = dimensions(buffer);
  let blob;
  if (!header && isHeif(buffer)) {
    try {
      const { heicTo } = await import('/src/vendor/heic-to.js');
      blob = await heicTo({ blob: new Blob([buffer], { type: 'image/heic' }), type: 'image/jpeg', quality: 0.97 });
      header = dimensions(await blob.arrayBuffer());
      if (!header) throw new Error('Invalid converted image');
    } catch {
      throw new Error('This HEIC photo could not be opened. Try another photo or export it as JPEG.');
    }
  }
  if (!header) throw new Error('Choose a valid JPEG or PNG photo, or an HEIC/HEIF photo.');
  if (!allowedDimensions(header.width, header.height)) {
    throw new Error('These image dimensions are unsupported. Try a smaller copy of the photo.');
  }
  const original = new Blob([buffer], { type: blob ? 'image/heic' : header.mime });
  blob ??= original;
  let image;
  try {
    image = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    if (allowedDimensions(image.width, image.height)) {
      return { blob, original, width: image.width, height: image.height };
    }
  } catch {
    throw new Error('This photo could not be opened. Try exporting a new JPEG or PNG.');
  } finally {
    image?.close();
  }
  throw new Error('These image dimensions are unsupported. Try a smaller copy of the photo.');
}

export function drawArtwork(canvas, image, design, dpi = product.print.dpi, sampleScale = 1) {
  const frame = frameFor(design.orientation);
  const crop = cropFor(design.source, design.orientation, design.crop);
  canvas.width = Math.round(frame.width * dpi);
  canvas.height = Math.round(frame.height * dpi);
  const context = canvas.getContext('2d');
  context.fillStyle = product.frame.color;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  const sourceX = (crop.x - crop.width / 2) * image.width;
  const sourceY = (crop.y - crop.height / 2) * image.height;
  const sourceWidth = crop.width * image.width;
  const sourceHeight = crop.height * image.height;
  const photoWidth = frame.photoWidth * dpi;
  const photoHeight = frame.photoHeight * dpi;
  const destination = [frame.side * dpi, frame.top * dpi, photoWidth, photoHeight];

  if (design.flashPreset !== flashPresetVersion) {
    context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, ...destination);
    return;
  }

  const photo = document.createElement('canvas');
  photo.width = Math.max(1, Math.round(photoWidth * sampleScale));
  photo.height = Math.max(1, Math.round(photoHeight * sampleScale));
  const photoContext = photo.getContext('2d', { willReadFrequently: true });
  photoContext.imageSmoothingQuality = 'high';
  photoContext.fillStyle = product.frame.color;
  photoContext.fillRect(0, 0, photo.width, photo.height);
  photoContext.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, photo.width, photo.height);
  const pixels = photoContext.getImageData(0, 0, photo.width, photo.height);
  applyFlashPreset(pixels);
  photoContext.putImageData(pixels, 0, 0);
  context.drawImage(photo, ...destination);
}

export async function artworkBlob(design) {
  const bitmap = await createImageBitmap(design.source.blob, { imageOrientation: 'from-image' });
  try {
    const canvas = document.createElement('canvas');
    drawArtwork(canvas, bitmap, design);
    return await canvasPNG(canvas, 'The artwork could not be saved.');
  } finally {
    bitmap.close();
  }
}

function canvasPNG(canvas, errorMessage) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error(errorMessage));
  }, 'image/png'));
}

export async function teePreviewBlob({ orientation, artwork }, shirt) {
  const print = await createImageBitmap(artwork);
  try {
    const edge = product.mockup.archivePixels;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = edge;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, edge, edge);
    context.imageSmoothingQuality = 'high';
    context.drawImage(shirt, 0, 0, edge, edge);

    const frame = frameFor(orientation);
    const placement = mockupPlacement(frame);
    const width = placement.width * edge;
    const height = placement.height * edge;
    const left = placement.x * edge - width / 2;
    const top = placement.y * edge;
    context.globalCompositeOperation = 'multiply';
    context.drawImage(print, left, top, width, height);

    const side = width * frame.side / frame.width;
    const photoTop = height * frame.top / frame.height;
    context.beginPath();
    context.rect(left, top, width, height);
    context.rect(left + side, top + photoTop, width - 2 * side, height * frame.photoHeight / frame.height);
    context.globalCompositeOperation = 'difference';
    context.fillStyle = `rgb(${product.mockup.frameTone} ${product.mockup.frameTone} ${product.mockup.frameTone})`;
    context.fill('evenodd');
    return await canvasPNG(canvas, 'The tee preview could not be saved.');
  } finally {
    print.close();
  }
}
