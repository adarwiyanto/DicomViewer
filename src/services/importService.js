const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { parseDicomFile } = require('../dicom/dicomReader');
const repo = require('../database/repositories');

function walk(dir, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, result);
    else result.push(full);
  }
  return result;
}

const DICOM_INDEX_FILENAMES = new Set(['DICOMDIR', 'VERSION', 'LOCKFILE']);
const NON_DICOM_EXTENSIONS = new Set([
  '.html', '.htm', '.js', '.map', '.css', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.txt', '.json', '.xml', '.pdf', '.exe', '.dll', '.bat', '.cmd'
]);
const DICOM_EXTENSIONS = new Set(['.dcm', '.dicom', '.ima']);

function readHead(filePath, maxBytes = 512) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 8) return null;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(Math.min(maxBytes, stat.size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return { stat, buf };
  } finally {
    fs.closeSync(fd);
  }
}

function isDicomIndexFile(filePath) {
  const base = path.basename(filePath).toUpperCase();
  // RadiAnt-style: nama file tidak dijadikan vonis. DICOMDIR memang index,
  // tetapi DIRFILE pada beberapa CD/ZIP modality justru bisa berisi image DICOM
  // tanpa ekstensi. Jadi DIRFILE tidak di-skip berdasarkan nama saja.
  return DICOM_INDEX_FILENAMES.has(base) || base === 'DICOMDIR.' || base.startsWith('DICOMDIR_');
}

function isDefinitelyNotDicom(filePath) {
  const base = path.basename(filePath);
  if (!base || base.startsWith('.')) return true;
  return isKnownNonImageFile(filePath);
}

function hasDicomPreamble(buf) {
  return buf && buf.length >= 132 && buf.toString('ascii', 128, 132) === 'DICM';
}

function firstTagLooksDicom(buf) {
  if (!buf || buf.length < 8) return false;
  const group = buf.readUInt16LE(0);
  const elem = buf.readUInt16LE(2);
  // File meta, dataset patient/study/series tags, and DICOMDIR directory-record tags.
  if (group === 0x0002 || group === 0x0004 || group === 0x0008 || group === 0x0010 || group === 0x0018 || group === 0x0020 || group === 0x0028 || group === 0x7FE0) return true;
  return sniffDicomTags(buf);
}

function sniffDicomTags(buf) {
  if (!buf || buf.length < 64) return false;
  const tags = [
    [0x0008, 0x0016], [0x0008, 0x0018], [0x0010, 0x0010], [0x0010, 0x0020],
    [0x0020, 0x000D], [0x0020, 0x000E], [0x0028, 0x0010], [0x0028, 0x0011], [0x7FE0, 0x0010]
  ];
  let hits = 0;
  for (const [group, element] of tags) {
    const pat = Buffer.alloc(4);
    pat.writeUInt16LE(group, 0);
    pat.writeUInt16LE(element, 2);
    if (buf.indexOf(pat) >= 0) hits++;
    if (hits >= 2) return true;
  }
  return false;
}

