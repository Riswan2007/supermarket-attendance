const http = require('node:http');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const {
  getSetting,
  setSetting,
  computeRecordHash,
  countPendingChanges,
  countOpenConflicts,
  runInTransaction,
  nowIso,
  newId
} = require('./db.cjs');
const { requireAdmin, ValidationError } = require('./auth.cjs');
const { recordAudit } = require('./audit.cjs');

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email'
];

const SHEET_SCHEMAS = [
  {
    entityType: 'branches',
    table: 'branches',
    sheetName: 'Branches',
    columns: ['id', 'code', 'name', 'address', 'phone', 'status', 'version', 'updated_at', 'updated_by_device', 'created_at'],
    numericCols: ['version']
  },
  {
    entityType: 'employees',
    table: 'employees',
    sheetName: 'Employees',
    columns: [
      'id', 'employee_code', 'full_name', 'job_title', 'phone', 'email', 'contact_details',
      'start_date', 'status', 'deactivated_at', 'branch_id', 'salary_type', 'base_salary',
      'version', 'updated_at', 'updated_by_device', 'created_at'
    ],
    numericCols: ['base_salary', 'version']
  },
  {
    entityType: 'attendance',
    table: 'attendance',
    sheetName: 'Attendance',
    columns: [
      'id', 'branch_id', 'employee_id', 'attendance_date', 'status',
      'check_in', 'check_out', 'worked_hours', 'note',
      'created_by', 'created_at', 'updated_by', 'updated_at', 'version', 'updated_by_device'
    ],
    numericCols: ['worked_hours', 'version'],
    nullableCols: ['worked_hours']
  },
  {
    entityType: 'salary_rules',
    table: 'salary_rules',
    sheetName: 'SalaryRules',
    columns: [
      'id', 'name', 'is_active', 'rules_reviewed', 'monthly_basis', 'monthly_divisor_days',
      'standard_hours_per_day', 'absent_deduction_mode', 'absent_deduction_multiplier',
      'half_day_pay_fraction', 'late_rule_mode', 'late_grace_count', 'late_penalty_value',
      'leave_paid', 'holiday_paid', 'unrecorded_day_policy', 'updated_by',
      'version', 'updated_at', 'updated_by_device', 'created_at'
    ],
    numericCols: [
      'is_active', 'rules_reviewed', 'monthly_divisor_days', 'standard_hours_per_day',
      'absent_deduction_multiplier', 'half_day_pay_fraction', 'late_grace_count',
      'late_penalty_value', 'leave_paid', 'holiday_paid', 'version'
    ]
  },
  {
    entityType: 'salary_adjustments',
    table: 'salary_adjustments',
    sheetName: 'SalaryAdjustments',
    columns: [
      'id', 'employee_id', 'branch_id', 'adjustment_date', 'type', 'direction', 'amount', 'note',
      'created_by', 'created_at', 'updated_by', 'updated_at', 'version', 'updated_by_device'
    ],
    numericCols: ['amount', 'version']
  },
  {
    entityType: 'salary_payments',
    table: 'salary_payments',
    sheetName: 'SalaryPayments',
    columns: [
      'id', 'employee_id', 'branch_id', 'payment_date', 'period_start', 'period_end',
      'payment_type', 'method', 'amount', 'reference', 'note',
      'created_by', 'created_at', 'updated_by', 'updated_at', 'version', 'updated_by_device'
    ],
    numericCols: ['amount', 'version']
  },
  {
    entityType: 'audit_logs',
    table: 'audit_logs',
    sheetName: 'AuditLog',
    columns: [
      'id', 'timestamp', 'actor_user_id', 'actor_username', 'actor_role',
      'action', 'entity_type', 'entity_id', 'branch_id', 'summary',
      'before_json', 'after_json', 'reason', 'version', 'updated_by_device'
    ],
    numericCols: ['version']
  }
];

function columnIndexToLetter(index1Based) {
  let temp;
  let letter = '';
  let num = index1Based;
  while (num > 0) {
    temp = (num - 1) % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    num = (num - temp - 1) / 26;
  }
  return letter;
}

function rowToBusinessObject(schema, rowValues, headerRow = null) {
  const obj = {};
  const headerIndex =
    Array.isArray(headerRow) && headerRow.length > 0
      ? new Map(headerRow.map((h, i) => [String(h || '').trim(), i]))
      : null;

  schema.columns.forEach((col, idx) => {
    const sourceIdx = headerIndex ? headerIndex.get(col) : idx;
    const raw =
      sourceIdx !== undefined && rowValues[sourceIdx] !== undefined ? rowValues[sourceIdx] : '';

    if (schema.nullableCols && schema.nullableCols.includes(col) && raw === '') {
      obj[col] = null;
    } else if (schema.numericCols && schema.numericCols.includes(col)) {
      if (raw === '') {
        obj[col] = col === 'version' ? 1 : 0;
      } else {
        const num = Number(raw);
        obj[col] = Number.isFinite(num) ? num : col === 'version' ? 1 : 0;
      }
    } else {
      obj[col] = String(raw ?? '');
    }
  });
  return obj;
}

