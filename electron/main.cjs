const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, net } = require('electron');

const dbSvc = require('./services/db.cjs');
const authSvc = require('./services/auth.cjs');
const auditSvc = require('./services/audit.cjs');
const branchSvc = require('./services/branches.cjs');
const empSvc = require('./services/employees.cjs');
const attSvc = require('./services/attendance.cjs');
const salarySvc = require('./services/salary.cjs');
const reportSvc = require('./services/reports.cjs');
const syncSvc = require('./services/googleSheets.cjs');
const demoSvc = require('./services/demoData.cjs');

let mainWindow = null;
let db = null;
let sessionUser = null;

function wrapHandler(fn) {
  return async (_event, payload) => {
    try {
      const data = await fn(payload);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: err.message || 'Unexpected error occurred.',
        code: err.statusCode || 500
      };
    }
  };
}

function getEffectiveOnline(clientOnlineHint) {
  const netOnline = typeof net?.isOnline === 'function' ? net.isOnline() : true;
  if (clientOnlineHint === false) return false;
  return netOnline;
}

function registerIpcHandlers() {
  ipcMain.handle(
    'auth:status',
    wrapHandler(() => {
      if (sessionUser) {
        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(sessionUser.id);
        sessionUser = row && row.status === 'active' && row.role === 'admin' ? authSvc.sanitizeUser(row) : null;
      }
      const settings = dbSvc.getAllSettings(db);
      return {
        hasUsers: authSvc.hasAnyUsers(db),
        sessionUser,
        publicSettings: {
          supermarket_name: settings.supermarket_name || 'Mabrook Supermarket',
          currency_code: settings.currency_code || 'AED',
          currency_symbol: settings.currency_symbol || 'AED ',
          demo_data_loaded: settings.demo_data_loaded === '1'
        }
      };
    })
  );

  ipcMain.handle(
    'auth:createInitialAdmin',
    wrapHandler((payload) => {
      const user = authSvc.createInitialAdmin(db, payload);
      sessionUser = user;
      return user;
    })
  );

  ipcMain.handle(
    'auth:login',
    wrapHandler((payload) => {
      const user = authSvc.authenticateUser(db, payload);
      sessionUser = user;
      return user;
    })
  );

  ipcMain.handle(
    'auth:logout',
    wrapHandler(() => {
      sessionUser = null;
      return { ok: true };
    })
  );

  ipcMain.handle(
    'dashboard:summary',
    wrapHandler(() => {
      const user = authSvc.requireSignedIn(sessionUser);
      const today = new Date().toISOString().slice(0, 10);
      const branches = branchSvc.listBranches(db, user, { includeInactive: false });
      const branchIds = branches.map((b) => b.id);

      let totalEmployees = 0;
      let recordedToday = 0;
      let presentToday = 0;
      let absentToday = 0;
      let lateToday = 0;
      const unrecordedBranchesToday = [];

      for (const b of branches) {
        const empCount = db
          .prepare("SELECT COUNT(*) AS cnt FROM employees WHERE branch_id = ? AND status = 'active'")
          .get(b.id).cnt;
        const attRows = db
          .prepare('SELECT status FROM attendance WHERE branch_id = ? AND attendance_date = ?')
          .all(b.id, today);

        totalEmployees += empCount;
        recordedToday += attRows.length;
        for (const r of attRows) {
          if (r.status === 'Present') presentToday += 1;
          else if (r.status === 'Absent') absentToday += 1;
          else if (r.status === 'Late') lateToday += 1;
        }
        if (empCount > 0 && attRows.length < empCount) {
          unrecordedBranchesToday.push({
            branch_id: b.id,
            branch_name: b.name,
            recorded: attRows.length,
            total: empCount
          });
        }
      }

      const pendingSync = dbSvc.countPendingChanges(db);
      const openConflicts = dbSvc.countOpenConflicts(db);
      const rule = db.prepare('SELECT rules_reviewed FROM salary_rules WHERE is_active = 1 LIMIT 1').get();

      return {
        today,
        branchCount: branchIds.length,
        totalEmployees,
        recordedToday,
        presentToday,
        absentToday,
        lateToday,
        unrecordedBranchesToday,
        pendingSync,
        openConflicts,
        rulesReviewed: rule ? Boolean(rule.rules_reviewed) : true
      };
    })
  );

  // Branches
  ipcMain.handle('branches:list', wrapHandler((opts) => branchSvc.listBranches(db, sessionUser, opts)));
  ipcMain.handle('branches:create', wrapHandler((payload) => branchSvc.createBranch(db, sessionUser, payload)));
  ipcMain.handle('branches:update', wrapHandler((payload) => branchSvc.updateBranch(db, sessionUser, payload)));
  ipcMain.handle('branches:delete', wrapHandler((payload) => branchSvc.deleteBranch(db, sessionUser, payload)));
  ipcMain.handle('branches:attemptDelete', wrapHandler(() => branchSvc.deleteBranchGuard()));

  // Administrator profile update
  ipcMain.handle(
    'users:update',
    wrapHandler((payload) => {
      const updated = authSvc.updateUser(db, sessionUser, payload);
      sessionUser = updated;
      return updated;
    })
  );

  // Employees
  ipcMain.handle('employees:list', wrapHandler((filters) => empSvc.listEmployees(db, sessionUser, filters)));
  ipcMain.handle('employees:create', wrapHandler((payload) => empSvc.createEmployee(db, sessionUser, payload)));
  ipcMain.handle('employees:update', wrapHandler((payload) => empSvc.updateEmployee(db, sessionUser, payload)));
  ipcMain.handle('employees:delete', wrapHandler((payload) => empSvc.deleteEmployee(db, sessionUser, payload)));
  ipcMain.handle('employees:attemptDelete', wrapHandler(() => empSvc.deleteEmployeeGuard()));

  // Attendance
  ipcMain.handle('attendance:getSheet', wrapHandler((payload) => attSvc.getBranchDateSheet(db, sessionUser, payload)));
  ipcMain.handle('attendance:saveBulk', wrapHandler((payload) => attSvc.saveBulkAttendance(db, sessionUser, payload)));
  ipcMain.handle('attendance:correct', wrapHandler((payload) => attSvc.correctAttendanceRecord(db, sessionUser, payload)));
  ipcMain.handle('attendance:history', wrapHandler((filters) => attSvc.queryAttendanceHistory(db, sessionUser, filters)));

  // Salary
  ipcMain.handle('salary:getRule', wrapHandler(() => salarySvc.getActiveSalaryRule(db, sessionUser)));
  ipcMain.handle('salary:updateRule', wrapHandler((payload) => salarySvc.updateSalaryRule(db, sessionUser, payload)));
  ipcMain.handle('salary:calculate', wrapHandler((payload) => salarySvc.calculateSalariesForPeriod(db, sessionUser, payload)));
  ipcMain.handle('salary:addAdjustment', wrapHandler((payload) => salarySvc.addSalaryAdjustment(db, sessionUser, payload)));
  ipcMain.handle('salary:addPayment', wrapHandler((payload) => salarySvc.addSalaryPayment(db, sessionUser, payload)));
  ipcMain.handle('salary:listPaymentsAdjustments', wrapHandler((filters) => salarySvc.listPaymentsAndAdjustments(db, sessionUser, filters)));

  // Reports & Export
  ipcMain.handle('reports:preview', wrapHandler((payload) => reportSvc.buildReportData(db, sessionUser, payload)));

  ipcMain.handle(
    'reports:exportPdf',
    wrapHandler(async (payload) => {
      const report = reportSvc.buildReportData(db, sessionUser, payload);
      const branchSlug = String(report.meta.branchLabel || 'All_Branches').replace(/[^a-zA-Z0-9_-]+/g, '_');
      const baseName = `Attendance_Salary_${branchSlug}_${report.meta.periodStart}_to_${report.meta.periodEnd}`;

      const pdfDir = app.isPackaged
        ? path.join(app.getPath('documents'), 'details_in_pdf')
        : path.join(__dirname, '..', 'details_in_pdf');
      if (!fs.existsSync(pdfDir)) {
        fs.mkdirSync(pdfDir, { recursive: true });
      }

      let targetPath = path.join(pdfDir, `${baseName}.pdf`);
      let counter = 2;
      while (fs.existsSync(targetPath)) {
        targetPath = path.join(pdfDir, `${baseName}_${counter}.pdf`);
        counter += 1;
      }

      const html = reportSvc.buildPrintHtml(report);

      const printWin = new BrowserWindow({
        show: false,
        width: 1000,
        height: 800,
        webPreferences: {
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true
        }
      });

      try {
        await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const pdfBuffer = await printWin.webContents.printToPDF({
          printBackground: true,
          landscape: false,
          pageSize: 'A4',
          displayHeaderFooter: true,
          headerTemplate: `<div style="font-size:8px;color:#64748b;width:100%;padding:0 12mm;display:flex;justify-content:space-between;"><span>${report.meta.supermarketName}</span><span>${report.meta.periodStart} to ${report.meta.periodEnd}</span></div>`,
          footerTemplate: `<div style="font-size:8px;color:#64748b;width:100%;padding:0 12mm;display:flex;justify-content:space-between;"><span>Generated ${new Date().toLocaleDateString()}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`
        });
        fs.writeFileSync(targetPath, pdfBuffer);
      } finally {
        if (!printWin.isDestroyed()) printWin.close();
      }

      return { canceled: false, filePath: targetPath };
    })
  );

  ipcMain.handle(
    'reports:exportXlsx',
    wrapHandler(async (payload) => {
      const report = reportSvc.buildReportData(db, sessionUser, payload);
      const branchSlug = String(report.meta.branchLabel || 'All_Branches').replace(/[^a-zA-Z0-9_-]+/g, '_');
      const defaultName = `Attendance_Salary_${branchSlug}_${report.meta.periodStart}_to_${report.meta.periodEnd}.xlsx`;
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Export Excel Workbook (.xlsx)',
        defaultPath: path.join(app.getPath('documents'), defaultName),
        filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }]
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      await reportSvc.exportReportToXlsx(report, res.filePath);
      return { canceled: false, filePath: res.filePath };
    })
  );

  ipcMain.handle(
    'reports:openFile',
    wrapHandler(async (filePath) => {
      if (filePath && fs.existsSync(filePath)) {
        await shell.openPath(filePath);
      }
      return { ok: true };
    })
  );

  // Sync
  ipcMain.handle(
    'sync:overview',
    wrapHandler((payload) => {
      authSvc.requireSignedIn(sessionUser);
      const isOnline = getEffectiveOnline(payload && payload.isOnline);
      if (sessionUser.role !== 'admin') {
        const overview = syncSvc.getSyncOverview(db, isOnline);
        return {
          isOnline: overview.isOnline,
          stateLabel: overview.stateLabel,
          pendingCount: overview.pendingCount,
          openConflictCount: overview.openConflictCount,
          lastSyncAt: overview.lastSyncAt
        };
      }
      return syncSvc.getSyncOverview(db, isOnline);
    })
  );

  ipcMain.handle('sync:saveConfig', wrapHandler((payload) => syncSvc.saveGoogleConfig(db, sessionUser, payload)));
  ipcMain.handle(
    'sync:connectGoogle',
    wrapHandler(() =>
      syncSvc.startGoogleOAuthFlow(db, sessionUser, {
        safeStorage,
        openExternal: (url) => shell.openExternal(url)
      })
    )
  );
  ipcMain.handle('sync:disconnectGoogle', wrapHandler(() => syncSvc.clearGoogleConnection(db, sessionUser)));
  ipcMain.handle(
    'sync:createWorkbook',
    wrapHandler((payload) => syncSvc.createAndLinkWorkbook(db, sessionUser, { ...payload, safeStorage }))
  );
  ipcMain.handle(
    'sync:linkWorkbook',
    wrapHandler((payload) => syncSvc.linkExistingWorkbook(db, sessionUser, { ...payload, safeStorage }))
  );
  ipcMain.handle(
    'sync:runNow',
    wrapHandler(async (payload) => {
      if (!getEffectiveOnline(payload && payload.isOnline)) {
        throw new Error('Computer appears to be offline. Changes remain safely queued locally.');
      }
      return syncSvc.syncWithGoogleSheets(db, sessionUser, {
        safeStorage,
        onProgress: (info) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('sync:progress', info);
          }
        }
      });
    })
  );
  ipcMain.handle('sync:resolveConflict', wrapHandler((payload) => syncSvc.resolveConflict(db, sessionUser, payload)));

  // Settings & Audit & Backup
  ipcMain.handle(
    'settings:get',
    wrapHandler(() => {
      authSvc.requireAdmin(sessionUser);
      return {
        ...dbSvc.getAllSettings(db),
        dbPath: path.join(app.getPath('userData'), 'attendance.db')
      };
    })
  );

  ipcMain.handle(
    'settings:update',
    wrapHandler((payload) => {
      const actor = authSvc.requireAdmin(sessionUser);
      if (payload.supermarketName !== undefined) {
        const name = String(payload.supermarketName).trim();
        if (!name) throw new authSvc.ValidationError('Supermarket name cannot be empty.');
        dbSvc.setSetting(db, 'supermarket_name', name);
      }
      if (payload.currencyCode !== undefined) {
        dbSvc.setSetting(db, 'currency_code', String(payload.currencyCode).trim().toUpperCase() || 'AED');
      }
      if (payload.currencySymbol !== undefined) {
        const rawSym = String(payload.currencySymbol);
        dbSvc.setSetting(db, 'currency_symbol', rawSym.trim() ? rawSym.trimStart() : 'AED ');
      }
      auditSvc.recordAudit(db, {
        actor,
        action: 'UPDATE',
        entityType: 'settings',
        entityId: 'app_settings',
        summary: `Updated supermarket settings (${payload.supermarketName || ''}, ${payload.currencyCode || ''})`
      });
      return dbSvc.getAllSettings(db);
    })
  );

  ipcMain.handle(
    'settings:backup',
    wrapHandler(async () => {
      const actor = authSvc.requireAdmin(sessionUser);
      const stamp = new Date().toISOString().slice(0, 10);
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Save Local Data Backup',
        defaultPath: path.join(app.getPath('documents'), `Supermarket_Attendance_Backup_${stamp}.json`),
        filters: [{ name: 'Backup JSON', extensions: ['json'] }]
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      const backup = dbSvc.exportFullBackup(db);
      fs.writeFileSync(res.filePath, JSON.stringify(backup, null, 2), 'utf8');
      auditSvc.recordAudit(db, {
        actor,
        action: 'BACKUP',
        entityType: 'database',
        entityId: 'local_backup',
        summary: `Exported local JSON backup to ${path.basename(res.filePath)}`
      });
      return { canceled: false, filePath: res.filePath };
    })
  );

  ipcMain.handle(
    'settings:restore',
    wrapHandler(async () => {
      const actor = authSvc.requireAdmin(sessionUser);
      const res = await dialog.showOpenDialog(mainWindow, {
        title: 'Restore Local Data Backup',
        properties: ['openFile'],
        filters: [{ name: 'Backup JSON', extensions: ['json'] }]
      });
      if (res.canceled || !res.filePaths || res.filePaths.length === 0) return { canceled: true };
      const raw = fs.readFileSync(res.filePaths[0], 'utf8');
      const parsed = JSON.parse(raw);
      dbSvc.restoreFullBackup(db, parsed);
      auditSvc.recordAudit(db, {
        actor,
        action: 'RESTORE',
        entityType: 'database',
        entityId: 'local_restore',
        summary: `Restored database from backup file ${path.basename(res.filePaths[0])}`
      });
      return { canceled: false, filePath: res.filePaths[0] };
    })
  );

  ipcMain.handle('settings:loadDemo', wrapHandler(() => demoSvc.loadDemoData(db, sessionUser)));
  ipcMain.handle('settings:removeDemo', wrapHandler(() => demoSvc.removeDemoData(db, sessionUser)));
  ipcMain.handle(
    'audit:query',
    wrapHandler((filters) => {
      authSvc.requireAdmin(sessionUser);
      return auditSvc.queryAuditLogs(db, filters);
    })
  );
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: 'Supermarket Attendance & Salary Manager',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.setMenuBarVisibility(false);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

