import React, { useCallback, useEffect, useState } from 'react';
import Modal from '../components/Modal.jsx';
import StatusBadge from '../components/StatusBadge.jsx';

export default function BranchesEmployeesPage({ settings, notify, onDataChanged }) {
  const [tab, setTab] = useState('branches');
  const [branches, setBranches] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [empBranchFilter, setEmpBranchFilter] = useState('');
  const [empStatusFilter, setEmpStatusFilter] = useState('all');
  const [empSearch, setEmpSearch] = useState('');

  const [branchModal, setBranchModal] = useState(null);
  const [empModal, setEmpModal] = useState(null);
  const [confirmDeactivate, setConfirmDeactivate] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);

  const loadAll = useCallback(async () => {
    const [bRes, eRes] = await Promise.all([
      window.api.branches.list({ includeInactive: true }),
      window.api.employees.list({
        branchId: empBranchFilter || undefined,
        status: empStatusFilter,
        search: empSearch || undefined
      })
    ]);
    if (bRes.ok) setBranches(bRes.data);
    if (eRes.ok) setEmployees(eRes.data);
  }, [empBranchFilter, empStatusFilter, empSearch]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function openNewBranch() {
    setBranchModal({ mode: 'create', code: '', name: '', address: '', phone: '' });
  }

  function openEditBranch(b) {
    setBranchModal({
      mode: 'edit',
      id: b.id,
      code: b.code,
      name: b.name,
      address: b.address || '',
      phone: b.phone || '',
      status: b.status
    });
  }

  async function saveBranch(e) {
    e.preventDefault();
    const res =
      branchModal.mode === 'create'
        ? await window.api.branches.create(branchModal)
        : await window.api.branches.update(branchModal);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Branch ${branchModal.mode === 'create' ? 'created' : 'updated'}.`, 'success');
    setBranchModal(null);
    await loadAll();
    onDataChanged();
  }

  function openNewEmployee() {
    const activeBranches = branches.filter((b) => b.status === 'active');
    setEmpModal({
      mode: 'create',
      employeeCode: '',
      fullName: '',
      jobTitle: '',
      phone: '',
      email: '',
      contactDetails: '',
      startDate: new Date().toISOString().slice(0, 10),
      branchId: activeBranches[0] ? activeBranches[0].id : '',
      salaryType: 'monthly',
      baseSalary: '',
      reason: ''
    });
  }

  function openEditEmployee(emp) {
    setEmpModal({
      mode: 'edit',
      id: emp.id,
      employeeCode: emp.employee_code,
      fullName: emp.full_name,
      jobTitle: emp.job_title,
      phone: emp.phone || '',
      email: emp.email || '',
      contactDetails: emp.contact_details || '',
      startDate: emp.start_date,
      status: emp.status,
      branchId: emp.branch_id,
      salaryType: emp.salary_type,
      baseSalary: String(emp.base_salary),
      reason: ''
    });
  }

  async function saveEmployee(e) {
    e.preventDefault();
    const res =
      empModal.mode === 'create'
        ? await window.api.employees.create(empModal)
        : await window.api.employees.update(empModal);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Employee ${empModal.mode === 'create' ? 'added' : 'updated'}.`, 'success');
    setEmpModal(null);
    await loadAll();
    onDataChanged();
  }

  async function executeDeactivateToggle() {
    if (!confirmDeactivate) return;
    const { item } = confirmDeactivate;
    const nextStatus = item.status === 'active' ? 'inactive' : 'active';
    const res = await window.api.employees.update({ id: item.id, status: nextStatus });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`Employee marked as ${nextStatus}.`, 'success');
    setConfirmDeactivate(null);
    await loadAll();
    onDataChanged();
  }

  async function executeDelete() {
    if (!confirmDelete) return;
    const { type, item } = confirmDelete;
    const res =
      type === 'branch'
        ? await window.api.branches.delete({ id: item.id })
        : await window.api.employees.delete({ id: item.id });
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    notify(`${type === 'branch' ? 'Branch' : 'Employee'} deleted permanently.`, 'success');
    setConfirmDelete(null);
    await loadAll();
    onDataChanged();
  }

  const sym = settings.currency_symbol || 'AED ';

  return (
    <div>
      <div className="tabs">
        <button type="button" className={`tab-btn ${tab === 'branches' ? 'active' : ''}`} onClick={() => setTab('branches')}>
          Supermarket Branches ({branches.length})
        </button>
        <button type="button" className={`tab-btn ${tab === 'employees' ? 'active' : ''}`} onClick={() => setTab('employees')}>
          Employees ({employees.length})
        </button>
      </div>

      {tab === 'branches' && (
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Supermarket Branches</h3>
              <span className="muted-text">
                Add, edit, or delete supermarket branches.
              </span>
            </div>
            <button type="button" className="btn btn-primary" onClick={openNewBranch}>
              + Add Branch
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Branch Name</th>
                  <th>Address &amp; Phone</th>
                  <th className="num">Active Staff</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {branches.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="muted-text" style={{ textAlign: 'center', padding: 22 }}>
                      No branches yet. Click &quot;+ Add Branch&quot; to create your first supermarket branch.
                    </td>
                  </tr>
                ) : (
                  branches.map((b) => (
                    <tr key={b.id}>
                      <td>
                        <strong>{b.code}</strong>
                      </td>
                      <td>
                        <strong>{b.name}</strong>
                      </td>
                      <td>
                        <div>{b.address || '—'}</div>
                        <div className="muted-text" style={{ fontSize: 12 }}>
                          {b.phone}
                        </div>
                      </td>
                      <td className="num">
                        {b.active_employees} / {b.total_employees}
                      </td>
                      <td>
                        <StatusBadge value={b.status} />
                      </td>
                      <td>
                        <div className="btn-row">
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditBranch(b)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => setConfirmDelete({ type: 'branch', item: b })}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'employees' && (
        <>
          <div className="card">
            <div className="form-grid" style={{ alignItems: 'end' }}>
              <div className="field">
                <label>Branch</label>
                <select className="select" value={empBranchFilter} onChange={(e) => setEmpBranchFilter(e.target.value)}>
                  <option value="">All Branches</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Status</label>
                <select className="select" value={empStatusFilter} onChange={(e) => setEmpStatusFilter(e.target.value)}>
                  <option value="active">Active Only</option>
                  <option value="inactive">Inactive Only</option>
                  <option value="all">All Statuses</option>
                </select>
              </div>
              <div className="field">
                <label>Search Name / ID / Title</label>
                <input
                  className="input"
                  value={empSearch}
                  onChange={(e) => setEmpSearch(e.target.value)}
                  placeholder="Search employees..."
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-primary" onClick={openNewEmployee}>
                  + Add Employee
                </button>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Employees ({employees.length})</h3>
              <span className="muted-text">
                Use Deactivate for temporary absence/leave (until reactivated), or Delete to remove an employee permanently.
              </span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Employee Name</th>
                    <th>Job Title</th>
                    <th>Branch</th>
                    <th>Contact</th>
                    <th>Start Date</th>
                    <th>Salary</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {employees.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="muted-text" style={{ textAlign: 'center', padding: 22 }}>
                        No employees match the current filters.
                      </td>
                    </tr>
                  ) : (
                    employees.map((emp) => (
                      <tr key={emp.id}>
                        <td>
                          <strong>{emp.employee_code}</strong>
                        </td>
                        <td>
                          <strong>{emp.full_name}</strong>
                        </td>
                        <td>{emp.job_title}</td>
                        <td>{emp.branch_name}</td>
                        <td>
                          <div>{emp.phone || '—'}</div>
                          <div className="muted-text" style={{ fontSize: 12 }}>
                            {emp.email || emp.contact_details}
                          </div>
                        </td>
                        <td>{emp.start_date}</td>
                        <td>
                          <strong>
                            {sym}
                            {Number(emp.base_salary).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </strong>
                          <div className="muted-text" style={{ fontSize: 12 }}>
                            {emp.salary_type}
                          </div>
                        </td>
                        <td>
                          <StatusBadge value={emp.status} />
                        </td>
                        <td>
                          <div className="btn-row">
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditEmployee(emp)}>
                              Edit
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${emp.status === 'active' ? 'btn-warning' : 'btn-success'}`}
                              onClick={() => setConfirmDeactivate({ type: 'employee', item: emp })}
                            >
                              {emp.status === 'active' ? 'Deactivate' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => setConfirmDelete({ type: 'employee', item: emp })}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {branchModal && (
        <Modal
          title={branchModal.mode === 'create' ? 'Add Supermarket Branch' : 'Edit Supermarket Branch'}
          onClose={() => setBranchModal(null)}
        >
          <form onSubmit={saveBranch} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="grid-2">
              <div className="field">
                <label>Branch Code *</label>
                <input
                  className="input"
                  value={branchModal.code}
                  onChange={(e) => setBranchModal({ ...branchModal, code: e.target.value })}
                  placeholder="e.g. BR-01"
                  required
                />
              </div>
              <div className="field">
                <label>Branch Name *</label>
                <input
                  className="input"
                  value={branchModal.name}
                  onChange={(e) => setBranchModal({ ...branchModal, name: e.target.value })}
                  placeholder="e.g. Downtown Branch"
                  required
                />
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Address</label>
                <input
                  className="input"
                  value={branchModal.address}
                  onChange={(e) => setBranchModal({ ...branchModal, address: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Phone</label>
                <input
                  className="input"
                  value={branchModal.phone}
                  onChange={(e) => setBranchModal({ ...branchModal, phone: e.target.value })}
                />
              </div>
            </div>
            <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setBranchModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Branch
              </button>
            </div>
          </form>
        </Modal>
      )}

      {empModal && (
        <Modal
          title={empModal.mode === 'create' ? 'Add Employee' : 'Edit Employee & Salary'}
          onClose={() => setEmpModal(null)}
          maxWidth={720}
        >
          <form onSubmit={saveEmployee} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="grid-2">
              <div className="field">
                <label>Employee ID *</label>
                <input
                  className="input"
                  value={empModal.employeeCode}
                  onChange={(e) => setEmpModal({ ...empModal, employeeCode: e.target.value })}
                  placeholder="e.g. EMP-101"
                  required
                />
              </div>
              <div className="field">
                <label>Full Name *</label>
                <input
                  className="input"
                  value={empModal.fullName}
                  onChange={(e) => setEmpModal({ ...empModal, fullName: e.target.value })}
                  required
                />
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Job Title *</label>
                <input
                  className="input"
                  value={empModal.jobTitle}
                  onChange={(e) => setEmpModal({ ...empModal, jobTitle: e.target.value })}
                  placeholder="e.g. Cashier"
                  required
                />
              </div>
              <div className="field">
                <label>Assigned Branch *</label>
                <select
                  className="select"
                  value={empModal.branchId}
                  onChange={(e) => setEmpModal({ ...empModal, branchId: e.target.value })}
                  required
                >
                  <option value="">Select branch...</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code}) {b.status === 'inactive' ? '[Inactive]' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid-3">
              <div className="field">
                <label>Start Date *</label>
                <input
                  type="date"
                  className="input"
                  value={empModal.startDate}
                  onChange={(e) => setEmpModal({ ...empModal, startDate: e.target.value })}
                  required
                />
              </div>
              <div className="field">
                <label>Salary Type *</label>
                <select
                  className="select"
                  value={empModal.salaryType}
                  onChange={(e) => setEmpModal({ ...empModal, salaryType: e.target.value })}
                >
                  <option value="monthly">Monthly</option>
                  <option value="daily">Daily</option>
                  <option value="hourly">Hourly</option>
                </select>
              </div>
              <div className="field">
                <label>Salary Amount ({sym}) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  value={empModal.baseSalary}
                  onChange={(e) => setEmpModal({ ...empModal, baseSalary: e.target.value })}
                  required
                />
              </div>
            </div>
            <div className="grid-3">
              <div className="field">
                <label>Phone</label>
                <input
                  className="input"
                  value={empModal.phone}
                  onChange={(e) => setEmpModal({ ...empModal, phone: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Email</label>
                <input
                  type="email"
                  className="input"
                  value={empModal.email}
                  onChange={(e) => setEmpModal({ ...empModal, email: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Other Contact Details</label>
                <input
                  className="input"
                  value={empModal.contactDetails}
                  onChange={(e) => setEmpModal({ ...empModal, contactDetails: e.target.value })}
                />
              </div>
            </div>
            {empModal.mode === 'edit' && (
              <div className="field">
                <label>Audit Reason / Note (Optional)</label>
                <input
                  className="input"
                  value={empModal.reason}
                  onChange={(e) => setEmpModal({ ...empModal, reason: e.target.value })}
                  placeholder="e.g. Annual salary review or branch transfer"
                />
              </div>
            )}
            <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setEmpModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Employee
              </button>
            </div>
          </form>
        </Modal>
      )}

      {confirmDeactivate && (
        <Modal
          title={`${confirmDeactivate.item.status === 'active' ? 'Deactivate' : 'Activate'} Employee`}
          onClose={() => setConfirmDeactivate(null)}
          maxWidth={480}
        >
          <p>
            Are you sure you want to{' '}
            <strong>{confirmDeactivate.item.status === 'active' ? 'deactivate' : 'activate'}</strong>{' '}
            <strong>{confirmDeactivate.item.full_name}</strong>?
          </p>
          {confirmDeactivate.item.status === 'active' ? (
            <div className="alert alert-warning">
              Deactivating this employee treats them as absent / leave from today until you activate them again (hidden from daily attendance while inactive, and inactive days are deducted from salary).
            </div>
          ) : (
            <div className="alert alert-info">
              Activating this employee makes them active starting today. Attendance will be asked from today onward, and deactivated days before today are automatically recorded as Absent (leave).
            </div>
          )}
          <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmDeactivate(null)}>
              Cancel
            </button>
            <button
              type="button"
              className={`btn ${confirmDeactivate.item.status === 'active' ? 'btn-warning' : 'btn-success'}`}
              onClick={executeDeactivateToggle}
            >
              Confirm
            </button>
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <Modal
          title={`Delete ${confirmDelete.type === 'branch' ? 'Branch' : 'Employee'} Permanently`}
          onClose={() => setConfirmDelete(null)}
          maxWidth={480}
        >
          <p>
            Are you sure you want to permanently delete{' '}
            <strong>{confirmDelete.item.name || confirmDelete.item.full_name}</strong>?
          </p>
          <div className="alert alert-danger">
            {confirmDelete.type === 'branch'
              ? 'This will permanently remove this branch and all employees, attendance records, and salary adjustments inside it (and remove them from Google Sheets on next sync).'
              : 'This will permanently remove this employee and all of their attendance and salary records (and remove them from Google Sheets on next sync). If you only want temporary absence/leave, use Deactivate instead.'}
          </div>
          <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={executeDelete}>
              Delete Permanently
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