function dbRowToSheetValues(schema, row) {
  return schema.columns.map((col) => {
    const v = row[col];
    if (v === null || v === undefined) return '';
    return v;
  });
}

function computeSchemaHash(schema, obj) {
  const payload = {};
  for (const col of schema.columns) {
    payload[col] = obj[col] ?? '';
  }
  return computeRecordHash(payload);
}

function saveEncryptedToken(db, tokenObj, safeStorage) {
  const json = JSON.stringify(tokenObj);
  let encryptedPayload;
  let mode;
  if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
    encryptedPayload = safeStorage.encryptString(json).toString('base64');
    mode = 'safeStorage';
  } else {
    encryptedPayload = Buffer.from(json, 'utf8').toString('base64');
    mode = 'local_obfuscated';
  }
  db.prepare(`
    INSERT INTO oauth_tokens (provider, encrypted_payload, encryption_mode, updated_at)
    VALUES ('google', ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET
      encrypted_payload = excluded.encrypted_payload,
      encryption_mode = excluded.encryption_mode,
      updated_at = excluded.updated_at
  `).run(encryptedPayload, mode, nowIso());
}

function loadEncryptedToken(db, safeStorage) {
  const row = db.prepare("SELECT * FROM oauth_tokens WHERE provider = 'google'").get();
  if (!row) return null;
  try {
    if (row.encryption_mode === 'safeStorage' && safeStorage && safeStorage.isEncryptionAvailable()) {
      const buf = Buffer.from(row.encrypted_payload, 'base64');
      return JSON.parse(safeStorage.decryptString(buf));
    }
    return JSON.parse(Buffer.from(row.encrypted_payload, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function clearGoogleConnection(db, sessionUser) {
  const actor = requireAdmin(sessionUser);
  db.prepare("DELETE FROM oauth_tokens WHERE provider = 'google'").run();
  setSetting(db, 'google_account_email', '');
  recordAudit(db, {
    actor,
    action: 'UPDATE',
    entityType: 'sync_config',
    entityId: 'google',
    summary: 'Disconnected Google account from Google Sheets sync'
  });
  return { ok: true };
}

function getSyncOverview(db, isOnline = true) {
  const pendingCount = countPendingChanges(db);
  const openConflictCount = countOpenConflicts(db);
  const lastStatus = getSetting(db, 'last_sync_status', 'never');
  const lastSyncAt = getSetting(db, 'last_sync_at', '');
  const lastError = getSetting(db, 'last_sync_error', '');
  const accountEmail = getSetting(db, 'google_account_email', '');
  const spreadsheetId = getSetting(db, 'google_spreadsheet_id', '');
  const spreadsheetTitle = getSetting(db, 'google_spreadsheet_title', '');
  const clientId = getSetting(db, 'google_client_id', '');
  const hasToken = Boolean(db.prepare("SELECT 1 FROM oauth_tokens WHERE provider = 'google'").get());

  let stateLabel = 'Synced';
  if (!isOnline) {
    stateLabel = 'Offline';
  } else if (lastStatus === 'error') {
    stateLabel = 'Sync error';
  } else if (openConflictCount > 0) {
    stateLabel = 'Conflict';
  } else if (pendingCount > 0) {
    stateLabel = 'Pending sync';
  } else if (!hasToken || !spreadsheetId) {
    stateLabel = 'Not connected';
  }

  const logs = db.prepare('SELECT * FROM sync_logs ORDER BY started_at DESC LIMIT 20').all();
  const conflicts = db.prepare("SELECT * FROM sync_conflicts ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, detected_at DESC LIMIT 50").all();

  return {
    isOnline,
    stateLabel,
    pendingCount,
    openConflictCount,
    isConnected: hasToken,
    accountEmail,
    clientId,
    hasClientSecret: Boolean(getSetting(db, 'google_client_secret', '')),
    spreadsheetId,
    spreadsheetTitle,
    lastSyncAt,
    lastStatus,
    lastError,
    scopes: GOOGLE_SCOPES,
    logs,
    conflicts
  };
}

function saveGoogleConfig(db, sessionUser, { clientId, clientSecret, spreadsheetId }) {
  const actor = requireAdmin(sessionUser);
  if (clientId !== undefined) setSetting(db, 'google_client_id', String(clientId).trim());
  if (clientSecret !== undefined && clientSecret !== '***UNCHANGED***') {
    setSetting(db, 'google_client_secret', String(clientSecret).trim());
  }
  if (spreadsheetId !== undefined) {
    const extracted = extractSpreadsheetId(String(spreadsheetId).trim());
    setSetting(db, 'google_spreadsheet_id', extracted);
  }
  recordAudit(db, {
    actor,
    action: 'UPDATE',
    entityType: 'sync_config',
    entityId: 'google',
    summary: 'Updated Google Sheets OAuth / workbook settings'
  });
  return { ok: true };
}

function extractSpreadsheetId(input) {
  if (!input) return '';
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(input);
  return m ? m[1] : input;
}

function startGoogleOAuthFlow(db, sessionUser, { safeStorage, openExternal, fetchFn = fetch }) {
  requireAdmin(sessionUser);
  const clientId = getSetting(db, 'google_client_id', '').trim();
  const clientSecret = getSetting(db, 'google_client_secret', '').trim();
  if (!clientId) {
    throw new ValidationError('Please enter your Google OAuth Client ID before connecting your Google account.');
  }

  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');

  return new Promise((resolve, reject) => {
    const server = http.createServer();
    let timeoutId;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      try {
        server.close();
      } catch {
        // ignore
      }
    };

    server.on('request', async (req, res) => {
      try {
        const reqUrl = new URL(req.url, 'http://127.0.0.1');
        if (reqUrl.pathname !== '/oauth2callback') {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const error = reqUrl.searchParams.get('error');
        const code = reqUrl.searchParams.get('code');
        const retState = reqUrl.searchParams.get('state');

        if (error) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Authorization cancelled or failed</h2><p>You can close this browser tab and return to the application.</p>');
          cleanup();
          reject(new Error(`Google authorization failed: ${error}`));
          return;
        }

        if (!code || retState !== state) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Invalid OAuth state</h2><p>Please try connecting again from the application.</p>');
          cleanup();
          reject(new Error('Invalid OAuth callback state.'));
          return;
        }

        const addr = server.address();
        const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;

        const body = new URLSearchParams({
          code,
          client_id: clientId,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier
        });
        if (clientSecret) body.set('client_secret', clientSecret);

        const tokenRes = await fetchFn('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString()
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.access_token) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Token exchange failed</h2><p>Please check your Google OAuth Client ID/Secret and try again.</p>');
          cleanup();
          reject(new Error(tokenData.error_description || tokenData.error || 'Failed to exchange OAuth code for token.'));
          return;
        }

        // Fetch connected email
        let email = '';
        try {
          const userInfoRes = await fetchFn('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { Authorization: `Bearer ${tokenData.access_token}` }
          });
          if (userInfoRes.ok) {
            const info = await userInfoRes.json();
            email = info.email || '';
          }
        } catch {
          // non-fatal
        }

        const savedToken = {
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token || '',
          expires_at: Date.now() + (Number(tokenData.expires_in || 3600) - 60) * 1000
        };
        saveEncryptedToken(db, savedToken, safeStorage);
        setSetting(db, 'google_account_email', email);

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h2>Google Account Connected</h2><p>You may close this tab and return to the Supermarket Attendance desktop application.</p>');
        cleanup();
        resolve({ email, connected: true });
      } catch (err) {
        cleanup();
        reject(err);
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', GOOGLE_SCOPES.join(' '));
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);

      timeoutId = setTimeout(() => {
        cleanup();
        reject(new Error('Google sign-in timed out after 3 minutes. Please try again.'));
      }, 180000);

      Promise.resolve(openExternal(authUrl.toString())).catch((err) => {
        cleanup();
        reject(err);
      });
    });
  });
}