function isKnownNonImageFile(filePath) {
  if (isDicomIndexFile(filePath)) return true;
  const ext = path.extname(filePath).toLowerCase();
  if (NON_DICOM_EXTENSIONS.has(ext)) return true;
  const rel = String(filePath || '').replace(/\\/g, '/');
  if (/\/(__MACOSX|assets?|viewer|static)\//i.test(rel) && !DICOM_EXTENSIONS.has(ext)) return true;
  return false;
}

function looksLikeDicom(filePath) {
  try {
    if (isDicomIndexFile(filePath)) return false;
    if (isKnownNonImageFile(filePath)) return false;
    const ext = path.extname(filePath).toLowerCase();
    const head = readHead(filePath, 1024 * 64);
    if (!head) return false;
    if (hasDicomPreamble(head.buf)) return true;
    if (DICOM_EXTENSIONS.has(ext)) return true;
    // RadiAnt-style: file tanpa ekstensi/nama DIRFILE tetap dicoba berdasarkan isi tag,
    // bukan berdasarkan nama. Banyak CD modality menaruh image seperti ini.
    return firstTagLooksDicom(head.buf);
  } catch (_) {
    return false;
  }
}

function isImportableImageDicom(meta) {
  if (!meta) return false;
  return Boolean(meta.hasPixelData && meta.Rows && meta.Columns);
}

function isDisplayableImageDicom(meta) {
  if (!isImportableImageDicom(meta)) return false;
  if (meta.pixelDataEncapsulated) return false;
  const ts = String(meta.TransferSyntaxUID || '').trim();
  // Viewer internal saat ini hanya mendukung uncompressed little endian.
  return !ts || ts === '1.2.840.10008.1.2' || ts === '1.2.840.10008.1.2.1';
}

function verifyDisplayableDicomFile(filePath) {
  const parsed = parseDicomFile(filePath, { includePixelData: true });
  if (!parsed?.pixels || !isDisplayableImageDicom(parsed.meta)) {
    throw new Error('DICOM image tidak memiliki pixel data displayable.');
  }
  return parsed;
}

function detectZipLayout(rootPath, allFiles, candidateFiles) {
  const rels = allFiles.map(f => path.relative(rootPath, f).replace(/\\/g, '/'));
  const hasIndex = rels.some(r => DICOM_INDEX_FILENAMES.has(path.basename(r).toUpperCase()));
  const hasDicomDir = rels.some(r => /^dicom\//i.test(r));
  const dcmCount = candidateFiles.filter(f => DICOM_EXTENSIONS.has(path.extname(f).toLowerCase())).length;
  const noExtCount = candidateFiles.filter(f => !path.extname(f)).length;
  if (hasIndex && noExtCount > 0) return 'dicomdir-no-extension';
  if (hasDicomDir && dcmCount > 0) return 'direct-dcm-folder';
  if (dcmCount > 0) return 'direct-dcm';
  if (noExtCount > 0) return 'no-extension-dicom';
  return 'generic-dicom';
}

function safeName(name) {
  return String(name || 'dicom-zip').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80);
}


function looksLikeImageNoise(filePath) {
  return isDicomIndexFile(filePath) || (isKnownNonImageFile(filePath) && !looksLikeDicom(filePath));
}

function isDicomDirectoryStorage(meta) {
  const sopClasses = [
    meta?.SOPClassUID,
    meta?.MediaStorageSOPClassUID
  ].map(value => String(value || '').trim());
  // Media Storage Directory Storage / DICOMDIR.
  return sopClasses.includes('1.2.840.10008.1.3.10');
}

function hashToUid(seed) {
  const hex = crypto.createHash('sha1').update(String(seed || '')).digest('hex').slice(0, 30);
  return `2.25.${BigInt(`0x${hex}`).toString(10)}`;
}

function isUidLike(value) {
  return /^\d+(?:\.\d+)+$/.test(String(value || '').trim());
}

function uidFromFilename(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  return isUidLike(base) ? base : '';
}

function patientNameFromImport(filePath, rootPath, importMeta = {}) {
  if (importMeta.patientName) return importMeta.patientName;
  const rel = path.relative(rootPath, filePath).split(path.sep).filter(Boolean);
  const rootBase = path.basename(rootPath || '');
  const source = rootBase || rel[0] || path.basename(filePath, path.extname(filePath));
  return String(source || '')
    .replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-/, '')
    .replace(/^R?\d+[_-]+/i, '')
    .replace(/[_^]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function ensureImportIdentifiers(meta, filePath, rootPath, importMeta = {}) {
  const next = { ...(meta || {}) };
  const fileUid = uidFromFilename(filePath);
  const rel = path.relative(rootPath, filePath);
  const parent = path.dirname(rel);

  if (!next.SOPInstanceUID && fileUid) next.SOPInstanceUID = fileUid;
  if (!next.SOPInstanceUID && !looksLikeImageNoise(filePath)) next.SOPInstanceUID = hashToUid(`sop:${filePath}:${fs.statSync(filePath).size}`);
  if (!next.SeriesInstanceUID && next.SOPInstanceUID) next.SeriesInstanceUID = hashToUid(`series:${rootPath}:${parent}`);
  if (!next.StudyInstanceUID && next.SOPInstanceUID) next.StudyInstanceUID = hashToUid(`study:${rootPath}:${patientNameFromImport(filePath, rootPath, importMeta)}`);

  if (!next.PatientName) next.PatientName = patientNameFromImport(filePath, rootPath, importMeta) || 'Unknown Patient';
  if (!next.PatientID) {
    const rootBase = path.basename(rootPath || '');
    const match = rootBase.match(/(R?\d{4,})/i) || String(filePath).match(/(R?\d{4,})/i);
    next.PatientID = match ? match[1] : hashToUid(`patient:${rootPath}:${next.PatientName}`).replace(/\./g, '').slice(-12);
  }
  if (!next.SeriesNumber) {
    const match = String(parent).match(/S(\d+)/i);
    if (match) next.SeriesNumber = Number(match[1]);
  }
  if (!next.InstanceNumber) {
    const match = path.basename(filePath).match(/(\d+)(?:\.dcm)?$/i);
    if (match) next.InstanceNumber = Number(match[1]);
  }
  if (!next.Modality) next.Modality = importMeta.modality || 'DICOM';
  return next;
}

function safeOutputPath(destination, name) {
  const cleaned = String(name || '').replace(/\\/g, '/').split('/').filter(Boolean).join(path.sep);
  const out = path.resolve(destination, cleaned);
  const root = path.resolve(destination);
  if (!out.startsWith(root + path.sep) && out !== root) throw new Error(`ZIP berisi path tidak aman: ${name}`);
  return out;
}


function emitProgress(options, payload) {
  if (options && typeof options.onProgress === 'function') {
    try { options.onProgress(payload); } catch (_) {}
  }
}

function createImportLogger(baseDir) {
  const logDir = path.join(baseDir || os.tmpdir(), 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, 'adena-dicom-viewer-error.log');
  function write(message, data) {
    const line = `[${new Date().toISOString()}] ${message}${data ? `\n${typeof data === 'string' ? data : JSON.stringify(data, null, 2)}` : ''}\n`;
    fs.appendFileSync(logPath, line, 'utf8');
  }
  return { logPath, write };
}

function extractZip(zipPath, destination, options = {}) {
  fs.mkdirSync(destination, { recursive: true });
  const buf = fs.readFileSync(zipPath);
  const eocdSig = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === eocdSig) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP tidak valid atau corrupt.');

  let total = buf.readUInt16LE(eocd + 10);
  let centralOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || centralOffset === 0xffffffff) {
    throw new Error('ZIP64 terdeteksi; memakai extractor fallback.');
  }
  let ptr = centralOffset;
  let extracted = 0;
  emitProgress(options, { stage: 'extract', percent: 3, message: 'Membaca struktur ZIP...' });

  for (let i = 0; i < total; i++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) throw new Error('Struktur central directory ZIP tidak valid.');
    const method = buf.readUInt16LE(ptr + 10);
    const flags = buf.readUInt16LE(ptr + 8);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const isUtf8 = (flags & 0x0800) !== 0;
    const name = buf.slice(ptr + 46, ptr + 46 + nameLen).toString(isUtf8 ? 'utf8' : 'latin1');
    ptr += 46 + nameLen + extraLen + commentLen;

    emitProgress(options, { stage: 'extract', percent: Math.round(3 + (i / Math.max(1, total)) * 52), message: `Extracting ${i + 1}/${total}` });

    if (!name || name.endsWith('/')) {
      fs.mkdirSync(safeOutputPath(destination, name), { recursive: true });
      continue;
    }
    if (localOffset === 0xffffffff || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new Error('ZIP64 entry terdeteksi; memakai extractor fallback.');
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Local header ZIP tidak valid: ${name}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buf.length) throw new Error(`Data ZIP tidak lengkap: ${name}`);
    const compressed = buf.slice(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8) data = zlib.inflateRawSync(compressed);
    else throw new Error(`Metode kompresi ZIP tidak didukung (${method}) pada file: ${name}`);
    if (uncompressedSize && data.length !== uncompressedSize) {
      throw new Error(`Ukuran hasil ekstrak tidak sesuai: ${name}`);
    }
    const out = safeOutputPath(destination, name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
    extracted++;
  }
  if (!extracted) throw new Error('ZIP kosong atau tidak berisi file.');
  emitProgress(options, { stage: 'extract', percent: 58, message: `${extracted} file berhasil diekstrak.` });
  return destination;
}

