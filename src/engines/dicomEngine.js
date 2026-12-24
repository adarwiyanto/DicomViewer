// DICOM engine: import, decode, cache, rendering previews and MPR. No AI provider dependency.
const zlib = require('zlib');
const { parseDicomFile, parseDicomFileAsync } = require('../dicom/dicomReader');
const { importFolder, importZipArchive, createImportLogger } = require('../services/importService');
function crc32(buf) {
  if (!crc32.table) {
    crc32.table = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      return c >>> 0;
    });
  }
  let c = 0xffffffff;
  for (const b of buf) c = crc32.table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function firstNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const m = String(value).match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : fallback;
}

function pixelsToPngDataUrl(parsed, maxSide = 640) {
  const meta = parsed.meta || {};
  const srcW = Number(meta.Columns || meta.columns);
  const srcH = Number(meta.Rows || meta.rows);
  const pixels = parsed.pixels;
  if (!srcW || !srcH || !pixels) throw new Error('Pixel data tidak tersedia untuk dibuat preview AI.');
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));
  const samples = Number(meta.SamplesPerPixel || 1);
  const photometric = String(meta.PhotometricInterpretation || 'MONOCHROME2').toUpperCase();
  const slope = firstNumber(meta.RescaleSlope, 1);
  const intercept = firstNumber(meta.RescaleIntercept, 0);
  const c = firstNumber(meta.WindowCenter, photometric.includes('MONO') ? 40 : 128);
  const w = Math.max(1, firstNumber(meta.WindowWidth, photometric.includes('MONO') ? 400 : 255));
  const min = c - 0.5 - (w - 1) / 2;
  const mono1 = photometric === 'MONOCHROME1';
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    const sy = Math.min(srcH - 1, Math.floor(y / scale));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(srcW - 1, Math.floor(x / scale));
      const si = sy * srcW + sx;
      const off = y * (width * 4 + 1) + 1 + x * 4;
      if (samples >= 3 || photometric === 'RGB' || photometric.startsWith('YBR')) {
        raw[off] = pixels[si * 3] || 0;
        raw[off + 1] = pixels[si * 3 + 1] || 0;
        raw[off + 2] = pixels[si * 3 + 2] || 0;
      } else {
        const hu = pixels[si] * slope + intercept;
        let gray = hu <= min ? 0 : hu > min + w ? 255 : ((hu - (c - 0.5)) / (w - 1) + 0.5) * 255;
        gray = Math.max(0, Math.min(255, Math.round(gray)));
        if (mono1) gray = 255 - gray;
        raw[off] = raw[off + 1] = raw[off + 2] = gray;
      }
      raw[off + 3] = 255;
    }
  }
  const signature = Buffer.from([137,80,78,71,13,10,26,10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}


async function previewFile(filePath, maxSide = 512) {
  const parsed = await parseDicomFileAsync(filePath, { includePixelData:true });
  return { imageUrl: pixelsToPngDataUrl(parsed, maxSide), meta: parsed.meta || {} };
}
function createDicomEngine({db, repo, dataDir}) {
const pixelCache = new Map();
const PIXEL_CACHE_LIMIT = 48;

function getPixelCache(key) {
  if (!pixelCache.has(key)) return null;
  const value = pixelCache.get(key);
  pixelCache.delete(key);
  pixelCache.set(key, value);
  return value;
}

function setPixelCache(key, value) {
  pixelCache.set(key, value);
  while (pixelCache.size > PIXEL_CACHE_LIMIT) {
    const oldest = pixelCache.keys().next().value;
    pixelCache.delete(oldest);
  }
}



function registerIpc(ipcMain) {
  ipcMain.handle('import:folder', async (event, folderPath) => {
    const logger = createImportLogger(dataDir);
    const summary = await importFolder(db, folderPath, {
      logger,
      onProgress: progress => event.sender.send('import:progress', progress)
    });
    summary.logPath = logger.logPath;
    return summary;
  });

  ipcMain.handle('import:zip', async (event, zipPath, importMeta = {}) => {
    return importZipArchive(db, zipPath, dataDir, {
      importMeta,
      onProgress: progress => event.sender.send('import:progress', progress)
    });
  });

  ipcMain.handle('cardiac:analyzeStudy', async (event, studyId) => {
    const sendProgress = payload => {
      if (!event.sender.isDestroyed()) event.sender.send('cardiac:analysisProgress', { study_id: Number(studyId), ...payload });
    };
    sendProgress({ stage: 'loading', current: 0, total: 0, percent: 0, message: 'Mengambil daftar series...' });
    const seriesRows = await repo.getSeriesByStudy(db, studyId);
    sendProgress({ stage: 'analyzing', current: 0, total: seriesRows.length, percent: 0, message: `Memeriksa ${seriesRows.length} series...` });
    const results = [];
    const parseNums = value => String(value || '').split('\\').map(Number).filter(Number.isFinite);
    const phaseFromText = text => {
      const value = String(text || '');
      const patterns = [/\b(?:rec\.?|phase|rr)\s*[:._-]?\s*(\d{1,3})\s*%/i, /\b(\d{1,3})\s*%\b/];
      for (const re of patterns) {
        const m = value.match(re);
        if (m && Number(m[1]) >= 0 && Number(m[1]) <= 100) return Number(m[1]);
      }
      return null;
    };
    for (let seriesIndex = 0; seriesIndex < seriesRows.length; seriesIndex++) {
      const series = seriesRows[seriesIndex];
      const seriesName = series.series_description || series.protocol_name || `Series ${seriesIndex + 1}`;
      sendProgress({ stage: 'analyzing', current: seriesIndex, total: seriesRows.length, percent: seriesRows.length ? Math.round((seriesIndex / seriesRows.length) * 100) : 0, series_id: series.id, series_name: seriesName, message: `Memeriksa series ${seriesIndex + 1} dari ${seriesRows.length} — ${seriesName}` });
      const instances = await repo.getInstancesBySeries(db, series.id);
      if (!instances.length) continue;
      const sample = instances[Math.floor((instances.length - 1) / 2)] || instances[0];
      let meta = {};
      try { meta = parseDicomFile(sample.file_path, { includePixelData: false }).meta || {}; } catch (_) {}
      let phasePercent = Number(meta.NominalPercentageOfCardiacPhase);
      if (!Number.isFinite(phasePercent)) phasePercent = phaseFromText(`${series.series_description || ''} ${series.protocol_name || ''}`);
      const triggerTime = Number(meta.TriggerTime);
      const heartRate = Number(meta.HeartRate);
      const cardiacImageCount = Number(meta.CardiacNumberOfImages);
      const temporalPosition = Number(meta.TemporalPositionIdentifier);
      const rows = [...new Set(instances.map(x => Number(x.rows)).filter(Number.isFinite))];
      const cols = [...new Set(instances.map(x => Number(x.columns)).filter(Number.isFinite))];
      const orientations = [...new Set(instances.map(x => String(x.image_orientation_patient || '').trim()).filter(Boolean))];
      const spacings = [...new Set(instances.map(x => String(x.pixel_spacing || '').trim()).filter(Boolean))];
      const positions = instances.map(x => parseNums(x.image_position_patient)).filter(v => v.length >= 3);
      let estimatedSliceSpacing = null;
      if (positions.length >= 2) {
        const distances = [];
        for (let i = 1; i < positions.length; i++) {
          const a=positions[i-1], b=positions[i];
          const d=Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]);
          if (d > 0.0001) distances.push(d);
        }
        if (distances.length) estimatedSliceSpacing = distances.sort((a,b)=>a-b)[Math.floor(distances.length/2)];
      }
      const warnings = [];
      if (rows.length !== 1 || cols.length !== 1) warnings.push('Ukuran matriks tidak konsisten');
      if (orientations.length > 1) warnings.push('Orientasi slice tidak konsisten');
      if (spacings.length > 1) warnings.push('Pixel spacing tidak konsisten');
      if (positions.length < Math.max(2, Math.floor(instances.length * 0.9))) warnings.push('Image Position Patient tidak lengkap');
      if (instances.length < 20) warnings.push('Jumlah slice terlalu sedikit untuk volume cardiac');
      const isLikelyCardiac = Number.isFinite(phasePercent) || /cardiac|coronary|ccta|calcium|coronary|jantung|rec\.?\s*\d+%/i.test(`${series.series_description || ''} ${series.protocol_name || ''}`);
      const resultRow = {
        ...series,
        phase_percent: Number.isFinite(phasePercent) ? phasePercent : null,
        trigger_time_ms: Number.isFinite(triggerTime) ? triggerTime : null,
        heart_rate_bpm: Number.isFinite(heartRate) ? heartRate : null,
        cardiac_number_of_images: Number.isFinite(cardiacImageCount) ? cardiacImageCount : null,
        temporal_position: Number.isFinite(temporalPosition) ? temporalPosition : null,
        rows: rows[0] || null,
        columns: cols[0] || null,
        pixel_spacing: spacings[0] || null,
        estimated_slice_spacing: estimatedSliceSpacing,
        geometry_ready: warnings.length === 0,
        warnings,
        is_likely_cardiac: isLikelyCardiac
      };
      results.push(resultRow);
      sendProgress({ stage: 'series-complete', current: seriesIndex + 1, total: seriesRows.length, percent: seriesRows.length ? Math.round(((seriesIndex + 1) / seriesRows.length) * 100) : 100, series_id: series.id, series_name: seriesName, result: resultRow, message: `Selesai ${seriesIndex + 1} dari ${seriesRows.length} — ${seriesName}` });
    }
    results.sort((a,b) => {
      const ap = Number.isFinite(a.phase_percent) ? a.phase_percent : 999;
      const bp = Number.isFinite(b.phase_percent) ? b.phase_percent : 999;
      return ap - bp || Number(a.series_number || 0) - Number(b.series_number || 0);
    });
    const response = {
      study_id: Number(studyId),
      phases: results.filter(x => x.is_likely_cardiac),
      all_series: results,
      detected_phase_count: new Set(results.map(x => x.phase_percent).filter(Number.isFinite)).size
    };
    sendProgress({ stage: 'complete', current: seriesRows.length, total: seriesRows.length, percent: 100, detected_phase_count: response.detected_phase_count, candidate_count: response.phases.length, ready_count: response.phases.filter(x => x.geometry_ready).length, message: `Selesai — ${response.detected_phase_count} fase ditemukan` });
    return response;
  });

  ipcMain.handle('instance:readPixels', async (_event, instanceId) => {
    const cacheKey = String(instanceId);
    const cached = getPixelCache(cacheKey);
    if (cached) return cached;
    const instance = await db.get(`SELECT * FROM instances WHERE id=?`, [instanceId]);
    if (!instance) throw new Error('Instance not found');
    const parsed = await parseDicomFileAsync(instance.file_path, { includePixelData: true });
    const payload = { instance, meta: parsed.meta, pixels: parsed.pixels };
    setPixelCache(cacheKey, payload);
    return payload;
  });


  const mprVolumes = new Map();
  const parseVec = (value, expected) => {
    const arr = String(value || '').split('\\').map(Number);
    return arr.length >= expected && arr.slice(0, expected).every(Number.isFinite) ? arr.slice(0, expected) : null;
  };
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];

  ipcMain.handle('cardiac:buildMpr', async (_event, seriesId) => {
    const instances = await repo.getInstancesBySeries(db, seriesId);
    if (!instances || instances.length < 2) throw new Error('Series membutuhkan minimal dua slice untuk MPR.');
    const rows = [];
    for (const inst of instances) {
      const parsed = await parseDicomFileAsync(inst.file_path, { includePixelData: true });
      const meta = parsed.meta || {};
      const iop = parseVec(meta.ImageOrientationPatient, 6);
      const ipp = parseVec(meta.ImagePositionPatient, 3);
      if (!iop || !ipp) throw new Error('ImageOrientationPatient/ImagePositionPatient tidak lengkap.');
      if (Number(meta.SamplesPerPixel || 1) !== 1) throw new Error('True MPR saat ini hanya untuk grayscale CT/MR.');
      rows.push({ inst, meta, pixels: parsed.pixels, iop, ipp });
    }
    const first = rows[0];
    const height = Number(first.meta.Rows), width = Number(first.meta.Columns);
    const rowCos = first.iop.slice(0,3), colCos = first.iop.slice(3,6), normal = cross(rowCos,colCos);
    rows.sort((a,b)=>dot(a.ipp,normal)-dot(b.ipp,normal));
    for (const r of rows) {
      if (Number(r.meta.Rows)!==height || Number(r.meta.Columns)!==width) throw new Error('Ukuran matriks antar-slice tidak konsisten.');
      const iopDiff = r.iop.reduce((m,v,i)=>Math.max(m,Math.abs(v-first.iop[i])),0);
      if (iopDiff > 1e-3) throw new Error('Orientasi antar-slice tidak konsisten.');
    }
    const spacingXY = parseVec(first.meta.PixelSpacing,2) || [1,1];
    const distances=[];
    for(let i=1;i<rows.length;i++) distances.push(Math.abs(dot(rows[i].ipp,normal)-dot(rows[i-1].ipp,normal)));
    distances.sort((a,b)=>a-b);
    const spacingZ = distances.length ? distances[Math.floor(distances.length/2)] : Number(first.meta.SliceThickness || 1);
    const depth=rows.length;
    const volume = new Int16Array(width*height*depth);
    let min=32767,max=-32768;
    for(let z=0;z<depth;z++){
      const slope=Number(rows[z].meta.RescaleSlope ?? 1), intercept=Number(rows[z].meta.RescaleIntercept ?? 0), src=rows[z].pixels;
      for(let i=0;i<width*height;i++){
        const hu=Math.max(-32768,Math.min(32767,Math.round(Number(src[i]||0)*slope+intercept)));
        volume[z*width*height+i]=hu; if(hu<min)min=hu;if(hu>max)max=hu;
      }
    }
    const id=`${seriesId}:${Date.now()}`;
    mprVolumes.set(id,{id,seriesId,width,height,depth,spacing:[Number(spacingXY[1]||1),Number(spacingXY[0]||1),Number(spacingZ||1)],volume,meta:first.meta,min,max,createdAt:Date.now()});
    for (const [key,v] of mprVolumes) if (Date.now()-v.createdAt > 30*60*1000) mprVolumes.delete(key);
    return { volumeId:id, width,height,depth,spacing:[Number(spacingXY[1]||1),Number(spacingXY[0]||1),Number(spacingZ||1)], center:{axial:Math.floor(depth/2),coronal:Math.floor(height/2),sagittal:Math.floor(width/2)}, windowCenter:Number(first.meta.WindowCenter ?? 40),windowWidth:Number(first.meta.WindowWidth ?? 400) };
  });

  ipcMain.handle('cardiac:readMprSlice', async (_event, volumeId, plane, index) => {
    const v=mprVolumes.get(String(volumeId)); if(!v) throw new Error('Volume MPR tidak tersedia. Bangun ulang volume.');
    const p=String(plane||'axial'); let rows,columns,maxIndex,pixels,pixelSpacing;
    if(p==='axial'){
      rows=v.height;columns=v.width;maxIndex=v.depth-1;index=Math.max(0,Math.min(maxIndex,Math.round(index)));pixels=new Int32Array(rows*columns);pixels.set(v.volume.subarray(index*rows*columns,(index+1)*rows*columns));pixelSpacing=`${v.spacing[1]}\\${v.spacing[0]}`;
    }else if(p==='coronal'){
      rows=v.depth;columns=v.width;maxIndex=v.height-1;index=Math.max(0,Math.min(maxIndex,Math.round(index)));pixels=new Int32Array(rows*columns);for(let z=0;z<v.depth;z++)for(let x=0;x<v.width;x++)pixels[(v.depth-1-z)*columns+x]=v.volume[z*v.width*v.height+index*v.width+x];pixelSpacing=`${v.spacing[2]}\\${v.spacing[0]}`;
    }else if(p==='sagittal'){
      rows=v.depth;columns=v.height;maxIndex=v.width-1;index=Math.max(0,Math.min(maxIndex,Math.round(index)));pixels=new Int32Array(rows*columns);for(let z=0;z<v.depth;z++)for(let y=0;y<v.height;y++)pixels[(v.depth-1-z)*columns+y]=v.volume[z*v.width*v.height+y*v.width+index];pixelSpacing=`${v.spacing[2]}\\${v.spacing[1]}`;
    }else throw new Error('Plane MPR tidak didukung.');
    return { instance:{id:`mpr:${volumeId}:${p}:${index}`},meta:{...v.meta,Rows:rows,Columns:columns,PixelSpacing:pixelSpacing,RescaleSlope:1,RescaleIntercept:0,SamplesPerPixel:1,PhotometricInterpretation:'MONOCHROME2',WindowCenter:Number(v.meta.WindowCenter ?? 40),WindowWidth:Number(v.meta.WindowWidth ?? 400),MprPlane:p,MprIndex:index,MprMaxIndex:maxIndex},pixels };
  });

}
return { registerIpc, previewFile };
}
module.exports = { createDicomEngine, previewFile, pixelsToPngDataUrl };
