import React, { useCallback, useEffect, useState } from 'react';
import Modal from '../components/Modal.jsx';

function getMonthBounds(yyyyMm) {
  const [y, m] = yyyyMm.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    start: `${yyyyMm}-01`,
    end: `${yyyyMm}-${String(lastDay).padStart(2, '0')}`
  };
}

export default function SalaryPage({ settings, notify, onDataChanged }) {
  const [subTab, setSubTab] = useState('calculate'); // 'calculate' | 'rules' | 'history'
  const [branches, setBranches] = useState([]);
  const [employees, setEmployees] = useState([]);

  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [periodStart, setPeriodStart] = useState(() => getMonthBounds(new Date().toISOString().slice(0, 7)).start);
  const [periodEnd, setPeriodEnd] = useState(() => getMonthBounds(new Date().toISOString().slice(0, 7)).end);
  const [branchId, setBranchId] = useState('');
  const [calcResult, setCalcResult] = useState(null);
  const [ruleForm, setRuleForm] = useState(null);
  const [history, setHistory] = useState({ adjustments: [], payments: [] });

  const [detailRow, setDetailRow] = useState(null);
  const [adjModal, setAdjModal] = useState(null);

  const sym = settings.currency_symbol || 'AED ';
  const money = (v) =>
    `${sym}${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const loadMeta = useCallback(async () => {
    const [bRes, eRes, rRes] = await Promise.all([
      window.api.branches.list({ includeInactive: true }),
      window.api.employees.list({ status: 'all' }),
      window.api.salary.getRule()
    ]);
    if (bRes.ok) setBranches(bRes.data);
    if (eRes.ok) setEmployees(eRes.data);
    if (rRes.ok && rRes.data) {
      const r = rRes.data;
      setRuleForm({
        name: r.name,
        rules_reviewed: Boolean(r.rules_reviewed),
        monthlyBasis: r.monthly_basis,
        monthlyDivisorDays: r.monthly_divisor_days,
        standardHoursPerDay: r.standard_hours_per_day,
        absentDeductionMode: r.absent_deduction_mode,
        absentDeductionMultiplier: r.absent_deduction_multiplier,
        halfDayPayFraction: r.half_day_pay_fraction,
        lateRuleMode: r.late_rule_mode,
        lateGraceCount: r.late_grace_count,
        latePenaltyValue: r.late_penalty_value,
        leavePaid: Boolean(r.leave_paid),
        holidayPaid: Boolean(r.holiday_paid),
        unrecordedDayPolicy: r.unrecorded_day_policy,
        prorateMidMonthJoiner: Boolean(r.prorate_mid_month_joiner)
      });
    }
  }, []);

  const runCalculate = useCallback(async () => {
    const res = await window.api.salary.calculate({ periodStart, periodEnd, branchId: branchId || undefined });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    setCalcResult(res.data);
  }, [periodStart, periodEnd, branchId, notify]);

  const loadHistory = useCallback(async () => {
    const res = await window.api.salary.listPaymentsAdjustments({
      branchId: branchId || undefined,
      fromDate: periodStart,
      toDate: periodEnd
    });
    if (res.ok) setHistory(res.data);
  }, [branchId, periodStart, periodEnd]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    if (subTab === 'calculate') runCalculate();
    if (subTab === 'history') loadHistory();
  }, [subTab, runCalculate, loadHistory]);

  async function saveRules(e) {
    e.preventDefault();
    const res = await window.api.salary.updateRule(ruleForm);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify('Salary & deduction rules saved and audited.', 'success');
    await loadMeta();
    await runCalculate();
    onDataChanged();
  }

  async function submitAdjustment(e) {
    e.preventDefault();
    const res = await window.api.salary.addAdjustment(adjModal);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify('Salary adjustment recorded.', 'success');
    setAdjModal(null);
    await runCalculate();
    await loadHistory();
    onDataChanged();
  }

  async function handleDownload(kind) {
    const payload = {
      periodStart,
      periodEnd,
      branchId: branchId || undefined
    };
    const res =
      kind === 'pdf'
        ? await window.api.reports.exportPdf(payload)
        : await window.api.reports.exportXlsx(payload);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    if (res.data.canceled) return;
    notify(`Saved report to ${res.data.filePath}`, 'success');
    await window.api.reports.openFile(res.data.filePath);
  }

  return (
    <div>
      <div className="tabs">
        <button type="button" className={`tab-btn ${subTab === 'calculate' ? 'active' : ''}`} onClick={() => setSubTab('calculate')}>
          Monthly Salary Calculation
        </button>
        <button type="button" className={`tab-btn ${subTab === 'rules' ? 'active' : ''}`} onClick={() => setSubTab('rules')}>
          Configure Salary &amp; Deduction Rules
          {ruleForm && !ruleForm.rules_reviewed && <span className="nav-badge" style={{ marginLeft: 6 }}>!</span>}
        </button>
        <button type="button" className={`tab-btn ${subTab === 'history' ? 'active' : ''}`} onClick={() => setSubTab('history')}>
          Salary Adjustments
        </button>
      </div>

      {ruleForm && !ruleForm.rules_reviewed && subTab !== 'rules' && (
        <div className="alert alert-warning">
          <div>
            <strong>Action Required — Review Pay Rules:</strong> Please review and save the configurable salary &amp;
            deduction rules so calculations match your supermarket&apos;s exact policy.
          </div>
          <button type="button" className="btn btn-warning btn-sm" onClick={() => setSubTab('rules')}>
            Review &amp; Configure Rules
          </button>
        </div>
      )}

      {subTab === 'calculate' && (
        <>
          <div className="card">
            <div className="form-grid" style={{ alignItems: 'end' }}>
              <div className="field">
                <label>Month (Auto-sets Actual Month Days)</label>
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
                <label>Period Start</label>
                <input type="date" className="input" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
              </div>
              <div className="field">
                <label>Period End</label>
                <input type="date" className="input" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
              </div>
              <div className="field">
                <label>Branch</label>
                <select className="select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  <option value="">All Branches</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="btn-row">
                <button type="button" className="btn btn-primary" onClick={runCalculate}>
                  Recalculate
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    setAdjModal({
                      employeeId: employees[0] ? employees[0].id : '',
                      adjustmentDate: periodEnd,
                      type: 'bonus',
                      direction: 'add',
                      amount: '',
                      note: ''
                    })
                  }
                >
                  + Add Adjustment
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => handleDownload('pdf')}>
                  Download PDF
                </button>
                <button type="button" className="btn btn-success" onClick={() => handleDownload('xlsx')}>
                  Export Excel
                </button>
              </div>
            </div>
          </div>

          {calcResult && (
            <>
              <div className="alert alert-info">
                <div>
                  <strong>Configured Rule Applied:</strong> {calcResult.ruleSummary}
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSubTab('rules')}>
                  Edit Rule
                </button>
              </div>

              <div className="grid-3" style={{ marginBottom: 16 }}>
                <div className="stat-card">
                  <div className="stat-label">Total Base Salary</div>
                  <div className="stat-value">{money(calcResult.totals.baseGross)}</div>
                  <div className="stat-sub">{calcResult.rows.length} employees</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label">Total Amount Reduced</div>
                  <div className="stat-value" style={{ color: 'var(--danger)' }}>
                    {money(calcResult.totals.attendanceDeductions + calcResult.totals.adjustmentsDeduct)}
                  </div>
                  <div className="stat-sub">Attendance &amp; deduction adjustments</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label">Total Amount to Pay</div>
                  <div className="stat-value" style={{ color: 'var(--success)' }}>
                    {money(calcResult.totals.netPayable)}
                  </div>
                  <div className="stat-sub">Payable for {calcResult.periodStart} to {calcResult.periodEnd}</div>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Salary Breakdown ({calcResult.periodStart} to {calcResult.periodEnd})</h3>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th>Branch</th>
                        <th className="num">Base Salary</th>
                        <th className="num">Present</th>
                        <th className="num">Absent</th>
                        <th className="num">Holiday</th>
                        <th className="num">Amount Reduced</th>
                        <th className="num">Adj. (+)</th>
                        <th className="num">Amount to Pay</th>
                        <th>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {calcResult.rows.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="muted-text" style={{ textAlign: 'center', padding: 20 }}>
                            No employees found for the selected filter.
                          </td>
                        </tr>
                      ) : (
                        calcResult.rows.map((r) => {
                          const reduced = r.attendanceDeductions + r.adjustmentsDeduct;
                          async function handleDownload(kind) {
    const payload = {
      periodStart,
      periodEnd,
      branchId: branchId || undefined
    };
    const res =
      kind === 'pdf'
        ? await window.api.reports.exportPdf(payload)
        : await window.api.reports.exportXlsx(payload);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    if (res.data.canceled) return;
    notify(`Saved report to ${res.data.filePath}`, 'success');
    await window.api.reports.openFile(res.data.filePath);
  }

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
                                  {r.employee.employee_code}
                                </div>
                              </td>
                              <td>{r.employee.branch_name}</td>
                              <td className="num">
                                {money(r.employee.base_salary)}
                                <div className="muted-text" style={{ fontSize: 11.5 }}>
                                  {r.employee.salary_type}
                                </div>
                              </td>
                              <td className="num">{r.counts.Present}</td>
                              <td className="num">{r.counts.Absent}</td>
                              <td className="num">{r.counts.Holiday}</td>
                              <td className="num" style={{ color: reduced > 0 ? 'var(--danger)' : undefined }}>
                                {money(reduced)}
                              </td>
                              <td className="num">{money(r.adjustmentsAdd)}</td>
                              <td className="num">
                                <strong style={{ color: 'var(--success)' }}>{money(r.netPayable)}</strong>
                              </td>
                              <td>
                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDetailRow(r)}>
                                  Details
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {subTab === 'rules' && ruleForm && (
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Configurable Salary &amp; Deduction Rules</h3>
              <span className="muted-text">
                Nothing is silently assumed. Every calculation in the app and PDF reports shows these exact rules.
              </span>
            </div>
          </div>

          <form onSubmit={saveRules} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="grid-3">
              <div className="field">
                <label>Rule Profile Name</label>
                <input
                  className="input"
                  value={ruleForm.name}
                  onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="field">
                <label>Monthly Salary Daily-Rate Basis</label>
                <select
                  className="select"
                  value={ruleForm.monthlyBasis}
                  onChange={(e) => setRuleForm({ ...ruleForm, monthlyBasis: e.target.value })}
                >
                  <option value="fixed_days">Actual Month Working Days + Fixed Per-Day Divisor (e.g. Salary / 30)</option>
                  <option value="calendar_days">Actual Month Days for Both (Salary / 28, 29, 30, or 31)</option>
                </select>
              </div>
              <div className="field">
                <label>Per-Day Deduction Divisor (e.g. 30)</label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  max="31"
                  className="input"
                  disabled={ruleForm.monthlyBasis === 'calendar_days'}
                  value={ruleForm.monthlyDivisorDays}
                  onChange={(e) => setRuleForm({ ...ruleForm, monthlyDivisorDays: Number(e.target.value) })}
                />
              </div>
            </div>

            <div className="grid-3">
              <div className="field">
                <label>Absent Deduction (Monthly Staff)</label>
                <select
                  className="select"
                  value={ruleForm.absentDeductionMode}
                  onChange={(e) => setRuleForm({ ...ruleForm, absentDeductionMode: e.target.value })}
                >
                  <option value="full_daily_rate">Deduct 1.0x Daily Rate per Absent Day</option>
                  <option value="custom_multiplier">Custom Daily Rate Multiplier</option>
                  <option value="none">No Deduction for Absent</option>
                </select>
              </div>
              <div className="field">
                <label>Absent Multiplier (if Custom)</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  className="input"
                  disabled={ruleForm.absentDeductionMode !== 'custom_multiplier'}
                  value={ruleForm.absentDeductionMultiplier}
                  onChange={(e) => setRuleForm({ ...ruleForm, absentDeductionMultiplier: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label>Half Day Pay Fraction (0.0 to 1.0)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  max="1"
                  className="input"
                  value={ruleForm.halfDayPayFraction}
                  onChange={(e) => setRuleForm({ ...ruleForm, halfDayPayFraction: Number(e.target.value) })}
                />
              </div>
            </div>

            <div className="grid-3">
              <div className="field">
                <label>Late Attendance Rule</label>
                <select
                  className="select"
                  value={ruleForm.lateRuleMode}
                  onChange={(e) => setRuleForm({ ...ruleForm, lateRuleMode: e.target.value })}
                >
                  <option value="none">No Deduction for Late</option>
                  <option value="fixed_per_late">Fixed Amount per Late Day ({sym})</option>
                  <option value="percent_of_daily_rate">Percentage (%) of Daily Rate per Late</option>
                  <option value="after_grace_fixed">Grace Count, then Fixed Amount ({sym})</option>
                </select>
              </div>
              <div className="field">
                <label>Late Grace Count (Free Lates)</label>
                <input
                  type="number"
                  min="0"
                  className="input"
                  disabled={ruleForm.lateRuleMode !== 'after_grace_fixed'}
                  value={ruleForm.lateGraceCount}
                  onChange={(e) => setRuleForm({ ...ruleForm, lateGraceCount: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label>
                  {ruleForm.lateRuleMode === 'percent_of_daily_rate'
                    ? 'Late Penalty (% of daily rate)'
                    : `Late Penalty Amount (${sym})`}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  disabled={ruleForm.lateRuleMode === 'none'}
                  value={ruleForm.latePenaltyValue}
                  onChange={(e) => setRuleForm({ ...ruleForm, latePenaltyValue: Number(e.target.value) })}
                />
              </div>
            </div>

            <div className="grid-3">
              <div className="field">
                <label>Standard Hours/Day (Hourly Fallback)</label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  max="24"
                  className="input"
                  value={ruleForm.standardHoursPerDay}
                  onChange={(e) => setRuleForm({ ...ruleForm, standardHoursPerDay: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label>Unrecorded Days Policy (Monthly)</label>
                <select
                  className="select"
                  value={ruleForm.unrecordedDayPolicy}
                  onChange={(e) => setRuleForm({ ...ruleForm, unrecordedDayPolicy: e.target.value })}
                >
                  <option value="unpaid_warning">Flag as Unrecorded (No Auto-Deduction)</option>
                  <option value="deduct_daily_rate">Deduct 1.0x Daily Rate for Unrecorded Days</option>
                  <option value="ignore">Ignore Unrecorded Days</option>
                </select>
              </div>
              <div className="field" style={{ justifyContent: 'center', gap: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={ruleForm.leavePaid}
                    onChange={(e) => setRuleForm({ ...ruleForm, leavePaid: e.target.checked })}
                  />
                  &quot;Leave&quot; status is Paid
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={ruleForm.holidayPaid}
                    onChange={(e) => setRuleForm({ ...ruleForm, holidayPaid: e.target.checked })}
                  />
                  &quot;Holiday&quot; status is Paid
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={ruleForm.prorateMidMonthJoiner}
                    onChange={(e) => setRuleForm({ ...ruleForm, prorateMidMonthJoiner: e.target.checked })}
                  />
                  Pro-rate monthly salary if Start Date is mid-month
                </label>
              </div>
            </div>

            <div className="alert alert-info" style={{ marginBottom: 0 }}>
              <div>
                <strong>Live Example (February, 28 days, 3,000 salary, 1 day Leave):</strong>
                <div style={{ marginTop: 4 }}>
                  {(() => {
                    const div = ruleForm.monthlyBasis === 'calendar_days' ? 28 : Number(ruleForm.monthlyDivisorDays || 30);
                    const perDay = Math.round((3000 / div) * 100) / 100;
                    const ded = ruleForm.leavePaid ? 0 : perDay;
                    const days = ruleForm.leavePaid ? 28 : 27;
                    const finalPay = Math.round((3000 - ded) * 100) / 100;
                    return `Per-day = 3000 / ${div} = ${perDay} | Month days = 28 -> ${days} working days | Salary = 3000 - ${ded} = ${finalPay}`;
                  })()}
                </div>
              </div>
            </div>

            <div className="btn-row">
              <button type="submit" className="btn btn-primary">
                Save &amp; Confirm Salary Rules
              </button>
            </div>
          </form>
        </div>
      )}

      {subTab === 'history' && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Salary Adjustments ({history.adjustments.length})</h3>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() =>
                setAdjModal({
                  employeeId: employees[0] ? employees[0].id : '',
                  adjustmentDate: periodEnd,
                  type: 'bonus',
                  direction: 'add',
                  amount: '',
                  note: ''
                })
              }
            >
              + Add Adjustment
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Employee</th>
                  <th>Type</th>
                  <th className="num">Amount</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {history.adjustments.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted-text" style={{ textAlign: 'center', padding: 16 }}>
                      No adjustments in this period.
                    </td>
                  </tr>
                ) : (
                  history.adjustments.map((a) => (
                    <tr key={a.id}>
                      <td>{a.adjustment_date}</td>
                      <td>
                        {a.employee_name} ({a.employee_code})
                      </td>
                      <td>{a.type}</td>
                      <td className="num" style={{ color: a.direction === 'add' ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>
                        {a.direction === 'add' ? '+' : '-'}
                        {money(a.amount)}
                      </td>
                      <td>{a.note || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailRow && (
        <Modal
          title={`Calculation Breakdown — ${detailRow.employee.full_name} (${detailRow.employee.employee_code})`}
          onClose={() => setDetailRow(null)}
        >
          <div className="alert alert-info">
            <div>
              <strong>Rule Snapshot:</strong> {detailRow.ruleSnapshot.summary}
            </div>
          </div>
          <h4>Step-by-Step Calculation</h4>
          <ul>
            {detailRow.steps.map((s, i) => (
              <li key={i} style={{ marginBottom: 4 }}>
                {s}
              </li>
            ))}
          </ul>
          <div style={{ marginTop: 12 }}>
            <strong>Adjustments ({detailRow.adjustments.length}):</strong>
            {detailRow.adjustments.length === 0 ? (
              <p className="muted-text">None</p>
            ) : (
              <ul>
                {detailRow.adjustments.map((a) => (
                  <li key={a.id}>
                    {a.adjustment_date}: {a.type} ({a.direction === 'add' ? '+' : '-'}
                    {money(a.amount)}) {a.note ? `— ${a.note}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="alert alert-success" style={{ marginTop: 14, marginBottom: 0 }}>
            <strong>Amount Reduced: {money(detailRow.attendanceDeductions + detailRow.adjustmentsDeduct)}</strong>
            <strong>Amount to Pay: {money(detailRow.netPayable)}</strong>
          </div>
        </Modal>
      )}

      {adjModal && (
        <Modal title="Add Salary Adjustment" onClose={() => setAdjModal(null)} maxWidth={520}>
          <form onSubmit={submitAdjustment} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="field">
              <label>Employee *</label>
              <select
                className="select"
                value={adjModal.employeeId}
                onChange={(e) => setAdjModal({ ...adjModal, employeeId: e.target.value })}
                required
              >
                <option value="">Select employee...</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.full_name} ({e.employee_code}) — {e.branch_name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Date *</label>
                <input
                  type="date"
                  className="input"
                  value={adjModal.adjustmentDate}
                  onChange={(e) => setAdjModal({ ...adjModal, adjustmentDate: e.target.value })}
                  required
                />
              </div>
              <div className="field">
                <label>Type *</label>
                <select
                  className="select"
                  value={adjModal.type}
                  onChange={(e) => {
                    const t = e.target.value;
                    setAdjModal({
                      ...adjModal,
                      type: t,
                      direction: t === 'deduction' || t === 'advance_recovery' ? 'deduct' : 'add'
                    });
                  }}
                >
                  <option value="bonus">Bonus (+)</option>
                  <option value="overtime">Overtime (+)</option>
                  <option value="allowance">Allowance (+)</option>
                  <option value="deduction">Deduction (-)</option>
                  <option value="advance_recovery">Advance Recovery (-)</option>
                  <option value="other">Other</option>
                </select>
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Effect *</label>
                <select
                  className="select"
                  value={adjModal.direction}
                  onChange={(e) => setAdjModal({ ...adjModal, direction: e.target.value })}
                >
                  <option value="add">Addition (+)</option>
                  <option value="deduct">Deduction (-)</option>
                </select>
              </div>
              <div className="field">
                <label>Amount ({sym}) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="input"
                  value={adjModal.amount}
                  onChange={(e) => setAdjModal({ ...adjModal, amount: e.target.value })}
                  required
                />
              </div>
            </div>
            <div className="field">
              <label>Note</label>
              <input
                className="input"
                value={adjModal.note}
                onChange={(e) => setAdjModal({ ...adjModal, note: e.target.value })}
                placeholder="Reason for adjustment"
              />
            </div>
            <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setAdjModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Adjustment
              </button>
            </div>
          </form>
        </Modal>
      )}

    </div>
  );
}
