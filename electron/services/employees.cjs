const { newId, nowIso, getSetting, runInTransaction } = require('./db.cjs');
const { requireAdmin, ValidationError } = require('./auth.cjs');
const { recordAudit } = require('./audit.cjs');

function listEmployees(db, sessionUser, filters = {}) {
  requireAdmin(sessionUser);
  const clauses = [];
  const params = [];

  if (filters.branchId) {
    clauses.push('e.branch_id = ?');
    params.push(filters.branchId);
  }

  if (filters.status && filters.status !== 'all') {
    clauses.push('e.status = ?');
    params.push(filters.status);
  }
  if (filters.search) {
    const like = `%${filters.search}%`;
    clauses.push('(e.full_name LIKE ? OR e.employee_code LIKE ? OR e.job_title LIKE ?)');
    params.push(like, like, like);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(`
      SELECT e.*, b.name AS branch_name, b.code AS branch_code
      FROM employees e
      JOIN branches b ON b.id = e.branch_id
      ${where}
      ORDER BY e.status ASC, b.name ASC, e.full_name ASC
    `)
    .all(...params);
}

function createEmployee(db, sessionUser, payload) {
  const actor = requireAdmin(sessionUser);
  const employeeCode = String(payload.employeeCode || '').trim().toUpperCase();
  const fullName = String(payload.fullName || '').trim();
  const jobTitle = String(payload.jobTitle || '').trim();
  const branchId = String(payload.branchId || '').trim();
  const startDate = String(payload.startDate || '').trim();
  const salaryType = String(payload.salaryType || 'monthly').trim();
  const baseSalary = Number(payload.baseSalary);

  if (!employeeCode) throw new ValidationError('Employee ID is required.');
  if (!fullName) throw new ValidationError('Employee full name is required.');
  if (!jobTitle) throw new ValidationError('Job title is required.');
  if (!branchId) throw new ValidationError('Assigned branch is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    throw new ValidationError('Valid start date (YYYY-MM-DD) is required.');
  }
  if (!['monthly', 'daily', 'hourly'].includes(salaryType)) {
    throw new ValidationError('Salary type must be monthly, daily, or hourly.');
  }
  if (!Number.isFinite(baseSalary) || baseSalary < 0) {
    throw new ValidationError('Base salary must be a valid non-negative number.');
  }

  const branch = db.prepare('SELECT id, name FROM branches WHERE id = ?').get(branchId);
  if (!branch) throw new ValidationError('Selected branch does not exist.');

  const dup = db
    .prepare('SELECT id FROM employees WHERE employee_code = ? COLLATE NOCASE')
    .get(employeeCode);
  if (dup) throw new ValidationError(`Employee ID "${employeeCode}" already exists.`);

  const id = newId();
  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    db.prepare(`
      INSERT INTO employees (
        id, employee_code, full_name, job_title, phone, email, contact_details,
        start_date, status, branch_id, salary_type, base_salary, is_demo,
        version, sync_status, last_synced_version, last_synced_hash, updated_by_device,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 0, 1, 'pending', 0, '', ?, ?, ?)
    `).run(
      id,
      employeeCode,
      fullName,
      jobTitle,
      String(payload.phone || '').trim(),
      String(payload.email || '').trim(),
      String(payload.contactDetails || '').trim(),
      startDate,
      branchId,
      salaryType,
      baseSalary,
      deviceId,
      ts,
      ts
    );

    const created = db
      .prepare('SELECT e.*, b.name AS branch_name FROM employees e JOIN branches b ON b.id = e.branch_id WHERE e.id = ?')
      .get(id);

    recordAudit(db, {
      actor,
      action: 'CREATE',
      entityType: 'employee',
      entityId: id,
      branchId,
      summary: `Created employee "${fullName}" (${employeeCode}) in ${branch.name} — ${salaryType} @ ${baseSalary}`,
      after: created
    });
    return created;
  });
}

