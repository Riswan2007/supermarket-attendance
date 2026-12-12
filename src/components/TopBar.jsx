import React from 'react';
import StatusBadge from './StatusBadge.jsx';

const PAGE_TITLES = {
  dashboard: 'Dashboard Overview',
  attendance: 'Branch Attendance',
  branches: 'Branches & Employees',
  users: 'Administrator Profile',
  salary: 'Monthly Salary Calculation',
  reports: 'Reports, PDF & Excel Export',
  sync: 'Google Sheets Connection & Sync',
  settings: 'Settings & Audit History'
};

export default function TopBar({ activeTab, user, syncInfo, isSyncing, onNavigateSync, onLogout }) {
  const displayStatus = isSyncing ? 'Syncing' : syncInfo ? syncInfo.stateLabel : 'Offline';

  return (
    <header className="topbar">
      <h2 className="topbar-title">{PAGE_TITLES[activeTab] || 'Supermarket Manager'}</h2>
      <div className="topbar-right">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onNavigateSync}
          title={
            syncInfo && syncInfo.lastError
              ? `Last sync error: ${syncInfo.lastError}`
              : 'Local-first storage sync status'
          }
          style={{ cursor: 'pointer' }}
        >
          <StatusBadge value={displayStatus} />
          {syncInfo && syncInfo.pendingCount > 0 && (
            <span style={{ fontSize: 12, color: '#475569' }}>{syncInfo.pendingCount} pending</span>
          )}
        </button>

        <span className="badge badge-info">Admin: {user.full_name}</span>

        <button type="button" className="btn btn-secondary btn-sm" onClick={onLogout}>
          Sign Out
        </button>
      </div>
    </header>
  );
}
