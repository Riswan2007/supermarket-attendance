import React, { useCallback, useEffect, useState } from 'react';
import StatusBadge from '../components/StatusBadge.jsx';

export default function SyncPage({ isOnline, notify, onSyncStatusChanged }) {
  const [overview, setOverview] = useState(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [linkInput, setLinkInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);

  const load = useCallback(async () => {
    const res = await window.api.sync.overview(isOnline);
    if (res.ok) {
      setOverview(res.data);
      setClientId(res.data.clientId || '');
      setClientSecret(res.data.hasClientSecret ? '***UNCHANGED***' : '');
      setLinkInput(res.data.spreadsheetId || '');
    }
  }, [isOnline]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!window.api.sync.onProgress) return undefined;
    return window.api.sync.onProgress((info) => {
      setProgress(info);
    });
  }, []);

  async function saveOAuthCreds(e) {
    e.preventDefault();
    const res = await window.api.sync.saveConfig({ clientId, clientSecret });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify('Google OAuth configuration saved.', 'success');
    await load();
  }

  async function handleConnectGoogle() {
    setBusy(true);
    await window.api.sync.saveConfig({ clientId, clientSecret });
    const res = await window.api.sync.connectGoogle();
    setBusy(false);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Connected Google account: ${res.data.email || 'Authorized'}`, 'success');
    await load();
    onSyncStatusChanged();
  }

  async function handleDisconnect() {
    const res = await window.api.sync.disconnectGoogle();
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify('Disconnected Google account.', 'info');
    await load();
    onSyncStatusChanged();
  }

  async function handleCreateWorkbook() {
    setBusy(true);
    const res = await window.api.sync.createWorkbook({ title: newTitle });
    setBusy(false);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Created and linked workbook "${res.data.title}".`, 'success');
    await load();
    onSyncStatusChanged();
  }

  async function handleLinkWorkbook() {
    setBusy(true);
    const res = await window.api.sync.linkWorkbook({ spreadsheetIdOrUrl: linkInput });
    setBusy(false);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Linked workbook "${res.data.title}".`, 'success');
    await load();
    onSyncStatusChanged();
  }

  async function handleSyncNow() {
    setBusy(true);
    setProgress({ pushedCount: 0, remainingPending: overview ? overview.pendingCount : 0, message: 'Starting batch upload...' });
    const res = await window.api.sync.runNow(isOnline);
    setBusy(false);
    setProgress(null);
    if (!res.ok) {
      notify(res.error, 'error');
      await load();
      onSyncStatusChanged();
      return;
    }
    notify(res.data.message, res.data.conflictCount > 0 ? 'info' : 'success');
    await load();
    onSyncStatusChanged();
  }

  async function handleResolve(conflictId, resolution) {
    const res = await window.api.sync.resolveConflict({ conflictId, resolution });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Conflict resolved using ${resolution} version.`, 'success');
    await load();
    onSyncStatusChanged();
  }

  if (!overview) return <div className="card">Loading sync configuration...</div>;

  const openConflicts = overview.conflicts.filter((c) => c.status === 'open');

  return (
    <div>
      <div className="grid-4" style={{ marginBottom: 18 }}>
        <div className="stat-card">
          <div className="stat-label">Sync Status</div>
          <div className="stat-value" style={{ fontSize: 20, marginTop: 10 }}>
            <StatusBadge value={busy ? 'Syncing' : overview.stateLabel} />
          </div>
          <div className="stat-sub">{overview.isOnline ? 'Internet detected' : 'Offline — saving locally'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Pending Local Changes</div>
          <div className="stat-value">{overview.pendingCount}</div>
          <div className="stat-sub">Queued safely in local SQLite</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Open Conflicts</div>
          <div className="stat-value" style={{ color: openConflicts.length > 0 ? 'var(--danger)' : 'var(--success)' }}>
            {openConflicts.length}
          </div>
          <div className="stat-sub">Multi-device edits flagged for review</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Last Successful Sync</div>
          <div className="stat-value" style={{ fontSize: 15, marginTop: 12 }}>
            {overview.lastSyncAt ? new Date(overview.lastSyncAt).toLocaleString() : 'Never'}
          </div>
          <div className="stat-sub">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ marginTop: 6 }}
              disabled={busy || !overview.isOnline || !overview.isConnected || !overview.spreadsheetId}
              onClick={handleSyncNow}
            >
              {busy ? 'Syncing...' : 'Sync Now'}
            </button>
          </div>
        </div>
      </div>

      {busy && progress && (
        <div className="alert alert-info">
          <div>
            <strong>Batch Sync in Progress:</strong> {progress.message} ({progress.pushedCount} uploaded
            {progress.remainingPending > 0 ? `, ${progress.remainingPending} remaining` : ''})
          </div>
        </div>
      )}

      {overview.lastError && (
        <div className="alert alert-danger">
          <div>
            <strong>Last Sync Error:</strong> {overview.lastError}
          </div>
        </div>
      )}

      {openConflicts.length > 0 && (
        <div className="card" style={{ borderColor: '#fca5a5' }}>
          <div className="card-header">
            <h3 className="card-title" style={{ color: 'var(--danger)' }}>
              Sync Conflicts Requiring Administrator Review ({openConflicts.length})
            </h3>
          </div>
          <p className="muted-text">
            These records were edited on both this computer and another device since the last sync. Choose which version to keep:
          </p>
          {openConflicts.map((c) => {
            const localObj = JSON.parse(c.local_snapshot);
            const remoteObj = JSON.parse(c.remote_snapshot);
            return (
              <div key={c.id} className="card" style={{ background: '#fef2f2', borderColor: '#fecaca' }}>
                <div className="card-header">
                  <strong>
                    {c.entity_type.toUpperCase()} — ID: {c.entity_id}
                  </strong>
                  <span className="muted-text">Detected: {new Date(c.detected_at).toLocaleString()}</span>
                </div>
                <div className="grid-2">
                  <div>
                    <div className="badge badge-info" style={{ marginBottom: 6 }}>
                      Local Version (v{c.local_version})
                    </div>
                    <pre style={{ background: '#fff', padding: 10, borderRadius: 6, fontSize: 12, overflowX: 'auto' }}>
                      {JSON.stringify(localObj, null, 2)}
                    </pre>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleResolve(c.id, 'local')}
                    >
                      Keep Local Version
                    </button>
                  </div>
                  <div>
                    <div className="badge badge-purple" style={{ marginBottom: 6 }}>
                      Google Sheets Version (v{c.remote_version})
                    </div>
                    <pre style={{ background: '#fff', padding: 10, borderRadius: 6, fontSize: 12, overflowX: 'auto' }}>
                      {JSON.stringify(remoteObj, null, 2)}
                    </pre>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleResolve(c.id, 'remote')}
                    >
                      Use Google Sheets Version
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">1. Google Account Authorization (OAuth 2.0)</h3>
            {overview.isConnected ? (
              <StatusBadge value="Synced">Connected</StatusBadge>
            ) : (
              <StatusBadge value="Not connected" />
            )}
          </div>
          <div className="alert alert-info">
            <div>
              <strong>Security &amp; Permissions:</strong> Your Google password is <strong>never</strong> stored in this app.
              Signing in opens Google&apos;s official login page in your browser and stores an encrypted OAuth token locally using Windows DPAPI.
              <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                <li>
                  <code>spreadsheets</code>: Create, read, and update attendance &amp; salary tabs in your chosen workbook.
                </li>
                <li>
                  <code>drive.file</code>: Access only spreadsheets created or opened by this app (never your other Google Drive files).
                </li>
                <li>
                  <code>userinfo.email</code>: Display which Google account is connected.
                </li>
              </ul>
            </div>
          </div>

          <form onSubmit={saveOAuthCreds} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label>Google OAuth Desktop Client ID</label>
              <input
                className="input"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="123456789-abc....apps.googleusercontent.com"
              />
            </div>
            <div className="field">
              <label>Google OAuth Client Secret (if required by your Google Desktop OAuth client)</label>
              <input
                type="password"
                className="input"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="Optional for PKCE / provided by Google Desktop OAuth client"
              />
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-secondary">
                Save Client Credentials
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !overview.isOnline}
                onClick={handleConnectGoogle}
              >
                {overview.isConnected ? 'Reconnect Google Account' : 'Sign In with Google'}
              </button>
              {overview.isConnected && (
                <button type="button" className="btn btn-danger" onClick={handleDisconnect}>
                  Disconnect
                </button>
              )}
            </div>
            {overview.accountEmail && (
              <div className="muted-text">
                Connected Google Account: <strong>{overview.accountEmail}</strong>
              </div>
            )}
          </form>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">2. Choose or Create Google Sheets Workbook</h3>
          </div>
          {overview.spreadsheetId ? (
            <div className="alert alert-success">
              <div>
                <strong>Linked Workbook:</strong> {overview.spreadsheetTitle || 'Google Spreadsheet'}
                <div style={{ fontSize: 12 }}>ID: {overview.spreadsheetId}</div>
              </div>
            </div>
          ) : (
            <div className="alert alert-warning">
              No workbook linked yet. The app still works 100% offline without Google Sheets.
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="field">
              <label>Create a New Workbook in Google Sheets</label>
              <div className="btn-row">
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Mabrook Supermarket Attendance & Payroll 2026"
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !overview.isConnected || !overview.isOnline}
                  onClick={handleCreateWorkbook}
                >
                  Create Workbook
                </button>
              </div>
            </div>

            <div className="field">
              <label>Or Link an Existing Workbook (Paste URL or Spreadsheet ID)</label>
              <div className="btn-row">
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={linkInput}
                  onChange={(e) => setLinkInput(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy || !overview.isConnected || !overview.isOnline}
                  onClick={handleLinkWorkbook}
                >
                  Link Workbook
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Recent Sync History</h3>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Status</th>
                <th className="num">Pushed</th>
                <th className="num">Pulled</th>
                <th className="num">Conflicts</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {overview.logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="muted-text" style={{ textAlign: 'center', padding: 18 }}>
                    No sync runs recorded yet.
                  </td>
                </tr>
              ) : (
                overview.logs.map((l) => (
                  <tr key={l.id}>
                    <td>{new Date(l.started_at).toLocaleString()}</td>
                    <td>
                      <StatusBadge
                        value={
                          l.status === 'success'
                            ? 'Synced'
                            : l.status === 'partial_conflict'
                              ? 'Conflict'
                              : 'Sync error'
                        }
                      >
                        {l.status}
                      </StatusBadge>
                    </td>
                    <td className="num">{l.pushed_count}</td>
                    <td className="num">{l.pulled_count}</td>
                    <td className="num">{l.conflict_count}</td>
                    <td>{l.message}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