function updateEmployee(db, sessionUser, payload) {
  const actor = requireAdmin(sessionUser);
  const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(payload.id);
  if (!existing) throw new ValidationError('Employee not found.');

  const employeeCode =
    payload.employeeCode !== undefined
      ? String(payload.employeeCode).trim().toUpperCase()
      : existing.employee_code;
  const fullName = payload.fullName !== undefined ? String(payload.fullName).trim() : existing.full_name;
  const jobTitle = payload.jobTitle !== undefined ? String(payload.jobTitle).trim() : existing.job_title;
  const phone = payload.phone !== undefined ? String(payload.phone).trim() : existing.phone;
  const email = payload.email !== undefined ? String(payload.email).trim() : existing.email;
  const contactDetails =
    payload.contactDetails !== undefined ? String(payload.contactDetails).trim() : existing.contact_details;
  const startDate = payload.startDate !== undefined ? String(payload.startDate).trim() : existing.start_date;
  const status = payload.status !== undefined ? payload.status : existing.status;
  const branchId = payload.branchId !== undefined ? String(payload.branchId).trim() : existing.branch_id;
  const salaryType = payload.salaryType !== undefined ? payload.salaryType : existing.salary_type;
  const baseSalary = payload.baseSalary !== undefined ? Number(payload.baseSalary) : existing.base_salary;

  if (!employeeCode) throw new ValidationError('Employee ID is required.');
  if (!fullName) throw new ValidationError('Employee full name is required.');
  if (!jobTitle) throw new ValidationError('Job title is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new ValidationError('Valid start date is required.');
  if (!['active', 'inactive'].includes(status)) throw new ValidationError('Invalid employee status.');
  if (!['monthly', 'daily', 'hourly'].includes(salaryType)) throw new ValidationError('Invalid salary type.');
  if (!Number.isFinite(baseSalary) || baseSalary < 0) throw new ValidationError('Invalid base salary.');

  const dup = db
    .prepare('SELECT id FROM employees WHERE employee_code = ? COLLATE NOCASE AND id != ?')
    .get(employeeCode, existing.id);
  if (dup) throw new ValidationError(`Employee ID "${employeeCode}" is already used by another employee.`);

  const branch = db.prepare('SELECT id, name FROM branches WHERE id = ?').get(branchId);
  if (!branch) throw new ValidationError('Assigned branch does not exist.');

  const ts = nowIso();
  const todayDate = ts.slice(0, 10);
  const deviceId = getSetting(db, 'device_id', '');

  let nextDeactivatedAt = existing.deactivated_at || '';
  let reactivateDate = '';
  if (existing.status !== status) {
    if (status === 'inactive') {
      const requestedDate = payload.deactivatedAt ? String(payload.deactivatedAt).trim() : todayDate;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
        throw new ValidationError('Valid deactivation date (YYYY-MM-DD) is required.');
      }
      nextDeactivatedAt = requestedDate;
    } else {
      const requestedReactDate = payload.reactivatedAt ? String(payload.reactivatedAt).trim() : todayDate;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedReactDate)) {
        throw new ValidationError('Valid activation date (YYYY-MM-DD) is required.');
      }
      reactivateDate = requestedReactDate;
      nextDeactivatedAt = '';
    }
  }

  function addDaysStr(dateStr, delta) {
    const dt = new Date(`${dateStr}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + delta);
    return dt.toISOString().slice(0, 10);
  }

  function monthEndStr(yyyyMm) {
    const [y, m] = yyyyMm.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${yyyyMm}-${String(lastDay).padStart(2, '0')}`;
  }

  return runInTransaction(db, () => {
    db.prepare(`
      UPDATE employees
      SET employee_code = ?, full_name = ?, job_title = ?, phone = ?, email = ?, contact_details = ?,
          start_date = ?, status = ?, deactivated_at = ?, branch_id = ?, salary_type = ?, base_salary = ?,
          version = version + 1, sync_status = 'pending', updated_by_device = ?, updated_at = ?
      WHERE id = ?
    `).run(
      employeeCode,
      fullName,
      jobTitle,
      phone,
      email,
      contactDetails,
      startDate,
      status,
      nextDeactivatedAt,
      branchId,
      salaryType,
      baseSalary,
      deviceId,
      ts,
      existing.id
    );

    // When deactivating an employee, treat the deactivation day as leave/Absent if not already marked
    if (existing.status === 'active' && status === 'inactive' && nextDeactivatedAt) {
      const existingAtt = db
        .prepare('SELECT id, status FROM attendance WHERE employee_id = ? AND attendance_date = ?')
        .get(existing.id, nextDeactivatedAt);
      if (!existingAtt) {
        const attId = newId();
        db.prepare(`
          INSERT INTO attendance (
            id, branch_id, employee_id, attendance_date, status, check_in, check_out, worked_hours, note,
            is_demo, created_by, created_at, updated_by, updated_at,
            version, sync_status, last_synced_version, last_synced_hash, updated_by_device
          ) VALUES (?, ?, ?, ?, 'Absent', '', '', NULL, 'Deactivated — treated as leave', 0, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
        `).run(attId, branchId, existing.id, nextDeactivatedAt, actor.id, ts, actor.id, ts, deviceId);
      }
    }

    // When reactivating in the middle of a month (or later), mark days before activation as leave/Absent
    // so attendance starts from reactivateDate and prior away days are deducted accurately.
    if (existing.status === 'inactive' && status === 'active' && reactivateDate) {
      const prevDeact = existing.deactivated_at || '';
      if (prevDeact && prevDeact === reactivateDate) {
        const sameDayAuto = db
          .prepare("SELECT id FROM attendance WHERE employee_id = ? AND attendance_date = ? AND note = 'Deactivated — treated as leave'")
          .get(existing.id, reactivateDate);
        if (sameDayAuto) {
          db.prepare('INSERT OR REPLACE INTO deleted_records (entity_type, entity_id, deleted_at) VALUES (?, ?, ?)').run('attendance', sameDayAuto.id, ts);
          db.prepare('DELETE FROM attendance WHERE id = ?').run(sameDayAuto.id);
        }
      } else if (prevDeact && prevDeact < reactivateDate) {
        const dayBeforeReact = addDaysStr(reactivateDate, -1);
        const deactMonth = prevDeact.slice(0, 7);
        const reactMonth = reactivateDate.slice(0, 7);
        const rangesToFill = [];

        if (deactMonth === reactMonth) {
          rangesToFill.push([prevDeact, dayBeforeReact]);
        } else {
          const deactMonthStart = `${deactMonth}-01`;
          const hadWorkInDeactMonth =
            prevDeact > deactMonthStart ||
            Boolean(
              db
                .prepare("SELECT 1 FROM attendance WHERE employee_id = ? AND attendance_date >= ? AND attendance_date < ? LIMIT 1")
                .get(existing.id, deactMonthStart, prevDeact)
            );
          if (hadWorkInDeactMonth) {
            rangesToFill.push([prevDeact, monthEndStr(deactMonth)]);
          }
          const reactMonthStart = `${reactMonth}-01`;
          if (reactMonthStart <= dayBeforeReact) {
            rangesToFill.push([reactMonthStart, dayBeforeReact]);
          }
        }

        const checkAttStmt = db.prepare('SELECT id FROM attendance WHERE employee_id = ? AND attendance_date = ?');
        const insertLeaveStmt = db.prepare(`
          INSERT INTO attendance (
            id, branch_id, employee_id, attendance_date, status, check_in, check_out, worked_hours, note,
            is_demo, created_by, created_at, updated_by, updated_at,
            version, sync_status, last_synced_version, last_synced_hash, updated_by_device
          ) VALUES (?, ?, ?, ?, 'Absent', '', '', NULL, 'Deactivated — treated as leave', 0, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
        `);

        for (const [fromDate, toDate] of rangesToFill) {
          let cursor = fromDate < startDate ? startDate : fromDate;
          while (cursor <= toDate) {
            if (!checkAttStmt.get(existing.id, cursor)) {
              insertLeaveStmt.run(newId(), branchId, existing.id, cursor, actor.id, ts, actor.id, ts, deviceId);
            }
            cursor = addDaysStr(cursor, 1);
          }
        }
      }
    }

    const updated = db
      .prepare('SELECT e.*, b.name AS branch_name FROM employees e JOIN branches b ON b.id = e.branch_id WHERE e.id = ?')
      .get(existing.id);

    const salaryChanged =
      existing.salary_type !== salaryType || Number(existing.base_salary) !== Number(baseSalary);
    const action =
      existing.status !== status
        ? status === 'inactive'
          ? 'DEACTIVATE'
          : 'REACTIVATE'
        : salaryChanged
          ? 'SALARY_UPDATE'
          : 'UPDATE';

    recordAudit(db, {
      actor,
      action,
      entityType: salaryChanged ? 'employee_salary' : 'employee',
      entityId: existing.id,
      branchId,
      summary: salaryChanged
        ? `Updated salary for "${fullName}" (${employeeCode}): ${existing.salary_type} ${existing.base_salary} -> ${salaryType} ${baseSalary}`
        : `${action} employee "${fullName}" (${employeeCode})`,
      before: existing,
      after: updated,
      reason: payload.reason || ''
    });

    return updated;
  });
}