async function getValidAccessToken(db, safeStorage, fetchFn = fetch) {
  const token = loadEncryptedToken(db, safeStorage);
  if (!token || !token.access_token) {
    throw new ValidationError('Google account is not connected. Please authorize Google Sheets first.');
  }
  if (token.expires_at && Date.now() < token.expires_at) {
    return token.access_token;
  }
  if (!token.refresh_token) {
    throw new ValidationError('Google session expired and no refresh token is available. Please reconnect your Google account.');
  }

  const clientId = getSetting(db, 'google_client_id', '').trim();
  const clientSecret = getSetting(db, 'google_client_secret', '').trim();
  const body = new URLSearchParams({
    client_id: clientId,
    refresh_token: token.refresh_token,
    grant_type: 'refresh_token'
  });
  if (clientSecret) body.set('client_secret', clientSecret);

  const res = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Failed to refresh Google access token.');
  }

  const nextToken = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || token.refresh_token,
    expires_at: Date.now() + (Number(data.expires_in || 3600) - 60) * 1000
  };
  saveEncryptedToken(db, nextToken, safeStorage);
  return nextToken.access_token;
}

class GoogleSheetsHttpTransport {
  constructor(accessToken, fetchFn = fetch) {
    this.accessToken = accessToken;
    this.fetchFn = fetchFn;
  }

  async request(url, options = {}) {
    const res = await this.fetchFn(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      const msg = (json.error && json.error.message) || text || `HTTP ${res.status}`;
      throw new Error(`Google Sheets API error: ${msg}`);
    }
    return json;
  }

  async createSpreadsheet(title, sheetNames) {
    return this.request('https://sheets.googleapis.com/v4/spreadsheets', {
      method: 'POST',
      body: JSON.stringify({
        properties: { title },
        sheets: sheetNames.map((s) => ({ properties: { title: s } }))
      })
    });
  }

