import React, { useState } from 'react';

export default function SetupAdminPage({ onCreated, notify }) {
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setErr('');
    if (password !== confirm) {
      setErr('Passwords do not match.');
      return;
    }
    setBusy(true);
    const res = await window.api.auth.createInitialAdmin({ fullName, username, password });
    setBusy(false);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    notify('Administrator account created. Welcome!', 'success');
    onCreated(res.data);
  }

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="badge badge-info" style={{ marginBottom: 10 }}>
          First-Time Setup
        </div>
        <h2>Create Administrator Account</h2>
        <p className="muted-text" style={{ marginBottom: 18 }}>
          No users exist yet on this computer. Create the first administrator account to manage branches,
          employees, salaries, reports, and Google Sheets sync.
        </p>

        {err && <div className="alert alert-danger">{err}</div>}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field">
            <label htmlFor="setup-name">Administrator Full Name</label>
            <input
              id="setup-name"
              className="input"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Sarah Ahmed"
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="setup-user">Username</label>
            <input
              id="setup-user"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. admin"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="setup-pass">Password (minimum 6 characters)</label>
            <input
              id="setup-pass"
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="setup-confirm">Confirm Password</label>
            <input
              id="setup-confirm"
              type="password"
              className="input"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy} style={{ marginTop: 4 }}>
            {busy ? 'Creating Account...' : 'Create Administrator & Launch'}
          </button>
        </form>
      </div>
    </div>
  );
}
