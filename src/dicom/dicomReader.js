const fs = require('fs');
const { TAGS, NUMERIC_TAGS } = require('./dicomTags');

const LONG_VR = new Set(['OB','OD','OF','OL','OW','SQ','UC','UR','UT','UN']);
const SUPPORTED_TS = new Set([
  '1.2.840.10008.1.2',      // Implicit VR Little Endian
  '1.2.840.10008.1.2.1',    // Explicit VR Little Endian
  '1.2.840.10008.1.2.2',    // Explicit VR Big Endian
  '1.2.840.10008.1.2.5',    // RLE Lossless
  '1.2.840.10008.1.2.4.50', // JPEG Baseline
  '1.2.840.10008.1.2.4.51', // JPEG Extended
  '1.2.840.10008.1.2.4.80', // JPEG-LS Lossless
  '1.2.840.10008.1.2.4.81', // JPEG-LS Near-Lossless
  '1.2.840.10008.1.2.4.90', // JPEG 2000 Lossless
  '1.2.840.10008.1.2.4.91'  // JPEG 2000 Lossy
]);
const COMPRESSED_TS_PREFIXES = [
  '1.2.840.10008.1.2.4.',  // JPEG/JPEG-LS/JPEG2000 family
  '1.2.840.10008.1.2.5'    // RLE Lossless
];
const VALID_VR = new Set([
  'AE','AS','AT','CS','DA','DS','DT','FL','FD','IS','LO','LT','OB','OD','OF','OL','OW','PN','SH','SL','SQ','SS','ST','TM','UC','UI','UL','UN','UR','US','UT'
]);

// Minimal VR dictionary for tags used by this viewer. This is important for
// implicit-VR files and for vendor exports that omit the Part-10 preamble.
// Without this, numeric tags may be decoded as latin1 text and metadata import
// may fail even though the slice is valid DICOM.
const TAG_VR = {
  '0002,0002': 'UI',
  '0002,0003': 'UI',
  '0002,0010': 'UI',
  '0008,0016': 'UI',
  '0008,0018': 'UI',
  '0008,0020': 'DA',
  '0008,0030': 'TM',
  '0008,0050': 'SH',
  '0008,0060': 'CS',
  '0008,0070': 'LO',
  '0008,0080': 'LO',
  '0008,0090': 'PN',
  '0008,1030': 'LO',
  '0008,103E': 'LO',
  '0010,0010': 'PN',
  '0010,0020': 'LO',
  '0010,0030': 'DA',
  '0010,0040': 'CS',
  '0010,1010': 'AS',
  '0018,0015': 'CS',
  '0018,0050': 'DS',
  '0018,1030': 'LO',
  '0018,1060': 'DS',
  '0018,1088': 'IS',
  '0018,1090': 'IS',
  '0020,000D': 'UI',
  '0020,000E': 'UI',
  '0020,0011': 'IS',
  '0020,0013': 'IS',
  '0020,0100': 'IS',
  '0020,9241': 'FD',
  '0020,0032': 'DS',
  '0020,0037': 'DS',
  '0028,0002': 'US',
  '0028,0004': 'CS',
  '0028,0006': 'US',
  '0028,0010': 'US',
  '0028,0011': 'US',
  '0028,0030': 'DS',
  '0028,0100': 'US',
  '0028,0101': 'US',
  '0028,0102': 'US',
  '0028,0103': 'US',
  '0028,1050': 'DS',
  '0028,1051': 'DS',
  '0028,1052': 'DS',
  '0028,1053': 'DS',
  '7FE0,0010': 'OW'
};

function tagKey(group, element) {
  return `${group.toString(16).padStart(4, '0').toUpperCase()},${element.toString(16).padStart(4, '0').toUpperCase()}`;
}

function cleanText(s) {
  return String(s || '').replace(/\0/g, '').trim();
}

function cleanDicomString(s) {
  return cleanText(s).replace(/[ \t]+/g, ' ');
}

