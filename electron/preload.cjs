const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

contextBridge.exposeInMainWorld('api', {
  auth: {
    status: () => invoke('auth:status'),
    createInitialAdmin: (payload) => invoke('auth:createInitialAdmin', payload),
    login: (payload) => invoke('auth:login', payload),
    logout: () => invoke('auth:logout')
  },
  dashboard: {
    summary: () => invoke('dashboard:summary')
  },
  branches: {
    list: (opts) => invoke('branches:list', opts),
    create: (payload) => invoke('branches:create', payload),
    update: (payload) => invoke('branches:update', payload),
    delete: (payload) => invoke('branches:delete', payload),
    attemptDelete: () => invoke('branches:attemptDelete')
  },
  users: {
    update: (payload) => invoke('users:update', payload)
  },
  employees: {
    list: (filters) => invoke('employees:list', filters),
    create: (payload) => invoke('employees:create', payload),
    update: (payload) => invoke('employees:update', payload),
    delete: (payload) => invoke('employees:delete', payload),
    attemptDelete: () => invoke('employees:attemptDelete')
  },
  attendance: {
    getSheet: (payload) => invoke('attendance:getSheet', payload),
    saveBulk: (payload) => invoke('attendance:saveBulk', payload),
    correct: (payload) => invoke('attendance:correct', payload),
    history: (filters) => invoke('attendance:history', filters)
  },
  salary: {
    getRule: () => invoke('salary:getRule'),
    updateRule: (payload) => invoke('salary:updateRule', payload),
    calculate: (payload) => invoke('salary:calculate', payload),
    addAdjustment: (payload) => invoke('salary:addAdjustment', payload),
    addPayment: (payload) => invoke('salary:addPayment', payload),
    listPaymentsAdjustments: (filters) => invoke('salary:listPaymentsAdjustments', filters)
  },
  reports: {
    preview: (payload) => invoke('reports:preview', payload),
    exportPdf: (payload) => invoke('reports:exportPdf', payload),
    exportXlsx: (payload) => invoke('reports:exportXlsx', payload),
    openFile: (filePath) => invoke('reports:openFile', filePath)
  },
  sync: {
    overview: (isOnline) => invoke('sync:overview', { isOnline }),
    saveConfig: (payload) => invoke('sync:saveConfig', payload),
    connectGoogle: () => invoke('sync:connectGoogle'),
    disconnectGoogle: () => invoke('sync:disconnectGoogle'),
    createWorkbook: (payload) => invoke('sync:createWorkbook', payload),
    linkWorkbook: (payload) => invoke('sync:linkWorkbook', payload),
    runNow: (isOnline) => invoke('sync:runNow', { isOnline }),
    resolveConflict: (payload) => invoke('sync:resolveConflict', payload),
    onProgress: (cb) => {
      const handler = (_event, data) => cb(data);
      ipcRenderer.on('sync:progress', handler);
      return () => ipcRenderer.removeListener('sync:progress', handler);
    }
  },
  settings: {
    get: () => invoke('settings:get'),
    update: (payload) => invoke('settings:update', payload),
    backup: () => invoke('settings:backup'),
    restore: () => invoke('settings:restore'),
    loadDemo: () => invoke('settings:loadDemo'),
    removeDemo: () => invoke('settings:removeDemo')
  },
  audit: {
    query: (filters) => invoke('audit:query', filters)
  }
});
