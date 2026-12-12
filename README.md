# Supermarket Attendance & Salary Manager

An offline-first desktop application for multi-branch supermarkets to manage employee attendance, configurable salary calculations, PDF/Excel reports, audit history, and bidirectional Google Sheets synchronization.

## Features

- **Offline-First Local Storage:** Saves all data locally in SQLite (`%APPDATA%\supermarket-attendance-manager\attendance.db`) using WAL mode. Works completely without internet.
- **Single-Administrator Access:** Protected by a single Administrator sign-in with full access to all branches, employees, attendance, salary rules, calculations, payments, reports, Google Sheets sync, backups, and audit logs.
- **Duplicate Prevention & Audit History:** Enforces one attendance entry per employee per date; corrections require an explicit reason and are logged in the immutable Audit History.
- **Configurable Salary Rules:** Admin configures monthly working-day divisor/calendar basis, absent deduction multiplier, half-day fraction, late rules (none, fixed, percentage, or grace count), paid/unpaid leave & holidays, and hourly fallback hours. Every calculation and PDF report prints the exact rule used.
- **PDF & Excel (.xlsx) Reports:** Print-ready PDFs with supermarket name, branch, date range, currency formatting, calculation breakdown, payment history, and `Page X of Y` page numbers.
- **Google Sheets Sync with Conflict Detection:** Uses Google OAuth 2.0 (Authorization Code + PKCE loopback) and encrypted local tokens (`safeStorage`)—never stores Google passwords. Syncs UUID-keyed rows idempotently (no duplicates on retry) and flags multi-device edits for administrator review.

## Installation & Launch

### Prerequisites
- Windows 10/11 with **Node.js 22+** (tested on Node v26.14.0) installed.

### Running from Source
1. Open a terminal in the project folder:
   ```powershell
   npm.cmd install
   npm.cmd run build:ui
   npm.cmd run start:electron
   ```
   Or double-click **`Start-Supermarket-Attendance.bat`** in the project folder.

### Building a Windows Installer / Portable `.exe`
```powershell
npm.cmd run dist:win
```
Installers and portable `.exe` builds will be created in the `release\` folder.

## Google Sheets Setup (Optional)

The application works fully offline without Google Sheets. To enable Google Sheets sync:
1. Open [Google Cloud Console](https://console.cloud.google.com/) and create/select a project.
2. Enable the **Google Sheets API** and **Google Drive API**.
3. Configure the **OAuth consent screen** (External or Internal) and add your Google account as a test user if in Testing mode.
4. Go to **Credentials → Create Credentials → OAuth client ID** and choose **Desktop app**.
5. Copy the **Client ID** (and **Client Secret** if provided).
6. In the app, go to **Google Sheets Sync**, paste your Client ID/Secret, click **Save Client Credentials**, then click **Sign In with Google**.
7. Click **Create Workbook** (or paste an existing Spreadsheet URL/ID and click **Link Workbook**), then click **Sync Now**.
