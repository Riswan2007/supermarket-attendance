import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dbSvc = require('../electron/services/db.cjs');
const authSvc = require('../electron/services/auth.cjs');
const branchSvc = require('../electron/services/branches.cjs');
const empSvc = require('../electron/services/employees.cjs');
const attSvc = require('../electron/services/attendance.cjs');
const salarySvc = require('../electron/services/salary.cjs');
const reportSvc = require('../electron/services/reports.cjs');
const syncSvc = require('../electron/services/googleSheets.cjs');
const auditSvc = require('../electron/services/audit.cjs');

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = dbSvc.openDatabase(dbPath);
  return { db, dir, dbPath };
}

function createMockTransport({ failQuotaOnceOnAppend = false } = {}) {
  const sheets = new Map(); // sheetName -> 2D array
  let appendCalls = 0;
  let updateCalls = 0;
  let batchUpdateCalls = 0;
  let quotaFailuresRemaining = failQuotaOnceOnAppend ? 1 : 0;

  return {
    sheets,
    getStats() {
      return { appendCalls, updateCalls, batchUpdateCalls };
    },
    async getValues(_spreadsheetId, range) {
      const sheetName = range.split('!')[0];
      const rows = sheets.get(sheetName) || [];
      return rows.map((r) => [...r]);
    },
    async updateValues(_spreadsheetId, range, values) {
      updateCalls += 1;
      const [sheetName, cellRange] = range.split('!');
      if (!sheets.has(sheetName)) sheets.set(sheetName, []);
      const rows = sheets.get(sheetName);
      const startRowMatch = /^A(\d+)/.exec(cellRange);
      const startIdx = startRowMatch ? Number(startRowMatch[1]) - 1 : 0;
      values.forEach((v, offset) => {
        rows[startIdx + offset] = [...v];
      });
      return { updatedRows: values.length };
    },
    async batchUpdateValues(_spreadsheetId, data) {
      batchUpdateCalls += 1;
      for (const item of data) {
        const [sheetName, cellRange] = item.range.split('!');
        if (!sheets.has(sheetName)) sheets.set(sheetName, []);
        const rows = sheets.get(sheetName);
        const startRowMatch = /^A(\d+)/.exec(cellRange);
        const startIdx = startRowMatch ? Number(startRowMatch[1]) - 1 : 0;
        item.values.forEach((v, offset) => {
          rows[startIdx + offset] = [...v];
        });
      }
      return { totalUpdatedRows: data.length };
    },
    async appendValues(_spreadsheetId, range, values) {
      appendCalls += 1;
      if (quotaFailuresRemaining > 0 && appendCalls === 2) {
        quotaFailuresRemaining -= 1;
        throw new Error("Google Sheets API error: Quota exceeded for quota metric 'Write requests' and limit 'Write requests per minute per user'");
      }
      const sheetName = range.split('!')[0];
      if (!sheets.has(sheetName)) sheets.set(sheetName, []);
      const rows = sheets.get(sheetName);
      for (const v of values) rows.push([...v]);
      return { updates: { updatedRows: values.length } };
    }
  };
}

