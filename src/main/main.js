const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage } = require('electron');
const { createPatientDatabaseEngine } = require('../engines/patientDatabaseEngine');
const { createDicomEngine } = require('../engines/dicomEngine');
const { createAiEngine } = require('../engines/aiEngine');
const { attachFullscreenEvents, setWindowFullscreen } = require('./uiWindowController');
let db, repo;
// Configure Electron/Chromium writable runtime paths before app.whenReady().
// Development and packaged builds deliberately use separate folders.
function configureRuntimePaths() {
  const runtimeName = app.isPackaged ? 'Adena Dicom Viewer' : 'Adena Dicom Viewer Dev';
  const userDataDir = path.join(app.getPath('appData'), runtimeName);
  // Electron does not expose a `localAppData` key through app.getPath().
  // Resolve LOCALAPPDATA directly on Windows, with safe fallbacks for other environments.
  const localAppDataRoot = process.env.LOCALAPPDATA
    || process.env.APPDATA
    || app.getPath('temp');
  const sessionDataDir = path.join(localAppDataRoot, runtimeName, 'Chromium');
  const diskCacheDir = path.join(sessionDataDir, 'Cache');

  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(diskCacheDir, { recursive: true });

  app.setPath('userData', userDataDir);
  app.setPath('sessionData', sessionDataDir);
  app.commandLine.appendSwitch('disk-cache-dir', diskCacheDir);
}

configureRuntimePaths();


app.setName('Adena Dicom Viewer');
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

function appRuntimeDataDir() {
  const folder = app.isPackaged ? 'Adena Dicom Viewer' : 'Adena Dicom Viewer Dev';
  const dir = path.join(app.getPath('appData'), folder);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function appDataPath() {
  return path.join(appRuntimeDataDir(), 'viewer.sqlite');
}


function decodeXmlEntities(text) {
  let value = String(text || '');
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  for (let i = 0; i < 3; i++) {
    const decoded = value.replace(/&(#\d+|#x[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, code) => {
      const c = String(code).toLowerCase();
      if (c[0] === '#') {
        const n = c[1] === 'x' ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return entities[c] || m;
    });
    if (decoded === value) break;
    value = decoded;
  }
  return value;
}

function normalizeWordXmlBreaks(text) {
  return String(text || '')
    .replace(/<w:tab\b[^>]*(?:\/>|>[\s\S]*?<\/w:tab>)/gi, '\n')
    .replace(/<w:(?:br|cr)\b[^>]*(?:\/>|>[\s\S]*?<\/w:(?:br|cr)>)/gi, '\n')
    .replace(/<\/w:p\s*>/gi, '\n')
    .replace(/<w:p\b[^>]*>/gi, '')
    .replace(/<\/w:tr\s*>/gi, '\n')
    .replace(/<\/w:tc\s*>/gi, '\n');
}

function stripXmlTags(text) {
  return normalizeWordXmlBreaks(text).replace(/<[^>]+>/g, '');
}

function tidyPlainAutotextText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\t+/g, '\n')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim();
}

function cleanWordAutotextContent(content) {
  let raw = String(content || '');
  if (!raw) return '';
  const hasWordXml = /<\/?w:/i.test(raw) || /&lt;\/?w:/i.test(raw);
  if (!hasWordXml) return raw;

  raw = decodeXmlEntities(raw);
  const bodyMatch = raw.match(/<w:docPartBody\b[^>]*>([\s\S]*?)<\/w:docPartBody>/i);
  const body = bodyMatch ? bodyMatch[1] : raw;
  let cleaned = normalizeWordXmlBreaks(body)
    .replace(/<w:t\b[^>]*>/gi, '')
    .replace(/<\/w:t\s*>/gi, '')
    .replace(/<[^>]+>/g, '');
  cleaned = decodeXmlEntities(cleaned);
  cleaned = stripXmlTags(cleaned);
  return tidyPlainAutotextText(cleaned);
}

