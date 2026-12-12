const { newId, nowIso, getSetting } = require('./db.cjs');

function recordAudit(db, {
  actor,
  action,
  entityType,
  entityId,
  branchId = '',
  summary,
  before = null,
  after = null,
  reason = ''
}) {
  const id = newId();
  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');
  db.prepare(`
    INSERT INTO audit_logs (
      id, timestamp, actor_user_id, actor_username, actor_role,
      action, entity_type, entity_id, branch_id, summary,
      before_json, after_json, reason,
      version, sync_status, last_synced_version, last_synced_hash, updated_by_device
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
  `).run(
    id,
    ts,
    actor ? actor.id : '',
    actor ? actor.username : 'system',
    actor ? actor.role : 'system',
    action,
    entityType,
    entityId,
    branchId || '',
    summary,
    before ? JSON.stringify(before) : '',
    after ? JSON.stringify(after) : '',
    reason || '',
    deviceId
  );
  return id;
}

function queryAuditLogs(db, filters = {}) {
  const clauses = [];
  const params = [];

  if (filters.entityType) {
    clauses.push('a.entity_type = ?');
    params.push(filters.entityType);
  }
  if (filters.action) {
    clauses.push('a.action = ?');
    params.push(filters.action);
  }
  if (filters.branchId) {
    clauses.push('a.branch_id = ?');
    params.push(filters.branchId);
  }
  if (filters.actorUserId) {
    clauses.push('a.actor_user_id = ?');
    params.push(filters.actorUserId);
  }
  if (filters.fromDate) {
    clauses.push('substr(a.timestamp, 1, 10) >= ?');
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    clauses.push('substr(a.timestamp, 1, 10) <= ?');
    params.push(filters.toDate);
  }
  if (filters.search) {
    clauses.push('(a.summary LIKE ? OR a.actor_username LIKE ? OR a.reason LIKE ?)');
    const like = `%${filters.search}%`;
    params.push(like, like, like);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(Number(filters.limit) || 250, 1000);

  return db.prepare(`
    SELECT a.*, b.name AS branch_name
    FROM audit_logs a
    LEFT JOIN branches b ON b.id = a.branch_id
    ${where}
    ORDER BY a.timestamp DESC
    LIMIT ?
  `).all(...params, limit);
}

module.exports = {
  recordAudit,
  queryAuditLogs
};
