import React, { useCallback, useEffect, useState } from 'react';
import Sidebar from './components/Sidebar.jsx';
import TopBar from './components/TopBar.jsx';
import Toast from './components/Toast.jsx';
import SetupAdminPage from './pages/SetupAdminPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import AttendancePage from './pages/AttendancePage.jsx';
import BranchesEmployeesPage from './pages/BranchesEmployeesPage.jsx';
import SalaryPage from './pages/SalaryPage.jsx';
import ReportsPage from './pages/ReportsPage.jsx';
import SyncPage from './pages/SyncPage.jsx';
import SettingsAuditPage from './pages/SettingsAuditPage.jsx';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [hasUsers, setHasUsers] = useState(true);
  const [user, setUser] = useState(null);
  const [settings, setSettings] = useState({
    supermarket_name: 'Mabrook Supermarket',
    currency_code: 'AED',
    currency_symbol: 'AED '
  });
  const [activeTab, setActiveTab] = useState('dashboard');
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [syncInfo, setSyncInfo] = useState(null);
  const [toasts, setToasts] = useState([]);

  const notify = useCallback((message, type = 'info') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const refreshAuthAndSettings = useCallback(async () => {
    const res = await window.api.auth.status();
    if (res.ok) {
      setHasUsers(res.data.hasUsers);
      setUser(res.data.sessionUser);
      setSettings(res.data.publicSettings);
    }
    setBooting(false);
  }, []);

  const refreshSync = useCallback(async () => {
    if (!user) return;
    const res = await window.api.sync.overview(isOnline);
    if (res.ok) setSyncInfo(res.data);
  }, [user, isOnline]);

  useEffect(() => {
    refreshAuthAndSettings();
  }, [refreshAuthAndSettings]);

  useEffect(() => {
    refreshSync();
  }, [refreshSync]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  async function handleLogout() {
    await window.api.auth.logout();
    setUser(null);
    setSyncInfo(null);
    setActiveTab('dashboard');
  }

  if (booting) {
    return (
      <div className="auth-screen">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <h3>Loading Supermarket Attendance Manager...</h3>
        </div>
      </div>
    );
  }

  if (!hasUsers) {
    return (
      <>
        <SetupAdminPage
          notify={notify}
          onCreated={(createdUser) => {
            setHasUsers(true);
            setUser(createdUser);
            setActiveTab('dashboard');
          }}
        />
        <Toast toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
      </>
    );
  }

  if (!user) {
    return (
      <>
        <LoginPage
          supermarketName={settings.supermarket_name}
          notify={notify}
          onLogin={(loggedInUser) => {
            setUser(loggedInUser);
            setActiveTab('dashboard');
          }}
        />
        <Toast toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
      </>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        user={user}
        supermarketName={settings.supermarket_name}
        activeTab={activeTab}
        onNavigate={setActiveTab}
        syncInfo={syncInfo}
      />

      <div className="main-area">
        <TopBar
          activeTab={activeTab}
          user={user}
          syncInfo={syncInfo}
          isSyncing={false}
          onNavigateSync={() => setActiveTab('sync')}
          onLogout={handleLogout}
        />

        <main className="content-scroll">
          {activeTab === 'dashboard' && (
            <DashboardPage user={user} syncInfo={syncInfo} onNavigate={setActiveTab} />
          )}
          {activeTab === 'attendance' && (
            <AttendancePage user={user} notify={notify} onDataChanged={refreshSync} />
          )}
          {activeTab === 'branches' && (
            <BranchesEmployeesPage settings={settings} notify={notify} onDataChanged={refreshSync} />
          )}
          {activeTab === 'salary' && (
            <SalaryPage settings={settings} notify={notify} onDataChanged={refreshSync} />
          )}
          {activeTab === 'reports' && <ReportsPage notify={notify} />}
          {activeTab === 'sync' && (
            <SyncPage isOnline={isOnline} notify={notify} onSyncStatusChanged={refreshSync} />
          )}
          {activeTab === 'settings' && (
            <SettingsAuditPage
              currentUser={user}
              notify={notify}
              onSettingsUpdated={() => {
                refreshAuthAndSettings();
                refreshSync();
              }}
            />
          )}
        </main>
      </div>

      <Toast toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
    </div>
  );
}