  async getSpreadsheet(spreadsheetId) {
    return this.request(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`);
  }

  async addSheets(spreadsheetId, titles) {
    return this.request(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({
        requests: titles.map((t) => ({ addSheet: { properties: { title: t } } }))
      })
    });
  }

  async getValues(spreadsheetId, range) {
    const data = await this.request(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
    );
    return data.values || [];
  }

  async updateValues(spreadsheetId, range, values) {
    return this.request(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
      {
        method: 'PUT',
        body: JSON.stringify({ values })
      }
    );
  }

  async appendValues(spreadsheetId, range, values) {
    return this.request(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        body: JSON.stringify({ values })
      }
    );
  }

  async batchUpdateValues(spreadsheetId, data) {
    return this.request(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data
        })
      }
    );
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isQuotaError(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  return (
    msg.includes('quota exceeded') ||
    msg.includes('write requests') ||
    msg.includes('rate limit') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted')
  );
}

async function withQuotaRetry(fn, { retryDelaysMs = [15000, 30000, 45000, 60000], onStatus } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (!isQuotaError(err) || attempt >= retryDelaysMs.length) {
        throw err;
      }
      const waitMs = retryDelaysMs[attempt];
      attempt += 1;
      if (onStatus) {
        onStatus(`Google Sheets write limit reached. Waiting ${Math.round(waitMs / 1000)}s before resuming (attempt ${attempt}/${retryDelaysMs.length})...`);
      }
      await sleep(waitMs);
    }
  }
}

function resetSyncStateForWorkbookSwitch(db) {
  runInTransaction(db, () => {
    for (const schema of SHEET_SCHEMAS) {
      db.prepare(`UPDATE ${schema.table} SET sync_status = 'pending', last_synced_version = 0, last_synced_hash = ''`).run();
    }
    db.prepare('DELETE FROM sync_conflicts').run();
  });
}

async function createAndLinkWorkbook(db, sessionUser, { title, safeStorage, fetchFn = fetch }) {
  const actor = requireAdmin(sessionUser);
  const cleanTitle = String(title || '').trim() || `${getSetting(db, 'supermarket_name', 'Supermarket')} - Attendance & Salary`;
  const accessToken = await getValidAccessToken(db, safeStorage, fetchFn);
  const transport = new GoogleSheetsHttpTransport(accessToken, fetchFn);

  const created = await transport.createSpreadsheet(
    cleanTitle,
    SHEET_SCHEMAS.map((s) => s.sheetName)
  );
  const spreadsheetId = created.spreadsheetId;

  const headerUpdates = SHEET_SCHEMAS.map((schema) => ({
    range: `${schema.sheetName}!A1:${columnIndexToLetter(schema.columns.length)}1`,
    values: [schema.columns]
  }));
  await transport.batchUpdateValues(spreadsheetId, headerUpdates);

  const previousId = getSetting(db, 'google_spreadsheet_id', '');
  setSetting(db, 'google_spreadsheet_id', spreadsheetId);
  setSetting(db, 'google_spreadsheet_title', cleanTitle);
  if (previousId && previousId !== spreadsheetId) {
    resetSyncStateForWorkbookSwitch(db);
  }

  recordAudit(db, {
    actor,
    action: 'CREATE',
    entityType: 'sync_workbook',
    entityId: spreadsheetId,
    summary: `Created and linked Google Sheets workbook "${cleanTitle}" (${spreadsheetId})`
  });

  return { spreadsheetId, title: cleanTitle };
}

async function linkExistingWorkbook(db, sessionUser, { spreadsheetIdOrUrl, safeStorage, fetchFn = fetch }) {
  const actor = requireAdmin(sessionUser);
  const spreadsheetId = extractSpreadsheetId(String(spreadsheetIdOrUrl || '').trim());
  if (!spreadsheetId) throw new ValidationError('Please enter a valid Google Spreadsheet ID or URL.');

  const accessToken = await getValidAccessToken(db, safeStorage, fetchFn);
  const transport = new GoogleSheetsHttpTransport(accessToken, fetchFn);

  const meta = await transport.getSpreadsheet(spreadsheetId);
  const title = (meta.properties && meta.properties.title) || spreadsheetId;
  const existingTitles = new Set((meta.sheets || []).map((s) => s.properties && s.properties.title));
  const missing = SHEET_SCHEMAS.map((s) => s.sheetName).filter((name) => !existingTitles.has(name));

  if (missing.length > 0) {
    await transport.addSheets(spreadsheetId, missing);
  }

  for (const schema of SHEET_SCHEMAS) {
    const existingRows = await transport.getValues(spreadsheetId, `${schema.sheetName}!A1:Z1`);
    if (existingRows.length === 0) {
      const lastCol = columnIndexToLetter(schema.columns.length);
      await transport.updateValues(spreadsheetId, `${schema.sheetName}!A1:${lastCol}1`, [schema.columns]);
    }
  }

  const previousId = getSetting(db, 'google_spreadsheet_id', '');
  setSetting(db, 'google_spreadsheet_id', spreadsheetId);
  setSetting(db, 'google_spreadsheet_title', title);
  if (previousId && previousId !== spreadsheetId) {
    resetSyncStateForWorkbookSwitch(db);
  }

  recordAudit(db, {
    actor,
    action: 'UPDATE',
    entityType: 'sync_workbook',
    entityId: spreadsheetId,
    summary: `Linked existing Google Sheets workbook "${title}" (${spreadsheetId})`
  });

  return { spreadsheetId, title };
}

/**
 * Core idempotent bidirectional sync + multi-device conflict detection.
 * Accepts an injected transport so tests can verify idempotency and conflict detection offline!
 */
async function performSync(
  db,
  sessionUser,
  {
    transport,
    spreadsheetId,
    batchSize = 25,
    throttleMs = 1100,
    retryDelaysMs = [15000, 30000, 45000, 60000],
    onProgress = null
  }
) {
  requireAdmin(sessionUser);
  if (!spreadsheetId) {
    throw new ValidationError('No Google Sheets workbook is linked yet.');
  }

  const startedAt = nowIso();
  const logId = newId();
  let pushedCount = 0;
  let pulledCount = 0;
  let conflictCount = 0;
  const totalPendingAtStart = countPendingChanges(db);

  const emitProgress = (message) => {
    if (typeof onProgress === 'function') {
      onProgress({
        pushedCount,
        pulledCount,
        conflictCount,
        remainingPending: countPendingChanges(db),
        totalPendingAtStart,
        message
      });
    }
  };

  try {
    for (const schema of SHEET_SCHEMAS) {
      const lastCol = columnIndexToLetter(schema.columns.length);
      const readLastCol = columnIndexToLetter(Math.max(schema.columns.length, 26));
      emitProgress(`Checking ${schema.sheetName}...`);
      const sheetRows = await withQuotaRetry(
        () => transport.getValues(spreadsheetId, `${schema.sheetName}!A1:${readLastCol}`),
        { retryDelaysMs, onStatus: emitProgress }
      );

      // Ensure header exists
      if (sheetRows.length === 0) {
        await withQuotaRetry(
          () => transport.updateValues(spreadsheetId, `${schema.sheetName}!A1:${lastCol}1`, [schema.columns]),
          { retryDelaysMs, onStatus: emitProgress }
        );
        sheetRows.push([...schema.columns]);
      }

      const remoteHeader = sheetRows[0] || schema.columns;
      const headerNeedsUpgrade =
        remoteHeader.length !== schema.columns.length ||
        schema.columns.some((col, idx) => String(remoteHeader[idx] || '').trim() !== col);

      // Map remote rows by UUID using header-aware column lookup
      const remoteById = new Map();
      const parsedRemoteEntries = [];
      for (let i = 1; i < sheetRows.length; i++) {
        const vals = sheetRows[i];
        if (!vals || !vals[0]) continue;
        const obj = rowToBusinessObject(schema, vals, remoteHeader);
        const entry = {
          rowNumber: i + 1,
          obj,
          hash: computeSchemaHash(schema, obj)
        };
        remoteById.set(obj.id, entry);
        parsedRemoteEntries.push(entry);
      }

      const deletedRows = db.prepare('SELECT entity_id FROM deleted_records WHERE entity_type = ?').all(schema.entityType);
      const deletedSet = new Set(deletedRows.map((r) => r.entity_id));
      const keptEntries = deletedSet.size > 0
        ? parsedRemoteEntries.filter((entry) => !deletedSet.has(entry.obj.id))
        : parsedRemoteEntries;
      const remoteRemovedCount = parsedRemoteEntries.length - keptEntries.length;

      // Upgrade older sheet headers or remove permanently deleted rows cleanly in one call
      if (headerNeedsUpgrade || remoteRemovedCount > 0) {
        const cleanRows = [
          [...schema.columns],
          ...keptEntries.map((entry) => dbRowToSheetValues(schema, entry.obj))
        ];
        const blankPadCount = Math.max(0, sheetRows.length - cleanRows.length);
        const paddedRows =
          blankPadCount > 0
            ? [...cleanRows, ...Array.from({ length: blankPadCount }, () => Array(schema.columns.length).fill(''))]
            : cleanRows;
        await withQuotaRetry(
          () =>
            transport.updateValues(
              spreadsheetId,
              `${schema.sheetName}!A1:${lastCol}${paddedRows.length}`,
              paddedRows
            ),
          { retryDelaysMs, onStatus: emitProgress }
        );
        sheetRows.length = 0;
        sheetRows.push(...cleanRows);
        remoteById.clear();
        for (let i = 1; i < cleanRows.length; i++) {
          const obj = rowToBusinessObject(schema, cleanRows[i], schema.columns);
          remoteById.set(obj.id, {
            rowNumber: i + 1,
            obj,
            hash: computeSchemaHash(schema, obj)
          });
        }
        if (remoteRemovedCount > 0) {
          pushedCount += remoteRemovedCount;
        }
      }

      if (deletedSet.size > 0) {
        db.prepare('DELETE FROM deleted_records WHERE entity_type = ?').run(schema.entityType);
      }

      const localRows = db.prepare(`SELECT * FROM ${schema.table}`).all();
      const localById = new Map(localRows.map((r) => [r.id, r]));

      // Verify foreign-key user refs when pulling rows created on another device/install
      let fallbackUserId = '';
      if (['attendance', 'salary_adjustments', 'salary_payments'].includes(schema.table)) {
        const anyAdmin = db.prepare("SELECT id FROM users ORDER BY created_at ASC LIMIT 1").get();
        fallbackUserId = anyAdmin ? anyAdmin.id : '';
      }
      const sanitizeRemoteForLocal = (remoteObj) => {
        if (!fallbackUserId) return remoteObj;
        const copy = { ...remoteObj };
        if (copy.created_by && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(copy.created_by)) {
          copy.created_by = fallbackUserId;
        }
        if (copy.updated_by && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(copy.updated_by)) {
          copy.updated_by = fallbackUserId;
        }
        return copy;
      };

      // 1) Inspect remote rows for new pulls, remote updates, or conflicts
      for (const [id, remote] of remoteById.entries()) {
        const local = localById.get(id);
        if (!local) {
          if (schema.table === 'attendance') {
            const natDup = db
              .prepare('SELECT * FROM attendance WHERE employee_id = ? AND attendance_date = ?')
              .get(remote.obj.employee_id, remote.obj.attendance_date);
            if (natDup) {
              flagConflict(db, schema.entityType, natDup.id, natDup, remote.obj);
              db.prepare(`UPDATE attendance SET sync_status = 'conflict' WHERE id = ?`).run(natDup.id);
              conflictCount += 1;
              continue;
            }
          }
          const safeObj = sanitizeRemoteForLocal(remote.obj);
          insertPulledRow(db, schema, safeObj, remote.hash);
          localById.set(id, { ...safeObj, sync_status: 'synced', last_synced_hash: remote.hash });
          pulledCount += 1;
          continue;
        }

        const localHash = computeSchemaHash(schema, local);
        const sameSyncedVersion =
          Number(local.last_synced_version || 0) > 0 &&
          Number(remote.obj.version) === Number(local.last_synced_version) &&
          (!remote.obj.updated_by_device ||
            !local.updated_by_device ||
            remote.obj.updated_by_device === local.updated_by_device);

        if (local.sync_status === 'conflict') {
          // Auto-recover false conflicts caused solely by schema column upgrades (e.g. adding deactivated_at)
          if (sameSyncedVersion) {
            db.prepare(`UPDATE ${schema.table} SET sync_status = 'pending' WHERE id = ?`).run(local.id);
            db.prepare(
              "UPDATE sync_conflicts SET status = 'resolved_local', resolved_by = 'system', resolved_at = ? WHERE entity_type = ? AND entity_id = ? AND status = 'open'"
            ).run(nowIso(), schema.entityType, local.id);
          } else {
            continue;
          }
        }

        if (local.sync_status === 'synced') {
          if (sameSyncedVersion) {
            // Same version already synced; refresh hash cleanly if schema columns changed
            if (remote.hash !== local.last_synced_hash && remote.hash === localHash) {
              db.prepare(`UPDATE ${schema.table} SET last_synced_hash = ? WHERE id = ?`).run(remote.hash, local.id);
            }
          } else if (remote.hash !== local.last_synced_hash && remote.hash !== localHash) {
            updatePulledRow(db, schema, sanitizeRemoteForLocal(remote.obj), remote.hash);
            pulledCount += 1;
          }
        } else if (local.sync_status === 'pending' || local.sync_status === 'conflict') {
          if (
            schema.table === 'salary_rules' &&
            local.id === 'default-salary-rule' &&
            Number(local.version) === 1 &&
            Number(local.rules_reviewed) === 0 &&
            !local.last_synced_hash
          ) {
            updatePulledRow(db, schema, sanitizeRemoteForLocal(remote.obj), remote.hash);
            pulledCount += 1;
            continue;
          }

          const remoteChanged = sameSyncedVersion
            ? false
            : local.last_synced_hash
              ? remote.hash !== local.last_synced_hash && remote.hash !== localHash
              : remote.hash !== localHash;

          if (remoteChanged) {
            flagConflict(db, schema.entityType, local.id, local, remote.obj);
            db.prepare(`UPDATE ${schema.table} SET sync_status = 'conflict' WHERE id = ?`).run(local.id);
            conflictCount += 1;
          }
        }
      }

      // 2) Push local pending rows in throttled batches (never duplicate existing UUIDs)
      const pendingRows = db.prepare(`SELECT * FROM ${schema.table} WHERE sync_status = 'pending'`).all();
      const toUpdate = [];
      const toAppend = [];

      for (const local of pendingRows) {
        const fresh = db.prepare(`SELECT * FROM ${schema.table} WHERE id = ?`).get(local.id);
        if (!fresh || fresh.sync_status !== 'pending') continue;

        const values = dbRowToSheetValues(schema, fresh);
        const existingRemote = remoteById.get(fresh.id);
        const localHash = computeSchemaHash(schema, fresh);

        if (existingRemote) {
          toUpdate.push({
            fresh,
            localHash,
            range: `${schema.sheetName}!A${existingRemote.rowNumber}:${lastCol}${existingRemote.rowNumber}`,
            values
          });
        } else {
          toAppend.push({ fresh, localHash, values });
        }
      }

      const markSyncedStmt = db.prepare(`
        UPDATE ${schema.table}
        SET sync_status = 'synced', last_synced_version = ?, last_synced_hash = ?
        WHERE id = ?
      `);

      // Batch updates in chunks of `batchSize`
      for (let i = 0; i < toUpdate.length; i += batchSize) {
        const chunk = toUpdate.slice(i, i + batchSize);
        emitProgress(`Updating ${schema.sheetName} (${chunk.length} row(s))...`);
        await withQuotaRetry(
          async () => {
            if (typeof transport.batchUpdateValues === 'function') {
              await transport.batchUpdateValues(
                spreadsheetId,
                chunk.map((item) => ({ range: item.range, values: [item.values] }))
              );
            } else {
              for (const item of chunk) {
                await transport.updateValues(spreadsheetId, item.range, [item.values]);
              }
            }
          },
          { retryDelaysMs, onStatus: emitProgress }
        );

        runInTransaction(db, () => {
          for (const item of chunk) {
            markSyncedStmt.run(item.fresh.version, item.localHash, item.fresh.id);
          }
        });
        pushedCount += chunk.length;
        emitProgress(`Synced ${pushedCount} record(s)...`);
        if (throttleMs > 0 && (i + batchSize < toUpdate.length || toAppend.length > 0)) {
          await sleep(throttleMs);
        }
      }

      // Batch appends in chunks of `batchSize`
      for (let i = 0; i < toAppend.length; i += batchSize) {
        const chunk = toAppend.slice(i, i + batchSize);
        emitProgress(`Uploading ${schema.sheetName} (${chunk.length} row(s))...`);
        await withQuotaRetry(
          () =>
            transport.appendValues(
              spreadsheetId,
              `${schema.sheetName}!A:${lastCol}`,
              chunk.map((item) => item.values)
            ),
          { retryDelaysMs, onStatus: emitProgress }
        );

        runInTransaction(db, () => {
          for (const item of chunk) {
            const nextRowNum = Math.max(2, sheetRows.length + 1);
            sheetRows.push(item.values);
            remoteById.set(item.fresh.id, { rowNumber: nextRowNum, obj: item.fresh, hash: item.localHash });
            markSyncedStmt.run(item.fresh.version, item.localHash, item.fresh.id);
          }
        });
        pushedCount += chunk.length;
        emitProgress(`Synced ${pushedCount} record(s)...`);
        if (throttleMs > 0 && i + batchSize < toAppend.length) {
          await sleep(throttleMs);
        }
      }
    }

    const finishedAt = nowIso();
    const status = conflictCount > 0 ? 'partial_conflict' : 'success';
    const message =
      conflictCount > 0
        ? `Synced ${pushedCount} pushed, ${pulledCount} pulled, ${conflictCount} conflict(s) flagged for review.`
        : `Sync complete: ${pushedCount} pushed, ${pulledCount} pulled.`;

    db.prepare(`
      INSERT INTO sync_logs (id, started_at, finished_at, status, pushed_count, pulled_count, conflict_count, message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(logId, startedAt, finishedAt, status, pushedCount, pulledCount, conflictCount, message);

    setSetting(db, 'last_sync_at', finishedAt);
    setSetting(db, 'last_sync_status', status);
    setSetting(db, 'last_sync_error', '');

    return { status, pushedCount, pulledCount, conflictCount, message };
  } catch (err) {
    const finishedAt = nowIso();
    db.prepare(`
      INSERT INTO sync_logs (id, started_at, finished_at, status, pushed_count, pulled_count, conflict_count, message)
      VALUES (?, ?, ?, 'error', ?, ?, ?, ?)
    `).run(logId, startedAt, finishedAt, pushedCount, pulledCount, conflictCount, err.message);

    setSetting(db, 'last_sync_status', 'error');
    setSetting(db, 'last_sync_error', err.message);
    throw err;
  }
}

function insertPulledRow(db, schema, obj, remoteHash) {
  const cols = [...schema.columns, 'sync_status', 'last_synced_version', 'last_synced_hash'];
  const placeholders = cols.map(() => '?').join(', ');
  const values = [...schema.columns.map((c) => obj[c]), 'synced', obj.version || 1, remoteHash];
  db.prepare(`INSERT INTO ${schema.table} (${cols.join(', ')}) VALUES (${placeholders})`).run(...values);
}

function updatePulledRow(db, schema, obj, remoteHash) {
  const mutableCols = schema.columns.filter((c) => c !== 'id');
  const sets = [...mutableCols.map((c) => `${c} = ?`), "sync_status = 'synced'", 'last_synced_version = ?', 'last_synced_hash = ?'];
  const values = [...mutableCols.map((c) => obj[c]), obj.version || 1, remoteHash, obj.id];
  db.prepare(`UPDATE ${schema.table} SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

function flagConflict(db, entityType, entityId, localObj, remoteObj) {
  const existingOpen = db
    .prepare("SELECT id FROM sync_conflicts WHERE entity_type = ? AND entity_id = ? AND status = 'open'")
    .get(entityType, entityId);

  if (existingOpen) {
    db.prepare(`
      UPDATE sync_conflicts
      SET local_version = ?, remote_version = ?, local_snapshot = ?, remote_snapshot = ?, detected_at = ?
      WHERE id = ?
    `).run(
      localObj.version || 1,
      remoteObj.version || 1,
      JSON.stringify(localObj),
      JSON.stringify(remoteObj),
      nowIso(),
      existingOpen.id
    );
    return;
  }

  db.prepare(`
    INSERT INTO sync_conflicts (
      id, entity_type, entity_id, local_version, remote_version,
      local_snapshot, remote_snapshot, detected_at, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')
  `).run(
    newId(),
    entityType,
    entityId,
    localObj.version || 1,
    remoteObj.version || 1,
    JSON.stringify(localObj),
    JSON.stringify(remoteObj),
    nowIso()
  );
}

function resolveConflict(db, sessionUser, { conflictId, resolution }) {
  const actor = requireAdmin(sessionUser);
  if (!['local', 'remote'].includes(resolution)) {
    throw new ValidationError('Resolution must be "local" or "remote".');
  }
  const conflict = db.prepare('SELECT * FROM sync_conflicts WHERE id = ?').get(conflictId);
  if (!conflict || conflict.status !== 'open') {
    throw new ValidationError('Open conflict record not found.');
  }

  const schema = SHEET_SCHEMAS.find((s) => s.entityType === conflict.entity_type);
  if (!schema) throw new ValidationError(`Unsupported entity type: ${conflict.entity_type}`);

  const localSnap = JSON.parse(conflict.local_snapshot);
  const remoteSnap = JSON.parse(conflict.remote_snapshot);
  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    if (resolution === 'local') {
      const nextVersion = Math.max(Number(localSnap.version || 1), Number(remoteSnap.version || 1)) + 1;
      db.prepare(`
        UPDATE ${schema.table}
        SET sync_status = 'pending', version = ?, updated_by_device = ?, updated_at = ?
        WHERE id = ?
      `).run(nextVersion, deviceId, ts, conflict.entity_id);
    } else {
      const remoteHash = computeSchemaHash(schema, remoteSnap);
      const mutableCols = schema.columns.filter((c) => c !== 'id');
      const sets = [
        ...mutableCols.map((c) => `${c} = ?`),
        "sync_status = 'synced'",
        'last_synced_version = ?',
        'last_synced_hash = ?'
      ];
      const vals = [...mutableCols.map((c) => remoteSnap[c]), remoteSnap.version || 1, remoteHash, conflict.entity_id];
      db.prepare(`UPDATE ${schema.table} SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    }

    db.prepare(`
      UPDATE sync_conflicts
      SET status = ?, resolved_by = ?, resolved_at = ?
      WHERE id = ?
    `).run(resolution === 'local' ? 'resolved_local' : 'resolved_remote', actor.username, ts, conflict.id);

    recordAudit(db, {
      actor,
      action: 'CONFLICT_RESOLVED',
      entityType: conflict.entity_type,
      entityId: conflict.entity_id,
      summary: `Resolved sync conflict on ${conflict.entity_type} (${conflict.entity_id}) using ${resolution} version`,
      before: localSnap,
      after: resolution === 'local' ? localSnap : remoteSnap
    });

    return { ok: true };
  });
}

async function syncWithGoogleSheets(db, sessionUser, { safeStorage, fetchFn = fetch, onProgress = null }) {
  requireAdmin(sessionUser);
  const spreadsheetId = getSetting(db, 'google_spreadsheet_id', '').trim();
  if (!spreadsheetId) {
    throw new ValidationError('Please create or link a Google Sheets workbook first.');
  }
  const accessToken = await getValidAccessToken(db, safeStorage, fetchFn);
  const transport = new GoogleSheetsHttpTransport(accessToken, fetchFn);
  return performSync(db, sessionUser, { transport, spreadsheetId, onProgress });
}

module.exports = {
  GOOGLE_SCOPES,
  SHEET_SCHEMAS,
  GoogleSheetsHttpTransport,
  computeSchemaHash,
  getSyncOverview,
  saveGoogleConfig,
  clearGoogleConnection,
  startGoogleOAuthFlow,
  createAndLinkWorkbook,
  linkExistingWorkbook,
  performSync,
  resolveConflict,
  syncWithGoogleSheets
};