async function runSmokeTest() {
  const os = require('node:os');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elec-smoke-'));
  const tempDb = dbSvc.openDatabase(path.join(tempDir, 'smoke.db'));
  try {
    db = tempDb;
    registerIpcHandlers();
    const admin = authSvc.createInitialAdmin(tempDb, {
      username: 'smokeadmin',
      fullName: 'Smoke Admin',
      password: 'password123'
    });
    const report = reportSvc.buildReportData(tempDb, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-05'
    });
    const html = reportSvc.buildPrintHtml(report);

    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    // Wait briefly for React mount + initial IPC auth:status
    await new Promise((r) => setTimeout(r, 400));
    const check = await win.webContents.executeJavaScript(
      '({ title: document.title, rootLen: document.getElementById("root").innerHTML.length, hasApi: typeof window.api === "object" })'
    );

    const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    await pdfWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdfBuf = await pdfWin.webContents.printToPDF({ printBackground: true, displayHeaderFooter: true });

    console.log('Electron:', process.versions.electron, 'Node:', process.versions.node);
    console.log('UI check:', JSON.stringify(check), 'PDF bytes:', pdfBuf.length);
    if (!check.hasApi || check.rootLen < 50 || pdfBuf.length < 1000) {
      throw new Error('Smoke verification failed.');
    }
    pdfWin.close();
    win.close();
    console.log('ELECTRON_SMOKE_OK');
  } finally {
    try { tempDb.close(); } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
    app.exit(0);
  }
}

app.whenReady().then(() => {
  if (process.argv.includes('--smoke-test')) {
    runSmokeTest().catch((err) => {
      console.error(err);
      app.exit(1);
    });
    return;
  }

  const dbPath = path.join(app.getPath('userData'), 'attendance.db');
  db = dbSvc.openDatabase(dbPath);
  registerIpcHandlers();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (db) {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
  if (process.platform !== 'darwin') app.quit();
});
