const { newId, nowIso, getSetting, runInTransaction } = require('./db.cjs');
const { requireAdmin, ValidationError } = require('./auth.cjs');
const { recordAudit } = require('./audit.cjs');

const ATTENDANCE_STATUSES = ['Present', 'Absent', 'Late', 'Half day', 'Leave', 'Holiday'];

function parseTimeToMinutes(hhmm) {
  if (!hhmm) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm).trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function computeWorkedHours(checkIn, checkOut) {
  const inMin = parseTimeToMinutes(checkIn);
  const outMin = parseTimeToMinutes(checkOut);
  if (inMin === null || outMin === null) return null;
  if (outMin < inMin) {
    throw new ValidationError(`Check-out time (${checkOut}) cannot be earlier than check-in time (${checkIn}).`);
  }
  return Math.round(((outMin - inMin) / 60) * 100) / 100;
}

function validateDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) {
    throw new ValidationError('Valid date (YYYY-MM-DD) is required.');
  }
}

function getBranchDateSheet(db, sessionUser, { branchId, date }) {
  requireAdmin(sessionUser);
  if (!branchId) throw new ValidationError('Branch is required.');
  validateDate(date);

  const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(branchId);
  if (!branch) throw new ValidationError('Branch not found.');

  const allEmployees = db
    .prepare(`
      SELECT id, employee_code, full_name, job_title, status, deactivated_at
      FROM employees
      WHERE branch_id = ?
      ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, full_name ASC
    `)
    .all(branchId);

  const activeEmployees = allEmployees.filter((e) => e.status === 'active');

  const records = db
    .prepare(`
      SELECT a.*, u1.username AS created_by_username, u2.username AS updated_by_username
      FROM attendance a
      LEFT JOIN users u1 ON u1.id = a.created_by
      LEFT JOIN users u2 ON u2.id = a.updated_by
      WHERE a.branch_id = ? AND a.attendance_date = ?
    `)
    .all(branchId, date);

  const byEmp = new Map(records.map((r) => [r.employee_id, r]));

  const rows = allEmployees.map((emp) => ({
    employee: emp,
    record: byEmp.get(emp.id) || null
  }));

  const activeRecordedCount = records.filter((r) => activeEmployees.some((e) => e.id === r.employee_id)).length;

  return {
    branch,
    date,
    totalActiveEmployees: activeEmployees.length,
    recordedCount: activeRecordedCount,
    unrecordedCount: Math.max(0, activeEmployees.length - activeRecordedCount),
    isDateUnrecorded: activeRecordedCount === 0,
    rows
  };
}

/**
 * Bulk create attendance entries for unrecorded employees on a date.
 * Rejects/prevents duplicate creation if an entry already exists unless allowCorrection=true.
 */