function normalizePatientName(name) {
  const cleaned = cleanDicomString(name)
    .split('=')[0]
    .split('^')
    .map(part => part.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || cleanDicomString(name);
}

function isSupportedTransferSyntax(transferSyntax) {
  return SUPPORTED_TS.has(cleanText(transferSyntax));
}

function isCompressedTransferSyntax(transferSyntax) {
  const ts = cleanText(transferSyntax);
  return COMPRESSED_TS_PREFIXES.some(prefix => ts.startsWith(prefix));
}

function hasPart10Preamble(buffer) {
  return buffer.length >= 132 && buffer.toString('ascii', 128, 132) === 'DICM';
}

function isProbablyExplicitVR(buffer, offset) {
  if (offset + 8 > buffer.length) return true;
  const vr = buffer.toString('ascii', offset + 4, offset + 6);
  return VALID_VR.has(vr);
}

function firstNumber(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const first = String(value).split('\\')[0].trim();
  const n = Number(first);
  return Number.isFinite(n) ? n : fallback;
}

function parseValue(vr, buf) {
  if (!buf || buf.length === 0) return '';
  if (['US'].includes(vr)) return buf.length >= 2 ? buf.readUInt16LE(0) : '';
  if (['SS'].includes(vr)) return buf.length >= 2 ? buf.readInt16LE(0) : '';
  if (['UL'].includes(vr)) return buf.length >= 4 ? buf.readUInt32LE(0) : '';
  if (['SL'].includes(vr)) return buf.length >= 4 ? buf.readInt32LE(0) : '';
  if (['FL'].includes(vr)) return buf.length >= 4 ? buf.readFloatLE(0) : '';
  if (['FD'].includes(vr)) return buf.length >= 8 ? buf.readDoubleLE(0) : '';
  return cleanText(buf.toString('latin1'));
}

function effectiveVrForTag(key, vr) {
  if (vr && vr !== 'UN') return vr;
  return TAG_VR[key] || vr || 'UN';
}

function readExplicitElement(buffer, offset) {
  if (offset + 8 > buffer.length) return null;
  const group = buffer.readUInt16LE(offset);
  const element = buffer.readUInt16LE(offset + 2);
  const vr = buffer.toString('ascii', offset + 4, offset + 6);
  let length, valueOffset;
  if (LONG_VR.has(vr)) {
    if (offset + 12 > buffer.length) return null;
    length = buffer.readUInt32LE(offset + 8);
    valueOffset = offset + 12;
  } else {
    length = buffer.readUInt16LE(offset + 6);
    valueOffset = offset + 8;
  }
  return { group, element, vr, length, valueOffset, nextOffset: valueOffset + length };
}

function readImplicitElement(buffer, offset) {
  if (offset + 8 > buffer.length) return null;
  const group = buffer.readUInt16LE(offset);
  const element = buffer.readUInt16LE(offset + 2);
  const length = buffer.readUInt32LE(offset + 4);
  return { group, element, vr: 'UN', length, valueOffset: offset + 8, nextOffset: offset + 8 + length };
}

function findPixelDataFallback(buffer, startOffset = 0) {
  for (let i = Math.max(0, startOffset); i < buffer.length - 12; i += 2) {
    if (buffer[i] === 0xE0 && buffer[i + 1] === 0x7F && buffer[i + 2] === 0x10 && buffer[i + 3] === 0x00) return i;
  }
  return -1;
}


function looksReasonableLength(length, valueOffset, bufferLength) {
  return Number.isFinite(length) && length >= 0 && length <= 4096 && valueOffset + length <= bufferLength;
}

function readExplicitAt(buffer, offset) {
  const el = readExplicitElement(buffer, offset);
  if (!el || !VALID_VR.has(el.vr)) return null;
  if (!looksReasonableLength(el.length, el.valueOffset, buffer.length)) return null;
  return el;
}

function readImplicitAt(buffer, offset) {
  const el = readImplicitElement(buffer, offset);
  if (!el || !looksReasonableLength(el.length, el.valueOffset, buffer.length)) return null;
  return el;
}

function scanKnownMetadata(buffer) {
  const dataset = {};
  const raw = {};
  const pixelDataAt = findPixelDataFallback(buffer, 0);
  const limit = pixelDataAt > 0 ? pixelDataAt : Math.min(buffer.length, 1024 * 1024 * 8);
  const tagEntries = Object.entries(TAGS).filter(([key]) => key !== '7FE0,0010');

  for (const [key, name] of tagEntries) {
    const [groupHex, elementHex] = key.split(',');
    const group = parseInt(groupHex, 16);
    const element = parseInt(elementHex, 16);
    const pat = Buffer.alloc(4);
    pat.writeUInt16LE(group, 0);
    pat.writeUInt16LE(element, 2);

    let pos = -1;
    while ((pos = buffer.indexOf(pat, pos + 1)) >= 0 && pos + 8 <= limit) {
      let el = readExplicitAt(buffer, pos);
      if (!el) el = readImplicitAt(buffer, pos);
      if (!el) continue;
      const valueBuf = buffer.subarray(el.valueOffset, Math.min(el.valueOffset + el.length, buffer.length));
      const vr = effectiveVrForTag(key, el.vr);
      const value = parseValue(vr, valueBuf);
      if (value === '' || value === null || value === undefined) continue;
      raw[key] = { name, vr, value };
      dataset[name] = value;
      break;
    }
  }
  return { dataset, raw };
}

function parseDicomFile(filePath, opts = {}) {
  const buffer = fs.readFileSync(filePath);
  const result = parseDicomBuffer(buffer, opts);
  result.filePath = filePath;
  return result;
}

async function parseDicomFileAsync(filePath, opts = {}) {
  const buffer = fs.readFileSync(filePath);
  const result = await parseDicomBufferAsync(buffer, opts);
  result.filePath = filePath;
  return result;
}

function parseDicomBuffer(buffer, opts = {}) {
  if (buffer.length < 8) {
    throw new Error('Not a valid DICOM file: file too small');
  }

  const dataset = {};
  const raw = {};
  const startOffset = hasPart10Preamble(buffer) ? 132 : 0;
  let offset = startOffset;
  let transferSyntax = '1.2.840.10008.1.2.1';
  let hasFileMeta = false;

  // File meta information is always Explicit VR Little Endian. Some modality/PACS files do not
  // include the 128-byte preamble, so tolerate datasets starting directly at 0002/0008/0010.
  while (offset + 8 <= buffer.length) {
    const el = readExplicitElement(buffer, offset);
    if (!el || el.nextOffset > buffer.length || el.nextOffset <= offset) break;
    const key = tagKey(el.group, el.element);
    if (el.group !== 0x0002) break;
    hasFileMeta = true;
    const valueBuf = buffer.subarray(el.valueOffset, Math.min(el.valueOffset + el.length, buffer.length));
    const name = TAGS[key] || key;
    const value = parseValue(el.vr, valueBuf);
    raw[key] = { name, vr: el.vr, value };
    dataset[name] = value;
    if (key === '0002,0010') transferSyntax = cleanText(value);
    offset = el.nextOffset;
  }

  let explicit = transferSyntax !== '1.2.840.10008.1.2';
  if (!hasFileMeta) {
    explicit = isProbablyExplicitVR(buffer, offset);
    transferSyntax = explicit ? '1.2.840.10008.1.2.1' : '1.2.840.10008.1.2';
  }

  const unsupportedTransferSyntax = !isSupportedTransferSyntax(transferSyntax) && !isCompressedTransferSyntax(transferSyntax);
  // For database import, still parse metadata from compressed studies. Pixel data is not needed to
  // populate patient/study/series rows, and rejecting here made ZIP imports lose PatientName.

  let pixelData = null;
  let safety = 0;

  while (offset + 8 <= buffer.length && safety++ < 50000) {
    const el = explicit ? readExplicitElement(buffer, offset) : readImplicitElement(buffer, offset);
    if (!el) break;
    const key = tagKey(el.group, el.element);
    const name = TAGS[key] || key;
    if (key === '7FE0,0010') {
      if (el.length !== 0xFFFFFFFF) pixelData = { offset: el.valueOffset, length: el.length, vr: el.vr };
      else pixelData = { offset: el.valueOffset, length: 0, vr: el.vr, encapsulated: true };
      break;
    }
    if (el.length === 0xFFFFFFFF) {
      // Undefined-length sequences are not needed for the database index. Skip parsing the item
      // internals conservatively to avoid breaking the import on metadata-only workflows.
      break;
    }
    if (el.nextOffset > buffer.length || el.nextOffset <= offset) break;

    if (TAGS[key]) {
      const valueBuf = buffer.subarray(el.valueOffset, Math.min(el.valueOffset + el.length, buffer.length));
      const vr = effectiveVrForTag(key, el.vr);
      const value = parseValue(vr, valueBuf);
      raw[key] = { name, vr, value };
      dataset[name] = value;
    }
    offset = el.nextOffset;
  }

  const scanned = scanKnownMetadata(buffer);
  for (const [name, value] of Object.entries(scanned.dataset)) {
    if (dataset[name] === undefined || dataset[name] === null || dataset[name] === '') dataset[name] = value;
  }
  for (const [key, value] of Object.entries(scanned.raw)) {
    if (!raw[key]) raw[key] = value;
  }

  if (!pixelData) {
    const idx = findPixelDataFallback(buffer, startOffset);
    if (idx >= 0) {
      const el = explicit ? readExplicitElement(buffer, idx) : readImplicitElement(buffer, idx);
      if (el && el.length !== 0xFFFFFFFF) pixelData = { offset: el.valueOffset, length: el.length, vr: el.vr };
      else if (el) pixelData = { offset: el.valueOffset, length: 0, vr: el.vr, encapsulated: true };
    }
  }

  for (const key of Object.keys(dataset)) {
    if (NUMERIC_TAGS.has(key)) dataset[key] = firstNumber(dataset[key], dataset[key]);
  }

  if (dataset.PatientName) dataset.PatientName = normalizePatientName(dataset.PatientName);
  dataset.TransferSyntaxUID = transferSyntax;
  dataset.RescaleSlope = firstNumber(dataset.RescaleSlope, 1);
  dataset.RescaleIntercept = firstNumber(dataset.RescaleIntercept, 0);
  dataset.WindowCenter = firstNumber(dataset.WindowCenter, null);
  dataset.WindowWidth = firstNumber(dataset.WindowWidth, null);

  const meta = {
    ...dataset,
    hasPixelData: Boolean(pixelData),
    pixelDataOffset: pixelData ? pixelData.offset : null,
    pixelDataLength: pixelData ? pixelData.length : null,
    pixelDataEncapsulated: Boolean(pixelData && pixelData.encapsulated)
  };

  if (!opts.includePixelData) return { meta, raw };

  if (!pixelData) throw new Error('PixelData tag not found');
  if (unsupportedTransferSyntax) throw new Error(`Unsupported Transfer Syntax for image display: ${transferSyntax}`);
  const pixels = pixelData.encapsulated
    ? extractEncapsulatedPixels(buffer, meta, pixelData, transferSyntax)
    : extractPixels(buffer, meta, pixelData, transferSyntax === '1.2.840.10008.1.2.2');
  return { meta, raw, pixels };
}


async function parseDicomBufferAsync(buffer, opts = {}) {
  const base = parseDicomBuffer(buffer, { ...opts, includePixelData: false });
  if (!opts.includePixelData) return base;
  const meta = base.meta || {};
  const ts = String(meta.TransferSyntaxUID || '');
  if (ts !== '1.2.840.10008.1.2.4.80' && ts !== '1.2.840.10008.1.2.4.81' && ts !== '1.2.840.10008.1.2.4.90' && ts !== '1.2.840.10008.1.2.4.91') {
    return parseDicomBuffer(buffer, opts);
  }
  const pixelData = { offset: meta.pixelDataOffset, length: meta.pixelDataLength || 0, encapsulated: true };
  if (!Number.isFinite(Number(pixelData.offset))) throw new Error('PixelData tag not found');
  const { fragments } = readEncapsulatedFragments(buffer, Number(pixelData.offset));
  const frame = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments);
  const { decodeJpegLS, decodeJpeg2000 } = require('./compressedCodecs');
  const pixels = (ts === '1.2.840.10008.1.2.4.80' || ts === '1.2.840.10008.1.2.4.81')
    ? await decodeJpegLS(frame, meta)
    : await decodeJpeg2000(frame, meta);
  return { ...base, pixels };
}