function fallbackExtractZip(zipPath, destination, options = {}) {
  fs.mkdirSync(destination, { recursive: true });
  emitProgress(options, { stage: 'extract', percent: 5, message: 'Extractor fallback aktif...' });
  if (process.platform === 'win32') {
    const ps = `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destination.replace(/'/g, "''")}' -Force`;
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { stdio: 'pipe' });
  } else {
    execFileSync('unzip', ['-qq', '-o', zipPath, '-d', destination], { stdio: 'pipe' });
  }
  emitProgress(options, { stage: 'extract', percent: 58, message: 'ZIP berhasil diekstrak dengan fallback.' });
  return destination;
}

function extractArchiveWithFallback(zipPath, destination, options = {}, logger = null) {
  try {
    return extractZip(zipPath, destination, options);
  } catch (err) {
    if (logger) {
      logger.write('Primary ZIP extractor failed; trying fallback extractor', {
        zipPath,
        destination,
        error: err.stack || err.message || String(err)
      });
    }
    return fallbackExtractZip(zipPath, destination, options);
  }
}

function expandNestedZipArchives(rootPath, options = {}) {
  const maxDepth = Number.isFinite(options.maxNestedZipDepth) ? options.maxNestedZipDepth : 2;
  const maxArchives = Number.isFinite(options.maxNestedZipArchives) ? options.maxNestedZipArchives : 25;
  const logger = options.logger || null;
  let extractedArchives = 0;
  let currentRoots = [rootPath];

  for (let depth = 1; depth <= maxDepth && currentRoots.length; depth++) {
    const archives = currentRoots
      .flatMap(root => walk(root))
      .filter(file => path.extname(file).toLowerCase() === '.zip')
      .slice(0, Math.max(0, maxArchives - extractedArchives));
    if (!archives.length) break;

    const nextRoots = [];
    for (let i = 0; i < archives.length; i++) {
      const archive = archives[i];
      const relative = path.relative(rootPath, archive);
      const destination = path.join(
        rootPath,
        '__nested_zips__',
        `depth-${depth}`,
        `${extractedArchives + 1}-${safeName(relative.replace(/[\\/]+/g, '_').replace(/\.zip$/i, ''))}`
      );
      emitProgress(options, {
        stage: 'extract',
        percent: 58,
        message: `Mengekstrak ZIP di dalam ZIP ${i + 1}/${archives.length}...`
      });
      try {
        extractArchiveWithFallback(archive, destination, options, logger);
        nextRoots.push(destination);
        extractedArchives++;
      } catch (err) {
        if (logger) {
          logger.write('Nested ZIP skipped/error', {
            zipPath: archive,
            destination,
            error: err.stack || err.message || String(err)
          });
        }
      }
      if (extractedArchives >= maxArchives) break;
    }
    currentRoots = nextRoots;
  }

  return extractedArchives;
}