function deleteEmployee(db, sessionUser, { id }) {
  const actor = requireAdmin(sessionUser);
  const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
  if (!existing) throw new ValidationError('Employee not found.');

  const ts = nowIso();
  return runInTransaction(db, () => {
    const attIds = db.prepare('SELECT id FROM attendance WHERE employee_id = ?').all(id).map((r) => r.id);
    const adjIds = db.prepare('SELECT id FROM salary_adjustments WHERE employee_id = ?').all(id).map((r) => r.id);
    const payIds = db.prepare('SELECT id FROM salary_payments WHERE employee_id = ?').all(id).map((r) => r.id);

    const recordDel = db.prepare(
      'INSERT OR REPLACE INTO deleted_records (entity_type, entity_id, deleted_at) VALUES (?, ?, ?)'
    );
    const delConflict = db.prepare('DELETE FROM sync_conflicts WHERE entity_type = ? AND entity_id = ?');

    for (const pid of payIds) {
      recordDel.run('salary_payments', pid, ts);
      delConflict.run('salary_payments', pid);
    }
    for (const aid of adjIds) {
      recordDel.run('salary_adjustments', aid, ts);
      delConflict.run('salary_adjustments', aid);
    }
    for (const attId of attIds) {
      recordDel.run('attendance', attId, ts);
      delConflict.run('attendance', attId);
    }
    recordDel.run('employees', id, ts);
    delConflict.run('employees', id);

    db.prepare('DELETE FROM salary_payments WHERE employee_id = ?').run(id);
    db.prepare('DELETE FROM salary_adjustments WHERE employee_id = ?').run(id);
    db.prepare('DELETE FROM attendance WHERE employee_id = ?').run(id);
    db.prepare('DELETE FROM employees WHERE id = ?').run(id);

    recordAudit(db, {
      actor,
      action: 'DELETE',
      entityType: 'employee',
      entityId: id,
      branchId: existing.branch_id,
      summary: `Deleted employee "${existing.full_name}" (${existing.employee_code})`,
      before: existing
    });
    return { ok: true, deletedId: id };
  });
}

function deleteEmployeeGuard() {
  throw new ValidationError(
    'Employees cannot be permanently deleted to protect attendance and salary history. Use Deactivate instead.'
  );
}

module.exports = {
  listEmployees,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  deleteEmployeeGuard
};
