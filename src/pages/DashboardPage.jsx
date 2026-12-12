import React, { useEffect, useState } from 'react';
import StatusBadge from '../components/StatusBadge.jsx';

export default function DashboardPage({ user, syncInfo, onNavigate }) {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      const res = await window.api.dashboard.summary();
      if (active && res.ok) setSummary(res.data);
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, []);

  if (loading) return <div className="card">Loading dashboard...</div>;
  if (!summary) return <div className="card">Could not load dashboard summary.</div>;

  const isAdmin = user.role === 'admin';

  return (
    <div>
      {isAdmin && !summary.rulesReviewed && (
        <div className="alert alert-warning">
          <div>
            <strong>Salary Rules Not Yet Confirmed:</strong> Before running payroll, please review and configure
            your supermarket&apos;s deduction &amp; pay rules (Monthly divisor, Absent, Late, Half day, Leave, Holiday).
          </div>
          <button type="button" className="btn btn-warning btn-sm" onClick={() => onNavigate('salary')}>
            Configure Rules
          </button>
        </div>
      )}

      {isAdmin && summary.openConflicts > 0 && (
        <div className="alert alert-danger">
          <div>
            <strong>Sync Conflicts Require Review:</strong> {summary.openConflicts} record(s) were modified on
            multiple devices. Review them before overwriting data.
          </div>
          <button type="button" className="btn btn-danger btn-sm" onClick={() => onNavigate('sync')}>
            Resolve Conflicts
          </button>
        </div>
      )}

      <div className="grid-4" style={{ marginBottom: 18 }}>
        <div className="stat-card">
          <div className="stat-label">{isAdmin ? 'Active Branches' : 'Assigned Branches'}</div>
          <div className="stat-value">{summary.branchCount}</div>
          <div className="stat-sub">{summary.totalEmployees} active employees</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Recorded Today ({summary.today})</div>
          <div className="stat-value">
            {summary.recordedToday} / {summary.totalEmployees}
          </div>
          <div className="stat-sub">
            Present: {summary.presentToday} · Late: {summary.lateToday} · Absent: {summary.absentToday}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Local Sync Status</div>
          <div className="stat-value" style={{ fontSize: 20, marginTop: 10 }}>
            <StatusBadge value={syncInfo ? syncInfo.stateLabel : 'Offline'} />
          </div>
          <div className="stat-sub">{summary.pendingSync} local change(s) pending sync</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Quick Action</div>
          <div style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-primary" onClick={() => onNavigate('attendance')}>
              Record Today&apos;s Attendance
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Today&apos;s Branch Recording Status ({summary.today})</h3>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('attendance')}>
            Open Attendance Screen
          </button>
        </div>

        {summary.branchCount === 0 ? (
          <p className="muted-text">
            No active branches yet. Go to &quot;Branches &amp; Employees&quot; to add your first branch (or load Demo Data in Settings).
          </p>
        ) : summary.unrecordedBranchesToday.length === 0 ? (
          <div className="alert alert-success" style={{ marginBottom: 0 }}>
            <span>All active employees in accessible branch(es) have attendance recorded for today ({summary.today}).</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Branch</th>
                  <th className="num">Recorded</th>
                  <th className="num">Active Staff</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {summary.unrecordedBranchesToday.map((b) => (
                  <tr key={b.branch_id}>
                    <td>
                      <strong>{b.branch_name}</strong>
                    </td>
                    <td className="num">{b.recorded}</td>
                    <td className="num">{b.total}</td>
                    <td>
                      <StatusBadge value={b.recorded === 0 ? 'Conflict' : 'Pending sync'}>
                        {b.recorded === 0 ? 'Not Yet Recorded' : 'Partially Recorded'}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {isAdmin && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Administrator Shortcuts</h3>
          </div>
          <div className="btn-row">
            <button type="button" className="btn btn-secondary" onClick={() => onNavigate('branches')}>
              Manage Branches &amp; Employees
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => onNavigate('salary')}>
              Calculate Monthly Salaries
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => onNavigate('reports')}>
              Generate PDF / Excel Report
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => onNavigate('sync')}>
              Google Sheets Setup &amp; Sync
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