async function importFolder(db, folderPath, options = {}) {
  emitProgress(options, { stage: 'scan', percent: 60, message: 'Scanning file hasil ekstrak...' });
  let allFiles = walk(folderPath);
  let candidateFiles = allFiles.filter(looksLikeDicom);
  let nestedArchivesExtracted = 0;

  // Beberapa PACS membungkus studi sebagai ZIP di dalam ZIP. Buka lapisan berikutnya
  // hanya bila lapisan luar sama sekali belum menyediakan file DICOM.
  if (!candidateFiles.length && allFiles.some(file => path.extname(file).toLowerCase() === '.zip')) {
    nestedArchivesExtracted = expandNestedZipArchives(folderPath, options);
    allFiles = walk(folderPath);
    candidateFiles = allFiles.filter(looksLikeDicom);
  }

  const indexSkipped = allFiles.filter(isDicomIndexFile).length;
  const assetSkipped = allFiles.filter(f => !isDicomIndexFile(f) && isKnownNonImageFile(f)).length;
  const layout = detectZipLayout(folderPath, allFiles, candidateFiles);
  const files = candidateFiles;
  const summary = {
    total: files.length,
    imported: 0,
    skipped: 0,
    errors: [],
    zipLayout: layout,
    scannedFiles: allFiles.length,
    nonDicomSkipped: Math.max(0, allFiles.length - files.length),
    indexSkipped,
    assetSkipped,
    nestedArchivesExtracted
  };
  const importMeta = options.importMeta || {};

  if (!files.length) {
    summary.errors.push({ file: folderPath, error: 'Folder tidak berisi file DICOM yang dapat diproses.' });
    return summary;
  }

  db.beginTransaction();
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      emitProgress(options, {
        stage: 'import',
        percent: Math.round(60 + (i / Math.max(1, files.length)) * 38),
        message: `Import DICOM ${i + 1}/${files.length}`,
        imported: summary.imported,
        skipped: summary.skipped,
        total: files.length
      });
      try {
        if (looksLikeImageNoise(file)) {
          summary.skipped++;
          continue;
        }
        const headerParsed = parseDicomFile(file, { includePixelData: false });
        const headerMeta = ensureImportIdentifiers(headerParsed.meta, file, folderPath, importMeta);
        if (isDicomDirectoryStorage(headerMeta) || !isImportableImageDicom(headerMeta)) {
          // DICOMDIR, structured report, presentation state, dan file non-image lain tidak dianggap error.
          summary.skipped++;
          if (options.logger) options.logger.write('Skipped non-image DICOM', { file, reason: 'No PixelData/Rows/Columns image signature' });
          continue;
        }
        // Jangan verifikasi display pixel saat import. Banyak ZIP dari PACS/modality
        // berisi compressed/encapsulated DICOM yang metadata dan image-count-nya valid,
        // tetapi decoder internal viewer belum bisa mengekstrak pixel-nya. Jika file seperti
        // ini di-skip saat import, pasien muncul di database tetapi series kiri kosong.
        // Karena itu semua image DICOM valid tetap diindeks sebagai instance; kegagalan
        // display ditangani saat user membuka series dengan pesan Transfer Syntax yang jelas.
        if (!isDisplayableImageDicom(headerMeta) && options.logger) {
          options.logger.write('Imported DICOM image with unsupported display Transfer Syntax', {
            file,
            transferSyntaxUID: headerMeta.TransferSyntaxUID || null,
            pixelDataEncapsulated: Boolean(headerMeta.pixelDataEncapsulated),
            note: 'Metadata/series/instance tetap diimport; pixel display memerlukan decoder tambahan.'
          });
        }
        const meta = ensureImportIdentifiers(headerMeta, file, folderPath, importMeta);
        // UID wajib untuk database, tetapi tidak boleh membuat ZIP gagal. Bila modality/vendor
        // tidak menyediakan UID, ensureImportIdentifiers membuat UID lokal stabil berbasis path.
        meta.SOPInstanceUID = meta.SOPInstanceUID || hashToUid(`sop-final:${file}`);
        meta.SeriesInstanceUID = meta.SeriesInstanceUID || hashToUid(`series-final:${folderPath}:${path.dirname(path.relative(folderPath, file))}`);
        meta.StudyInstanceUID = meta.StudyInstanceUID || hashToUid(`study-final:${folderPath}:${meta.PatientName || ''}`);
        if (!meta.PatientName && options.logger) {
          options.logger.write('DICOM metadata imported without PatientName', {
            file,
            patientId: meta.PatientID || null,
            studyInstanceUID: meta.StudyInstanceUID || null,
            transferSyntaxUID: meta.TransferSyntaxUID || null
          });
        }
        const patientId = await repo.upsertPatient(db, meta);
        const studyId = await repo.upsertStudy(db, patientId, meta, importMeta);
        const seriesId = await repo.upsertSeries(db, studyId, meta);
        await repo.upsertInstance(db, seriesId, meta, file);
        summary.imported++;
      } catch (err) {
        summary.skipped++;
        summary.errors.push({ file, error: err.message });
        if (options.logger) options.logger.write('Import file skipped/error', { file, error: err.stack || err.message || String(err) });
      }
    }
    db.commitTransaction();
  } catch (err) {
    db.rollbackTransaction();
    throw err;
  }
  emitProgress(options, { stage: 'done', percent: 100, message: `Selesai: ${summary.imported}/${summary.total} imported, ${summary.skipped} skipped.`, imported: summary.imported, skipped: summary.skipped, total: summary.total });
  return summary;
}

