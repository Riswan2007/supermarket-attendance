import React, { useState } from 'react';

export default function LoginPage({ supermarketName, onLogin, notify }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    const res = await window.api.auth.login({ username, password });
    setBusy(false);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    notify(`Signed in as ${res.data.full_name}`, 'success');
    onLogin(res.data);
  }

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="badge badge-neutral" style={{ marginBottom: 10 }}>
          Offline-First Desktop App
        </div>
        <h2>{supermarketName}</h2>
        <p className="muted-text" style={{ marginBottom: 18 }}>
          Sign in with your Administrator account.
        </p>

        {err && <div className="alert alert-danger">{err}</div>}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field">
            <label htmlFor="login-user">Username</label>
            <input
              id="login-user"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Enter your username"
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="login-pass">Password</label>
            <input
              id="login-pass"
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              required
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy} style={{ marginTop: 4 }}>
            {busy ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
