function nullable(v) {
  return v === undefined || v === null || v === '' ? null : v;
}

function cleanPatientName(name) {
  const value = String(name || '')
    .replace(/\0/g, '')
    .split('=')[0]
    .split('^')
    .map(part => part.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return value || null;
}

function isBlankPatientName(name) {
  const value = String(name || '').trim().toLowerCase();
  return !value || value === 'unknown' || value === 'unknown patient';
}

async function upsertPatient(db, meta) {
  const patientId = nullable(meta.PatientID);
  const patientName = cleanPatientName(meta.PatientName);
  const birthDate = nullable(meta.PatientBirthDate);
  const sex = nullable(meta.PatientSex);

  let row = null;
  if (patientId || birthDate) {
    row = await db.get(
      `SELECT id, patient_name, patient_sex FROM patients WHERE patient_id IS ? AND patient_birth_date IS ? ORDER BY id LIMIT 1`,
      [patientId, birthDate]
    );
  }
  if (!row) {
    row = await db.get(
      `SELECT id, patient_name, patient_sex FROM patients WHERE patient_id IS ? AND patient_name IS ? AND patient_birth_date IS ? ORDER BY id LIMIT 1`,
      [patientId, patientName, birthDate]
    );
  }

  if (row) {
    const shouldUpdateName = patientName && isBlankPatientName(row.patient_name);
    const shouldUpdateSex = sex && !row.patient_sex;
    if (shouldUpdateName || shouldUpdateSex) {
      await db.run(
        `UPDATE patients SET patient_name=COALESCE(?, patient_name), patient_sex=COALESCE(?, patient_sex) WHERE id=?`,
        [shouldUpdateName ? patientName : null, shouldUpdateSex ? sex : null, row.id]
      );
    }
    return row.id;
  }

  const res = await db.run(
    `INSERT INTO patients(patient_id, patient_name, patient_birth_date, patient_sex) VALUES(?,?,?,?)`,
    [patientId, patientName, birthDate, sex]
  );
  return res.lastID;
}

async function upsertStudy(db, patientId, meta, importMeta = {}) {
  const uid = nullable(meta.StudyInstanceUID) || `NO-STUDY-${Date.now()}-${Math.random()}`;
  const row = await db.get(`SELECT id FROM studies WHERE study_instance_uid=?`, [uid]);
  if (row) {
    if (importMeta.sourceFacility || importMeta.examType) {
      await db.run(`UPDATE studies SET source_facility=COALESCE(?, source_facility), exam_type=COALESCE(?, exam_type) WHERE id=?`, [nullable(importMeta.sourceFacility), nullable(importMeta.examType), row.id]);
    }
    return row.id;
  }
  const res = await db.run(
    `INSERT INTO studies(patient_db_id, study_instance_uid, accession_number, study_date, study_time, study_description, referring_physician, institution_name, modality_summary, source_facility, exam_type, is_new, opened_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [patientId, uid, nullable(meta.AccessionNumber), nullable(meta.StudyDate), nullable(meta.StudyTime), nullable(meta.StudyDescription), nullable(meta.ReferringPhysicianName), nullable(meta.InstitutionName), nullable(meta.Modality), nullable(importMeta.sourceFacility), nullable(importMeta.examType), 1, null]
  );
  return res.lastID;
}

async function upsertSeries(db, studyId, meta) {
  const uid = nullable(meta.SeriesInstanceUID) || `NO-SERIES-${Date.now()}-${Math.random()}`;
  const row = await db.get(`SELECT id FROM series WHERE series_instance_uid=?`, [uid]);
  if (row) return row.id;
  const res = await db.run(
    `INSERT INTO series(study_db_id, series_instance_uid, series_number, modality, series_description, body_part_examined, protocol_name)
     VALUES(?,?,?,?,?,?,?)`,
    [studyId, uid, nullable(meta.SeriesNumber), nullable(meta.Modality), nullable(meta.SeriesDescription), nullable(meta.BodyPartExamined), nullable(meta.ProtocolName)]
  );
  return res.lastID;
}

async function upsertInstance(db, seriesId, meta, filePath) {
  const uid = nullable(meta.SOPInstanceUID) || `NO-SOP-${Date.now()}-${Math.random()}`;
  const existing = await db.get(`SELECT id FROM instances WHERE sop_instance_uid=?`, [uid]);
  if (existing) {
    await db.run(
      `UPDATE instances SET
        series_db_id=?, instance_number=?, rows=?, columns=?, bits_allocated=?, bits_stored=?, pixel_representation=?,
        photometric_interpretation=?, pixel_spacing=?, slice_thickness=?, image_position_patient=?, image_orientation_patient=?,
        window_center=?, window_width=?, rescale_slope=?, rescale_intercept=?, transfer_syntax_uid=?, file_path=?
       WHERE id=?`,
      [seriesId, nullable(meta.InstanceNumber), nullable(meta.Rows), nullable(meta.Columns), nullable(meta.BitsAllocated), nullable(meta.BitsStored),
        nullable(meta.PixelRepresentation), nullable(meta.PhotometricInterpretation), nullable(meta.PixelSpacing), nullable(meta.SliceThickness),
        nullable(meta.ImagePositionPatient), nullable(meta.ImageOrientationPatient), nullable(meta.WindowCenter), nullable(meta.WindowWidth),
        nullable(meta.RescaleSlope) ?? 1, nullable(meta.RescaleIntercept) ?? 0, nullable(meta.TransferSyntaxUID), filePath, existing.id]
    );
    await db.run(`UPDATE series SET image_count=(SELECT COUNT(*) FROM instances WHERE series_db_id=?) WHERE id=?`, [seriesId, seriesId]);
    return existing.id;
  }
  const res = await db.run(
    `INSERT INTO instances(series_db_id, sop_instance_uid, instance_number, rows, columns, bits_allocated, bits_stored, pixel_representation,
      photometric_interpretation, pixel_spacing, slice_thickness, image_position_patient, image_orientation_patient, window_center, window_width,
      rescale_slope, rescale_intercept, transfer_syntax_uid, file_path)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [seriesId, uid, nullable(meta.InstanceNumber), nullable(meta.Rows), nullable(meta.Columns), nullable(meta.BitsAllocated), nullable(meta.BitsStored), nullable(meta.PixelRepresentation),
      nullable(meta.PhotometricInterpretation), nullable(meta.PixelSpacing), nullable(meta.SliceThickness), nullable(meta.ImagePositionPatient), nullable(meta.ImageOrientationPatient),
      nullable(meta.WindowCenter), nullable(meta.WindowWidth), nullable(meta.RescaleSlope) ?? 1, nullable(meta.RescaleIntercept) ?? 0, nullable(meta.TransferSyntaxUID), filePath]
  );
  await db.run(`UPDATE series SET image_count=(SELECT COUNT(*) FROM instances WHERE series_db_id=?) WHERE id=?`, [seriesId, seriesId]);
  return res.lastID;
}

async function getStudies(db) {
  return db.all(`
    SELECT s.*, p.patient_id, p.patient_name, p.patient_birth_date, p.patient_sex,
      (SELECT COUNT(*) FROM series se WHERE se.study_db_id=s.id) AS series_count,
      (SELECT COUNT(*) FROM instances i JOIN series se ON i.series_db_id=se.id WHERE se.study_db_id=s.id) AS image_count
    FROM studies s
    LEFT JOIN patients p ON p.id=s.patient_db_id
    ORDER BY COALESCE(s.study_date,'') DESC, COALESCE(s.study_time,'') DESC, s.id DESC
  `);
}

async function getStudyById(db, studyId) {
  return db.get(`
    SELECT s.*, p.patient_id, p.patient_name, p.patient_birth_date, p.patient_sex,
      (SELECT COUNT(*) FROM series se WHERE se.study_db_id=s.id) AS series_count,
      (SELECT COUNT(*) FROM instances i JOIN series se ON i.series_db_id=se.id WHERE se.study_db_id=s.id) AS image_count
    FROM studies s
    LEFT JOIN patients p ON p.id=s.patient_db_id
    WHERE s.id=?
  `, [studyId]);
}

async function getPatients(db) {
  return db.all(`
    SELECT
      p.id,
      p.patient_id,
      p.patient_name,
      p.patient_birth_date,
      p.patient_sex,
      MAX(CASE WHEN COALESCE(s.is_new,0)=1 THEN 1 ELSE 0 END) AS has_new_study,
      SUM(CASE WHEN COALESCE(s.is_new,0)=1 THEN 1 ELSE 0 END) AS new_study_count,
      COUNT(DISTINCT s.id) AS study_count,
      COUNT(DISTINCT se.id) AS series_count,
      COUNT(i.id) AS image_count,
      (
        SELECT s2.id
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS latest_study_id,
      (
        SELECT s2.study_date
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS latest_study_date,
      (
        SELECT s2.study_time
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS latest_study_time,
      (
        SELECT s2.study_description
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS latest_study_description,
      (
        SELECT s2.modality_summary
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS modality_summary,
      (
        SELECT s2.source_facility
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS source_facility,
      (
        SELECT s2.exam_type
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS exam_type,
      (
        SELECT COALESCE(NULLIF(s2.viewer_type,''), 'general')
        FROM studies s2
        WHERE s2.patient_db_id=p.id
          AND EXISTS (
            SELECT 1
            FROM series se2 JOIN instances i2 ON i2.series_db_id=se2.id
            WHERE se2.study_db_id=s2.id
          )
        ORDER BY COALESCE(s2.study_date,'') DESC, COALESCE(s2.study_time,'') DESC, s2.id DESC
        LIMIT 1
      ) AS viewer_type,
      (
        SELECT r.status
        FROM reports r JOIN studies s2 ON r.study_db_id=s2.id
        WHERE s2.patient_db_id=p.id
        ORDER BY r.updated_at DESC, r.id DESC
        LIMIT 1
      ) AS report_status
    FROM patients p
    LEFT JOIN studies s ON s.patient_db_id=p.id
    LEFT JOIN series se ON se.study_db_id=s.id
    LEFT JOIN instances i ON i.series_db_id=se.id
    GROUP BY p.id
    ORDER BY COALESCE(latest_study_date,'') DESC, COALESCE(latest_study_time,'') DESC, p.id DESC
  `);
}

async function getSeriesByStudy(db, studyId) {
  return db.all(`SELECT * FROM series WHERE study_db_id=? ORDER BY COALESCE(series_number, 0), id`, [studyId]);
}

async function getInstancesBySeries(db, seriesId) {
  return db.all(`SELECT * FROM instances WHERE series_db_id=? ORDER BY COALESCE(instance_number, 0), id`, [seriesId]);
}

async function saveMeasurement(db, payload) {
  const res = await db.run(
    `INSERT INTO measurements(study_db_id, series_db_id, instance_db_id, tool_type, label, value, unit, coordinates_json) VALUES(?,?,?,?,?,?,?,?)`,
    [payload.studyId, payload.seriesId, payload.instanceId, payload.toolType, payload.label || null, payload.value, payload.unit, JSON.stringify(payload.coordinates || [])]
  );
  return res.lastID;
}


async function updateMeasurement(db, measurementId, payload) {
  const res = await db.run(
    `UPDATE measurements SET label=?, value=?, unit=?, coordinates_json=? WHERE id=?`,
    [payload.label || null, payload.value, payload.unit, JSON.stringify(payload.coordinates || []), measurementId]
  );
  return res.changes;
}

async function getMeasurementsByInstance(db, instanceId) {
  return db.all(`SELECT * FROM measurements WHERE instance_db_id=? ORDER BY id`, [instanceId]);
}


async function setStudiesReadStatus(db, studyIds = [], read = true) {
  const ids = [...new Set((Array.isArray(studyIds) ? studyIds : []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return { ok: true, updated: 0 };
  if (ids.length > 50000) throw new Error('Terlalu banyak study dipilih.');
  let updated = 0;
  // Use parameterized batches to stay below SQLite's parameter limit.
  for (let offset = 0; offset < ids.length; offset += 400) {
    const part = ids.slice(offset, offset + 400);
    const placeholders = part.map(() => '?').join(',');
    const query = read
      ? `UPDATE studies SET read_at=CURRENT_TIMESTAMP, is_new=0, opened_at=COALESCE(opened_at,CURRENT_TIMESTAMP) WHERE id IN (${placeholders})`
      : `UPDATE studies SET read_at=NULL WHERE id IN (${placeholders})`;
    const result = await db.run(query, part);
    updated += Number(result.changes || 0);
  }
  return { ok: true, updated };
}

async function markStudyOpened(db, studyId) {
  const id = Number(studyId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Study ID tidak valid.');
  const res = await db.run(`UPDATE studies SET is_new=0, opened_at=COALESCE(opened_at, CURRENT_TIMESTAMP) WHERE id=?`, [id]);
  return { ok: true, studyId: id, updated: Number(res.changes || 0) };
}

async function markPatientOpened(db, patientId) {
  const id = Number(patientId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Patient ID tidak valid.');
  const res = await db.run(`UPDATE studies SET is_new=0, opened_at=COALESCE(opened_at, CURRENT_TIMESTAMP) WHERE patient_db_id=?`, [id]);
  return { ok: true, patientId: id, updated: Number(res.changes || 0) };
}

async function deleteMeasurement(db, measurementId) {
  const res = await db.run(`DELETE FROM measurements WHERE id=?`, [measurementId]);
  return res.changes;
}




async function updateStudyViewerType(db, studyId, viewerType) {
  const id = Number(studyId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Study ID tidak valid.');
  const value = String(viewerType || 'general').trim().toLowerCase();
  if (!['general', 'ct_cardiac'].includes(value)) throw new Error('Tipe viewer tidak didukung.');
  const study = await db.get(`SELECT id FROM studies WHERE id=?`, [id]);
  if (!study) throw new Error('Study tidak ditemukan.');
  const res = await db.run(`UPDATE studies SET viewer_type=? WHERE id=?`, [value, id]);
  return { ok: true, studyId: id, viewerType: value, updated: Number(res.changes || 0) };
}

async function updatePatientFacility(db, patientId, sourceFacility) {
  const id = Number(patientId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Patient ID tidak valid.');
  const value = nullable(sourceFacility);
  const patient = await db.get(`SELECT id FROM patients WHERE id=?`, [id]);
  if (!patient) throw new Error('Pasien tidak ditemukan.');
  const res = await db.run(`UPDATE studies SET source_facility=? WHERE patient_db_id=?`, [value, id]);
  return { ok: true, patientId: id, sourceFacility: value || '', updated: Number(res.changes || 0) };
}

async function deletePatients(db, patientIds = []) {
  const ids = [...new Set((patientIds || []).map(Number).filter(Number.isFinite))];
  if (!ids.length) return { deleted: 0 };
  let deleted = 0;
  await db.run('PRAGMA foreign_keys = ON');
  for (const id of ids) {
    const res = await db.run(`DELETE FROM patients WHERE id=?`, [id]);
    deleted += Number(res.changes || 0);
  }
  return { deleted };
}

async function getReportByStudy(db, studyId) {
  return db.get(`SELECT * FROM reports WHERE study_db_id=? ORDER BY updated_at DESC, id DESC LIMIT 1`, [studyId]);
}

async function saveReportForStudy(db, studyId, body, status = 'draft', title = 'Laporan Radiologi') {
  const existing = await getReportByStudy(db, studyId);
  if (existing) {
    await db.run(`UPDATE reports SET report_title=?, report_body=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`, [title, body || '', status, existing.id]);
    return getReportByStudy(db, studyId);
  }
  const res = await db.run(`INSERT INTO reports(study_db_id, report_title, report_body, status) VALUES(?,?,?,?)`, [studyId, title, body || '', status]);
  return db.get(`SELECT * FROM reports WHERE id=?`, [res.lastID]);
}

async function listAutotext(db) {
  return db.all(`SELECT * FROM autotext_entries ORDER BY name COLLATE NOCASE`);
}

async function saveAutotext(db, name, content) {
  const key = String(name || '').trim();
  if (!key) throw new Error('Nama AutoText wajib diisi.');
  const existing = await db.get(`SELECT id FROM autotext_entries WHERE name=?`, [key]);
  if (existing) {
    await db.run(`UPDATE autotext_entries SET content=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`, [content || '', existing.id]);
    return db.get(`SELECT * FROM autotext_entries WHERE id=?`, [existing.id]);
  }
  const res = await db.run(`INSERT INTO autotext_entries(name, content) VALUES(?,?)`, [key, content || '']);
  return db.get(`SELECT * FROM autotext_entries WHERE id=?`, [res.lastID]);
}

async function listAiChatMessages(db, studyId, limit = 200) {
  const id = Number(studyId);
  if (!Number.isFinite(id) || id <= 0) return [];
  const maxRows = Math.max(1, Math.min(500, Number(limit || 200)));
  return db.all(`SELECT * FROM (SELECT * FROM ai_chat_messages WHERE study_db_id=? ORDER BY id DESC LIMIT ?) ORDER BY id ASC`, [id, maxRows]);
}

async function saveAiChatMessage(db, payload = {}) {
  const studyId = Number(payload.studyId || payload.study_db_id);
  if (!Number.isFinite(studyId) || studyId <= 0) throw new Error('Study ID chat AI tidak valid.');
  const role = ['user','assistant','system'].includes(String(payload.role || '').toLowerCase()) ? String(payload.role).toLowerCase() : 'assistant';
  const text = String(payload.text || payload.message_text || '').trim();
  if (!text) throw new Error('Pesan chat AI kosong.');
  const metadata = payload.metadata && typeof payload.metadata === 'object' ? JSON.stringify(payload.metadata) : (payload.metadata_json || null);
  const res = await db.run(`INSERT INTO ai_chat_messages(study_db_id, role, message_text, scope, provider_id, model_id, metadata_json) VALUES(?,?,?,?,?,?,?)`, [studyId, role, text, payload.scope || 'chat', payload.providerId || null, payload.modelId || null, metadata]);
  return db.get(`SELECT * FROM ai_chat_messages WHERE id=?`, [res.lastID]);
}

async function clearAiChatMessages(db, studyId) {
  const id = Number(studyId);
  if (!Number.isFinite(id) || id <= 0) return { deleted: 0 };
  const res = await db.run(`DELETE FROM ai_chat_messages WHERE study_db_id=?`, [id]);
  return { deleted: Number(res.changes || 0) };
}

async function getSetting(db, key) {
  const row = await db.get(`SELECT value FROM app_settings WHERE key=?`, [key]);
  return row ? row.value : null;
}

async function setSetting(db, key, value) {
  await db.run(`INSERT OR REPLACE INTO app_settings(key, value) VALUES(?,?)`, [key, value == null ? '' : String(value)]);
  return { ok: true };
}

async function databaseStats(db) {
  const tables = ['patients','studies','series','instances','dicom_tags','annotations','measurements','reports','autotext_entries','ai_report_jobs','ai_chat_messages','users','audit_logs','app_settings','viewer_presets'];
  const out = {};
  for (const name of tables) {
    try { out[name] = (await db.get(`SELECT COUNT(*) AS count FROM ${name}`))?.count ?? 0; }
    catch (_) { out[name] = 0; }
  }
  return out;
}

module.exports = { upsertPatient, upsertStudy, upsertSeries, upsertInstance, getStudies, getStudyById, getPatients, markStudyOpened, markPatientOpened, setStudiesReadStatus, getSeriesByStudy, getInstancesBySeries, saveMeasurement, updateMeasurement, getMeasurementsByInstance, deleteMeasurement, updateStudyViewerType, updatePatientFacility, deletePatients, getReportByStudy, saveReportForStudy, listAutotext, saveAutotext, listAiChatMessages, saveAiChatMessage, clearAiChatMessages, getSetting, setSetting, databaseStats };
