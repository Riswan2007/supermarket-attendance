import React, { useCallback, useEffect, useState } from 'react';
import Modal from '../components/Modal.jsx';
import StatusBadge from '../components/StatusBadge.jsx';

const STATUSES = ['Present', 'Absent', 'Holiday'];
const STATUS_LABELS = {
  Present: 'Present',
  Absent: 'Absent',
  Holiday: 'Holiday (Paid)'
};

function statusBtnClass(status, selected) {
  if (!selected) return 'status-choice';
  const suffix = status === 'Half day' ? 'Half' : status;
  return `status-choice selected-${suffix}`;
}

export default function AttendancePage({ user, notify, onDataChanged }) {
  const [subTab, setSubTab] = useState('record'); // 'record' | 'history'
  const [branches, setBranches] = useState([]);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [sheet, setSheet] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Correction modal state
  const [editingRow, setEditingRow] = useState(null);
  const [corrForm, setCorrForm] = useState({ status: 'Present', note: '', reason: '' });

  // History filters
  const [histBranchId, setHistBranchId] = useState('');
  const [histEmpId, setHistEmpId] = useState('');
  const [histStatus, setHistStatus] = useState('all');
  const [histFrom, setHistFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [histTo, setHistTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [employeesList, setEmployeesList] = useState([]);
  const [historyData, setHistoryData] = useState({ records: [], unrecordedDates: [] });

  const loadBranches = useCallback(async () => {
    const res = await window.api.branches.list({ includeInactive: false });
    if (res.ok) {
      setBranches(res.data);
      if (res.data.length > 0) {
        setSelectedBranchId((prev) => prev || res.data[0].id);
      }
    }
  }, []);

  useEffect(() => {
    loadBranches();
  }, [loadBranches]);

  const loadSheet = useCallback(async () => {
    if (!selectedBranchId || !selectedDate) return;
    setLoading(true);
    const res = await window.api.attendance.getSheet({ branchId: selectedBranchId, date: selectedDate });
    setLoading(false);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    setSheet(res.data);
    const nextDrafts = {};
    for (const row of res.data.rows) {
      if (!row.record && row.employee.status === 'active') {
        nextDrafts[row.employee.id] = {
          status: '',
          note: ''
        };
      }
    }
    setDrafts(nextDrafts);
  }, [selectedBranchId, selectedDate, notify]);

  useEffect(() => {
    if (subTab === 'record' || subTab === 'edit') {
      loadSheet();
    }
  }, [subTab, loadSheet]);

  const loadHistory = useCallback(async () => {
    const empRes = await window.api.employees.list({ branchId: histBranchId || undefined, status: 'all' });
    if (empRes.ok) setEmployeesList(empRes.data);

    const res = await window.api.attendance.history({
      branchId: histBranchId || undefined,
      employeeId: histEmpId || undefined,
      status: histStatus,
      fromDate: histFrom,
      toDate: histTo
    });
    if (res.ok) setHistoryData(res.data);
    else notify(res.error, 'error');
  }, [histBranchId, histEmpId, histStatus, histFrom, histTo, notify]);

  useEffect(() => {
    if (subTab === 'history') {
      loadHistory();
    }
  }, [subTab, loadHistory]);

  function updateDraft(empId, patch) {
    setDrafts((prev) => ({
      ...prev,
      [empId]: { ...(prev[empId] || {}), ...patch }
    }));
  }

  function markAllUnrecorded(status) {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const empId of Object.keys(next)) {
        next[empId] = {
          ...next[empId],
          status
        };
      }
      return next;
    });
  }

  async function handleSaveUnrecorded() {
    const entries = Object.entries(drafts)
      .filter(([, d]) => Boolean(d.status))
      .map(([employeeId, d]) => ({
        employeeId,
        status: d.status,
        note: d.note
      }));

    if (entries.length === 0) {
      notify('Please select an attendance status for at least one unrecorded employee.', 'error');
      return;
    }

    setSaving(true);
    const res = await window.api.attendance.saveBulk({
      branchId: selectedBranchId,
      date: selectedDate,
      entries,
      allowCorrection: false
    });
    setSaving(false);

    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Saved attendance for ${res.data.createdCount} employee(s).`, 'success');
    await loadSheet();
    onDataChanged();
  }

  function openCorrection(row) {
    setEditingRow(row);
    setCorrForm({
      status: row.record.status,
      note: row.record.note || '',
      reason: ''
    });
  }

  async function submitCorrection(e) {
    e.preventDefault();
    const res = await window.api.attendance.correct({
      id: editingRow.record.id,
      status: corrForm.status,
      note: corrForm.note,
      reason: corrForm.reason
    });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify('Attendance correction saved with audit log.', 'success');
    setEditingRow(null);
    if (subTab === 'record' || subTab === 'edit') await loadSheet();
    else await loadHistory();
    onDataChanged();
  }

  const activeBranch = branches.find((b) => b.id === selectedBranchId);

  return (
    <div>
      <div className="tabs">
        <button
          type="button"
          className={`tab-btn ${subTab === 'record' ? 'active' : ''}`}
          onClick={() => setSubTab('record')}
        >
          Daily Attendance Entry
        </button>
        <button
          type="button"
          className={`tab-btn ${subTab === 'edit' ? 'active' : ''}`}
          onClick={() => setSubTab('edit')}
        >
          Edit Attendance
        </button>
        <button
          type="button"
          className={`tab-btn ${subTab === 'history' ? 'active' : ''}`}
          onClick={() => setSubTab('history')}
        >
          Attendance History &amp; Unrecorded Dates
        </button>
      </div>

      {subTab === 'record' && (
        <>
          <div className="prominent-banner">
            <div>
              <div className="label">Selected Branch</div>
              <div className="big">{activeBranch ? `${activeBranch.name} (${activeBranch.code})` : 'No Branch Selected'}</div>
            </div>
            <div>
              <div className="label">Attendance Date</div>
              <div className="big">{selectedDate}</div>
            </div>
            <div>
              <div className="label">Recording Status</div>
              <div style={{ marginTop: 4 }}>
                {!sheet ? (
                  <span className="badge badge-neutral">Loading...</span>
                ) : sheet.isDateUnrecorded ? (
                  <span className="badge badge-danger" style={{ fontSize: 13 }}>
                    DATE NOT YET RECORDED (0 of {sheet.totalActiveEmployees})
                  </span>
                ) : sheet.unrecordedCount > 0 ? (
                  <span className="badge badge-warning" style={{ fontSize: 13 }}>
                    {sheet.recordedCount} of {sheet.totalActiveEmployees} Recorded ({sheet.unrecordedCount} remaining)
                  </span>
                ) : (
                  <span className="badge badge-success" style={{ fontSize: 13 }}>
                    ALL RECORDED ({sheet.recordedCount} / {sheet.totalActiveEmployees})
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="card">
            <div className="form-grid" style={{ alignItems: 'end' }}>
              <div className="field">
                <label htmlFor="att-branch">Branch</label>
                <select
                  id="att-branch"
                  className="select"
                  value={selectedBranchId}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  disabled={branches.length === 0}
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="att-date">Date</label>
                <input
                  id="att-date"
                  type="date"
                  className="input"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                />
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!sheet || sheet.unrecordedCount === 0}
                  onClick={() => markAllUnrecorded('Present')}
                >
                  Mark Unrecorded as Present
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!sheet || sheet.unrecordedCount === 0}
                  onClick={() => markAllUnrecorded('Holiday')}
                >
                  Mark Unrecorded as Holiday (Paid)
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving || !sheet || sheet.unrecordedCount === 0}
                  onClick={handleSaveUnrecorded}
                >
                  {saving ? 'Saving...' : 'Save Unrecorded Attendance'}
                </button>
              </div>
            </div>
          </div>

          {branches.length === 0 ? (
            <div className="alert alert-warning">
              No active branches available for your account.
            </div>
          ) : loading ? (
            <div className="card">Loading branch employee sheet...</div>
          ) : sheet && sheet.rows.length === 0 ? (
            <div className="card">No employees assigned to this branch yet.</div>
          ) : (
            sheet && (
              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Employee Attendance Sheet ({sheet.rows.length})</h3>
                  <span className="muted-text">Showing attendance for {selectedDate}</span>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th>Status (12h Shift)</th>
                        <th>Note</th>
                        <th>State</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sheet.rows.map((row) => {
                        const rec = row.record;
                        const draft = drafts[row.employee.id] || {};
                        if (rec) {
                          return (
                            <tr key={row.employee.id} style={{ background: '#f8fafc' }}>
                              <td>
                                <strong>{row.employee.full_name}</strong>
                                {row.employee.status === 'inactive' && (
                                  <span className="badge badge-neutral" style={{ marginLeft: 6 }}>
                                    Deactivated
                                  </span>
                                )}
                                <div className="muted-text" style={{ fontSize: 12 }}>
                                  {row.employee.employee_code} · {row.employee.job_title}
                                </div>
                              </td>
                              <td>
                                <StatusBadge value={rec.status}>
                                  {STATUS_LABELS[rec.status] || rec.status}
                                </StatusBadge>
                              </td>
                              <td>{rec.note || '—'}</td>
                              <td>
                                <span className="badge badge-success">Recorded</span>
                              </td>
                            </tr>
                          );
                        }

                        if (row.employee.status === 'inactive') {
                          return (
                            <tr key={row.employee.id} style={{ background: '#fff7ed' }}>
                              <td>
                                <strong>{row.employee.full_name}</strong>
                                <span className="badge badge-neutral" style={{ marginLeft: 6 }}>
                                  Deactivated{row.employee.deactivated_at ? ` (${row.employee.deactivated_at})` : ''}
                                </span>
                                <div className="muted-text" style={{ fontSize: 12 }}>
                                  {row.employee.employee_code} · {row.employee.job_title}
                                </div>
                              </td>
                              <td>
                                <StatusBadge value="Absent">Absent (Deactivated)</StatusBadge>
                              </td>
                              <td className="muted-text">Treated as leave until activated</td>
                              <td>
                                <span className="badge badge-neutral">Inactive — Leave</span>
                              </td>
                            </tr>
                          );
                        }

                        return (
                          <tr key={row.employee.id}>
                            <td>
                              <strong>{row.employee.full_name}</strong>
                              <div className="muted-text" style={{ fontSize: 12 }}>
                                {row.employee.employee_code} · {row.employee.job_title}
                              </div>
                            </td>
                            <td>
                              <div className="status-pills-row">
                                {STATUSES.map((st) => (
                                  <button
                                    key={st}
                                    type="button"
                                    className={statusBtnClass(st, draft.status === st)}
                                    onClick={() =>
                                      updateDraft(row.employee.id, {
                                        status: st
                                      })
                                    }
                                  >
                                    {STATUS_LABELS[st] || st}
                                  </button>
                                ))}
                              </div>
                            </td>
                            <td style={{ minWidth: 180 }}>
                              <input
                                type="text"
                                className="input input-sm"
                                placeholder="Optional note"
                                value={draft.note || ''}
                                onChange={(e) => updateDraft(row.employee.id, { note: e.target.value })}
                              />
                            </td>
                            <td>
                              {draft.status ? (
                                <span className="badge badge-warning">Ready to save</span>
                              ) : (
                                <span className="badge badge-neutral">Not recorded</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          )}
        </>
      )}

      {subTab === 'edit' && (
        <>
          <div className="prominent-banner">
            <div>
              <div className="label">Edit Recorded Attendance — Branch</div>
              <div className="big">{activeBranch ? `${activeBranch.name} (${activeBranch.code})` : 'No Branch Selected'}</div>
            </div>
            <div>
              <div className="label">Selected Date</div>
              <div className="big">{selectedDate}</div>
            </div>
            <div>
              <div className="label">Recorded Staff</div>
              <div className="big">
                {sheet ? `${sheet.recordedCount} / ${sheet.totalActiveEmployees}` : '—'}
              </div>
            </div>
          </div>

          <div className="card">
            <div className="form-grid" style={{ alignItems: 'end' }}>
              <div className="field">
                <label htmlFor="edit-att-branch">Branch</label>
                <select
                  id="edit-att-branch"
                  className="select"
                  value={selectedBranchId}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  disabled={branches.length === 0}
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="edit-att-date">Date</label>
                <input
                  id="edit-att-date"
                  type="date"
                  className="input"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                />
              </div>
              <div>
                <button type="button" className="btn btn-secondary" onClick={loadSheet} disabled={loading}>
                  Refresh List
                </button>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="card">Loading recorded attendance...</div>
          ) : !sheet || sheet.rows.filter((r) => Boolean(r.record)).length === 0 ? (
            <div className="card">
              <p className="muted-text" style={{ margin: '0 0 12px' }}>
                No recorded attendance entries found for {activeBranch ? activeBranch.name : 'this branch'} on {selectedDate}.
              </p>
              <button type="button" className="btn btn-primary" onClick={() => setSubTab('record')}>
                Go to Daily Attendance Entry
              </button>
            </div>
          ) : (
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">
                  Recorded Attendance for {selectedDate} ({sheet.rows.filter((r) => Boolean(r.record)).length})
                </h3>
                <span className="muted-text">Click Edit on any employee to change their status or note.</span>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Current Status</th>
                      <th>Note</th>
                      <th>Last Updated</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.rows
                      .filter((r) => Boolean(r.record))
                      .map((row) => (
                        <tr key={row.employee.id}>
                          <td>
                            <strong>{row.employee.full_name}</strong>
                            <div className="muted-text" style={{ fontSize: 12 }}>
                              {row.employee.employee_code} · {row.employee.job_title}
                            </div>
                          </td>
                          <td>
                            <StatusBadge value={row.record.status}>
                              {STATUS_LABELS[row.record.status] || row.record.status}
                            </StatusBadge>
                          </td>
                          <td>{row.record.note || '—'}</td>
                          <td className="muted-text" style={{ fontSize: 12.5 }}>
                            {row.record.updated_by_username} · {new Date(row.record.updated_at).toLocaleString()}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => openCorrection(row)}
                            >
                              Edit Attendance
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {subTab === 'history' && (
        <>
          <div className="card">
            <div className="form-grid" style={{ alignItems: 'end' }}>
              <div className="field">
                <label>Branch</label>
                <select
                  className="select"
                  value={histBranchId}
                  onChange={(e) => setHistBranchId(e.target.value)}
                >
                  {<option value="">All Branches</option>}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Employee</label>
                <select className="select" value={histEmpId} onChange={(e) => setHistEmpId(e.target.value)}>
                  <option value="">All Employees</option>
                  {employeesList.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.full_name} ({emp.employee_code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Status</label>
                <select className="select" value={histStatus} onChange={(e) => setHistStatus(e.target.value)}>
                  <option value="all">All Statuses</option>
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABELS[s] || s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>From Date</label>
                <input type="date" className="input" value={histFrom} onChange={(e) => setHistFrom(e.target.value)} />
              </div>
              <div className="field">
                <label>To Date</label>
                <input type="date" className="input" value={histTo} onChange={(e) => setHistTo(e.target.value)} />
              </div>
              <div>
                <button type="button" className="btn btn-primary" onClick={loadHistory}>
                  Apply Filters
                </button>
              </div>
            </div>
          </div>

          {historyData.unrecordedDates && historyData.unrecordedDates.length > 0 && (
            <div className="card" style={{ borderColor: '#fcd34d', background: '#fffbeb' }}>
              <div className="card-header">
                <h3 className="card-title" style={{ color: '#92400e' }}>
                  Unrecorded / Partially Recorded Dates in Range ({historyData.unrecordedDates.length})
                </h3>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {historyData.unrecordedDates.slice(0, 24).map((u) => (
                  <button
                    key={`${u.branch_id}-${u.date}`}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSelectedBranchId(u.branch_id);
                      setSelectedDate(u.date);
                      setSubTab('record');
                    }}
                  >
                    {u.date} · {u.branch_name} ({u.recorded_count}/{u.active_employees})
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Attendance Records ({historyData.records.length})</h3>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Branch</th>
                    <th>Employee</th>
                    <th>Status</th>
                    <th>Note</th>
                    <th>Last Updated By</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {historyData.records.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="muted-text" style={{ textAlign: 'center', padding: 20 }}>
                        No attendance records match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    historyData.records.map((r) => (
                      <tr key={r.id}>
                        <td>{r.attendance_date}</td>
                        <td>{r.branch_name}</td>
                        <td>
                          <strong>{r.employee_name}</strong> ({r.employee_code})
                        </td>
                        <td>
                          <StatusBadge value={r.status}>
                            {STATUS_LABELS[r.status] || r.status}
                          </StatusBadge>
                        </td>
                        <td>{r.note || '—'}</td>
                        <td>
                          <span className="muted-text">{r.updated_by_username}</span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() =>
                              openCorrection({
                                employee: { full_name: r.employee_name, employee_code: r.employee_code },
                                record: r
                              })
                            }
                          >
                            Correct
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {editingRow && (
        <Modal
          title={`Correct Attendance — ${editingRow.employee.full_name} (${editingRow.record.attendance_date})`}
          onClose={() => setEditingRow(null)}
        >
          <form onSubmit={submitCorrection} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="alert alert-info" style={{ marginBottom: 0 }}>
              Every attendance correction is recorded in the Audit History with your username and reason.
            </div>
            <div className="field">
              <label>Status</label>
              <select
                className="select"
                value={corrForm.status}
                onChange={(e) => setCorrForm({ ...corrForm, status: e.target.value })}
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s] || s}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Note</label>
              <input
                className="input"
                value={corrForm.note}
                onChange={(e) => setCorrForm({ ...corrForm, note: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Reason for Correction (Required)</label>
              <input
                className="input"
                value={corrForm.reason}
                onChange={(e) => setCorrForm({ ...corrForm, reason: e.target.value })}
                placeholder="e.g. Employee forgot to sign in at morning shift"
                required
              />
            </div>
            <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setEditingRow(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Correction
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
