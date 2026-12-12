import React, { useCallback, useEffect, useState } from 'react';

function getMonthBounds(yyyyMm) {
  const [y, m] = yyyyMm.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    start: `${yyyyMm}-01`,
    end: `${yyyyMm}-${String(lastDay).padStart(2, '0')}`
  };
}

export default function ReportsPage({ notify }) {
  const [branches, setBranches] = useState([]);
  const [employees, setEmployees] = useState([]);

  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [periodStart, setPeriodStart] = useState(() => getMonthBounds(new Date().toISOString().slice(0, 7)).start);
  const [periodEnd, setPeriodEnd] = useState(() => getMonthBounds(new Date().toISOString().slice(0, 7)).end);
  const [branchId, setBranchId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadFilters = useCallback(async () => {
    const [bRes, eRes] = await Promise.all([
      window.api.branches.list({ includeInactive: true }),
      window.api.employees.list({ branchId: branchId || undefined, status: 'all' })
    ]);
    if (bRes.ok) setBranches(bRes.data);
    if (eRes.ok) setEmployees(eRes.data);
  }, [branchId]);

  const loadPreview = useCallback(async () => {
    const res = await window.api.reports.preview({
      periodStart,
      periodEnd,
      branchId: branchId || undefined,
      employeeId: employeeId || undefined
    });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    setReport(res.data);
  }, [periodStart, periodEnd, branchId, employeeId, notify]);

  useEffect(() => {
    loadFilters();
  }, [loadFilters]);

  useEffect(() => {
    loadPreview();
  }, [loadPreview]);

  async function handleExport(kind) {
    setBusy(true);
    const payload = {
      periodStart,
      periodEnd,
      branchId: branchId || undefined,
      employeeId: employeeId || undefined
    };
    const res =
      kind === 'pdf'
        ? await window.api.reports.exportPdf(payload)
        : await window.api.reports.exportXlsx(payload);
    setBusy(false);

    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    if (res.data.canceled) return;
    notify(`Saved report to ${res.data.filePath}`, 'success');
    await window.api.reports.openFile(res.data.filePath);
  }

  const fmt = (n) => {
    if (!report) return String(n);
    return `${report.meta.currencySymbol}${Number(n || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  };

  return (
    <div>
      <div className="card">
        <div className="form-grid" style={{ alignItems: 'end' }}>
          <div className="field">
            <label>Month (Actual Month Days)</label>
            <input
              type="month"
              className="input"
              value={selectedMonth}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedMonth(val);
                if (/^\d{4}-\d{2}$/.test(val)) {
                  const b = getMonthBounds(val);
                  setPeriodStart(b.start);
                  setPeriodEnd(b.end);
                }
              }}
            />
          </div>
          <div className="field">
            <label>From Date</label>
            <input type="date" className="input" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
          </div>
          <div className="field">
            <label>To Date</label>
            <input type="date" className="input" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          </div>
          <div className="field">
            <label>Branch</label>
            <select
              className="select"
              value={branchId}
              onChange={(e) => {
                setBranchId(e.target.value);
                setEmployeeId('');
              }}
            >
              <option value="">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Employee</label>
            <select className="select" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">All Employees</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name} ({e.employee_code})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="btn-row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-secondary" onClick={loadPreview} disabled={busy}>
            Refresh Preview
          </button>
          <button type="button" className="btn btn-primary" onClick={() => handleExport('pdf')} disabled={busy || !report}>
            Download / Print PDF
          </button>
          <button type="button" className="btn btn-success" onClick={() => handleExport('xlsx')} disabled={busy || !report}>
            Export Excel (.xlsx)
          </button>
        </div>
      </div>

      {report && (
        <>
          <div className="card">
            <div className="card-header">
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--primary)', textTransform: 'uppercase' }}>
                  {report.meta.supermarketName}
                </div>
                <h3 className="card-title">{report.meta.reportTitle}</h3>
                <div className="muted-text">
                  Branch: <strong>{report.meta.branchLabel}</strong> · Period:{' '}
                  <strong>
                    {report.meta.periodStart} to {report.meta.periodEnd}
                  </strong>{' '}
                  · Currency: <strong>{report.meta.currencyCode} ({report.meta.currencySymbol})</strong>
                </div>
              </div>
              <div className="muted-text" style={{ textAlign: 'right' }}>
                Generated: {new Date(report.meta.generatedAt).toLocaleString()}
              </div>
            </div>

            <div className="alert alert-info">
              <div>
                <strong>Rule Used:</strong> {report.ruleSummary}
              </div>
            </div>

            <h4>Branch Totals</h4>
            <div className="table-wrap" style={{ marginBottom: 18 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Branch</th>
                    <th className="num">Staff</th>
                    <th className="num">Present</th>
                    <th className="num">Absent</th>
                    <th className="num">Holiday</th>
                    <th className="num">Base Salary</th>
                    <th className="num">Amount Reduced</th>
                    <th className="num">Adjustments (+)</th>
                    <th className="num">Amount to Pay</th>
                  </tr>
                </thead>
                <tbody>
                  {report.branchTotals.map((b) => (
                    <tr key={b.branch_id}>
                      <td>
                        <strong>
                          {b.branch_code ? `${b.branch_name} (${b.branch_code})` : b.branch_name}
                        </strong>
                      </td>
                      <td className="num">{b.employeeCount}</td>
                      <td className="num">{b.present}</td>
                      <td className="num">{b.absent}</td>
                      <td className="num">{b.holiday}</td>
                      <td className="num">{fmt(b.baseGross)}</td>
                      <td className="num" style={{ color: b.amountReduced > 0 ? 'var(--danger)' : undefined }}>
                        {fmt(b.amountReduced)}
                      </td>
                      <td className="num">{fmt(b.adjustmentsAdd)}</td>
                      <td className="num">
                        <strong style={{ color: 'var(--success)' }}>{fmt(b.netPayable)}</strong>
                      </td>
                    </tr>
                  ))}
                  <tr style={{ background: '#f1f5f9', fontWeight: 700 }}>
                    <td colSpan={2}>OVERALL TOTALS</td>
                    <td className="num">{report.branchTotals.reduce((s, b) => s + b.present, 0)}</td>
                    <td className="num">{report.branchTotals.reduce((s, b) => s + b.absent, 0)}</td>
                    <td className="num">{report.branchTotals.reduce((s, b) => s + b.holiday, 0)}</td>
                    <td className="num">{fmt(report.overallTotals.baseGross)}</td>
                    <td className="num">
                      {fmt(report.overallTotals.attendanceDeductions + report.overallTotals.adjustmentsDeduct)}
                    </td>
                    <td className="num">{fmt(report.overallTotals.adjustmentsAdd)}</td>
                    <td className="num">{fmt(report.overallTotals.netPayable)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h4>Employee Attendance &amp; Salary Summary ({report.salaryRows.length})</h4>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Branch</th>
                    <th className="num">Present</th>
                    <th className="num">Absent</th>
                    <th className="num">Holiday</th>
                    <th className="num">Base Salary</th>
                    <th className="num">Amount Reduced</th>
                    <th className="num">Adjustments (+)</th>
                    <th className="num">Amount to Pay</th>
                  </tr>
                </thead>
                <tbody>
                  {report.salaryRows.map((r) => {
                    const reduced = r.attendanceDeductions + r.adjustmentsDeduct;
                    return (
                      <tr key={r.employee.id}>
                        <td>
                          <strong>{r.employee.full_name}</strong>
                          {r.employee.status === 'inactive' && (
                            <span className="badge badge-neutral" style={{ marginLeft: 6 }}>
                              Deactivated ({r.employee.deactivated_at})
                            </span>
                          )}
                          <div className="muted-text" style={{ fontSize: 12 }}>
                            {r.employee.employee_code} · {r.employee.salary_type}
                          </div>
                        </td>
                        <td>
                          {r.employee.branch_code
                            ? `${r.employee.branch_name} (${r.employee.branch_code})`
                            : r.employee.branch_name}
                        </td>
                        <td className="num">{r.counts.Present}</td>
                        <td className="num">{r.counts.Absent}</td>
                        <td className="num">{r.counts.Holiday}</td>
                        <td className="num">{fmt(r.employee.base_salary)}</td>
                        <td className="num" style={{ color: reduced > 0 ? 'var(--danger)' : undefined }}>
                          {fmt(reduced)}
                        </td>
                        <td className="num">{fmt(r.adjustmentsAdd)}</td>
                        <td className="num">
                          <strong style={{ color: 'var(--success)' }}>{fmt(r.netPayable)}</strong>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {report.adjustments && report.adjustments.length > 0 && (
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">Salary Adjustments ({report.adjustments.length})</h3>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Branch</th>
                      <th>Employee</th>
                      <th>Type</th>
                      <th>Effect</th>
                      <th className="num">Amount</th>
                      <th>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.adjustments.map((a) => (
                      <tr key={a.id}>
                        <td>{a.adjustment_date}</td>
                        <td>
                          {a.branch_code ? `${a.branch_name} (${a.branch_code})` : a.branch_name}
                        </td>
                        <td>
                          {a.employee_name} ({a.employee_code})
                        </td>
                        <td>{a.type}</td>
                        <td>{a.direction === 'add' ? 'Addition (+)' : 'Deduction (-)'}</td>
                        <td className="num" style={{ color: a.direction === 'add' ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>
                          {a.direction === 'add' ? '+' : '-'}
                          {fmt(a.amount)}
                        </td>
                        <td>{a.note || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

        </>
      )}
    </div>
  );
}