function extractPixels(buffer, meta, pixelData, bigEndian = false) {
  const rows = Number(meta.Rows || 0);
  const columns = Number(meta.Columns || 0);
  const bitsAllocated = Number(meta.BitsAllocated || 16);
  const pixelRepresentation = Number(meta.PixelRepresentation || 0);
  const samplesPerPixel = Number(meta.SamplesPerPixel || 1);
  const photometric = String(meta.PhotometricInterpretation || 'MONOCHROME2').toUpperCase();
  const planarConfiguration = Number(meta.PlanarConfiguration || 0);
  const count = rows * columns;
  if (!rows || !columns || !count) throw new Error('Rows/Columns missing');

  const start = pixelData.offset;
  const available = Math.min(pixelData.length, buffer.length - start);

  // Uncompressed 8-bit RGB color DICOM. Window/level is not applied in the renderer.
  if ((samplesPerPixel >= 3 || photometric === 'RGB') && bitsAllocated === 8) {
    const out = new Uint8Array(count * 3);
    const max = Math.min(available, count * 3);
    if (planarConfiguration === 1) {
      const plane = count;
      for (let i = 0; i < count; i++) {
        out[i * 3] = i < available ? buffer[start + i] : 0;
        out[i * 3 + 1] = i + plane < available ? buffer[start + i + plane] : 0;
        out[i * 3 + 2] = i + plane * 2 < available ? buffer[start + i + plane * 2] : 0;
      }
    } else {
      for (let i = 0; i < max; i++) out[i] = buffer[start + i];
    }
    return out;
  }

  if (samplesPerPixel > 1) {
    throw new Error(`Unsupported color DICOM format: SamplesPerPixel=${samplesPerPixel}, BitsAllocated=${bitsAllocated}, Photometric=${photometric}`);
  }

  const out = new Int32Array(count);
  if (bitsAllocated === 8) {
    for (let i = 0; i < count && i < available; i++) {
      out[i] = pixelRepresentation ? buffer.readInt8(start + i) : buffer.readUInt8(start + i);
    }
  } else if (bitsAllocated === 16) {
    const max = Math.min(count, Math.floor(available / 2));
    for (let i = 0; i < max; i++) {
      out[i] = pixelRepresentation
        ? (bigEndian ? buffer.readInt16BE(start + i * 2) : buffer.readInt16LE(start + i * 2))
        : (bigEndian ? buffer.readUInt16BE(start + i * 2) : buffer.readUInt16LE(start + i * 2));
    }
  } else {
    throw new Error(`Unsupported BitsAllocated: ${bitsAllocated}`);
  }

  return out;
}