test('Single-admin access enforcement, duplicate attendance prevention, corrections, and deactivation guard', () => {
  const { db, dir } = createTempDb();
  try {
    assert.equal(authSvc.hasAnyUsers(db), false);
    const admin = authSvc.createInitialAdmin(db, {
      username: 'admin1',
      fullName: 'Main Admin',
      password: 'password123'
    });
    assert.equal(admin.role, 'admin');

    // Unauthenticated or non-admin calls are rejected
    assert.throws(() => branchSvc.listBranches(db, null), /Authentication required/);
    assert.throws(() => branchSvc.createBranch(db, { id: 'x', role: 'other' }, { code: 'BR3', name: 'Hack' }), /Administrator/);
    assert.throws(() => salarySvc.calculateSalariesForPeriod(db, null, { periodStart: '2026-12-01', periodEnd: '2026-12-05' }), /Authentication required/);

    const b1 = branchSvc.createBranch(db, admin, { code: 'BR1', name: 'Downtown' });
    const b2 = branchSvc.createBranch(db, admin, { code: 'BR2', name: 'Uptown' });

    const emp1 = empSvc.createEmployee(db, admin, {
      employeeCode: 'E01',
      fullName: 'Alice',
      jobTitle: 'Cashier',
      branchId: b1.id,
      startDate: '2026-01-01',
      salaryType: 'monthly',
      baseSalary: 2600
    });
    empSvc.createEmployee(db, admin, {
      employeeCode: 'E02',
      fullName: 'Bob',
      jobTitle: 'Clerk',
      branchId: b2.id,
      startDate: '2026-01-01',
      salaryType: 'daily',
      baseSalary: 50
    });

    // Admin records attendance for branch b1
    const res = attSvc.saveBulkAttendance(db, admin, {
      branchId: b1.id,
      date: '2026-12-05',
      entries: [{ employeeId: emp1.id, status: 'Present', checkIn: '08:00', checkOut: '16:30', note: 'On time' }]
    });
    assert.equal(res.createdCount, 1);

    // Duplicate entry on same date prevented
    assert.throws(
      () =>
        attSvc.saveBulkAttendance(db, admin, {
          branchId: b1.id,
          date: '2026-12-05',
          entries: [{ employeeId: emp1.id, status: 'Late' }]
        }),
      /Duplicate attendance prevented/
    );

    // Correction requires reason and logs audit entry
    const sheet = attSvc.getBranchDateSheet(db, admin, { branchId: b1.id, date: '2026-12-05' });
    const recId = sheet.rows[0].record.id;
    assert.throws(
      () => attSvc.correctAttendanceRecord(db, admin, { id: recId, status: 'Late', reason: '' }),
      /reason/i
    );
    attSvc.correctAttendanceRecord(db, admin, {
      id: recId,
      status: 'Late',
      checkIn: '08:45',
      checkOut: '17:00',
      reason: 'Traffic delay'
    });

    const logs = auditSvc.queryAuditLogs(db, { entityType: 'attendance' });
    assert.ok(logs.some((l) => l.action === 'CORRECTION' && l.reason === 'Traffic delay'));

    // Permanent deletion removes employee/branch locally, cascades children, and syncs deletion to Google Sheets
    assert.throws(() => branchSvc.deleteBranchGuard(), /Deactivate/);
    assert.throws(() => empSvc.deleteEmployeeGuard(), /Deactivate/);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Mid-month reactivation marks prior away days as leave, and permanent delete removes branches/employees locally and from Google Sheets', async () => {
  const { db, dir } = createTempDb();
  const transport = createMockTransport();
  try {
    const admin = authSvc.createInitialAdmin(db, { username: 'admin', fullName: 'Admin', password: 'password123' });
    const b1 = branchSvc.createBranch(db, admin, { code: 'BR-01', name: 'Main Shop' });
    const b2 = branchSvc.createBranch(db, admin, { code: 'BR-02', name: 'Side Shop' });

    const emp = empSvc.createEmployee(db, admin, {
      employeeCode: 'E-REACT',
      fullName: 'Samir',
      jobTitle: 'Cashier',
      branchId: b1.id,
      startDate: '2026-12-01',
      salaryType: 'monthly',
      baseSalary: 3000
    });
    const emp2 = empSvc.createEmployee(db, admin, {
      employeeCode: 'E-SIDE',
      fullName: 'Side Staff',
      jobTitle: 'Clerk',
      branchId: b2.id,
      startDate: '2026-12-01',
      salaryType: 'daily',
      baseSalary: 100
    });

    // Work Dec 1..4
    for (let d = 1; d <= 4; d++) {
      attSvc.saveBulkAttendance(db, admin, {
        branchId: b1.id,
        date: `2026-12-0${d}`,
        entries: [{ employeeId: emp.id, status: 'Present' }]
      });
    }

    // Deactivate on Dec 5 (auto-marks Dec 5 Absent), still visible on Daily Attendance in Dec & next month Jan until Deleted
    empSvc.updateEmployee(db, admin, { id: emp.id, status: 'inactive', deactivatedAt: '2026-12-05' });
    const sheetDec5Inactive = attSvc.getBranchDateSheet(db, admin, { branchId: b1.id, date: '2026-12-05' });
    assert.equal(sheetDec5Inactive.recordedCount, 0);
    assert.equal(sheetDec5Inactive.isDateUnrecorded, true);
    assert.ok(sheetDec5Inactive.rows.some((r) => r.employee.id === emp.id && r.employee.status === 'inactive'));

    const sheetJanNextMonth = attSvc.getBranchDateSheet(db, admin, { branchId: b1.id, date: '2027-01-10' });
    assert.equal(sheetJanNextMonth.rows.length, 1);
    assert.equal(sheetJanNextMonth.rows[0].employee.status, 'inactive');
    assert.equal(sheetJanNextMonth.rows[0].record, null);

    // Reactivate mid-month on Dec 15 -> Dec 5..14 marked Absent (leave), Dec 15 asks for attendance
    empSvc.updateEmployee(db, admin, { id: emp.id, status: 'active', reactivatedAt: '2026-12-15' });

    // Days Dec 5..Dec 14 (10 days) must be Absent (leave); Dec 15 must ask for attendance (unrecorded)
    const sheetDec15 = attSvc.getBranchDateSheet(db, admin, { branchId: b1.id, date: '2026-12-15' });
    assert.equal(sheetDec15.isDateUnrecorded, true);
    assert.equal(sheetDec15.unrecordedCount, 1);

    const decSalary = salarySvc.calculateSalariesForPeriod(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      employeeId: emp.id
    });
    assert.equal(decSalary.rows[0].counts.Present, 4);
    assert.equal(decSalary.rows[0].counts.Absent, 10);
    assert.equal(decSalary.rows[0].attendanceDeductions, 1000);
    assert.equal(decSalary.rows[0].netPayable, 2000);

    // Sync everything to Google Sheets
    await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-del', throttleMs: 0 });
    assert.equal(transport.sheets.get('Employees').filter((r) => r[0]).length, 3); // header + 2
    assert.equal(transport.sheets.get('Branches').filter((r) => r[0]).length, 3); // header + 2

    // Permanently delete emp, and permanently delete branch b2 (cascading emp2)
    empSvc.deleteEmployee(db, admin, { id: emp.id });
    branchSvc.deleteBranch(db, admin, { id: b2.id });
    assert.equal(empSvc.listEmployees(db, admin, { status: 'all' }).length, 0);
    assert.equal(branchSvc.listBranches(db, admin).length, 1);
    assert.equal(attSvc.getBranchDateSheet(db, admin, { branchId: b1.id, date: '2026-12-15' }).rows.length, 0);

    // Next sync removes deleted employee, deleted branch, and cascaded records from Google Sheets cleanly (never re-pulls them!)
    const syncAfterDel = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-del', throttleMs: 0 });
    assert.equal(syncAfterDel.status, 'success');
    assert.equal(syncAfterDel.pulledCount, 0);
    assert.equal(dbSvc.countPendingChanges(db), 0);
    assert.equal(empSvc.listEmployees(db, admin, { status: 'all' }).length, 0);
    assert.equal(branchSvc.listBranches(db, admin).length, 1);
    assert.equal(transport.sheets.get('Employees').filter((r) => r[0] && r[0] !== 'id').length, 0);
    assert.equal(transport.sheets.get('Branches').filter((r) => r[0] && r[0] !== 'id').length, 1);
    assert.equal(transport.sheets.get('Attendance').filter((r) => r[0] && r[0] !== 'id').length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Sync handles deactivate -> sync -> activate -> same-day toggle -> add+delete -> pull onto fresh DB without conflicts or FK errors', async () => {
  const { db, dir } = createTempDb();
  const { db: freshDb, dir: freshDir } = createTempDb();
  const transport = createMockTransport();
  try {
    const admin = authSvc.createInitialAdmin(db, { username: 'admin1', fullName: 'Admin 1', password: 'password123' });
    const branch = branchSvc.createBranch(db, admin, { code: 'BR-SYNC', name: 'Sync Branch' });
    const empA = empSvc.createEmployee(db, admin, {
      employeeCode: 'E-A',
      fullName: 'Alpha',
      jobTitle: 'Cashier',
      branchId: branch.id,
      startDate: '2026-12-01',
      salaryType: 'monthly',
      baseSalary: 3000
    });
    const empB = empSvc.createEmployee(db, admin, {
      employeeCode: 'E-B',
      fullName: 'Beta',
      jobTitle: 'Clerk',
      branchId: branch.id,
      startDate: '2026-12-01',
      salaryType: 'daily',
      baseSalary: 100
    });

    // 1. Sync initial setup
    const s1 = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(s1.status, 'success');
    assert.equal(s1.conflictCount, 0);

    // 2. Deactivate Alpha on Dec 5 -> Sync -> Activate on Dec 8 -> Sync -> Immediate repeat Sync
    empSvc.updateEmployee(db, admin, { id: empA.id, status: 'inactive', deactivatedAt: '2026-12-05' });
    const s2 = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(s2.status, 'success');
    assert.equal(s2.conflictCount, 0);

    empSvc.updateEmployee(db, admin, { id: empA.id, status: 'active', reactivatedAt: '2026-12-08' });
    const s3 = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(s3.status, 'success');
    assert.equal(s3.conflictCount, 0);

    const s3Repeat = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(s3Repeat.pushedCount, 0);
    assert.equal(s3Repeat.pulledCount, 0);
    assert.equal(s3Repeat.conflictCount, 0);

    // 3. Same-day deactivate + activate on Dec 10 after syncing in between -> auto Absent row removed from Google Sheets
    empSvc.updateEmployee(db, admin, { id: empA.id, status: 'inactive', deactivatedAt: '2026-12-10' });
    await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    empSvc.updateEmployee(db, admin, { id: empA.id, status: 'active', reactivatedAt: '2026-12-10' });
    const s4 = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(s4.status, 'success');
    assert.equal(s4.conflictCount, 0);
    assert.equal(dbSvc.countPendingChanges(db), 0);

    // 4. Delete Beta AND Add Gamma in the same offline period, then Sync -> Repeat Sync
    empSvc.deleteEmployee(db, admin, { id: empB.id });
    const empC = empSvc.createEmployee(db, admin, {
      employeeCode: 'E-C',
      fullName: 'Gamma',
      jobTitle: 'Cashier',
      branchId: branch.id,
      startDate: '2026-12-12',
      salaryType: 'monthly',
      baseSalary: 2500
    });
    const s5 = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(s5.status, 'success');
    assert.equal(s5.conflictCount, 0);
    const s5Repeat = await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(s5Repeat.pushedCount, 0);
    assert.equal(s5Repeat.pulledCount, 0);
    assert.equal(s5Repeat.conflictCount, 0);
    assert.ok(empSvc.listEmployees(db, admin, { status: 'all' }).some((e) => e.id === empC.id));
    assert.ok(!empSvc.listEmployees(db, admin, { status: 'all' }).some((e) => e.id === empB.id));

    // 5. Fresh DB with a DIFFERENT admin user ID links same Google Sheet -> pulls branches, employees & attendance without FK error!
    const freshAdmin = authSvc.createInitialAdmin(freshDb, { username: 'admin2', fullName: 'Admin 2', password: 'password123' });
    const pullFresh = await syncSvc.performSync(freshDb, freshAdmin, { transport, spreadsheetId: 'sheet-full-cycle', throttleMs: 0 });
    assert.equal(pullFresh.status, 'success');
    assert.equal(pullFresh.conflictCount, 0);
    assert.equal(empSvc.listEmployees(freshDb, freshAdmin, { status: 'all' }).length, 2);
    assert.equal(attSvc.queryAttendanceHistory(freshDb, freshAdmin, {}).records.length, 3); // Dec 5, Dec 6, Dec 7
  } finally {
    db.close();
    freshDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(freshDir, { recursive: true, force: true });
  }
});

test('Configurable salary calculations (monthly, daily, hourly), adjustments, payments, and exports', async () => {
  const { db, dir } = createTempDb();
  try {
    const admin = authSvc.createInitialAdmin(db, { username: 'admin', fullName: 'Admin', password: 'password123' });
    const branch = branchSvc.createBranch(db, admin, { code: 'B1', name: 'Main' });

    const monthlyEmp = empSvc.createEmployee(db, admin, {
      employeeCode: 'M1',
      fullName: 'Monthly Staff',
      jobTitle: 'Manager',
      branchId: branch.id,
      startDate: '2026-12-01',
      salaryType: 'monthly',
      baseSalary: 2600
    });
    const dailyEmp = empSvc.createEmployee(db, admin, {
      employeeCode: 'D1',
      fullName: 'Daily Staff',
      jobTitle: 'Stocker',
      branchId: branch.id,
      startDate: '2026-12-01',
      salaryType: 'daily',
      baseSalary: 100
    });
    const hourlyEmp = empSvc.createEmployee(db, admin, {
      employeeCode: 'H1',
      fullName: 'Hourly Staff',
      jobTitle: 'Cashier',
      branchId: branch.id,
      startDate: '2026-12-01',
      salaryType: 'hourly',
      baseSalary: 15
    });

    // Configure explicit salary rules
    salarySvc.updateSalaryRule(db, admin, {
      monthlyBasis: 'fixed_days',
      monthlyDivisorDays: 26,
      standardHoursPerDay: 8,
      absentDeductionMode: 'full_daily_rate',
      halfDayPayFraction: 0.5,
      lateRuleMode: 'after_grace_fixed',
      lateGraceCount: 1,
      latePenaltyValue: 20,
      leavePaid: true,
      holidayPaid: true,
      unrecordedDayPolicy: 'unpaid_warning'
    });

    // Record 4 days (Dec 1..4)
    attSvc.saveBulkAttendance(db, admin, {
      branchId: branch.id,
      date: '2026-12-01',
      entries: [
        { employeeId: monthlyEmp.id, status: 'Present', checkIn: '08:00', checkOut: '16:00' },
        { employeeId: dailyEmp.id, status: 'Present', checkIn: '08:00', checkOut: '16:00' },
        { employeeId: hourlyEmp.id, status: 'Present', checkIn: '08:00', checkOut: '14:00' } // 6h
      ]
    });
    attSvc.saveBulkAttendance(db, admin, {
      branchId: branch.id,
      date: '2026-12-02',
      entries: [
        { employeeId: monthlyEmp.id, status: 'Absent' }, // -100
        { employeeId: dailyEmp.id, status: 'Half day', checkIn: '08:00', checkOut: '12:00' }, // +50
        { employeeId: hourlyEmp.id, status: 'Late', checkIn: '09:00', checkOut: '17:00' } // 8h = 120, late 1 (free grace)
      ]
    });
    attSvc.saveBulkAttendance(db, admin, {
      branchId: branch.id,
      date: '2026-12-03',
      entries: [
        { employeeId: monthlyEmp.id, status: 'Late', checkIn: '09:00', checkOut: '17:00' }, // 1st late free
        { employeeId: dailyEmp.id, status: 'Leave' }, // +100 paid leave
        { employeeId: hourlyEmp.id, status: 'Late', checkIn: '09:00', checkOut: '15:00' } // 6h = 90, 2nd late -> -20 penalty
      ]
    });

    salarySvc.addSalaryAdjustment(db, admin, {
      employeeId: dailyEmp.id,
      adjustmentDate: '2026-12-03',
      type: 'bonus',
      direction: 'add',
      amount: 30,
      note: 'Weekend rush'
    });
    salarySvc.addSalaryPayment(db, admin, {
      employeeId: dailyEmp.id,
      paymentDate: '2026-12-03',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-30',
      paymentType: 'advance',
      method: 'cash',
      amount: 100,
      note: 'Advance'
    });

    const calc = salarySvc.calculateSalariesForPeriod(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-30'
    });

    const mRow = calc.rows.find((r) => r.employee.id === monthlyEmp.id);
    const dRow = calc.rows.find((r) => r.employee.id === dailyEmp.id);
    const hRow = calc.rows.find((r) => r.employee.id === hourlyEmp.id);

    // Monthly: 2600 base - 100 absent = 2500
    assert.equal(mRow.baseGross, 2600);
    assert.equal(mRow.attendanceDeductions, 100);
    assert.equal(mRow.netPayable, 2500);

    // Daily: 100 (Present) + 50 (Half day) + 100 (Paid leave) + 30 (Bonus) = 280; paid 100 -> balance 180
    assert.equal(dRow.attendancePay, 250);
    assert.equal(dRow.netPayable, 280);
    assert.equal(dRow.totalPaid, 100);
    assert.equal(dRow.outstandingBalance, 180);

    // Hourly: (6 + 8 + 6) = 20h * 15 = 300 gross, 2 lates (1 grace, 1 * 20 = 20 penalty) -> 280 net
    assert.equal(hRow.totalPaidHours, 20);
    assert.equal(hRow.baseGross, 300);
    assert.equal(hRow.attendanceDeductions, 20);
    assert.equal(hRow.netPayable, 280);

    // Verify report & exports
    const report = reportSvc.buildReportData(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-30'
    });
    const html = reportSvc.buildPrintHtml(report);
    assert.ok(html.includes('Mabrook Supermarket'));
    assert.ok(!html.includes('Configured Salary &amp; Deduction Rule Applied'));
    assert.ok(html.includes('Monthly Staff'));

    const xlsxPath = path.join(dir, 'report.xlsx');
    await reportSvc.exportReportToXlsx(report, xlsxPath);
    assert.ok(fs.existsSync(xlsxPath) && fs.statSync(xlsxPath).size > 500);

    // Verify exact shop rule: 3000 monthly, 3000/30=100 per day, Feb 28 days - 1 Leave = 27 days, 3000-100=2900
    salarySvc.updateSalaryRule(db, admin, {
      monthlyBasis: 'fixed_days',
      monthlyDivisorDays: 30,
      leavePaid: false
    });
    const shopEmp = empSvc.createEmployee(db, admin, {
      employeeCode: 'SHOP1',
      fullName: 'Tariq',
      jobTitle: 'Cashier',
      branchId: branch.id,
      startDate: '2026-01-01',
      salaryType: 'monthly',
      baseSalary: 3000
    });
    attSvc.saveBulkAttendance(db, admin, {
      branchId: branch.id,
      date: '2026-02-10',
      entries: [{ employeeId: shopEmp.id, status: 'Leave', note: '1 day leave' }]
    });
    const febCalc = salarySvc.calculateSalariesForPeriod(db, admin, {
      periodStart: '2026-02-01',
      periodEnd: '2026-02-28',
      employeeId: shopEmp.id
    });
    const febRow = febCalc.rows[0];
    assert.equal(febRow.effectiveDays, 28);
    assert.equal(febRow.workingDaysPaid, 27);
    assert.equal(febRow.baseGross, 3000);
    assert.equal(febRow.attendanceDeductions, 100);
    assert.equal(febRow.netPayable, 2900);
    assert.ok(febRow.steps.some((s) => s.includes('3000 / 30 = 100')));
    assert.ok(febRow.steps.some((s) => s.includes('28 - 1 = 27')));
    assert.ok(febRow.steps.some((s) => s.includes('3000 - 100 = 2900')));

    // Verify 3500 salary with NO leave gives full 3500 even if start_date is mid-month (e.g. Dec 6)
    const emp3500 = empSvc.createEmployee(db, admin, {
      employeeCode: 'SHOP2',
      fullName: 'Bilal',
      jobTitle: 'Cashier',
      branchId: branch.id,
      startDate: '2026-12-06',
      salaryType: 'monthly',
      baseSalary: 3500
    });
    const fullCalc = salarySvc.calculateSalariesForPeriod(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      employeeId: emp3500.id
    });
    assert.equal(fullCalc.rows[0].baseGross, 3500);
    assert.equal(fullCalc.rows[0].attendanceDeductions, 0);
    assert.equal(fullCalc.rows[0].netPayable, 3500);

    // And taking 3 leaves in Feb (28 days) reduces exact 3 * (3500/30) = 350 -> 3150
    attSvc.saveBulkAttendance(db, admin, {
      branchId: branch.id,
      date: '2026-12-10',
      entries: [
        { employeeId: emp3500.id, status: 'Leave' }
      ]
    });
    attSvc.saveBulkAttendance(db, admin, {
      branchId: branch.id,
      date: '2026-12-11',
      entries: [
        { employeeId: emp3500.id, status: 'Leave' }
      ]
    });
    attSvc.saveBulkAttendance(db, admin, {
      branchId: branch.id,
      date: '2026-12-12',
      entries: [
        { employeeId: emp3500.id, status: 'Leave' }
      ]
    });
    const leave3Calc = salarySvc.calculateSalariesForPeriod(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      employeeId: emp3500.id
    });
    assert.equal(leave3Calc.rows[0].attendanceDeductions, 350);
    assert.equal(leave3Calc.rows[0].netPayable, 3150);

    // Verify branch filtering & adjustments inclusion in reports
    const branch2 = branchSvc.createBranch(db, admin, { code: 'B2', name: 'Northside' });
    const empB2 = empSvc.createEmployee(db, admin, {
      employeeCode: 'N1',
      fullName: 'Nadia',
      jobTitle: 'Cashier',
      branchId: branch2.id,
      startDate: '2026-12-01',
      salaryType: 'monthly',
      baseSalary: 2000
    });
    salarySvc.addSalaryAdjustment(db, admin, {
      employeeId: empB2.id,
      adjustmentDate: '2026-12-05',
      type: 'bonus',
      direction: 'add',
      amount: 150,
      note: 'Northside bonus'
    });
    salarySvc.addSalaryAdjustment(db, admin, {
      employeeId: emp3500.id,
      adjustmentDate: '2026-12-05',
      type: 'bonus',
      direction: 'add',
      amount: 200,
      note: 'Main branch bonus'
    });

    const allBranchReport = reportSvc.buildReportData(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      branchId: ''
    });
    assert.equal(allBranchReport.branchTotals.length, 2);
    assert.equal(allBranchReport.adjustments.length, 3);
    const allHtml = reportSvc.buildPrintHtml(allBranchReport);
    assert.ok(allHtml.includes('Salary Adjustments'));
    assert.ok(allHtml.includes('Main branch bonus'));
    assert.ok(allHtml.includes('Northside bonus'));

    const northOnlyReport = reportSvc.buildReportData(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      branchId: branch2.id
    });
    assert.equal(northOnlyReport.branchTotals.length, 1);
    assert.equal(northOnlyReport.branchTotals[0].branch_id, branch2.id);
    assert.equal(northOnlyReport.salaryRows.length, 1);
    assert.equal(northOnlyReport.salaryRows[0].employee.id, empB2.id);
    assert.equal(northOnlyReport.adjustments.length, 1);
    assert.equal(northOnlyReport.adjustments[0].note, 'Northside bonus');
    const northHtml = reportSvc.buildPrintHtml(northOnlyReport);
    assert.ok(northHtml.includes('Northside bonus'));
    assert.ok(!northHtml.includes('Main branch bonus'));

    // Verify deactivated employee: deactivation day treated as leave, remaining month days deducted,
    // still included in deactivation month salary calculation, and excluded in subsequent months
    const deactEmp = empSvc.createEmployee(db, admin, {
      employeeCode: 'DEACT1',
      fullName: 'Leaver',
      jobTitle: 'Cashier',
      branchId: branch.id,
      startDate: '2026-12-01',
      salaryType: 'monthly',
      baseSalary: 3000
    });
    for (let day = 1; day <= 4; day++) {
      attSvc.saveBulkAttendance(db, admin, {
        branchId: branch.id,
        date: `2026-12-0${day}`,
        entries: [{ employeeId: deactEmp.id, status: 'Present' }]
      });
    }
    empSvc.updateEmployee(db, admin, {
      id: deactEmp.id,
      status: 'inactive',
      deactivatedAt: '2026-12-28'
    });
    // Deactivation day (2026-12-28) should be auto-marked Absent as leave
    const deactDayAtt = db
      .prepare("SELECT status FROM attendance WHERE employee_id = ? AND attendance_date = '2026-12-28'")
      .get(deactEmp.id);
    assert.equal(deactDayAtt.status, 'Absent');

    // Included in Dec 2026 with 4 inactive days (Dec 28..31) * 100 = 400 reduced -> 2600 payable
    const decDeactCalc = salarySvc.calculateSalariesForPeriod(db, admin, {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      employeeId: deactEmp.id
    });
    assert.equal(decDeactCalc.rows.length, 1);
    assert.equal(decDeactCalc.rows[0].attendanceDeductions, 400);
    assert.equal(decDeactCalc.rows[0].netPayable, 2600);

    // Excluded in Jan 2027 since completely inactive after December
    const janDeactCalc = salarySvc.calculateSalariesForPeriod(db, admin, {
      periodStart: '2027-01-01',
      periodEnd: '2027-01-31',
      employeeId: deactEmp.id
    });
    assert.equal(janDeactCalc.rows.length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Google Sheets sync is idempotent on retries and detects multi-device conflicts', async () => {
  const { db: db1, dir: dir1 } = createTempDb();
  const { db: db2, dir: dir2 } = createTempDb();
  const transport = createMockTransport();

  try {
    const admin1 = authSvc.createInitialAdmin(db1, { username: 'admin', fullName: 'Admin 1', password: 'password123' });
    const admin2 = authSvc.createInitialAdmin(db2, { username: 'admin', fullName: 'Admin 2', password: 'password123' });

    const b1 = branchSvc.createBranch(db1, admin1, { code: 'BR1', name: 'Central' });

    // First sync from Device 1
    const r1 = await syncSvc.performSync(db1, admin1, { transport, spreadsheetId: 'sheet-1' });
    assert.equal(r1.conflictCount, 0);
    const branchRowsAfterFirst = transport.sheets.get('Branches').length;

    // Retry sync on Device 1 -> should NOT create duplicate rows!
    const r1Retry = await syncSvc.performSync(db1, admin1, { transport, spreadsheetId: 'sheet-1' });
    assert.equal(r1Retry.pushedCount, 0);
    assert.equal(transport.sheets.get('Branches').length, branchRowsAfterFirst);

    // Sync Device 2 -> pulls Central branch from Google Sheets
    const r2 = await syncSvc.performSync(db2, admin2, { transport, spreadsheetId: 'sheet-1' });
    assert.ok(r2.pulledCount >= 1);
    const pulledBranches = branchSvc.listBranches(db2, admin2);
    assert.equal(pulledBranches.length, 1);
    assert.equal(pulledBranches[0].name, 'Central');

    // Now BOTH Device 1 and Device 2 edit the same branch offline!
    branchSvc.updateBranch(db1, admin1, { id: b1.id, name: 'Central (Device 1 Edit)' });
    branchSvc.updateBranch(db2, admin2, { id: b1.id, name: 'Central (Device 2 Edit)' });

    // Device 1 syncs first -> succeeds
    await syncSvc.performSync(db1, admin1, { transport, spreadsheetId: 'sheet-1' });

    // Device 2 syncs -> MUST flag conflict instead of silently overwriting!
    const r2Conflict = await syncSvc.performSync(db2, admin2, { transport, spreadsheetId: 'sheet-1' });
    assert.equal(r2Conflict.conflictCount, 1);
    assert.equal(r2Conflict.status, 'partial_conflict');

    const overview2 = syncSvc.getSyncOverview(db2, true);
    assert.equal(overview2.openConflictCount, 1);

    // Admin resolves conflict using 'remote' (Device 1's version)
    await syncSvc.resolveConflict(db2, admin2, {
      conflictId: overview2.conflicts[0].id,
      resolution: 'remote'
    });

    const resolvedBranches = branchSvc.listBranches(db2, admin2);
    assert.equal(resolvedBranches[0].name, 'Central (Device 1 Edit)');
  } finally {
    db1.close();
    db2.close();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('Batched Google Sheets sync handles many rows and retries cleanly on write quota errors', async () => {
  const { db, dir } = createTempDb();
  const transport = createMockTransport({ failQuotaOnceOnAppend: true });
  try {
    const admin = authSvc.createInitialAdmin(db, { username: 'admin', fullName: 'Admin', password: 'password123' });
    const branch = branchSvc.createBranch(db, admin, { code: 'B1', name: 'Main' });
    const emp = empSvc.createEmployee(db, admin, {
      employeeCode: 'E1',
      fullName: 'Staff One',
      jobTitle: 'Cashier',
      branchId: branch.id,
      startDate: '2026-12-01',
      salaryType: 'monthly',
      baseSalary: 3000
    });

    // Record 26 attendance entries (plus 26 audit logs + branch + employee + salary rule = 55+ rows)
    for (let day = 1; day <= 26; day++) {
      const d = `2026-12-${String(day).padStart(2, '0')}`;
      attSvc.saveBulkAttendance(db, admin, {
        branchId: branch.id,
        date: d,
        entries: [{ employeeId: emp.id, status: 'Present' }]
      });
    }

    const progressMsgs = [];
    const res = await syncSvc.performSync(db, admin, {
      transport,
      spreadsheetId: 'sheet-batch',
      batchSize: 10,
      throttleMs: 0,
      retryDelaysMs: [5, 10],
      onProgress: (p) => progressMsgs.push(p.message)
    });

    assert.equal(res.status, 'success');
    assert.equal(dbSvc.countPendingChanges(db), 0);
    // 26 attendance rows + 1 header row = 27 rows in Attendance tab
    assert.equal(transport.sheets.get('Attendance').length, 27);
    // Retried once after quota failure and pushed all batches without duplicates
    assert.ok(progressMsgs.some((m) => m.includes('write limit reached')));
    // Batching kept append calls far below individual row count (26 + 30+ audit logs = ~58 rows in <12 calls)
    assert.ok(transport.getStats().appendCalls <= 12);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Sync safely upgrades older 16-column Employees sheet without deactivated_at and avoids version NOT NULL errors', async () => {
  const { db, dir } = createTempDb();
  const transport = createMockTransport();
  try {
    const admin = authSvc.createInitialAdmin(db, { username: 'admin', fullName: 'Admin', password: 'password123' });
    const branch = branchSvc.createBranch(db, admin, { code: 'BR-MAIN', name: 'Mabrook Supermarket' });
    // Sync branch first so foreign key exists
    await syncSvc.performSync(db, admin, { transport, spreadsheetId: 'sheet-legacy', throttleMs: 0 });

    // Seed remote Employees tab using the OLD 16-column header (missing deactivated_at)
    const legacyEmpId = '11111111-1111-4111-8111-111111111111';
    transport.sheets.set('Employees', [
      [
        'id', 'employee_code', 'full_name', 'job_title', 'phone', 'email', 'contact_details',
        'start_date', 'status', 'branch_id', 'salary_type', 'base_salary',
        'version', 'updated_at', 'updated_by_device', 'created_at'
      ],
      [
        legacyEmpId, 'EMP-900', 'Legacy Staff', 'Cashier', '555', '', '',
        '2026-12-01', 'active', branch.id, 'monthly', '3000',
        '2', '2026-12-08T10:00:00.000Z', 'old-device', '2026-12-08T09:00:00.000Z'
      ]
    ]);

    const res = await syncSvc.performSync(db, admin, {
      transport,
      spreadsheetId: 'sheet-legacy',
      throttleMs: 0
    });
    assert.equal(res.status, 'success');
    assert.equal(res.pulledCount, 1);

    const pulled = db.prepare('SELECT * FROM employees WHERE id = ?').get(legacyEmpId);
    assert.equal(pulled.full_name, 'Legacy Staff');
    assert.equal(pulled.version, 2);
    assert.equal(pulled.deactivated_at, '');
    assert.equal(pulled.base_salary, 3000);
    // Remote header should now be upgraded to 17 columns including deactivated_at
    assert.ok(transport.sheets.get('Employees')[0].includes('deactivated_at'));

    // Now deactivate the employee locally while simulating an older last_synced_hash from before schema upgrade
    empSvc.updateEmployee(db, admin, {
      id: legacyEmpId,
      status: 'inactive',
      deactivatedAt: '2026-12-10'
    });
    db.prepare("UPDATE employees SET last_synced_hash = 'old-16col-hash', updated_by_device = 'old-device' WHERE id = ?").run(legacyEmpId);

    const resDeact = await syncSvc.performSync(db, admin, {
      transport,
      spreadsheetId: 'sheet-legacy',
      throttleMs: 0
    });
    assert.equal(resDeact.status, 'success');
    assert.equal(resDeact.conflictCount, 0);
    const empSheetRows = transport.sheets.get('Employees');
    const hdr = empSheetRows[0];
    const row = empSheetRows.find((r) => r[0] === legacyEmpId);
    assert.equal(row[hdr.indexOf('status')], 'inactive');
    assert.equal(row[hdr.indexOf('deactivated_at')], '2026-12-10');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
