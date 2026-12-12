import React from 'react';

export default function Sidebar({ user, supermarketName, activeTab, onNavigate, syncInfo }) {
  const items = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'attendance', label: 'Branch Attendance' },
    { id: 'branches', label: 'Branches & Employees' },
    { id: 'salary', label: 'Salary Calculation' },
    { id: 'reports', label: 'Reports & PDF Export' },
    {
      id: 'sync',
      label: 'Google Sheets Sync',
      badge: syncInfo && syncInfo.openConflictCount > 0 ? syncInfo.openConflictCount : null
    },
    { id: 'settings', label: 'Settings & Audit Log' }
  ];

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <div className="brand-tag">Attendance &amp; Payroll</div>
        <h1>{supermarketName}</h1>
      </div>
      <nav className="sidebar-nav" aria-label="Main navigation">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
            onClick={() => onNavigate(item.id)}
          >
            <span>{item.label}</span>
            {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
          </button>
        ))}
      </nav>
      <div className="sidebar-footer">
        <div style={{ color: '#e2e8f0', fontWeight: 600 }}>{user.full_name}</div>
        <div>Administrator (@{user.username})</div>
      </div>
    </aside>
  );
}
