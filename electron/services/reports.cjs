const fs = require('node:fs');
const ExcelJS = require('exceljs');
const { getAllSettings } = require('./db.cjs');
const { requireAdmin } = require('./auth.cjs');
const { calculateSalariesForPeriod, listPaymentsAndAdjustments } = require('./salary.cjs');

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function formatMoney(amount, currencySymbol, currencyCode) {
  const val = Number(amount || 0);
  const formatted = val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return `${currencySymbol || currencyCode || 'AED '}${formatted}`;
}

function formatBranchLabel(name, code) {
  return code ? `${name} (${code})` : name;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildReportData(db, sessionUser, { periodStart, periodEnd, branchId = '', employeeId = '', includeInactive = false }) {
  requireAdmin(sessionUser);
  const settings = getAllSettings(db);
  const salaryReport = calculateSalariesForPeriod(db, sessionUser, {
    periodStart,
    periodEnd,
    branchId,
    employeeId,
    includeInactive
  });

  const attClauses = ['a.attendance_date >= ?', 'a.attendance_date <= ?'];
  const attParams = [periodStart, periodEnd];
  if (branchId) {
    attClauses.push('a.branch_id = ?');
    attParams.push(branchId);
  }
  if (employeeId) {
    attClauses.push('a.employee_id = ?');
    attParams.push(employeeId);
  }

  const attendanceDetails = db
    .prepare(`
      SELECT a.*, e.employee_code, e.full_name AS employee_name, e.job_title,
             b.name AS branch_name, b.code AS branch_code
      FROM attendance a
      JOIN employees e ON e.id = a.employee_id
      JOIN branches b ON b.id = a.branch_id
      WHERE ${attClauses.join(' AND ')}
      ORDER BY b.name ASC, a.attendance_date ASC, e.full_name ASC
    `)
    .all(...attParams);

  const { adjustments, payments } = listPaymentsAndAdjustments(db, sessionUser, {
    branchId,
    employeeId,
    fromDate: periodStart,
    toDate: periodEnd
  });

  // Group branch totals
  const branchMap = new Map();
  for (const row of salaryReport.rows) {
    const bId = row.employee.branch_id;
    if (!branchMap.has(bId)) {
      branchMap.set(bId, {
        branch_id: bId,
        branch_name: row.employee.branch_name,
        branch_code: row.employee.branch_code || '',
        employeeCount: 0,
        present: 0,
        absent: 0,
        late: 0,
        halfDay: 0,
        leave: 0,
        holiday: 0,
        baseGross: 0,
        attendanceDeductions: 0,
        adjustmentsAdd: 0,
        adjustmentsDeduct: 0,
        amountReduced: 0,
        attendancePay: 0,
        netAdjustments: 0,
        netPayable: 0,
        totalPaid: 0,
        outstandingBalance: 0
      });
    }
    const bt = branchMap.get(bId);
    bt.employeeCount += 1;
    bt.present += row.counts.Present;
    bt.absent += row.counts.Absent;
    bt.late += row.counts.Late;
    bt.halfDay += row.counts['Half day'];
    bt.leave += row.counts.Leave;
    bt.holiday += row.counts.Holiday;
    bt.baseGross = round2(bt.baseGross + row.baseGross);
    bt.attendanceDeductions = round2(bt.attendanceDeductions + row.attendanceDeductions);
    bt.adjustmentsAdd = round2(bt.adjustmentsAdd + row.adjustmentsAdd);
    bt.adjustmentsDeduct = round2(bt.adjustmentsDeduct + row.adjustmentsDeduct);
    bt.amountReduced = round2(bt.attendanceDeductions + bt.adjustmentsDeduct);
    bt.attendancePay = round2(bt.attendancePay + row.attendancePay);
    bt.netAdjustments = round2(bt.netAdjustments + row.netAdjustments);
    bt.netPayable = round2(bt.netPayable + row.netPayable);
    bt.totalPaid = round2(bt.totalPaid + row.totalPaid);
    bt.outstandingBalance = round2(bt.outstandingBalance + row.outstandingBalance);
  }

  let branchLabel = 'All Branches';
  if (branchId) {
    const b = db.prepare('SELECT name, code FROM branches WHERE id = ?').get(branchId);
    if (b) branchLabel = `${b.name} (${b.code})`;
  }

  return {
    meta: {
      supermarketName: settings.supermarket_name || 'Supermarket',
      currencyCode: settings.currency_code || 'AED',
      currencySymbol: settings.currency_symbol || 'AED ',
      reportTitle: 'Attendance & Salary Summary Report',
      periodStart,
      periodEnd,
      branchLabel,
      generatedAt: new Date().toISOString(),
      generatedBy: sessionUser.full_name || sessionUser.username
    },
    ruleSummary: salaryReport.ruleSummary,
    rulesReviewed: Boolean(salaryReport.rule.rules_reviewed),
    salaryRows: salaryReport.rows,
    branchTotals: Array.from(branchMap.values()),
    overallTotals: salaryReport.totals,
    attendanceDetails,
    adjustments,
    payments
  };
}

function buildPrintHtml(report) {
  const { meta, salaryRows, branchTotals, overallTotals, adjustments = [] } = report;
  const fmt = (n) => formatMoney(n, meta.currencySymbol, meta.currencyCode);
  const generatedStr = new Date(meta.generatedAt).toLocaleString();

  const totalPresent = branchTotals.reduce((s, b) => s + b.present, 0);
  const totalAbsent = branchTotals.reduce((s, b) => s + b.absent, 0);
  const totalHoliday = branchTotals.reduce((s, b) => s + b.holiday, 0);
  const totalReduced = round2(overallTotals.attendanceDeductions + overallTotals.adjustmentsDeduct);
  const totalAdjAdd = round2(overallTotals.adjustmentsAdd);

  const salaryTableRows = salaryRows
    .map((r) => {
      const c = r.counts;
      const reduced = round2(r.attendanceDeductions + r.adjustmentsDeduct);
      return `
        <tr>
          <td>
            <strong>${escapeHtml(r.employee.full_name)}</strong>${
              r.employee.status === 'inactive'
                ? ` <span class="muted">[Deactivated ${escapeHtml(r.employee.deactivated_at)}]</span>`
                : ''
            }<br/>
            <span class="muted">${escapeHtml(r.employee.employee_code)} · ${escapeHtml(r.employee.job_title)}</span>
          </td>
          <td>${escapeHtml(formatBranchLabel(r.employee.branch_name, r.employee.branch_code))}</td>
          <td class="num">${c.Present}</td>
          <td class="num">${c.Absent}</td>
          <td class="num">${c.Holiday}</td>
          <td class="num">${fmt(r.employee.base_salary)}<br/><span class="muted">${escapeHtml(r.employee.salary_type)}</span></td>
          <td class="num">${fmt(reduced)}</td>
          <td class="num">${fmt(r.adjustmentsAdd)}</td>
          <td class="num"><strong>${fmt(r.netPayable)}</strong></td>
        </tr>
      `;
    })
    .join('');

  const branchRows = branchTotals
    .map(
      (b) => `
      <tr>
        <td><strong>${escapeHtml(formatBranchLabel(b.branch_name, b.branch_code))}</strong></td>
        <td class="num">${b.employeeCount}</td>
        <td class="num">${b.present}</td>
        <td class="num">${b.absent}</td>
        <td class="num">${b.holiday}</td>
        <td class="num">${fmt(b.baseGross)}</td>
        <td class="num">${fmt(b.amountReduced)}</td>
        <td class="num">${fmt(b.adjustmentsAdd)}</td>
        <td class="num"><strong>${fmt(b.netPayable)}</strong></td>
      </tr>
    `
    )
    .join('');

  const adjustmentsHtml =
    adjustments.length === 0
      ? ''
      : `
    <div class="section">
      <h2>Salary Adjustments (${adjustments.length})</h2>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Employee</th>
            <th>Branch</th>
            <th>Type</th>
            <th>Effect</th>
            <th class="num">Amount</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>
          ${adjustments
            .map(
              (a) => `<tr>
                <td>${escapeHtml(a.adjustment_date)}</td>
                <td>${escapeHtml(a.employee_name)} (${escapeHtml(a.employee_code)})</td>
                <td>${escapeHtml(formatBranchLabel(a.branch_name, a.branch_code))}</td>
                <td>${escapeHtml(a.type)}</td>
                <td>${a.direction === 'add' ? 'Addition (+)' : 'Deduction (-)'}</td>
                <td class="num">${fmt(a.amount)}</td>
                <td>${escapeHtml(a.note || '—')}</td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>`;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(meta.reportTitle)}</title>
<style>
  @page { margin: 16mm 12mm 18mm 12mm; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1e293b; font-size: 11px; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: flex-end; }
  .header h1 { font-size: 18px; margin: 0 0 4px 0; color: #0f172a; }
  .header .sub { font-size: 12px; color: #475569; margin: 0; }
  .meta-right { text-align: right; font-size: 10.5px; color: #475569; }
  .rule-box { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 4px; padding: 8px 10px; margin-bottom: 14px; font-size: 10.5px; }
  h2 { font-size: 14px; color: #0f172a; margin: 16px 0 8px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
  h3 { font-size: 12px; color: #334155; margin: 12px 0 6px 0; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 6px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 600; color: #0f172a; font-size: 10px; text-transform: uppercase; }
  tr { page-break-inside: avoid; }
  .num { text-align: right; white-space: nowrap; }
  .muted { color: #64748b; font-size: 9.5px; }
  .warn { color: #b45309; font-weight: 600; font-size: 9.5px; }
  .detail-row td { background: #fafafa; padding: 4px 8px; }
  .calc-steps ul { margin: 2px 0 2px 16px; padding: 0; font-size: 9.5px; color: #334155; }
  .totals-row td { background: #e2e8f0; font-weight: 700; }
  .page-break { page-break-before: always; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div style="font-size:12px; font-weight:700; text-transform:uppercase; color:#1d4ed8;">${escapeHtml(meta.supermarketName)}</div>
      <h1>${escapeHtml(meta.reportTitle)}</h1>
      <p class="sub">Branch: <strong>${escapeHtml(meta.branchLabel)}</strong> &nbsp;|&nbsp; Period: <strong>${escapeHtml(meta.periodStart)}</strong> to <strong>${escapeHtml(meta.periodEnd)}</strong> &nbsp;|&nbsp; Currency: <strong>${escapeHtml(meta.currencyCode)} (${escapeHtml(meta.currencySymbol)})</strong></p>
    </div>
    <div class="meta-right">
      <div>Generated: ${escapeHtml(generatedStr)}</div>
      <div>Prepared by: ${escapeHtml(meta.generatedBy)}</div>
    </div>
  </div>

  <div class="section">
    <h2>Employee Attendance &amp; Salary Summary (${salaryRows.length} employees)</h2>
    <table>
      <thead>
        <tr>
          <th>Name</th>
          <th>Branch</th>
          <th class="num">Present</th>
          <th class="num">Absent</th>
          <th class="num">Holiday</th>
          <th class="num">Base Salary</th>
          <th class="num">Amount Reduced</th>
          <th class="num">Adjustments (+)</th>
          <th class="num">Amount to Pay</th>
        </tr>
      </thead>
      <tbody>
        ${salaryTableRows}
        <tr class="totals-row">
          <td colspan="2">OVERALL TOTALS</td>
          <td class="num">${totalPresent}</td>
          <td class="num">${totalAbsent}</td>
          <td class="num">${totalHoliday}</td>
          <td class="num">${fmt(overallTotals.baseGross)}</td>
          <td class="num">${fmt(totalReduced)}</td>
          <td class="num">${fmt(totalAdjAdd)}</td>
          <td class="num">${fmt(overallTotals.netPayable)}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="section">
    <h2>Branch Totals Summary</h2>
    <table>
      <thead>
        <tr>
          <th>Branch</th>
          <th class="num">Staff</th>
          <th class="num">Present</th>
          <th class="num">Absent</th>
          <th class="num">Holiday</th>
          <th class="num">Base Salary</th>
          <th class="num">Amount Reduced</th>
          <th class="num">Adjustments (+)</th>
          <th class="num">Amount to Pay</th>
        </tr>
      </thead>
      <tbody>
        ${branchRows}
      </tbody>
    </table>
  </div>

  ${adjustmentsHtml}
</body>
</html>`;
}

async function exportReportToXlsx(report, filePath) {
  const wb = new ExcelJS.Workbook();
  wb.creator = report.meta.supermarketName;
  wb.created = new Date();

  const summarySheet = wb.addWorksheet('Salary Summary');
  summarySheet.addRow([report.meta.supermarketName, report.meta.reportTitle]);
  summarySheet.addRow(['Branch', report.meta.branchLabel, 'Period', `${report.meta.periodStart} to ${report.meta.periodEnd}`, 'Currency', report.meta.currencyCode]);
  summarySheet.addRow(['Configured Rule', report.ruleSummary]);
  summarySheet.addRow([]);
  summarySheet.addRow([
    'Employee ID',
    'Name',
    'Branch',
    'Present',
    'Absent',
    'Holiday',
    'Base Salary',
    'Amount Reduced',
    'Adjustments (+)',
    'Amount to Pay',
    'Calculation Details'
  ]);

  for (const r of report.salaryRows) {
    const reduced = round2(r.attendanceDeductions + r.adjustmentsDeduct);
    summarySheet.addRow([
      r.employee.employee_code,
      r.employee.full_name,
      formatBranchLabel(r.employee.branch_name, r.employee.branch_code),
      r.counts.Present,
      r.counts.Absent,
      r.counts.Holiday,
      r.employee.base_salary,
      reduced,
      r.adjustmentsAdd,
      r.netPayable,
      r.steps.join(' ; ')
    ]);
  }
  summarySheet.getRow(5).font = { bold: true };

  const branchSheet = wb.addWorksheet('Branch Totals');
  branchSheet.addRow([
    'Branch',
    'Staff',
    'Present',
    'Absent',
    'Holiday',
    'Base Salary',
    'Amount Reduced',
    'Adjustments (+)',
    'Amount to Pay'
  ]);
  for (const b of report.branchTotals) {
    branchSheet.addRow([
      formatBranchLabel(b.branch_name, b.branch_code),
      b.employeeCount,
      b.present,
      b.absent,
      b.holiday,
      b.baseGross,
      b.amountReduced,
      b.adjustmentsAdd,
      b.netPayable
    ]);
  }
  branchSheet.getRow(1).font = { bold: true };

  const adjSheet = wb.addWorksheet('Salary Adjustments');
  adjSheet.addRow(['Date', 'Branch', 'Employee ID', 'Employee Name', 'Type', 'Effect', 'Amount', 'Note']);
  for (const a of report.adjustments || []) {
    adjSheet.addRow([
      a.adjustment_date,
      formatBranchLabel(a.branch_name, a.branch_code),
      a.employee_code,
      a.employee_name,
      a.type,
      a.direction === 'add' ? 'Addition (+)' : 'Deduction (-)',
      a.amount,
      a.note
    ]);
  }
  adjSheet.getRow(1).font = { bold: true };

  const attSheet = wb.addWorksheet('Attendance Details');
  attSheet.addRow(['Date', 'Branch', 'Employee ID', 'Employee Name', 'Status', 'Note']);
  for (const a of report.attendanceDetails) {
    attSheet.addRow([
      a.attendance_date,
      formatBranchLabel(a.branch_name, a.branch_code),
      a.employee_code,
      a.employee_name,
      a.status,
      a.note
    ]);
  }
  attSheet.getRow(1).font = { bold: true };

  await wb.xlsx.writeFile(filePath);
}

module.exports = {
  buildReportData,
  buildPrintHtml,
  exportReportToXlsx,
  formatMoney
};
