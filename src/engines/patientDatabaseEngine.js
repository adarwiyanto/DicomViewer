// Patient database engine: sole owner of SQLite, migrations, patient/study/report persistence.
const fs = require('fs');
const path = require('path');
const { Database } = require('../database/db');
const repo = require('../database/repositories');
async function createPatientDatabaseEngine({ dbPath, dialog }) {
  if (fs.existsSync(dbPath)) {
    const backupPath = dbPath + '.pre-v2.8.0.bak';
    if (!fs.existsSync(backupPath)) fs.copyFileSync(dbPath, backupPath, fs.constants.COPYFILE_EXCL);
  }
  const db = new Database(dbPath);
  await db.init(path.join(__dirname, '../database/schema.sql'));
async function runMigrations() {
  const alters = [
    `ALTER TABLE studies ADD COLUMN source_facility TEXT`,
    `ALTER TABLE studies ADD COLUMN exam_type TEXT`
  ];
  for (const sql of alters) {
    try { await db.run(sql); } catch (_) {}
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS autotext_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE,
      content TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS ai_report_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_db_id INTEGER,
      study_db_id INTEGER,
      status TEXT DEFAULT 'queued',
      error_message TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_db_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY(study_db_id) REFERENCES studies(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_studies_source_facility ON studies(source_facility);
    CREATE INDEX IF NOT EXISTS idx_studies_exam_type ON studies(exam_type);
    CREATE INDEX IF NOT EXISTS idx_reports_study ON reports(study_db_id);
    CREATE TABLE IF NOT EXISTS ai_chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      study_db_id INTEGER,
      role TEXT NOT NULL,
      message_text TEXT NOT NULL,
      scope TEXT DEFAULT 'chat',
      provider_id TEXT,
      model_id TEXT,
      metadata_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(study_db_id) REFERENCES studies(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ai_chat_study ON ai_chat_messages(study_db_id, id);

  `);
}


  await runMigrations();
  function appDataPath() { return dbPath; }
  function registerIpc(ipcMain) {
  ipcMain.handle('studies:list', async () => repo.getStudies(db));
  ipcMain.handle('study:get', async (_event, studyId) => repo.getStudyById(db, studyId));
  ipcMain.handle('study:markOpened', async (_event, studyId) => repo.markStudyOpened(db, studyId));
  ipcMain.handle('studies:setReadStatus', async (_event, studyIds, read) => repo.setStudiesReadStatus(db, studyIds, !!read));
  ipcMain.handle('study:updateViewerType', async (_event, studyId, viewerType) => repo.updateStudyViewerType(db, studyId, viewerType));
  ipcMain.handle('patient:markOpened', async (_event, patientId) => repo.markPatientOpened(db, patientId));
  ipcMain.handle('patients:list', async () => repo.getPatients(db));
  ipcMain.handle('patients:updateFacility', async (_event, patientId, sourceFacility) => repo.updatePatientFacility(db, patientId, sourceFacility));
  ipcMain.handle('patients:delete', async (_event, patientIds) => repo.deletePatients(db, patientIds));
  ipcMain.handle('series:list', async (_event, studyId) => repo.getSeriesByStudy(db, studyId));
  ipcMain.handle('instances:list', async (_event, seriesId) => repo.getInstancesBySeries(db, seriesId));
  ipcMain.handle('measurement:save', async (_event, payload) => repo.saveMeasurement(db, payload));
  ipcMain.handle('measurement:update', async (_event, measurementId, payload) => repo.updateMeasurement(db, measurementId, payload));
  ipcMain.handle('measurements:list', async (_event, instanceId) => repo.getMeasurementsByInstance(db, instanceId));
  ipcMain.handle('measurement:delete', async (_event, measurementId) => repo.deleteMeasurement(db, measurementId));


  ipcMain.handle('report:getByStudy', async (_event, studyId) => repo.getReportByStudy(db, studyId));
  ipcMain.handle('report:saveForStudy', async (_event, studyId, body) => repo.saveReportForStudy(db, studyId, body, 'draft'));
  ipcMain.handle('autotext:list', async () => repo.listAutotext(db));
  ipcMain.handle('autotext:save', async (_event, payload = {}) => repo.saveAutotext(db, payload.name, payload.content));
  ipcMain.handle('database:stats', async () => {
    const tables = await repo.databaseStats(db);
    const dbPath = appDataPath();
    const bytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
    const mb = bytes / 1024 / 1024;
    return { tables, dbSizeBytes: bytes, dbSizeMb: mb.toFixed(2), dbSizeText: `${mb.toFixed(2)} MB` };
  });


  ipcMain.handle('database:export', async () => {
    const result = await dialog.showSaveDialog({
      title: 'Export Database',
      defaultPath: `adena-dicom-db-${new Date().toISOString().slice(0,10)}.sqlite`,
      filters: [{ name: 'SQLite Database', extensions: ['sqlite', 'db'] }]
    });
    if (result.canceled || !result.filePath) return null;
    db.persist();
    fs.copyFileSync(appDataPath(), result.filePath);
    return { ok: true, path: result.filePath };
  });
  }
  return { db, repo, registerIpc };
}
module.exports = { createPatientDatabaseEngine };
