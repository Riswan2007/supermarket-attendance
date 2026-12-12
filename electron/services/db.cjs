const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function computeRecordHash(obj) {
  const normalized = JSON.stringify(obj, Object.keys(obj).sort());
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function nowIso() {
  return new Date().toISOString();
}

function newId() {
  return crypto.randomUUID();
}

function openDatabase(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'operator')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS branches (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
      is_demo INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      sync_status TEXT NOT NULL DEFAULT 'pending',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      last_synced_hash TEXT NOT NULL DEFAULT '',
      updated_by_device TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS branch_operators (
      branch_id TEXT NOT NULL REFERENCES branches(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      assigned_at TEXT NOT NULL,
      PRIMARY KEY (branch_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      employee_code TEXT UNIQUE NOT NULL COLLATE NOCASE,
      full_name TEXT NOT NULL,
      job_title TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      contact_details TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
      deactivated_at TEXT NOT NULL DEFAULT '',
      branch_id TEXT NOT NULL REFERENCES branches(id),
      salary_type TEXT NOT NULL CHECK(salary_type IN ('monthly', 'daily', 'hourly')),
      base_salary REAL NOT NULL CHECK(base_salary >= 0),
      is_demo INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      sync_status TEXT NOT NULL DEFAULT 'pending',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      last_synced_hash TEXT NOT NULL DEFAULT '',
      updated_by_device TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id TEXT PRIMARY KEY,
      branch_id TEXT NOT NULL REFERENCES branches(id),
      employee_id TEXT NOT NULL REFERENCES employees(id),
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('Present', 'Absent', 'Late', 'Half day', 'Leave', 'Holiday')),
      check_in TEXT NOT NULL DEFAULT '',
      check_out TEXT NOT NULL DEFAULT '',
      worked_hours REAL,
      note TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_by TEXT NOT NULL REFERENCES users(id),
      updated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      sync_status TEXT NOT NULL DEFAULT 'pending',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      last_synced_hash TEXT NOT NULL DEFAULT '',
      updated_by_device TEXT NOT NULL DEFAULT '',
      UNIQUE(employee_id, attendance_date)
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_branch_date ON attendance(branch_id, attendance_date);
    CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON attendance(employee_id, attendance_date);

    CREATE TABLE IF NOT EXISTS salary_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      rules_reviewed INTEGER NOT NULL DEFAULT 0,
      monthly_basis TEXT NOT NULL DEFAULT 'fixed_days' CHECK(monthly_basis IN ('fixed_days', 'calendar_days')),
      monthly_divisor_days REAL NOT NULL DEFAULT 30,
      standard_hours_per_day REAL NOT NULL DEFAULT 12,
      absent_deduction_mode TEXT NOT NULL DEFAULT 'full_daily_rate' CHECK(absent_deduction_mode IN ('full_daily_rate', 'custom_multiplier', 'none')),
      absent_deduction_multiplier REAL NOT NULL DEFAULT 1,
      half_day_pay_fraction REAL NOT NULL DEFAULT 0.5,
      late_rule_mode TEXT NOT NULL DEFAULT 'none' CHECK(late_rule_mode IN ('none', 'fixed_per_late', 'percent_of_daily_rate', 'after_grace_fixed')),
      late_grace_count INTEGER NOT NULL DEFAULT 0,
      late_penalty_value REAL NOT NULL DEFAULT 0,
      leave_paid INTEGER NOT NULL DEFAULT 0,
      holiday_paid INTEGER NOT NULL DEFAULT 1,
      unrecorded_day_policy TEXT NOT NULL DEFAULT 'unpaid_warning' CHECK(unrecorded_day_policy IN ('unpaid_warning', 'deduct_daily_rate', 'ignore')),
      prorate_mid_month_joiner INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      sync_status TEXT NOT NULL DEFAULT 'pending',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      last_synced_hash TEXT NOT NULL DEFAULT '',
      updated_by_device TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS salary_adjustments (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      branch_id TEXT NOT NULL REFERENCES branches(id),
      adjustment_date TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('bonus', 'overtime', 'allowance', 'deduction', 'advance_recovery', 'other')),
      direction TEXT NOT NULL CHECK(direction IN ('add', 'deduct')),
      amount REAL NOT NULL CHECK(amount > 0),
      note TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_by TEXT NOT NULL REFERENCES users(id),
      updated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      sync_status TEXT NOT NULL DEFAULT 'pending',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      last_synced_hash TEXT NOT NULL DEFAULT '',
      updated_by_device TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS salary_payments (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      branch_id TEXT NOT NULL REFERENCES branches(id),
      payment_date TEXT NOT NULL,
      period_start TEXT NOT NULL DEFAULT '',
      period_end TEXT NOT NULL DEFAULT '',
      payment_type TEXT NOT NULL CHECK(payment_type IN ('salary', 'advance', 'partial', 'settlement')),
      method TEXT NOT NULL DEFAULT 'cash',
      amount REAL NOT NULL CHECK(amount > 0),
      reference TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_by TEXT NOT NULL REFERENCES users(id),
      updated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      sync_status TEXT NOT NULL DEFAULT 'pending',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      last_synced_hash TEXT NOT NULL DEFAULT '',
      updated_by_device TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      actor_user_id TEXT NOT NULL DEFAULT '',
      actor_username TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL,
      before_json TEXT NOT NULL DEFAULT '',
      after_json TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      sync_status TEXT NOT NULL DEFAULT 'pending',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      last_synced_hash TEXT NOT NULL DEFAULT '',
      updated_by_device TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS sync_conflicts (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      local_version INTEGER NOT NULL,
      remote_version INTEGER NOT NULL,
      local_snapshot TEXT NOT NULL,
      remote_snapshot TEXT NOT NULL,
      detected_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved_local', 'resolved_remote')),
      resolved_by TEXT NOT NULL DEFAULT '',
      resolved_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS sync_logs (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('success', 'partial_conflict', 'error')),
      pushed_count INTEGER NOT NULL DEFAULT 0,
      pulled_count INTEGER NOT NULL DEFAULT 0,
      conflict_count INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS oauth_tokens (
      provider TEXT PRIMARY KEY,
      encrypted_payload TEXT NOT NULL,
      encryption_mode TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deleted_records (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      deleted_at TEXT NOT NULL,
      PRIMARY KEY (entity_type, entity_id)
    );
  `);

  const cols = db.prepare('PRAGMA table_info(salary_rules)').all().map((c) => c.name);
  if (!cols.includes('prorate_mid_month_joiner')) {
    db.exec('ALTER TABLE salary_rules ADD COLUMN prorate_mid_month_joiner INTEGER NOT NULL DEFAULT 0;');
  }

  const empCols = db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name);
  if (!empCols.includes('deactivated_at')) {
    db.exec("ALTER TABLE employees ADD COLUMN deactivated_at TEXT NOT NULL DEFAULT '';");
    db.exec("UPDATE employees SET deactivated_at = substr(updated_at, 1, 10) WHERE status = 'inactive' AND deactivated_at = '';");
  }

  // Clean up any false open employee conflicts caused by adding deactivated_at when remote is still at last_synced_version
  const openEmpConflicts = db
    .prepare("SELECT sc.*, e.last_synced_version, e.updated_by_device FROM sync_conflicts sc JOIN employees e ON e.id = sc.entity_id WHERE sc.entity_type = 'employees' AND sc.status = 'open'")
    .all();
  for (const c of openEmpConflicts) {
    try {
      const rem = JSON.parse(c.remote_snapshot);
      if (
        Number(c.last_synced_version || 0) > 0 &&
        Number(c.remote_version) === Number(c.last_synced_version) &&
        (!rem.updated_by_device || !c.updated_by_device || rem.updated_by_device === c.updated_by_device)
      ) {
        db.prepare("UPDATE employees SET sync_status = 'pending' WHERE id = ?").run(c.entity_id);
        db.prepare("UPDATE sync_conflicts SET status = 'resolved_local', resolved_by = 'system', resolved_at = ? WHERE id = ?").run(nowIso(), c.id);
      }
    } catch {
      // ignore malformed snapshot
    }
  }

  seedDefaults(db);
}

function seedDefaults(db) {
  const ts = nowIso();
  const defaults = {
    supermarket_name: 'Mabrook Supermarket',
    currency_code: 'AED',
    currency_symbol: 'AED ',
    device_id: newId(),
    google_client_id: '',
    google_client_secret: '',
    google_spreadsheet_id: '',
    google_spreadsheet_title: '',
    google_account_email: '',
    last_sync_at: '',
    last_sync_status: 'never',
    last_sync_error: '',
    demo_data_loaded: '0'
  };

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  for (const [k, v] of Object.entries(defaults)) {
    insertSetting.run(k, v, ts);
  }

  // Upgrade untouched initial defaults to Mabrook Supermarket & AED Dirhams
  if (getSetting(db, 'supermarket_name', '') === 'FreshMart Supermarket') {
    setSetting(db, 'supermarket_name', 'Mabrook Supermarket');
  }

  // Upgrade untouched initial USD default to AED Dirhams if admin hasn't explicitly saved settings
  const hasSettingsEdit = db.prepare("SELECT 1 FROM audit_logs WHERE entity_type = 'settings' LIMIT 1").get();
  if (!hasSettingsEdit && getSetting(db, 'currency_code', '') === 'USD' && getSetting(db, 'currency_symbol', '') === '$') {
    setSetting(db, 'currency_code', 'AED');
    setSetting(db, 'currency_symbol', 'AED ');
  }

  const ruleCount = db.prepare('SELECT COUNT(*) AS cnt FROM salary_rules').get().cnt;
  if (ruleCount === 0) {
    const deviceId = getSetting(db, 'device_id');
    db.prepare(`
      INSERT INTO salary_rules (
        id, name, is_active, rules_reviewed,
        monthly_basis, monthly_divisor_days, standard_hours_per_day,
        absent_deduction_mode, absent_deduction_multiplier,
        half_day_pay_fraction, late_rule_mode, late_grace_count, late_penalty_value,
        leave_paid, holiday_paid, unrecorded_day_policy,
        updated_by, version, sync_status, last_synced_version, last_synced_hash, updated_by_device,
        created_at, updated_at
      ) VALUES (?, ?, 1, 0, 'fixed_days', 30, 12, 'full_daily_rate', 1, 0.5, 'none', 0, 0, 0, 1, 'unpaid_warning', 'system', 1, 'pending', 0, '', ?, ?, ?)
    `).run('default-salary-rule', 'Standard Supermarket Pay Rule', deviceId, ts, ts);
  } else {
    // If default rule has never been reviewed/customized by admin, apply updated shop defaults (30-day divisor, 12h/day, unpaid leave)
    db.prepare(`
      UPDATE salary_rules
      SET monthly_divisor_days = 30, standard_hours_per_day = 12, leave_paid = 0, updated_at = ?
      WHERE id = 'default-salary-rule' AND rules_reviewed = 0 AND version = 1
    `).run(ts);
  }
}

function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(db, key, value) {
  const ts = nowIso();
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value ?? ''), ts);
}

function getAllSettings(db) {
  const rows = db.prepare('SELECT key, value FROM app_settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

function countPendingChanges(db) {
  const tables = [
    'branches',
    'employees',
    'attendance',
    'salary_rules',
    'salary_adjustments',
    'salary_payments',
    'audit_logs'
  ];
  let total = 0;
  for (const t of tables) {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${t} WHERE sync_status = 'pending'`).get();
    total += row.cnt;
  }
  const deleted = db.prepare('SELECT COUNT(*) AS cnt FROM deleted_records').get();
  total += deleted ? deleted.cnt : 0;
  return total;
}

function countOpenConflicts(db) {
  return db.prepare(`SELECT COUNT(*) AS cnt FROM sync_conflicts WHERE status = 'open'`).get().cnt;
}

function exportFullBackup(db) {
  const tables = [
    'app_settings',
    'users',
    'branches',
    'branch_operators',
    'employees',
    'attendance',
    'salary_rules',
    'salary_adjustments',
    'salary_payments',
    'audit_logs',
    'sync_conflicts',
    'sync_logs',
    'deleted_records'
  ];
  const data = {};
  for (const t of tables) {
    data[t] = db.prepare(`SELECT * FROM ${t}`).all();
  }
  return {
    backupVersion: 1,
    exportedAt: nowIso(),
    tables: data
  };
}

function restoreFullBackup(db, payload) {
  if (!payload || payload.backupVersion !== 1 || !payload.tables) {
    throw new Error('Invalid backup file format.');
  }
  const required = ['app_settings', 'users', 'branches', 'employees', 'attendance', 'salary_rules'];
  for (const key of required) {
    if (!Array.isArray(payload.tables[key])) {
      throw new Error(`Backup file is missing required table: ${key}`);
    }
  }

  runInTransaction(db, () => {
    const clearOrder = [
      'deleted_records',
      'sync_logs',
      'sync_conflicts',
      'audit_logs',
      'salary_payments',
      'salary_adjustments',
      'attendance',
      'branch_operators',
      'employees',
      'branches',
      'salary_rules',
      'users',
      'app_settings'
    ];
    for (const t of clearOrder) {
      db.prepare(`DELETE FROM ${t}`).run();
    }

    const insertOrder = [...clearOrder].reverse();
    for (const t of insertOrder) {
      const rows = payload.tables[t] || [];
      if (rows.length === 0) continue;
      const cols = Object.keys(rows[0]);
      const placeholders = cols.map(() => '?').join(', ');
      const stmt = db.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${placeholders})`);
      for (const row of rows) {
        stmt.run(...cols.map((c) => row[c]));
      }
    }
  });
}

module.exports = {
  openDatabase,
  getSetting,
  setSetting,
  getAllSettings,
  runInTransaction,
  countPendingChanges,
  countOpenConflicts,
  exportFullBackup,
  restoreFullBackup,
  computeRecordHash,
  nowIso,
  newId
};