function readEncapsulatedFragments(buffer, startOffset) {
  let offset = startOffset;
  const fragments = [];
  let basicOffsetTable = null;
  let firstItem = true;
  while (offset + 8 <= buffer.length) {
    const group = buffer.readUInt16LE(offset);
    const element = buffer.readUInt16LE(offset + 2);
    const length = buffer.readUInt32LE(offset + 4);
    offset += 8;
    if (group === 0xFFFE && element === 0xE0DD) break;
    if (group !== 0xFFFE || element !== 0xE000 || offset + length > buffer.length) break;
    const item = buffer.subarray(offset, offset + length);
    if (firstItem) basicOffsetTable = item;
    else fragments.push(item);
    firstItem = false;
    offset += length;
  }
  if (!fragments.length) throw new Error('Encapsulated PixelData tidak memiliki frame fragment.');
  return { fragments, basicOffsetTable };
}

function decodePackBits(src, expectedLength) {
  const out = new Uint8Array(expectedLength);
  let si = 0, di = 0;
  while (si < src.length && di < expectedLength) {
    const n = src.readInt8(si++);
    if (n >= 0 && n <= 127) {
      const count = n + 1;
      for (let i = 0; i < count && si < src.length && di < expectedLength; i++) out[di++] = src[si++];
    } else if (n >= -127 && n <= -1) {
      const count = 1 - n;
      const value = si < src.length ? src[si++] : 0;
      for (let i = 0; i < count && di < expectedLength; i++) out[di++] = value;
    }
  }
  if (di !== expectedLength) throw new Error(`RLE segment tidak lengkap (${di}/${expectedLength} byte).`);
  return out;
}

