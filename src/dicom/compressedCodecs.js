const path = require('path');

let charlsPromise = null;
let openjpegPromise = null;

function loadCharLS() {
  if (!charlsPromise) {
    const factory = require('../codecs/charls/charlswasm_decode.js');
    charlsPromise = factory({ locateFile: name => path.join(__dirname, '..', 'codecs', 'charls', name) });
  }
  return charlsPromise;
}

function loadOpenJPEG() {
  if (!openjpegPromise) {
    const factory = require('../codecs/openjpeg/openjpegwasm_decode.js');
    openjpegPromise = factory({ locateFile: name => path.join(__dirname, '..', 'codecs', 'openjpeg', name) });
  }
  return openjpegPromise;
}

function copyDecodedBuffer(bufferLike, frameInfo, meta) {
  const rows = Number(meta.Rows || frameInfo.height || 0);
  const columns = Number(meta.Columns || frameInfo.width || 0);
  const components = Number(frameInfo.componentCount || frameInfo.components || meta.SamplesPerPixel || 1);
  const bits = Number(frameInfo.bitsPerSample || frameInfo.bitsPerComponent || meta.BitsStored || meta.BitsAllocated || 16);
  const signed = Number(meta.PixelRepresentation || 0) === 1;
  const byteLength = rows * columns * Math.max(1, components) * Math.ceil(bits / 8);
  const src = new Uint8Array(bufferLike.buffer || bufferLike, bufferLike.byteOffset || 0, Math.min(bufferLike.byteLength || bufferLike.length || byteLength, byteLength));
  const detached = new Uint8Array(src.length); detached.set(src);
  if (components >= 3 && bits <= 8) return new Uint8Array(detached.buffer);
  if (bits <= 8) {
    const out = new Int32Array(rows * columns);
    for (let i = 0; i < out.length && i < detached.length; i++) out[i] = signed && detached[i] > 127 ? detached[i] - 256 : detached[i];
    return out;
  }
  const view = new DataView(detached.buffer, detached.byteOffset, detached.byteLength);
  const count = rows * columns * Math.max(1, components);
  if (components >= 3) {
    const out = new Uint16Array(count);
    for (let i = 0; i < count && i * 2 + 1 < detached.length; i++) out[i] = view.getUint16(i * 2, true);
    return out;
  }
  const out = new Int32Array(rows * columns);
  for (let i = 0; i < out.length && i * 2 + 1 < detached.length; i++) out[i] = signed ? view.getInt16(i * 2, true) : view.getUint16(i * 2, true);
  return out;
}

async function decodeJpegLS(frame, meta) {
  const module = await loadCharLS();
  const decoder = new module.JpegLSDecoder();
  try {
    decoder.getEncodedBuffer(frame.length).set(frame);
    decoder.decode();
    const info = decoder.getFrameInfo();
    const pixels = copyDecodedBuffer(decoder.getDecodedBuffer(), info, meta);
    meta.Rows = Number(meta.Rows || info.height);
    meta.Columns = Number(meta.Columns || info.width);
    meta.SamplesPerPixel = Number(info.componentCount || meta.SamplesPerPixel || 1);
    return pixels;
  } finally { decoder.delete(); }
}

async function decodeJpeg2000(frame, meta) {
  const module = await loadOpenJPEG();
  const decoder = new module.J2KDecoder();
  try {
    decoder.getEncodedBuffer(frame.length).set(frame);
    decoder.decode();
    const info = decoder.getFrameInfo();
    const pixels = copyDecodedBuffer(decoder.getDecodedBuffer(), info, meta);
    meta.Rows = Number(meta.Rows || info.height);
    meta.Columns = Number(meta.Columns || info.width);
    meta.SamplesPerPixel = Number(info.componentCount || meta.SamplesPerPixel || 1);
    return pixels;
  } finally { decoder.delete(); }
}

module.exports = { decodeJpegLS, decodeJpeg2000 };
