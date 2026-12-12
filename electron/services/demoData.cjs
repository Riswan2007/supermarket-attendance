const { newId, nowIso, getSetting, setSetting, runInTransaction } = require('./db.cjs');
const { requireAdmin } = require('./auth.cjs');
const { recordAudit } = require('./audit.cjs');

function loadDemoData(db, sessionUser) {
  const actor = requireAdmin(sessionUser);
  if (getSetting(db, 'demo_data_loaded', '0') === '1') {
    throw new Error('Demo data is already loaded. Remove demo data first if you want to reload it.');
  }

  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');
  const today = new Date();
  const yyyyMm = today.toISOString().slice(0, 7);

  const b1Id = newId();
  const b2Id = newId();

  runInTransaction(db, () => {
    db.prepare(`
      INSERT INTO branches (id, code, name, address, phone, status, is_demo, version, sync_status, last_synced_version, last_synced_hash, updated_by_device, created_at, updated_at)
      VALUES (?, 'DEMO-DT', 'Downtown Branch (Demo)', '100 Main Market St', '555-0101', 'active', 1, 1, 'pending', 0, '', ?, ?, ?)
    `).run(b1Id, deviceId, ts, ts);

    db.prepare(`
      INSERT INTO branches (id, code, name, address, phone, status, is_demo, version, sync_status, last_synced_version, last_synced_hash, updated_by_device, created_at, updated_at)
      VALUES (?, 'DEMO-NS', 'Northside Branch (Demo)', '420 North Ave', '555-0102', 'active', 1, 1, 'pending', 0, '', ?, ?, ?)
    `).run(b2Id, deviceId, ts, ts);

    const demoEmployees = [
      { code: 'DEMO-101', name: 'Amina Patel (Demo)', title: 'Head Cashier', branchId: b1Id, type: 'monthly', salary: 1800, phone: '555-1001' },
      { code: 'DEMO-102', name: 'Carlos Rivera (Demo)', title: 'Stock Associate', branchId: b1Id, type: 'daily', salary: 65, phone: '555-1002' },
      { code: 'DEMO-103', name: 'Hannah Kim (Demo)', title: 'Produce Clerk', branchId: b1Id, type: 'hourly', salary: 12.5, phone: '555-1003' },
      { code: 'DEMO-201', name: 'David Okafor (Demo)', title: 'Branch Supervisor', branchId: b2Id, type: 'monthly', salary: 2100, phone: '555-2001' },
      { code: 'DEMO-202', name: 'Sara Mansour (Demo)', title: 'Bakery Assistant', branchId: b2Id, type: 'daily', salary: 60, phone: '555-2002' }
    ];

    const empIds = [];
    for (const emp of demoEmployees) {
      const eId = newId();
      empIds.push({ ...emp, id: eId });
      db.prepare(`
        INSERT INTO employees (
          id, employee_code, full_name, job_title, phone, email, contact_details,
          start_date, status, branch_id, salary_type, base_salary, is_demo,
          version, sync_status, last_synced_version, last_synced_hash, updated_by_device, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, '', 'Demo contact', ?, 'active', ?, ?, ?, 1, 1, 'pending', 0, '', ?, ?, ?)
      `).run(eId, emp.code, emp.name, emp.title, emp.phone, `${yyyyMm}-01`, emp.branchId, emp.type, emp.salary, deviceId, ts, ts);
    }

    const sampleStatuses = ['Present', 'Present', 'Present', 'Present', 'Absent'];
    for (let dayOffset = 1; dayOffset <= 3; dayOffset++) {
      const d = `${yyyyMm}-0${dayOffset}`;
      empIds.forEach((emp, idx) => {
        const st = sampleStatuses[(idx + dayOffset) % sampleStatuses.length];
        const worked = st === 'Absent' ? null : 12;
        db.prepare(`
          INSERT INTO attendance (
            id, branch_id, employee_id, attendance_date, status, check_in, check_out, worked_hours, note,
            is_demo, created_by, created_at, updated_by, updated_at, version, sync_status, last_synced_version, last_synced_hash, updated_by_device
          ) VALUES (?, ?, ?, ?, ?, '', '', ?, 'Demo attendance entry', 1, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
        `).run(newId(), emp.branchId, emp.id, d, st, worked, actor.id, ts, actor.id, ts, deviceId);
      });
    }

    db.prepare(`
      INSERT INTO salary_adjustments (
        id, employee_id, branch_id, adjustment_date, type, direction, amount, note,
        is_demo, created_by, created_at, updated_by, updated_at, version, sync_status, last_synced_version, last_synced_hash, updated_by_device
      ) VALUES (?, ?, ?, ?, 'bonus', 'add', 50, 'Demo weekend shift bonus', 1, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
    `).run(newId(), empIds[0].id, empIds[0].branchId, `${yyyyMm}-02`, actor.id, ts, actor.id, ts, deviceId);

    db.prepare(`
      INSERT INTO salary_payments (
        id, employee_id, branch_id, payment_date, period_start, period_end, payment_type, method, amount, reference, note,
        is_demo, created_by, created_at, updated_by, updated_at, version, sync_status, last_synced_version, last_synced_hash, updated_by_device
      ) VALUES (?, ?, ?, ?, ?, ?, 'advance', 'cash', 200, 'DEMO-ADV-01', 'Demo salary advance', 1, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
    `).run(newId(), empIds[0].id, empIds[0].branchId, `${yyyyMm}-02`, `${yyyyMm}-01`, `${yyyyMm}-28`, actor.id, ts, actor.id, ts, deviceId);

    setSetting(db, 'demo_data_loaded', '1');
    recordAudit(db, {
      actor,
      action: 'CREATE',
      entityType: 'demo_data',
      entityId: 'demo',
      summary: 'Loaded clearly labeled Demo Data (2 branches, 5 demo employees)'
    });
  });

  return { ok: true };
}

function removeDemoData(db, sessionUser) {
  const actor = requireAdmin(sessionUser);
  runInTransaction(db, () => {
    db.prepare('DELETE FROM salary_payments WHERE is_demo = 1').run();
    db.prepare('DELETE FROM salary_adjustments WHERE is_demo = 1').run();
    db.prepare('DELETE FROM attendance WHERE is_demo = 1').run();
    db.prepare('DELETE FROM employees WHERE is_demo = 1').run();
    db.prepare('DELETE FROM branch_operators WHERE branch_id IN (SELECT id FROM branches WHERE is_demo = 1)').run();
    db.prepare('DELETE FROM branches WHERE is_demo = 1').run();
    db.prepare("DELETE FROM users WHERE username IN ('demo_op_downtown', 'demo_op_north')").run();
    setSetting(db, 'demo_data_loaded', '0');

    recordAudit(db, {
      actor,
      action: 'DELETE',
      entityType: 'demo_data',
      entityId: 'demo',
      summary: 'Removed all clearly labeled Demo Data'
    });
  });
  return { ok: true };
}

module.exports = {
  loadDemoData,
  removeDemoData
};