function decodeRleFrame(frame, meta) {
  if (frame.length < 64) throw new Error('RLE frame terlalu pendek.');
  const rows = Number(meta.Rows || 0), columns = Number(meta.Columns || 0);
  const bitsAllocated = Number(meta.BitsAllocated || 16);
  const pixelRepresentation = Number(meta.PixelRepresentation || 0);
  const samplesPerPixel = Number(meta.SamplesPerPixel || 1);
  const pixelCount = rows * columns;
  const segmentCount = frame.readUInt32LE(0);
  if (!pixelCount || segmentCount < 1 || segmentCount > 15) throw new Error('Header RLE tidak valid.');
  const offsets = [];
  for (let i = 0; i < segmentCount; i++) offsets.push(frame.readUInt32LE(4 + i * 4));
  const segments = offsets.map((start, i) => {
    const end = i + 1 < offsets.length ? offsets[i + 1] : frame.length;
    if (start < 64 || end <= start || end > frame.length) throw new Error('Offset segment RLE tidak valid.');
    return decodePackBits(frame.subarray(start, end), pixelCount);
  });
  const bytesPerSample = Math.ceil(bitsAllocated / 8);
  if (segmentCount < samplesPerPixel * bytesPerSample) throw new Error('Jumlah segment RLE tidak sesuai metadata.');
  if (samplesPerPixel >= 3 && bitsAllocated === 8) {
    const rgb = new Uint8Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = segments[c][i];
    return rgb;
  }
  const out = new Int32Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    let value = 0;
    for (let b = 0; b < bytesPerSample; b++) value |= segments[b][i] << ((bytesPerSample - 1 - b) * 8);
    if (pixelRepresentation && bitsAllocated < 32 && (value & (1 << (bitsAllocated - 1)))) value -= 2 ** bitsAllocated;
    out[i] = value;
  }
  return out;
}

