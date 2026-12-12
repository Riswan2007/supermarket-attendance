const { newId, nowIso, getSetting, runInTransaction } = require('./db.cjs');
const { requireAdmin, ValidationError } = require('./auth.cjs');
const { recordAudit } = require('./audit.cjs');

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function daysBetweenInclusive(startStr, endStr) {
  const s = new Date(`${startStr}T00:00:00Z`);
  const e = new Date(`${endStr}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) {
    throw new ValidationError('Invalid date range: end date must be on or after start date.');
  }
  return Math.round((e - s) / 86400000) + 1;
}

function getActiveSalaryRule(db, sessionUser) {
  requireAdmin(sessionUser);
  return db.prepare('SELECT * FROM salary_rules WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1').get();
}

function updateSalaryRule(db, sessionUser, payload) {
  const actor = requireAdmin(sessionUser);
  const existing = db.prepare('SELECT * FROM salary_rules WHERE is_active = 1 LIMIT 1').get();
  if (!existing) throw new ValidationError('Active salary rule not found.');

  const monthlyBasis = payload.monthlyBasis || existing.monthly_basis;
  const monthlyDivisorDays = Number(payload.monthlyDivisorDays ?? existing.monthly_divisor_days);
  const standardHoursPerDay = Number(payload.standardHoursPerDay ?? existing.standard_hours_per_day);
  const absentDeductionMode = payload.absentDeductionMode || existing.absent_deduction_mode;
  const absentDeductionMultiplier = Number(payload.absentDeductionMultiplier ?? existing.absent_deduction_multiplier);
  const halfDayPayFraction = Number(payload.halfDayPayFraction ?? existing.half_day_pay_fraction);
  const lateRuleMode = payload.lateRuleMode || existing.late_rule_mode;
  const lateGraceCount = Number(payload.lateGraceCount ?? existing.late_grace_count);
  const latePenaltyValue = Number(payload.latePenaltyValue ?? existing.late_penalty_value);
  const leavePaid = payload.leavePaid !== undefined ? (payload.leavePaid ? 1 : 0) : existing.leave_paid;
  const holidayPaid = payload.holidayPaid !== undefined ? (payload.holidayPaid ? 1 : 0) : existing.holiday_paid;
  const unrecordedDayPolicy = payload.unrecordedDayPolicy || existing.unrecorded_day_policy;
  const prorateMidMonthJoiner =
    payload.prorateMidMonthJoiner !== undefined
      ? payload.prorateMidMonthJoiner
        ? 1
        : 0
      : Number(existing.prorate_mid_month_joiner || 0);
  const name = String(payload.name || existing.name).trim() || existing.name;

  if (!['fixed_days', 'calendar_days'].includes(monthlyBasis)) {
    throw new ValidationError('Invalid monthly basis.');
  }
  if (!Number.isFinite(monthlyDivisorDays) || monthlyDivisorDays <= 0 || monthlyDivisorDays > 31) {
    throw new ValidationError('Monthly working days divisor must be between 1 and 31.');
  }
  if (!Number.isFinite(standardHoursPerDay) || standardHoursPerDay <= 0 || standardHoursPerDay > 24) {
    throw new ValidationError('Standard hours per day must be between 1 and 24.');
  }
  if (!['full_daily_rate', 'custom_multiplier', 'none'].includes(absentDeductionMode)) {
    throw new ValidationError('Invalid absent deduction mode.');
  }
  if (!Number.isFinite(absentDeductionMultiplier) || absentDeductionMultiplier < 0) {
    throw new ValidationError('Absent deduction multiplier must be 0 or greater.');
  }
  if (!Number.isFinite(halfDayPayFraction) || halfDayPayFraction < 0 || halfDayPayFraction > 1) {
    throw new ValidationError('Half day pay fraction must be between 0 and 1.');
  }
  if (!['none', 'fixed_per_late', 'percent_of_daily_rate', 'after_grace_fixed'].includes(lateRuleMode)) {
    throw new ValidationError('Invalid late rule mode.');
  }
  if (!Number.isFinite(lateGraceCount) || lateGraceCount < 0) {
    throw new ValidationError('Late grace count must be 0 or greater.');
  }
  if (!Number.isFinite(latePenaltyValue) || latePenaltyValue < 0) {
    throw new ValidationError('Late penalty value must be 0 or greater.');
  }
  if (!['unpaid_warning', 'deduct_daily_rate', 'ignore'].includes(unrecordedDayPolicy)) {
    throw new ValidationError('Invalid unrecorded day policy.');
  }

  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    db.prepare(`
      UPDATE salary_rules
      SET name = ?, rules_reviewed = 1,
          monthly_basis = ?, monthly_divisor_days = ?, standard_hours_per_day = ?,
          absent_deduction_mode = ?, absent_deduction_multiplier = ?,
          half_day_pay_fraction = ?, late_rule_mode = ?, late_grace_count = ?, late_penalty_value = ?,
          leave_paid = ?, holiday_paid = ?, unrecorded_day_policy = ?, prorate_mid_month_joiner = ?,
          updated_by = ?, version = version + 1, sync_status = 'pending', updated_by_device = ?, updated_at = ?
      WHERE id = ?
    `).run(
      name,
      monthlyBasis,
      monthlyDivisorDays,
      standardHoursPerDay,
      absentDeductionMode,
      absentDeductionMultiplier,
      halfDayPayFraction,
      lateRuleMode,
      lateGraceCount,
      latePenaltyValue,
      leavePaid,
      holidayPaid,
      unrecordedDayPolicy,
      prorateMidMonthJoiner,
      actor.username,
      deviceId,
      ts,
      existing.id
    );

    const updated = db.prepare('SELECT * FROM salary_rules WHERE id = ?').get(existing.id);
    recordAudit(db, {
      actor,
      action: 'RULE_CHANGE',
      entityType: 'salary_rule',
      entityId: existing.id,
      summary: `Updated configurable salary rule "${name}"`,
      before: existing,
      after: updated
    });
    return updated;
  });
}

function describeRule(rule) {
  const parts = [];
  parts.push(
    rule.monthly_basis === 'calendar_days'
      ? 'Monthly: Calendar days in period'
      : `Monthly: ${rule.monthly_divisor_days} working days divisor`
  );
  if (rule.absent_deduction_mode === 'none') {
    parts.push('Absent: No deduction');
  } else if (rule.absent_deduction_mode === 'full_daily_rate') {
    parts.push('Absent: Deduct 1.0x daily rate');
  } else {
    parts.push(`Absent: Deduct ${rule.absent_deduction_multiplier}x daily rate`);
  }
  parts.push(`Half day: ${Math.round(rule.half_day_pay_fraction * 100)}% paid`);
  if (rule.late_rule_mode === 'none') {
    parts.push('Late: No deduction');
  } else if (rule.late_rule_mode === 'fixed_per_late') {
    parts.push(`Late: Deduct ${rule.late_penalty_value} per late`);
  } else if (rule.late_rule_mode === 'percent_of_daily_rate') {
    parts.push(`Late: Deduct ${rule.late_penalty_value}% of daily rate per late`);
  } else {
    parts.push(`Late: ${rule.late_grace_count} free, then ${rule.late_penalty_value} per late`);
  }
  parts.push(`Leave: ${rule.leave_paid ? 'Paid' : 'Unpaid'}`);
  parts.push(`Holiday: ${rule.holiday_paid ? 'Paid' : 'Unpaid'}`);
  parts.push(`Hourly standard day: ${rule.standard_hours_per_day}h`);
  if (rule.unrecorded_day_policy === 'deduct_daily_rate') {
    parts.push('Unrecorded days (monthly): Deduct daily rate');
  } else if (rule.unrecorded_day_policy === 'unpaid_warning') {
    parts.push('Unrecorded days: Flagged for review (no auto deduction for monthly)');
  } else {
    parts.push('Unrecorded days: Ignored');
  }
  return parts.join(' | ');
}

function computeLateDeduction(lateDays, dailyRate, rule) {
  if (lateDays <= 0 || rule.late_rule_mode === 'none') return 0;
  if (rule.late_rule_mode === 'fixed_per_late') {
    return round2(lateDays * rule.late_penalty_value);
  }
  if (rule.late_rule_mode === 'percent_of_daily_rate') {
    return round2(lateDays * dailyRate * (rule.late_penalty_value / 100));
  }
  if (rule.late_rule_mode === 'after_grace_fixed') {
    const chargeable = Math.max(0, lateDays - rule.late_grace_count);
    return round2(chargeable * rule.late_penalty_value);
  }
  return 0;
}

function calculateEmployeePeriodSalary(emp, attendanceRows, adjustmentRows, paymentRows, rule, periodStart, periodEnd) {
  const totalPeriodDays = daysBetweenInclusive(periodStart, periodEnd);
  const prorateJoiner = Boolean(rule.prorate_mid_month_joiner);
  const effectiveStart = prorateJoiner && emp.start_date > periodStart ? emp.start_date : periodStart;
  const effectiveDays = emp.start_date > periodEnd ? 0 : daysBetweenInclusive(effectiveStart, periodEnd);

  const hasDeactivationInOrBeforePeriod =
    emp.status === 'inactive' && emp.deactivated_at && emp.deactivated_at <= periodEnd;
  const effectiveAttendanceRows = hasDeactivationInOrBeforePeriod
    ? attendanceRows.filter((r) => r.attendance_date < emp.deactivated_at)
    : attendanceRows;

  const counts = {
    Present: 0,
    Absent: 0,
    Late: 0,
    'Half day': 0,
    Leave: 0,
    Holiday: 0
  };
  for (const r of effectiveAttendanceRows) {
    if (counts[r.status] !== undefined) counts[r.status] += 1;
  }

  let inactiveDays = 0;
  let deactStart = '';
  if (hasDeactivationInOrBeforePeriod) {
    deactStart = emp.deactivated_at > effectiveStart ? emp.deactivated_at : effectiveStart;
    if (deactStart <= periodEnd) {
      inactiveDays = daysBetweenInclusive(deactStart, periodEnd);
    }
  }

  const recordedDays = effectiveAttendanceRows.length;
  const unrecordedDays = Math.max(0, effectiveDays - recordedDays - inactiveDays);

  const steps = [];
  let baseGross = 0;
  let attendanceDeductions = 0;
  let attendancePay = 0;
  let totalPaidHours = 0;
  let workingDaysPaid = effectiveDays;

  if (effectiveDays === 0) {
    steps.push(`Employee start date (${emp.start_date}) is after period end (${periodEnd}). Pay = 0.`);
  } else if (emp.salary_type === 'monthly') {
    const divisor =
      rule.monthly_basis === 'calendar_days' ? totalPeriodDays : Number(rule.monthly_divisor_days);
    const exactDailyRate = emp.base_salary / divisor;
    const dailyRate = round2(exactDailyRate);

    // For a full month (28-31 days) or when mid-month joiner pro-rating is disabled,
    // employee receives full monthly salary unless leave/absence deductions apply.
    const isFullMonthlyPay =
      (totalPeriodDays >= 28 && totalPeriodDays <= 31 && (!prorateJoiner || effectiveDays === totalPeriodDays)) ||
      !prorateJoiner;
    baseGross = isFullMonthlyPay
      ? round2(emp.base_salary)
      : round2(Math.min(emp.base_salary, exactDailyRate * effectiveDays));

    const absentMult =
      rule.absent_deduction_mode === 'none'
        ? 0
        : rule.absent_deduction_mode === 'full_daily_rate'
          ? 1
          : rule.absent_deduction_multiplier;
    const absentDed = round2(counts.Absent * exactDailyRate * absentMult);

    const halfDedFraction = round2(1 - rule.half_day_pay_fraction);
    const halfDed = round2(counts['Half day'] * exactDailyRate * halfDedFraction);

    const leaveDed = rule.leave_paid ? 0 : round2(counts.Leave * exactDailyRate);
    const holidayDed = rule.holiday_paid ? 0 : round2(counts.Holiday * exactDailyRate);
    const lateDed = computeLateDeduction(counts.Late, exactDailyRate, rule);
    const unrecordedDed =
      rule.unrecorded_day_policy === 'deduct_daily_rate' ? round2(unrecordedDays * exactDailyRate) : 0;
    const inactiveDed = inactiveDays > 0 ? round2(inactiveDays * exactDailyRate) : 0;

    attendanceDeductions = Math.min(
      baseGross,
      round2(absentDed + halfDed + leaveDed + holidayDed + lateDed + unrecordedDed + inactiveDed)
    );
    attendancePay = Math.max(0, round2(baseGross - attendanceDeductions));

    const unpaidDayEquivalent = round2(
      counts.Absent * absentMult +
        (rule.leave_paid ? 0 : counts.Leave) +
        (rule.holiday_paid ? 0 : counts.Holiday) +
        counts['Half day'] * halfDedFraction +
        (rule.unrecorded_day_policy === 'deduct_daily_rate' ? unrecordedDays : 0) +
        inactiveDays
    );
    workingDaysPaid = Math.max(0, round2(effectiveDays - unpaidDayEquivalent));

    steps.push(`Month/Period working days: ${effectiveDays} days (${effectiveStart} to ${periodEnd})`);
    steps.push(
      isFullMonthlyPay
        ? `Monthly salary: ${round2(emp.base_salary)} | Per-day salary: ${round2(emp.base_salary)} / ${divisor} = ${dailyRate}/day`
        : `Pro-rated monthly base (${effectiveDays} days x ${dailyRate}/day): ${baseGross} (per-day = ${round2(emp.base_salary)} / ${divisor} = ${dailyRate})`
    );
    steps.push(`Working days after leave/absence: ${effectiveDays} - ${unpaidDayEquivalent} = ${workingDaysPaid} days`);

    if (counts.Absent > 0) {
      steps.push(`Absent (${counts.Absent} day(s) x ${dailyRate} x ${absentMult}): -${absentDed}`);
    }
    if (counts['Half day'] > 0) {
      steps.push(
        `Half day (${counts['Half day']} day(s) paid at ${Math.round(rule.half_day_pay_fraction * 100)}% -> deduct ${Math.round(halfDedFraction * 100)}%): -${halfDed}`
      );
    }
    if (counts.Leave > 0) {
      steps.push(
        rule.leave_paid
          ? `Leave (${counts.Leave} day(s)): Paid (0 deduction)`
          : `Leave (${counts.Leave} day(s) x ${dailyRate}): -${leaveDed}`
      );
    }
    if (counts.Holiday > 0) {
      steps.push(
        rule.holiday_paid
          ? `Holiday (${counts.Holiday} day(s)): Paid (0 deduction)`
          : `Holiday (${counts.Holiday} day(s) x ${dailyRate}): -${holidayDed}`
      );
    }
    if (counts.Late > 0) {
      steps.push(
        lateDed > 0
          ? `Late (${counts.Late} day(s), rule=${rule.late_rule_mode}): -${lateDed}`
          : `Late (${counts.Late} day(s)): No deduction per configured rule`
      );
    }
    if (unrecordedDays > 0 && rule.unrecorded_day_policy === 'deduct_daily_rate') {
      steps.push(`Unrecorded days (${unrecordedDays} day(s) x ${dailyRate}): -${unrecordedDed}`);
    }
    if (inactiveDays > 0) {
      steps.push(
        `Deactivated from ${deactStart} (${inactiveDays} day(s) treated as leave x ${dailyRate}): -${inactiveDed}`
      );
    }
    steps.push(`Salary after deduction: ${baseGross} - ${attendanceDeductions} = ${attendancePay}`);
  } else if (emp.salary_type === 'daily') {
    const dailyRate = round2(emp.base_salary);
    const presentPay = round2(counts.Present * dailyRate);
    const latePay = round2(counts.Late * dailyRate);
    const halfPay = round2(counts['Half day'] * dailyRate * rule.half_day_pay_fraction);
    const leavePay = rule.leave_paid ? round2(counts.Leave * dailyRate) : 0;
    const holidayPay = rule.holiday_paid ? round2(counts.Holiday * dailyRate) : 0;
    const lateDed = computeLateDeduction(counts.Late, dailyRate, rule);

    baseGross = round2(presentPay + latePay + halfPay + leavePay + holidayPay);
    attendanceDeductions = lateDed;
    attendancePay = Math.max(0, round2(baseGross - attendanceDeductions));

    steps.push(`Daily rate: ${dailyRate}/day`);
    if (counts.Present > 0) steps.push(`Present (${counts.Present} x ${dailyRate}): +${presentPay}`);
    if (counts.Late > 0) steps.push(`Late days base (${counts.Late} x ${dailyRate}): +${latePay}`);
    if (counts['Half day'] > 0) {
      steps.push(`Half day (${counts['Half day']} x ${dailyRate} x ${rule.half_day_pay_fraction}): +${halfPay}`);
    }
    if (counts.Leave > 0) {
      steps.push(`Leave (${counts.Leave} day(s), ${rule.leave_paid ? 'Paid' : 'Unpaid'}): +${leavePay}`);
    }
    if (counts.Holiday > 0) {
      steps.push(`Holiday (${counts.Holiday} day(s), ${rule.holiday_paid ? 'Paid' : 'Unpaid'}): +${holidayPay}`);
    }
    if (counts.Absent > 0) steps.push(`Absent (${counts.Absent} day(s)): +0`);
    if (lateDed > 0) steps.push(`Late penalty (${rule.late_rule_mode}): -${lateDed}`);
    if (unrecordedDays > 0) steps.push(`Unrecorded days (${unrecordedDays} day(s)): +0`);
  } else {
    // hourly
    const hourlyRate = round2(emp.base_salary);
    const stdHours = Number(rule.standard_hours_per_day);
    const dailyEquiv = round2(hourlyRate * stdHours);
    let fallbackCount = 0;

    for (const r of effectiveAttendanceRows) {
      if (r.status === 'Present' || r.status === 'Late') {
        if (r.worked_hours !== null && r.worked_hours !== undefined) {
          totalPaidHours += Number(r.worked_hours);
        } else {
          totalPaidHours += stdHours;
          fallbackCount += 1;
        }
      } else if (r.status === 'Half day') {
        if (r.worked_hours !== null && r.worked_hours !== undefined) {
          totalPaidHours += Number(r.worked_hours);
        } else {
          totalPaidHours += stdHours * rule.half_day_pay_fraction;
          fallbackCount += 1;
        }
      } else if (r.status === 'Leave' && rule.leave_paid) {
        totalPaidHours += stdHours;
      } else if (r.status === 'Holiday' && rule.holiday_paid) {
        totalPaidHours += stdHours;
      }
    }

    totalPaidHours = round2(totalPaidHours);
    baseGross = round2(totalPaidHours * hourlyRate);
    const lateDed = computeLateDeduction(counts.Late, dailyEquiv, rule);
    attendanceDeductions = lateDed;
    attendancePay = Math.max(0, round2(baseGross - attendanceDeductions));

    steps.push(`Hourly rate: ${hourlyRate}/hr | Total paid hours: ${totalPaidHours}h -> +${baseGross}`);
    if (fallbackCount > 0) {
      steps.push(`Note: ${fallbackCount} day(s) lacked clock-in/out times and used standard ${stdHours}h/day`);
    }
    if (lateDed > 0) steps.push(`Late penalty (${rule.late_rule_mode}): -${lateDed}`);
    if (unrecordedDays > 0) steps.push(`Unrecorded days (${unrecordedDays} day(s)): 0h`);
  }

  let adjustmentsAdd = 0;
  let adjustmentsDeduct = 0;
  for (const adj of adjustmentRows) {
    if (adj.direction === 'add') adjustmentsAdd += Number(adj.amount);
    else adjustmentsDeduct += Number(adj.amount);
  }
  adjustmentsAdd = round2(adjustmentsAdd);
  adjustmentsDeduct = round2(adjustmentsDeduct);
  const netAdjustments = round2(adjustmentsAdd - adjustmentsDeduct);

  const netPayable = Math.max(0, round2(attendancePay + netAdjustments));
  const totalPaid = round2(paymentRows.reduce((sum, p) => sum + Number(p.amount), 0));
  const outstandingBalance = round2(netPayable - totalPaid);

  return {
    employee: {
      id: emp.id,
      employee_code: emp.employee_code,
      full_name: emp.full_name,
      job_title: emp.job_title,
      branch_id: emp.branch_id,
      branch_name: emp.branch_name,
      branch_code: emp.branch_code || '',
      salary_type: emp.salary_type,
      base_salary: emp.base_salary,
      start_date: emp.start_date,
      status: emp.status,
      deactivated_at: emp.deactivated_at || ''
    },
    periodStart,
    periodEnd,
    totalPeriodDays,
    effectiveDays,
    workingDaysPaid,
    recordedDays,
    unrecordedDays,
    counts,
    totalPaidHours,
    ruleSnapshot: {
      id: rule.id,
      name: rule.name,
      rules_reviewed: Boolean(rule.rules_reviewed),
      summary: describeRule(rule)
    },
    baseGross,
    attendanceDeductions,
    attendancePay,
    adjustmentsAdd,
    adjustmentsDeduct,
    netAdjustments,
    netPayable,
    totalPaid,
    outstandingBalance,
    steps,
    adjustments: adjustmentRows,
    payments: paymentRows
  };
}

function calculateSalariesForPeriod(db, sessionUser, { periodStart, periodEnd, branchId = '', employeeId = '', includeInactive = false }) {
  requireAdmin(sessionUser);
  daysBetweenInclusive(periodStart, periodEnd);
  const rule = db.prepare('SELECT * FROM salary_rules WHERE is_active = 1 LIMIT 1').get();

  const clauses = [];
  const params = [];
  if (branchId) {
    clauses.push('e.branch_id = ?');
    params.push(branchId);
  }
  if (employeeId) {
    clauses.push('e.id = ?');
    params.push(employeeId);
  }
  if (!includeInactive) {
    clauses.push(`(
      e.status = 'active'
      OR (e.deactivated_at != '' AND e.deactivated_at >= ?)
      OR EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = e.id AND a.attendance_date >= ? AND a.attendance_date <= ?)
      OR EXISTS (SELECT 1 FROM salary_adjustments sa WHERE sa.employee_id = e.id AND sa.adjustment_date >= ? AND sa.adjustment_date <= ?)
    )`);
    params.push(periodStart, periodStart, periodEnd, periodStart, periodEnd);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const employees = db
    .prepare(`
      SELECT e.*, b.name AS branch_name, b.code AS branch_code
      FROM employees e
      JOIN branches b ON b.id = e.branch_id
      ${where}
      ORDER BY b.name ASC, e.full_name ASC
    `)
    .all(...params);

  const getAtt = db.prepare(
    'SELECT * FROM attendance WHERE employee_id = ? AND attendance_date >= ? AND attendance_date <= ? ORDER BY attendance_date ASC'
  );
  const getAdj = db.prepare(
    'SELECT * FROM salary_adjustments WHERE employee_id = ? AND adjustment_date >= ? AND adjustment_date <= ? ORDER BY adjustment_date ASC'
  );
  const getPay = db.prepare(`
    SELECT * FROM salary_payments
    WHERE employee_id = ?
      AND (
        (period_start = ? AND period_end = ?)
        OR (period_start = '' AND payment_date >= ? AND payment_date <= ?)
      )
    ORDER BY payment_date ASC
  `);

  const rows = employees.map((emp) =>
    calculateEmployeePeriodSalary(
      emp,
      getAtt.all(emp.id, periodStart, periodEnd),
      getAdj.all(emp.id, periodStart, periodEnd),
      getPay.all(emp.id, periodStart, periodEnd, periodStart, periodEnd),
      rule,
      periodStart,
      periodEnd
    )
  );

  const totals = rows.reduce(
    (acc, r) => {
      acc.baseGross = round2(acc.baseGross + r.baseGross);
      acc.attendanceDeductions = round2(acc.attendanceDeductions + r.attendanceDeductions);
      acc.attendancePay = round2(acc.attendancePay + r.attendancePay);
      acc.adjustmentsAdd = round2(acc.adjustmentsAdd + r.adjustmentsAdd);
      acc.adjustmentsDeduct = round2(acc.adjustmentsDeduct + r.adjustmentsDeduct);
      acc.netPayable = round2(acc.netPayable + r.netPayable);
      acc.totalPaid = round2(acc.totalPaid + r.totalPaid);
      acc.outstandingBalance = round2(acc.outstandingBalance + r.outstandingBalance);
      return acc;
    },
    {
      baseGross: 0,
      attendanceDeductions: 0,
      attendancePay: 0,
      adjustmentsAdd: 0,
      adjustmentsDeduct: 0,
      netPayable: 0,
      totalPaid: 0,
      outstandingBalance: 0
    }
  );

  return {
    periodStart,
    periodEnd,
    rule,
    ruleSummary: describeRule(rule),
    rows,
    totals
  };
}

function addSalaryAdjustment(db, sessionUser, payload) {
  const actor = requireAdmin(sessionUser);
  const employeeId = String(payload.employeeId || '').trim();
  const adjustmentDate = String(payload.adjustmentDate || '').trim();
  const type = String(payload.type || '').trim();
  const direction = String(payload.direction || '').trim();
  const amount = Number(payload.amount);
  const note = String(payload.note || '').trim();

  if (!employeeId) throw new ValidationError('Employee is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(adjustmentDate)) throw new ValidationError('Valid adjustment date is required.');
  if (!['bonus', 'overtime', 'allowance', 'deduction', 'advance_recovery', 'other'].includes(type)) {
    throw new ValidationError('Invalid adjustment type.');
  }
  if (!['add', 'deduct'].includes(direction)) {
    throw new ValidationError('Direction must be add or deduct.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ValidationError('Adjustment amount must be greater than 0.');
  }

  const emp = db.prepare('SELECT id, full_name, employee_code, branch_id FROM employees WHERE id = ?').get(employeeId);
  if (!emp) throw new ValidationError('Employee not found.');

  const id = newId();
  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    db.prepare(`
      INSERT INTO salary_adjustments (
        id, employee_id, branch_id, adjustment_date, type, direction, amount, note,
        is_demo, created_by, created_at, updated_by, updated_at,
        version, sync_status, last_synced_version, last_synced_hash, updated_by_device
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
    `).run(id, emp.id, emp.branch_id, adjustmentDate, type, direction, round2(amount), note, actor.id, ts, actor.id, ts, deviceId);

    const created = db.prepare('SELECT * FROM salary_adjustments WHERE id = ?').get(id);
    recordAudit(db, {
      actor,
      action: 'CREATE',
      entityType: 'salary_adjustment',
      entityId: id,
      branchId: emp.branch_id,
      summary: `Added ${direction === 'add' ? '+' : '-'}${round2(amount)} ${type} adjustment for ${emp.full_name} (${emp.employee_code}) on ${adjustmentDate}`,
      after: created,
      reason: note
    });
    return created;
  });
}

function addSalaryPayment(db, sessionUser, payload) {
  const actor = requireAdmin(sessionUser);
  const employeeId = String(payload.employeeId || '').trim();
  const paymentDate = String(payload.paymentDate || '').trim();
  const periodStart = String(payload.periodStart || '').trim();
  const periodEnd = String(payload.periodEnd || '').trim();
  const paymentType = String(payload.paymentType || 'salary').trim();
  const method = String(payload.method || 'cash').trim();
  const amount = Number(payload.amount);
  const reference = String(payload.reference || '').trim();
  const note = String(payload.note || '').trim();

  if (!employeeId) throw new ValidationError('Employee is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) throw new ValidationError('Valid payment date is required.');
  if (!['salary', 'advance', 'partial', 'settlement'].includes(paymentType)) {
    throw new ValidationError('Invalid payment type.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ValidationError('Payment amount must be greater than 0.');
  }

  const emp = db.prepare('SELECT id, full_name, employee_code, branch_id FROM employees WHERE id = ?').get(employeeId);
  if (!emp) throw new ValidationError('Employee not found.');

  const id = newId();
  const ts = nowIso();
  const deviceId = getSetting(db, 'device_id', '');

  return runInTransaction(db, () => {
    db.prepare(`
      INSERT INTO salary_payments (
        id, employee_id, branch_id, payment_date, period_start, period_end,
        payment_type, method, amount, reference, note,
        is_demo, created_by, created_at, updated_by, updated_at,
        version, sync_status, last_synced_version, last_synced_hash, updated_by_device
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 1, 'pending', 0, '', ?)
    `).run(
      id,
      emp.id,
      emp.branch_id,
      paymentDate,
      periodStart,
      periodEnd,
      paymentType,
      method,
      round2(amount),
      reference,
      note,
      actor.id,
      ts,
      actor.id,
      ts,
      deviceId
    );

    const created = db.prepare('SELECT * FROM salary_payments WHERE id = ?').get(id);
    recordAudit(db, {
      actor,
      action: 'CREATE',
      entityType: 'salary_payment',
      entityId: id,
      branchId: emp.branch_id,
      summary: `Recorded ${paymentType} payment of ${round2(amount)} (${method}) for ${emp.full_name} (${emp.employee_code}) on ${paymentDate}`,
      after: created,
      reason: note
    });
    return created;
  });
}

function listPaymentsAndAdjustments(db, sessionUser, filters = {}) {
  requireAdmin(sessionUser);
  const clausesAdj = [];
  const clausesPay = [];
  const paramsAdj = [];
  const paramsPay = [];

  if (filters.branchId) {
    clausesAdj.push('sa.branch_id = ?');
    clausesPay.push('sp.branch_id = ?');
    paramsAdj.push(filters.branchId);
    paramsPay.push(filters.branchId);
  }
  if (filters.employeeId) {
    clausesAdj.push('sa.employee_id = ?');
    clausesPay.push('sp.employee_id = ?');
    paramsAdj.push(filters.employeeId);
    paramsPay.push(filters.employeeId);
  }
  if (filters.fromDate) {
    clausesAdj.push('sa.adjustment_date >= ?');
    clausesPay.push('sp.payment_date >= ?');
    paramsAdj.push(filters.fromDate);
    paramsPay.push(filters.fromDate);
  }
  if (filters.toDate) {
    clausesAdj.push('sa.adjustment_date <= ?');
    clausesPay.push('sp.payment_date <= ?');
    paramsAdj.push(filters.toDate);
    paramsPay.push(filters.toDate);
  }

  const adjustments = db
    .prepare(`
      SELECT sa.*, e.full_name AS employee_name, e.employee_code, b.name AS branch_name, b.code AS branch_code
      FROM salary_adjustments sa
      JOIN employees e ON e.id = sa.employee_id
      JOIN branches b ON b.id = sa.branch_id
      ${clausesAdj.length ? `WHERE ${clausesAdj.join(' AND ')}` : ''}
      ORDER BY sa.adjustment_date DESC, sa.created_at DESC
    `)
    .all(...paramsAdj);

  const payments = db
    .prepare(`
      SELECT sp.*, e.full_name AS employee_name, e.employee_code, b.name AS branch_name
      FROM salary_payments sp
      JOIN employees e ON e.id = sp.employee_id
      JOIN branches b ON b.id = sp.branch_id
      ${clausesPay.length ? `WHERE ${clausesPay.join(' AND ')}` : ''}
      ORDER BY sp.payment_date DESC, sp.created_at DESC
    `)
    .all(...paramsPay);

  return { adjustments, payments };
}

module.exports = {
  getActiveSalaryRule,
  updateSalaryRule,
  describeRule,
  calculateSalariesForPeriod,
  addSalaryAdjustment,
  addSalaryPayment,
  listPaymentsAndAdjustments
};