async function importZipArchive(db, zipPath, baseImportDir, options = {}) {
  if (!zipPath || path.extname(zipPath).toLowerCase() !== '.zip') throw new Error('File harus berformat .zip');
  const logger = options.logger || createImportLogger(baseImportDir || os.tmpdir());
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(baseImportDir || os.tmpdir(), 'imported-zips', `${stamp}-${safeName(path.basename(zipPath, '.zip'))}`);
  emitProgress(options, { stage: 'start', percent: 1, message: 'Mulai import ZIP...' });
  try {
    extractArchiveWithFallback(zipPath, dest, options, logger);
    const summary = await importFolder(db, dest, { ...options, logger });
    summary.extractPath = dest;
    summary.sourceZip = zipPath;
    summary.logPath = logger.logPath;
    if (summary.errors?.length) logger.write('Import ZIP completed with skipped/error files', summary.errors.slice(0, 200));
    emitProgress(options, { stage: 'done', percent: 100, message: `Import ZIP selesai: ${summary.imported}/${summary.total} imported, ${summary.skipped} skipped.`, imported: summary.imported, skipped: summary.skipped, total: summary.total, logPath: logger.logPath });
    return summary;
  } catch (err) {
    logger.write('Import ZIP failed', { zipPath, destination: dest, error: err.stack || err.message || String(err) });
    emitProgress(options, { stage: 'error', percent: 100, message: `Import ZIP gagal: ${err.message || err}`, logPath: logger.logPath });
    err.logPath = logger.logPath;
    throw err;
  }
}

module.exports = { importFolder, importZipArchive, createImportLogger };
