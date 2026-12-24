PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS patients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id TEXT,
  patient_name TEXT,
  patient_birth_date TEXT,
  patient_sex TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(patient_id, patient_name, patient_birth_date)
);

CREATE TABLE IF NOT EXISTS studies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_db_id INTEGER,
  study_instance_uid TEXT UNIQUE,
  accession_number TEXT,
  study_date TEXT,
  study_time TEXT,
  study_description TEXT,
  referring_physician TEXT,
  institution_name TEXT,
  modality_summary TEXT,
  source_facility TEXT,
  exam_type TEXT,
  viewer_type TEXT NOT NULL DEFAULT 'general',
  is_new INTEGER NOT NULL DEFAULT 1,
  opened_at TEXT,
  read_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(patient_db_id) REFERENCES patients(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS series (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  study_db_id INTEGER,
  series_instance_uid TEXT UNIQUE,
  series_number INTEGER,
  modality TEXT,
  series_description TEXT,
  body_part_examined TEXT,
  protocol_name TEXT,
  image_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(study_db_id) REFERENCES studies(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series_db_id INTEGER,
  sop_instance_uid TEXT UNIQUE,
  instance_number INTEGER,
  rows INTEGER,
  columns INTEGER,
  bits_allocated INTEGER,
  bits_stored INTEGER,
  pixel_representation INTEGER,
  photometric_interpretation TEXT,
  pixel_spacing TEXT,
  slice_thickness REAL,
  image_position_patient TEXT,
  image_orientation_patient TEXT,
  window_center REAL,
  window_width REAL,
  rescale_slope REAL DEFAULT 1,
  rescale_intercept REAL DEFAULT 0,
  transfer_syntax_uid TEXT,
  file_path TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(series_db_id) REFERENCES series(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS dicom_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_db_id INTEGER,
  tag TEXT,
  keyword TEXT,
  vr TEXT,
  value TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(instance_db_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS measurements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  study_db_id INTEGER,
  series_db_id INTEGER,
  instance_db_id INTEGER,
  tool_type TEXT,
  label TEXT,
  value REAL,
  unit TEXT,
  coordinates_json TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(study_db_id) REFERENCES studies(id) ON DELETE CASCADE,
  FOREIGN KEY(series_db_id) REFERENCES series(id) ON DELETE CASCADE,
  FOREIGN KEY(instance_db_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  study_db_id INTEGER,
  series_db_id INTEGER,
  instance_db_id INTEGER,
  type TEXT,
  text TEXT,
  coordinates_json TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(study_db_id) REFERENCES studies(id) ON DELETE CASCADE,
  FOREIGN KEY(series_db_id) REFERENCES series(id) ON DELETE CASCADE,
  FOREIGN KEY(instance_db_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  study_db_id INTEGER,
  report_title TEXT,
  report_body TEXT,
  impression TEXT,
  status TEXT DEFAULT 'draft',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(study_db_id) REFERENCES studies(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE,
  full_name TEXT,
  role TEXT DEFAULT 'Administrator',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT,
  entity_type TEXT,
  entity_id INTEGER,
  detail_json TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS viewer_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  modality TEXT,
  window_center REAL,
  window_width REAL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

INSERT OR IGNORE INTO users(username, full_name, role) VALUES('admin','admin','Administrator');
INSERT OR IGNORE INTO viewer_presets(name, modality, window_center, window_width) VALUES
('Brain','CT',40,80),('Bone','CT',500,2000),('Lung','CT',-600,1500),('Abdomen','CT',60,400),('Soft Tissue','CT',50,350),('Mediastinum','CT',40,400);

CREATE INDEX IF NOT EXISTS idx_studies_patient ON studies(patient_db_id);
CREATE INDEX IF NOT EXISTS idx_series_study ON series(study_db_id);
CREATE INDEX IF NOT EXISTS idx_instances_series ON instances(series_db_id);
CREATE INDEX IF NOT EXISTS idx_instances_order ON instances(series_db_id, instance_number);
CREATE INDEX IF NOT EXISTS idx_measurements_instance ON measurements(instance_db_id);
CREATE INDEX IF NOT EXISTS idx_dicom_tags_instance ON dicom_tags(instance_db_id);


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
