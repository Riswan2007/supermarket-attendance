const crypto = require('node:crypto');
const { newId, nowIso, runInTransaction } = require('./db.cjs');
const { recordAudit } = require('./audit.cjs');

class AuthorizationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthorizationError';
    this.statusCode = 403;
  }
}

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

function hashPassword(password) {
  if (!password || String(password).length < 6) {
    throw new ValidationError('Password must be at least 6 characters long.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password || ''), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

function hasAnyUsers(db) {
  return db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get().cnt > 0;
}

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    full_name: row.full_name,
    role: row.role,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function createInitialAdmin(db, { username, fullName, password }) {
  if (hasAnyUsers(db)) {
    throw new ValidationError('An administrator account already exists. Please sign in.');
  }
  const cleanUser = String(username || '').trim();
  const cleanName = String(fullName || '').trim();
  if (!cleanUser || cleanUser.length < 3) {
    throw new ValidationError('Username must be at least 3 characters.');
  }
  if (!cleanName) {
    throw new ValidationError('Full name is required.');
  }
  const passwordHash = hashPassword(password);
  const id = newId();
  const ts = nowIso();

  return runInTransaction(db, () => {
    db.prepare(`
      INSERT INTO users (id, username, full_name, password_hash, role, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'admin', 'active', ?, ?)
    `).run(id, cleanUser, cleanName, passwordHash, ts, ts);

    const user = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    recordAudit(db, {
      actor: user,
      action: 'CREATE',
      entityType: 'user',
      entityId: id,
      summary: `Created administrator account "${cleanUser}"`,
      after: { id, username: cleanUser, full_name: cleanName, role: 'admin' }
    });
    return user;
  });
}

function authenticateUser(db, { username, password }) {
  const cleanUser = String(username || '').trim();
  if (!cleanUser || !password) {
    throw new ValidationError('Username and password are required.');
  }
  const row = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(cleanUser);
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new ValidationError('Invalid username or password.');
  }
  if (row.role !== 'admin') {
    throw new AuthorizationError('Only the Administrator account can access this application.');
  }
  if (row.status !== 'active') {
    throw new AuthorizationError('This user account is deactivated.');
  }
  return sanitizeUser(row);
}

function requireSignedIn(sessionUser) {
  if (!sessionUser || !sessionUser.id) {
    throw new AuthorizationError('Authentication required. Please sign in.');
  }
  return sessionUser;
}

function requireAdmin(sessionUser) {
  const user = requireSignedIn(sessionUser);
  if (user.role !== 'admin') {
    throw new AuthorizationError('Administrator permission is required for this action.');
  }
  return user;
}

function updateUser(db, sessionUser, { id, fullName, password }) {
  const actor = requireAdmin(sessionUser);
  const targetId = id || actor.id;
  if (targetId !== actor.id) {
    throw new AuthorizationError('You can only update your own administrator account.');
  }
  const existingRow = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!existingRow) {
    throw new ValidationError('User not found.');
  }
  const before = sanitizeUser(existingRow);

  const nextName = fullName !== undefined ? String(fullName).trim() : existingRow.full_name;
  if (!nextName) throw new ValidationError('Full name is required.');

  const nextHash = password && String(password).length > 0 ? hashPassword(password) : existingRow.password_hash;
  const ts = nowIso();

  return runInTransaction(db, () => {
    db.prepare(`
      UPDATE users
      SET full_name = ?, password_hash = ?, updated_at = ?
      WHERE id = ?
    `).run(nextName, nextHash, ts, targetId);

    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(targetId));
    recordAudit(db, {
      actor,
      action: 'UPDATE',
      entityType: 'user',
      entityId: targetId,
      summary: `Updated administrator profile "${updated.username}"`,
      before,
      after: updated
    });
    return updated;
  });
}

module.exports = {
  AuthorizationError,
  ValidationError,
  hashPassword,
  verifyPassword,
  hasAnyUsers,
  sanitizeUser,
  createInitialAdmin,
  authenticateUser,
  requireSignedIn,
  requireAdmin,
  updateUser
};
