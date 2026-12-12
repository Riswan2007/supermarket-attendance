import React from 'react';

const MAP = {
  Present: 'badge-success',
  Absent: 'badge-danger',
  Late: 'badge-warning',
  'Half day': 'badge-purple',
  Leave: 'badge-info',
  Holiday: 'badge-info',
  active: 'badge-success',
  inactive: 'badge-neutral',
  Synced: 'badge-success',
  'Pending sync': 'badge-warning',
  Syncing: 'badge-info',
  Offline: 'badge-neutral',
  'Sync error': 'badge-danger',
  Conflict: 'badge-danger',
  'Not connected': 'badge-neutral'
};

export default function StatusBadge({ value, children }) {
  const cls = MAP[value] || 'badge-neutral';
  return <span className={`badge ${cls}`}>{children || value}</span>;
}
