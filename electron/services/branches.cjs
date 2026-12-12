const { newId, nowIso, getSetting, runInTransaction } = require('./db.cjs');
const { requireAdmin, ValidationError } = require('./auth.cjs');
const { recordAudit } = require('./audit.cjs');

function listBranches(db, sessionUser, { includeInactive = true } = {}) {
  requireAdmin(sessionUser);
  const rows = db
    .prepare(
      includeInactive
        ? 'SELECT * FROM branches ORDER BY status ASC, name ASC'
        : "SELECT * FROM branches WHERE status = 'active' ORDER BY name ASC"
    )
    .all();

  const countEmps = db.prepare(`
    SELECT
      COUNT(*) AS total_employees,
      SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_employees
    FROM employees WHERE branch_id = ?
  `);

  return rows.map((b) => {
    const counts = countEmps.get(b.id);
    return {
      ...b,
      total_employees: counts.total_employees || 0,
      active_employees: counts.active_employees || 0
    };
  });
}

function createBranch(db, sessionUser, { code, name, address = '', phone = '' }) {
  const actor = requireAdmin(sessionUser);
  const cleanCode = String(code || '').trim().toUpperCase();
  const cleanName = String(name || '').trim();
  if (!cleanCode) throw new ValidationError('Branch code is required.');
  if (!cleanName) throw new ValidationError('Branch name is required.');

  const dup = db.prepare('SELECT id FROM branches WHERE code = ? COLLATE NOCASE').get(cleanCode);
  if (dup) throw new ValidationError(`Branch code "${cleanCode}" already exists.`);

  const id = newId();
  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    db.prepare(`
      INSERT INTO branches (
        id, code, name, address, phone, status, is_demo,
        version, sync_status, last_synced_version, last_synced_hash, updated_by_device,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'active', 0, 1, 'pending', 0, '', ?, ?, ?)
    `).run(id, cleanCode, cleanName, String(address).trim(), String(phone).trim(), deviceId, ts, ts);

    const created = db.prepare('SELECT * FROM branches WHERE id = ?').get(id);
    recordAudit(db, {
      actor,
      action: 'CREATE',
      entityType: 'branch',
      entityId: id,
      branchId: id,
      summary: `Created branch "${cleanName}" (${cleanCode})`,
      after: created
    });
    return listBranches(db, actor).find((b) => b.id === id);
  });
}

function updateBranch(db, sessionUser, { id, code, name, address, phone, status }) {
  const actor = requireAdmin(sessionUser);
  const existing = db.prepare('SELECT * FROM branches WHERE id = ?').get(id);
  if (!existing) throw new ValidationError('Branch not found.');

  const nextCode = code !== undefined ? String(code).trim().toUpperCase() : existing.code;
  const nextName = name !== undefined ? String(name).trim() : existing.name;
  const nextAddress = address !== undefined ? String(address).trim() : existing.address;
  const nextPhone = phone !== undefined ? String(phone).trim() : existing.phone;
  const nextStatus = status !== undefined ? status : existing.status;

  if (!nextCode) throw new ValidationError('Branch code is required.');
  if (!nextName) throw new ValidationError('Branch name is required.');
  if (!['active', 'inactive'].includes(nextStatus)) throw new ValidationError('Invalid branch status.');

  const dup = db
    .prepare('SELECT id FROM branches WHERE code = ? COLLATE NOCASE AND id != ?')
    .get(nextCode, id);
  if (dup) throw new ValidationError(`Branch code "${nextCode}" is already used by another branch.`);

  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    db.prepare(`
      UPDATE branches
      SET code = ?, name = ?, address = ?, phone = ?, status = ?,
          version = version + 1, sync_status = 'pending', updated_by_device = ?, updated_at = ?
      WHERE id = ?
    `).run(nextCode, nextName, nextAddress, nextPhone, nextStatus, deviceId, ts, id);

    const updated = db.prepare('SELECT * FROM branches WHERE id = ?').get(id);
    const action =
      existing.status !== nextStatus
        ? nextStatus === 'inactive'
          ? 'DEACTIVATE'
          : 'REACTIVATE'
        : 'UPDATE';
    recordAudit(db, {
      actor,
      action,
      entityType: 'branch',
      entityId: id,
      branchId: id,
      summary: `${action === 'DEACTIVATE' ? 'Deactivated' : action === 'REACTIVATE' ? 'Reactivated' : 'Updated'} branch "${nextName}" (${nextCode})`,
      before: existing,
      after: updated
    });
    return listBranches(db, actor).find((b) => b.id === id);
  });
}

function setBranchStatus(db, sessionUser, { id, status }) {
  return updateBranch(db, sessionUser, { id, status });
}

function deleteBranch(db, sessionUser, { id }) {
  const actor = requireAdmin(sessionUser);
  const existing = db.prepare('SELECT * FROM branches WHERE id = ?').get(id);
  if (!existing) throw new ValidationError('Branch not found.');

  const ts = nowIso();
  return runInTransaction(db, () => {
    const empIds = db.prepare('SELECT id FROM employees WHERE branch_id = ?').all(id).map((r) => r.id);
    const attIds = db.prepare('SELECT id FROM attendance WHERE branch_id = ?').all(id).map((r) => r.id);
    const adjIds = db.prepare('SELECT id FROM salary_adjustments WHERE branch_id = ?').all(id).map((r) => r.id);
    const payIds = db.prepare('SELECT id FROM salary_payments WHERE branch_id = ?').all(id).map((r) => r.id);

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
    for (const eid of empIds) {
      recordDel.run('employees', eid, ts);
      delConflict.run('employees', eid);
    }
    recordDel.run('branches', id, ts);
    delConflict.run('branches', id);

    db.prepare('DELETE FROM salary_payments WHERE branch_id = ?').run(id);
    db.prepare('DELETE FROM salary_adjustments WHERE branch_id = ?').run(id);
    db.prepare('DELETE FROM attendance WHERE branch_id = ?').run(id);
    db.prepare('DELETE FROM employees WHERE branch_id = ?').run(id);
    db.prepare('DELETE FROM branch_operators WHERE branch_id = ?').run(id);
    db.prepare('DELETE FROM branches WHERE id = ?').run(id);

    recordAudit(db, {
      actor,
      action: 'DELETE',
      entityType: 'branch',
      entityId: id,
      branchId: '',
      summary: `Deleted branch "${existing.name}" (${existing.code}) and ${empIds.length} assigned employee(s)`,
      before: existing
    });
    return { ok: true, deletedId: id };
  });
}

function deleteBranchGuard() {
  throw new ValidationError(
    'Branches cannot be permanently deleted to protect historical attendance and salary records. Use Deactivate instead.'
  );
}

module.exports = {
  listBranches,
  createBranch,
  updateBranch,
  setBranchStatus,
  deleteBranch,
  deleteBranchGuard
};