function saveBulkAttendance(db, sessionUser, { branchId, date, entries, allowCorrection = false, correctionReason = '' }) {
  const actor = requireAdmin(sessionUser);
  if (!branchId) throw new ValidationError('Branch is required.');
  validateDate(date);
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ValidationError('No attendance entries provided.');
  }

  const branch = db.prepare('SELECT id, name, status FROM branches WHERE id = ?').get(branchId);
  if (!branch) throw new ValidationError('Branch not found.');
  if (branch.status !== 'active') {
    throw new ValidationError(`Branch "${branch.name}" is inactive. Attendance cannot be recorded for an inactive branch.`);
  }

  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    let createdCount = 0;
    let updatedCount = 0;

    for (const item of entries) {
      const empId = item.employeeId;
      const status = item.status;
      if (!empId) throw new ValidationError('Employee ID is missing in attendance row.');
      if (!ATTENDANCE_STATUSES.includes(status)) {
        throw new ValidationError(`Invalid attendance status "${status}".`);
      }

      const emp = db.prepare('SELECT id, full_name, employee_code, branch_id FROM employees WHERE id = ?').get(empId);
      if (!emp) throw new ValidationError(`Employee not found (${empId}).`);
      if (emp.branch_id !== branchId) {
        throw new AuthorizationError(`Employee "${emp.full_name}" does not belong to this branch.`);
      }

      const checkIn = String(item.checkIn || '').trim();
      const checkOut = String(item.checkOut || '').trim();
      if (checkIn && parseTimeToMinutes(checkIn) === null) {
        throw new ValidationError(`Invalid check-in time for ${emp.full_name}. Use HH:MM format.`);
      }
      if (checkOut && parseTimeToMinutes(checkOut) === null) {
        throw new ValidationError(`Invalid check-out time for ${emp.full_name}. Use HH:MM format.`);
      }
      const workedHours = computeWorkedHours(checkIn, checkOut);
      const note = String(item.note || '').trim();

      const existing = db
        .prepare('SELECT * FROM attendance WHERE employee_id = ? AND attendance_date = ?')
        .get(empId, date);

      if (existing) {
        if (!allowCorrection) {
          throw new ValidationError(
            `Duplicate attendance prevented: ${emp.full_name} (${emp.employee_code}) already has a record for ${date}. Use Edit / Correction to modify an existing record.`
          );
        }
        // Only update if something actually changed
        const changed =
          existing.status !== status ||
          existing.check_in !== checkIn ||
          existing.check_out !== checkOut ||
          existing.note !== note;
        if (!changed) continue;

        db.prepare(`
          UPDATE attendance
          SET status = ?, check_in = ?, check_out = ?, worked_hours = ?, note = ?,
              updated_by = ?, updated_at = ?, version = version + 1, sync_status = 'pending', updated_by_device = ?
          WHERE id = ?
        `).run(status, checkIn, checkOut, workedHours, note, actor.id, ts, deviceId, existing.id);

        const after = db.prepare('SELECT * FROM attendance WHERE id = ?').get(existing.id);
        recordAudit(db, {
          actor,
          action: 'CORRECTION',
          entityType: 'attendance',
          entityId: existing.id,
          branchId,
          summary: `Corrected attendance for ${emp.full_name} (${emp.employee_code}) on ${date}: ${existing.status} -> ${status}`,
          before: existing,
          after,
          reason: correctionReason || item.reason || 'Bulk attendance correction'
        });
        updatedCount += 1;
      } else {
        const id = newId();
        db.prepare(`
          INSERT INTO attendance (
            id, branch_id, employee_id, attendance_date, status, check_in, check_out, worked_hours, note,
            is_demo, created_by, created_at, updated_by, updated_at,
            version, sync_status, last_synced_version, last_synced_hash, updated_by_device
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
        `).run(id, branchId, empId, date, status, checkIn, checkOut, workedHours, note, actor.id, ts, actor.id, ts, deviceId);

        const after = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
        recordAudit(db, {
          actor,
          action: 'CREATE',
          entityType: 'attendance',
          entityId: id,
          branchId,
          summary: `Recorded ${status} for ${emp.full_name} (${emp.employee_code}) on ${date}`,
          after
        });
        createdCount += 1;
      }
    }

    return { createdCount, updatedCount };
  });
}

function correctAttendanceRecord(db, sessionUser, { id, status, checkIn = '', checkOut = '', note = '', reason = '' }) {
  const existing = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
  if (!existing) throw new ValidationError('Attendance record not found.');

  const actor = requireAdmin(sessionUser);
  if (!ATTENDANCE_STATUSES.includes(status)) {
    throw new ValidationError(`Invalid attendance status "${status}".`);
  }
  const cleanIn = String(checkIn || '').trim();
  const cleanOut = String(checkOut || '').trim();
  if (cleanIn && parseTimeToMinutes(cleanIn) === null) {
    throw new ValidationError('Invalid check-in time. Use HH:MM format.');
  }
  if (cleanOut && parseTimeToMinutes(cleanOut) === null) {
    throw new ValidationError('Invalid check-out time. Use HH:MM format.');
  }
  const workedHours = computeWorkedHours(cleanIn, cleanOut);
  const cleanNote = String(note || '').trim();
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new ValidationError('Please enter a brief reason for correcting this existing attendance record.');
  }

  const emp = db.prepare('SELECT full_name, employee_code FROM employees WHERE id = ?').get(existing.employee_id);
  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    db.prepare(`
      UPDATE attendance
      SET status = ?, check_in = ?, check_out = ?, worked_hours = ?, note = ?,
          updated_by = ?, updated_at = ?, version = version + 1, sync_status = 'pending', updated_by_device = ?
      WHERE id = ?
    `).run(status, cleanIn, cleanOut, workedHours, cleanNote, actor.id, ts, deviceId, id);

    const after = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
    recordAudit(db, {
      actor,
      action: 'CORRECTION',
      entityType: 'attendance',
      entityId: id,
      branchId: existing.branch_id,
      summary: `Corrected attendance for ${emp ? emp.full_name : existing.employee_id} on ${existing.attendance_date}: ${existing.status} -> ${status}`,
      before: existing,
      after,
      reason: cleanReason
    });
    return after;
  });
}