function parseNormalDotm(buffer) {
  const entries = [];
  const eocdSig = 0x06054b50;
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66000); i--) {
    if (buffer.readUInt32LE(i) === eocdSig) { eocd = i; break; }
  }
  if (eocd < 0) return entries;
  const total = buffer.readUInt16LE(eocd + 10);
  let ptr = buffer.readUInt32LE(eocd + 16);
  for (let i = 0; i < total; i++) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (!/buildingBlocks|glossary|document\.xml/i.test(name)) continue;
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.slice(dataStart, dataStart + compressedSize);
    let data = null;
    if (method === 0) data = compressed;
    else if (method === 8) data = zlib.inflateRawSync(compressed);
    if (!data) continue;
    const xml = data.toString('utf8');
    const blocks = xml.match(/<w:docPart[\s\S]*?<\/w:docPart>/g) || [];
    for (const block of blocks) {
      const nameMatch = block.match(/<w:name[^>]*w:val="([^"]+)"/);
      const content = cleanWordAutotextContent(block);
      if (nameMatch?.[1] && content) entries.push({ name: decodeXmlEntities(nameMatch[1]).trim(), content });
    }
  }
  return entries;
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#111827',
    title: 'Adena Dicom Viewer',
    icon: path.join(__dirname, '../assets/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });
  // Native fullscreen covers the current monitor including the taskbar.
  // BrowserWindow and webContents are never recreated during a transition.
  attachFullscreenEvents(win);
  win.webContents.setWindowOpenHandler(() => ({ action:'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.maximize();
  await win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(async () => {
  if (!singleInstance) return;
  Menu.setApplicationMenu(null);
  const patient = await createPatientDatabaseEngine({ dbPath: appDataPath(), dialog });
  ({db, repo} = patient);
  const dicom = createDicomEngine({ db, repo, dataDir: app.getPath('userData') });
  const ai = createAiEngine({ db, repo, dicom, safeStorage, dialog });
  patient.registerIpc(ipcMain);
  dicom.registerIpc(ipcMain);
  ai.registerIpc(ipcMain);
  registerIpc();
  await createWindow();
}).catch(async error => {
  await dialog.showMessageBox({type:'error', title:'Adena DICOM Viewer', message:'Aplikasi gagal dimulai.', detail:String(error?.message || error)});
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function registerIpc() {
  ipcMain.handle('ui:setViewerFullscreen', async (event, active) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!event.senderFrame || event.senderFrame.parent !== null) throw new Error('Viewer window unavailable');
    return setWindowFullscreen(win, active);
  });
  ipcMain.handle('dialog:selectFolder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths?.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('dialog:selectZipFile', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'ZIP DICOM Archive', extensions: ['zip'] }]
    });
    if (result.canceled || !result.filePaths?.length) return null;
    return result.filePaths;
  });

  ipcMain.handle('dialog:selectNormalDotm', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Word Template normal.dotm', extensions: ['dotm', 'dotx', 'docx'] }] });
    if (result.canceled || !result.filePaths?.length) return null;
    return result.filePaths[0];
  });
  ipcMain.handle('autotext:importNormalDotm', async (_event, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) throw new Error('File normal.dotm tidak ditemukan.');
    const entries = parseNormalDotm(fs.readFileSync(filePath));
    let imported = 0;
    for (const e of entries) { await repo.saveAutotext(db, e.name, e.content); imported++; }
    return { ok: true, imported, entries };
  });
  ipcMain.handle('export:saveFile', async (_event, payload = {}) => {
    const kind = String(payload.kind || 'file').toLowerCase();
    const ext = kind === 'mp4' ? 'mp4' : kind === 'png' ? 'png' : 'jpg';
    const defaultName = payload.defaultName || `adena-dicom-export-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`;
    const result = await dialog.showSaveDialog({
      title: kind === 'mp4' ? 'Export DICOM Movie MP4' : kind === 'png' ? 'Export Capture PNG' : 'Export DICOM JPG',
      defaultPath: defaultName,
      filters: [{ name: kind === 'mp4' ? 'MP4 Movie' : kind === 'png' ? 'PNG Image' : 'JPEG Image', extensions: [ext] }]
    });
    if (result.canceled || !result.filePath) return null;
    if (payload.dataUrl) {
      const base64 = String(payload.dataUrl).split(',')[1];
      if (!base64) throw new Error('Invalid export data');
      fs.writeFileSync(result.filePath, Buffer.from(base64, 'base64'));
    } else if (Array.isArray(payload.bytes)) {
      fs.writeFileSync(result.filePath, Buffer.from(payload.bytes));
    } else {
      throw new Error('No export data');
    }
    return { ok: true, path: result.filePath };
  });


  ipcMain.handle('export:selectDirectory', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Pilih Folder Tujuan Download DICOM',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths?.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('export:writeFiles', async (_event, payload = {}) => {
    const targetDir = payload.targetDir;
    const files = Array.isArray(payload.files) ? payload.files : [];
    if (!targetDir || !fs.existsSync(targetDir)) throw new Error('Folder tujuan tidak valid');
    if (!files.length) throw new Error('Tidak ada file export');
    const written = [];
    for (const file of files) {
      const safeName = String(file.name || 'dicom-export').replace(/[\\/:*?"<>|]+/g, '_');
      const filePath = path.join(targetDir, safeName);
      let buffer = null;
      if (file.dataUrl) {
        const base64 = String(file.dataUrl).split(',')[1];
        if (!base64) throw new Error(`Invalid export data: ${safeName}`);
        buffer = Buffer.from(base64, 'base64');
      } else if (Array.isArray(file.bytes)) {
        buffer = Buffer.from(file.bytes);
      }
      if (!buffer) throw new Error(`No export data: ${safeName}`);
      fs.writeFileSync(filePath, buffer);
      written.push(filePath);
    }
    return { ok: true, count: written.length, paths: written };
  });

}
