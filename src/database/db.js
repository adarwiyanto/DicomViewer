const path = require('path');
const fs = require('fs');
const initSqlJs = require('sql.js');

class Database {
  constructor(dbPath) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = null;
    this._txActive = false;
  }

  async init(schemaPath) {
    const SQL = await initSqlJs();
    if (fs.existsSync(this.dbPath)) {
      const bytes = fs.readFileSync(this.dbPath);
      this.db = new SQL.Database(bytes);
    } else {
      this.db = new SQL.Database();
    }
    const sql = fs.readFileSync(schemaPath, 'utf8');
    await this.exec(sql);
    await this.migrate();
  }

  tableColumns(tableName) {
    const res = this.db.exec(`PRAGMA table_info(${tableName})`);
    if (!res || !res[0]) return [];
    const nameIndex = res[0].columns.indexOf('name');
    return res[0].values.map(row => row[nameIndex]);
  }

  hasColumn(tableName, columnName) {
    return this.tableColumns(tableName).includes(columnName);
  }

  async addColumnIfMissing(tableName, columnName, definition) {
    if (!this.hasColumn(tableName, columnName)) {
      this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    }
  }

  async migrate() {
    // Migration aman untuk database lama. CREATE TABLE IF NOT EXISTS tidak menambah kolom
    // pada tabel yang sudah ada, sehingga kolom baru harus ditambahkan eksplisit.
    await this.addColumnIfMissing('studies', 'source_facility', 'TEXT');
    await this.addColumnIfMissing('studies', 'exam_type', 'TEXT');
    await this.addColumnIfMissing('studies', 'viewer_type', "TEXT NOT NULL DEFAULT 'general'");
    // Existing studies are treated as already seen; only future imports receive is_new=1.
    await this.addColumnIfMissing('studies', 'is_new', 'INTEGER NOT NULL DEFAULT 0');
    await this.addColumnIfMissing('studies', 'opened_at', 'TEXT');
    await this.addColumnIfMissing('studies', 'read_at', 'TEXT');

    await this.addColumnIfMissing('reports', 'report_title', 'TEXT');
    await this.addColumnIfMissing('reports', 'report_body', 'TEXT');
    await this.addColumnIfMissing('reports', 'impression', 'TEXT');
    await this.addColumnIfMissing('reports', 'status', "TEXT DEFAULT 'draft'");
    await this.addColumnIfMissing('reports', 'updated_at', 'TEXT DEFAULT CURRENT_TIMESTAMP');

    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_studies_source_facility ON studies(source_facility);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_studies_exam_type ON studies(exam_type);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_studies_viewer_type ON studies(viewer_type);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_studies_is_new ON studies(is_new);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_reports_study ON reports(study_db_id);`);
    this.persist();
  }

  persist() {
    const data = this.db.export();
    // Write a complete database to a sibling temp file before replacing the live file.
    const tempPath = this.dbPath + '.tmp';
    try {
      fs.writeFileSync(tempPath, Buffer.from(data));
      fs.renameSync(tempPath, this.dbPath);
    } finally { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); }
    // sql.js export may reset connection-level PRAGMAs.
    this.db.exec('PRAGMA foreign_keys = ON');
  }

  beginTransaction() {
    this.db.exec('BEGIN');
    this._txActive = true;
  }

  commitTransaction() {
    this.db.exec('COMMIT');
    this._txActive = false;
    this.persist();
  }

  rollbackTransaction() {
    try { this.db.exec('ROLLBACK'); } catch (_) {}
    this._txActive = false;
    this.persist();
  }

  async run(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params.map(v => v === undefined ? null : v));
      stmt.step();
      stmt.free();
      const lastRow = this.db.exec('SELECT last_insert_rowid() AS id')[0]?.values?.[0]?.[0] ?? null;
      const changes = this.db.getRowsModified();
      if (!this._txActive) this.persist();
      return { lastID: lastRow, changes };
    } catch (err) {
      try { stmt.free(); } catch (_) {}
      throw err;
    }
  }

  async get(sql, params = []) {
    const rows = await this.all(sql, params);
    return rows[0];
  }

  async all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const out = [];
    try {
      stmt.bind(params.map(v => v === undefined ? null : v));
      while (stmt.step()) out.push(stmt.getAsObject());
      stmt.free();
      return out;
    } catch (err) {
      try { stmt.free(); } catch (_) {}
      throw err;
    }
  }

  async exec(sql) {
    this.db.exec(sql);
    this.persist();
  }
}

module.exports = { Database };
