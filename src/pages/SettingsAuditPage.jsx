import React, { useCallback, useEffect, useState } from 'react';
import Modal from '../components/Modal.jsx';

const CURRENCIES = [
  { code: 'AED', symbol: 'AED ', label: 'AED - UAE Dirham' },
  { code: 'SAR', symbol: 'SAR ', label: 'SAR - Saudi Riyal' },
  { code: 'USD', symbol: '$', label: 'USD ($) - US Dollar' },
  { code: 'EUR', symbol: '€', label: 'EUR (€) - Euro' },
  { code: 'GBP', symbol: '£', label: 'GBP (£) - British Pound' },
  { code: 'INR', symbol: '₹', label: 'INR (₹) - Indian Rupee' },
  { code: 'PKR', symbol: 'Rs ', label: 'PKR (Rs) - Pakistani Rupee' },
  { code: 'MYR', symbol: 'RM ', label: 'MYR (RM) - Malaysian Ringgit' }
];

export default function SettingsAuditPage({ currentUser, notify, onSettingsUpdated }) {
  const [subTab, setSubTab] = useState('settings');
  const [settings, setSettings] = useState(null);
  const [supermarketName, setSupermarketName] = useState('');
  const [currencyCode, setCurrencyCode] = useState('AED');
  const [currencySymbol, setCurrencySymbol] = useState('AED ');
  const [adminFullName, setAdminFullName] = useState(currentUser ? currentUser.full_name : '');
  const [adminPassword, setAdminPassword] = useState('');

  const [auditLogs, setAuditLogs] = useState([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditEntity, setAuditEntity] = useState('');
  const [confirmRestore, setConfirmRestore] = useState(false);

  const loadSettings = useCallback(async () => {
    const res = await window.api.settings.get();
    if (res.ok) {
      setSettings(res.data);
      setSupermarketName(res.data.supermarket_name || '');
      setCurrencyCode(res.data.currency_code || 'AED');
      setCurrencySymbol(res.data.currency_symbol || 'AED ');
    }
  }, []);

  const loadAudit = useCallback(async () => {
    const res = await window.api.audit.query({
      search: auditSearch || undefined,
      entityType: auditEntity || undefined,
      limit: 300
    });
    if (res.ok) setAuditLogs(res.data);
  }, [auditSearch, auditEntity]);

  useEffect(() => {
    loadSettings();
    loadAudit();
  }, [loadSettings, loadAudit]);

  async function saveSettings(e) {
    e.preventDefault();
    const res = await window.api.settings.update({
      supermarketName,
      currencyCode,
      currencySymbol
    });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify('Application settings saved.', 'success');
    await loadSettings();
    onSettingsUpdated();
  }

  async function handleBackup() {
    const res = await window.api.settings.backup();
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    if (!res.data.canceled) notify(`Backup saved to ${res.data.filePath}`, 'success');
  }

  async function handleRestore() {
    setConfirmRestore(false);
    const res = await window.api.settings.restore();
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    if (!res.data.canceled) {
      notify('Local database restored from backup. Reloading...', 'success');
      await loadSettings();
      await loadAudit();
      onSettingsUpdated();
    }
  }

  async function handleDemo(action) {
    const res =
      action === 'load' ? await window.api.settings.loadDemo() : await window.api.settings.removeDemo();
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(
      action === 'load'
        ? 'Clearly labeled Demo Data loaded (2 branches, 5 demo employees).'
        : 'All Demo Data removed cleanly.',
      'success'
    );
    await loadSettings();
    await loadAudit();
    onSettingsUpdated();
  }

  return (
    <div>
      <div className="tabs">
        <button type="button" className={`tab-btn ${subTab === 'settings' ? 'active' : ''}`} onClick={() => setSubTab('settings')}>
          Store Settings, Backup &amp; Demo Data
        </button>
        <button type="button" className={`tab-btn ${subTab === 'audit' ? 'active' : ''}`} onClick={() => setSubTab('audit')}>
          Audit History ({auditLogs.length})
        </button>
      </div>

      {subTab === 'settings' && settings && (
        <div className="grid-2">
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Supermarket Branding &amp; Currency</h3>
            </div>
            <form onSubmit={saveSettings} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="field">
                <label>Supermarket Name (shown on app &amp; PDF reports)</label>
                <input
                  className="input"
                  value={supermarketName}
                  onChange={(e) => setSupermarketName(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label>Currency Preset</label>
                <select
                  className="select"
                  value={CURRENCIES.some((c) => c.code === currencyCode) ? currencyCode : 'CUSTOM'}
                  onChange={(e) => {
                    const found = CURRENCIES.find((c) => c.code === e.target.value);
                    if (found) {
                      setCurrencyCode(found.code);
                      setCurrencySymbol(found.symbol);
                    }
                  }}
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                  <option value="CUSTOM">Custom Currency</option>
                </select>
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>Currency Code</label>
                  <input
                    className="input"
                    value={currencyCode}
                    onChange={(e) => setCurrencyCode(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label>Currency Symbol</label>
                  <input
                    className="input"
                    value={currencySymbol}
                    onChange={(e) => setCurrencySymbol(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div>
                <button type="submit" className="btn btn-primary">
                  Save Settings
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Local Data Safety, Backup &amp; Demo Data</h3>
            </div>
            <div className="muted-text" style={{ marginBottom: 12 }}>
              Database file location: <code>{settings.dbPath}</code>
            </div>
            <div className="btn-row" style={{ marginBottom: 18 }}>
              <button type="button" className="btn btn-primary" onClick={handleBackup}>
                Export Local Backup (.json)
              </button>
              <button type="button" className="btn btn-danger" onClick={() => setConfirmRestore(true)}>
                Restore from Backup
              </button>
            </div>

            <hr style={{ border: 'none', borderTop: '1px solid var(--border-light)', margin: '14px 0' }} />

            <h4 style={{ margin: '0 0 8px' }}>Sample / Demo Data (Optional)</h4>
            <p className="muted-text" style={{ marginBottom: 10 }}>
              Every demo branch and employee is clearly tagged with <strong>(Demo)</strong> and can be removed in one click.
            </p>
            {settings.demo_data_loaded === '1' ? (
              <button type="button" className="btn btn-danger" onClick={() => handleDemo('remove')}>
                Remove All Demo Data
              </button>
            ) : (
              <button type="button" className="btn btn-secondary" onClick={() => handleDemo('load')}>
                Load Labeled Demo Data
              </button>
            )}

            <hr style={{ border: 'none', borderTop: '1px solid var(--border-light)', margin: '16px 0' }} />

            <h4 style={{ margin: '0 0 8px' }}>Administrator Account (@{currentUser && currentUser.username})</h4>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const res = await window.api.users.update({
                  id: currentUser.id,
                  fullName: adminFullName,
                  password: adminPassword || undefined
                });
                if (!res.ok) {
                  notify(res.error, 'error');
                  return;
                }
                setAdminPassword('');
                notify('Administrator account updated.', 'success');
                onSettingsUpdated();
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <div className="grid-2">
                <div className="field">
                  <label>Full Name</label>
                  <input
                    className="input"
                    value={adminFullName}
                    onChange={(e) => setAdminFullName(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label>New Password (leave blank to keep current)</label>
                  <input
                    type="password"
                    className="input"
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    placeholder="Min 6 characters"
                  />
                </div>
              </div>
              <div>
                <button type="submit" className="btn btn-secondary btn-sm">
                  Update Administrator Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {subTab === 'audit' && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Audit History</h3>
            <div className="btn-row">
              <select className="select select-sm" value={auditEntity} onChange={(e) => setAuditEntity(e.target.value)}>
                <option value="">All Record Types</option>
                <option value="attendance">Attendance</option>
                <option value="employee_salary">Employee Salary</option>
                <option value="salary_rule">Salary Rules</option>
                <option value="salary_adjustment">Salary Adjustments</option>
                <option value="salary_payment">Salary Payments</option>
                <option value="branch">Branches</option>
                <option value="employee">Employees</option>
                <option value="user">Users</option>
                <option value="sync_config">Sync Config</option>
              </select>
              <input
                className="input input-sm"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Search user, action, summary..."
              />
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadAudit}>
                Filter
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>User</th>
                  <th>Action</th>
                  <th>Type</th>
                  <th>Summary</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="muted-text" style={{ textAlign: 'center', padding: 18 }}>
                      No audit records match the current filter.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((a) => (
                    <tr key={a.id}>
                      <td style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>
                        {new Date(a.timestamp).toLocaleString()}
                      </td>
                      <td>
                        <strong>{a.actor_username}</strong> ({a.actor_role})
                      </td>
                      <td>
                        <span className="badge badge-neutral">{a.action}</span>
                      </td>
                      <td>{a.entity_type}</td>
                      <td>{a.summary}</td>
                      <td className="muted-text">{a.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {confirmRestore && (
        <Modal title="Confirm Database Restore" onClose={() => setConfirmRestore(false)} maxWidth={480}>
          <div className="alert alert-danger">
            <strong>Warning:</strong> Restoring from a backup file will replace all current branches, employees,
            attendance records, salary data, and users on this computer with the contents of the backup file.
          </div>
          <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmRestore(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={handleRestore}>
              Choose Backup File &amp; Restore
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