function queryAttendanceHistory(db, sessionUser, filters = {}) {
  requireAdmin(sessionUser);
  const clauses = [];
  const params = [];

  if (filters.branchId) {
    clauses.push('a.branch_id = ?');
    params.push(filters.branchId);
  }

  if (filters.employeeId) {
    clauses.push('a.employee_id = ?');
    params.push(filters.employeeId);
  }
  if (filters.status && filters.status !== 'all') {
    clauses.push('a.status = ?');
    params.push(filters.status);
  }
  if (filters.fromDate) {
    clauses.push('a.attendance_date >= ?');
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    clauses.push('a.attendance_date <= ?');
    params.push(filters.toDate);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const records = db
    .prepare(`
      SELECT a.*,
        e.employee_code, e.full_name AS employee_name, e.job_title,
        b.name AS branch_name, b.code AS branch_code,
        u1.username AS created_by_username,
        u2.username AS updated_by_username
      FROM attendance a
      JOIN employees e ON e.id = a.employee_id
      JOIN branches b ON b.id = a.branch_id
      LEFT JOIN users u1 ON u1.id = a.created_by
      LEFT JOIN users u2 ON u2.id = a.updated_by
      ${where}
      ORDER BY a.attendance_date DESC, b.name ASC, e.full_name ASC
      LIMIT 1500
    `)
    .all(...params);

  // Detect unrecorded dates in range when branchId and date range are selected (or for operator's primary branch)
  const unrecordedDates = [];
  if (filters.fromDate && filters.toDate && filters.fromDate <= filters.toDate) {
    const start = new Date(`${filters.fromDate}T00:00:00Z`);
    const end = new Date(`${filters.toDate}T00:00:00Z`);
    const diffDays = Math.round((end - start) / 86400000);
    if (diffDays >= 0 && diffDays <= 62) {
      const targetBranchIds = [];
      if (filters.branchId) {
        targetBranchIds.push(filters.branchId);
      } else {
        const activeBranches = db.prepare("SELECT id FROM branches WHERE status = 'active'").all();
        targetBranchIds.push(...activeBranches.map((b) => b.id));
      }

      if (targetBranchIds.length > 0) {
        for (let i = 0; i <= diffDays; i++) {
          const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
          for (const bId of targetBranchIds) {
            const activeEmpCount = db
              .prepare("SELECT COUNT(*) AS cnt FROM employees WHERE branch_id = ? AND status = 'active' AND start_date <= ?")
              .get(bId, d).cnt;
            if (activeEmpCount === 0) continue;
            const recCount = db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.branch_id = ? AND a.attendance_date = ? AND e.status = 'active'"
              )
              .get(bId, d).cnt;
            if (recCount < activeEmpCount) {
              const branchRow = db.prepare('SELECT name FROM branches WHERE id = ?').get(bId);
              unrecordedDates.push({
                date: d,
                branch_id: bId,
                branch_name: branchRow ? branchRow.name : bId,
                recorded_count: recCount,
                active_employees: activeEmpCount,
                status: recCount === 0 ? 'not_recorded' : 'partial'
              });
            }
          }
        }
      }
    }
  }

  return { records, unrecordedDates };
}

module.exports = {
  ATTENDANCE_STATUSES,
  computeWorkedHours,
  getBranchDateSheet,
  saveBulkAttendance,
  correctAttendanceRecord,
  queryAttendanceHistory
};