function decodeJpegWithElectron(frame, meta) {
  let nativeImage;
  try { ({ nativeImage } = require('electron')); } catch (_) { nativeImage = null; }
  if (!nativeImage) throw new Error('Decoder JPEG native Electron tidak tersedia.');
  const image = nativeImage.createFromBuffer(Buffer.from(frame));
  const size = image.getSize();
  if (!size.width || !size.height) throw new Error('JPEG frame gagal didekode.');
  const bitmap = image.toBitmap();
  const rows = Number(meta.Rows || size.height), columns = Number(meta.Columns || size.width);
  const count = rows * columns;
  const out = new Uint8Array(count * 3);
  const usableWidth = Math.min(columns, size.width), usableHeight = Math.min(rows, size.height);
  for (let y = 0; y < usableHeight; y++) for (let x = 0; x < usableWidth; x++) {
    const src = (y * size.width + x) * 4, dst = (y * columns + x) * 3;
    out[dst] = bitmap[src + 2]; out[dst + 1] = bitmap[src + 1]; out[dst + 2] = bitmap[src];
  }
  meta.SamplesPerPixel = 3;
  meta.PhotometricInterpretation = 'RGB';
  meta.BitsAllocated = 8;
  return out;
}

function extractEncapsulatedPixels(buffer, meta, pixelData, transferSyntax) {
  const { fragments } = readEncapsulatedFragments(buffer, pixelData.offset);
  const frame = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments);
  if (transferSyntax === '1.2.840.10008.1.2.5') return decodeRleFrame(frame, meta);
  if (transferSyntax === '1.2.840.10008.1.2.4.50' || transferSyntax === '1.2.840.10008.1.2.4.51') return decodeJpegWithElectron(frame, meta);
  if (transferSyntax === '1.2.840.10008.1.2.4.80' || transferSyntax === '1.2.840.10008.1.2.4.81') {
    throw new Error('JPEG-LS terdeteksi. Codec WASM CharLS belum tersedia dalam paket ini.');
  }
  if (transferSyntax === '1.2.840.10008.1.2.4.90' || transferSyntax === '1.2.840.10008.1.2.4.91') {
    throw new Error('JPEG 2000 terdeteksi. Codec WASM OpenJPEG belum tersedia dalam paket ini.');
  }
  throw new Error(`Transfer Syntax encapsulated belum didukung: ${transferSyntax}`);
}

module.exports = { parseDicomFile, parseDicomFileAsync, parseDicomBuffer, parseDicomBufferAsync, firstNumber };
