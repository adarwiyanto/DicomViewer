const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('adenaApi', {
  setViewerFullscreen: active => ipcRenderer.invoke('ui:setViewerFullscreen', active),
  onViewerFullscreenChanged: callback => {
    const listener = (_event, active) => callback(active);
    ipcRenderer.on('ui:viewerFullscreenChanged', listener);
    return () => ipcRenderer.removeListener('ui:viewerFullscreenChanged', listener);
  },
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  selectZipFile: () => ipcRenderer.invoke('dialog:selectZipFile'),
  importFolder: (folderPath) => ipcRenderer.invoke('import:folder', folderPath),
  importZip: (zipPath, importMeta) => ipcRenderer.invoke('import:zip', zipPath, importMeta),
  listStudies: () => ipcRenderer.invoke('studies:list'),
  getStudy: (studyId) => ipcRenderer.invoke('study:get', studyId),
  markStudyOpened: (studyId) => ipcRenderer.invoke('study:markOpened', studyId),
  setStudiesReadStatus: (studyIds, read) => ipcRenderer.invoke('studies:setReadStatus', studyIds, read),
  updateStudyViewerType: (studyId, viewerType) => ipcRenderer.invoke('study:updateViewerType', studyId, viewerType),
  markPatientOpened: (patientId) => ipcRenderer.invoke('patient:markOpened', patientId),
  listPatients: () => ipcRenderer.invoke('patients:list'),
  updatePatientFacility: (patientId, sourceFacility) => ipcRenderer.invoke('patients:updateFacility', patientId, sourceFacility),
  deletePatients: (patientIds) => ipcRenderer.invoke('patients:delete', patientIds),
  listSeries: (studyId) => ipcRenderer.invoke('series:list', studyId),
  listInstances: (seriesId) => ipcRenderer.invoke('instances:list', seriesId),
  analyzeCardiacStudy: (studyId) => ipcRenderer.invoke('cardiac:analyzeStudy', studyId),
  buildCardiacMpr: (seriesId) => ipcRenderer.invoke('cardiac:buildMpr', seriesId),
  readCardiacMprSlice: (volumeId, plane, index) => ipcRenderer.invoke('cardiac:readMprSlice', volumeId, plane, index),
  readInstancePixels: (instanceId) => ipcRenderer.invoke('instance:readPixels', instanceId),
  saveMeasurement: (payload) => ipcRenderer.invoke('measurement:save', payload),
  updateMeasurement: (measurementId, payload) => ipcRenderer.invoke('measurement:update', measurementId, payload),
  listMeasurements: (instanceId) => ipcRenderer.invoke('measurements:list', instanceId),
  deleteMeasurement: (measurementId) => ipcRenderer.invoke('measurement:delete', measurementId),
  getReportByStudy: (studyId) => ipcRenderer.invoke('report:getByStudy', studyId),
  saveReportForStudy: (studyId, body) => ipcRenderer.invoke('report:saveForStudy', studyId, body),
  listAutotext: () => ipcRenderer.invoke('autotext:list'),
  saveAutotext: (payload) => ipcRenderer.invoke('autotext:save', payload),
  selectNormalDotm: () => ipcRenderer.invoke('dialog:selectNormalDotm'),
  importNormalDotm: (filePath) => ipcRenderer.invoke('autotext:importNormalDotm', filePath),
  getAiSettings: () => ipcRenderer.invoke('settings:getAi'),
  saveAiSettings: (payload) => ipcRenderer.invoke('settings:saveAi', payload),
  syncAiModels: (provider) => ipcRenderer.invoke('settings:syncAiModels', provider),
  editReportTextWithAi: (payload) => ipcRenderer.invoke('ai:editReportText', payload),
  askAi: (payload) => ipcRenderer.invoke('ai:ask', payload),
  listAiChatHistory: (studyId) => ipcRenderer.invoke('ai:chatHistory', studyId),
  clearAiChat: (studyId) => ipcRenderer.invoke('ai:clearChat', studyId),
  sendAiChat: (payload) => ipcRenderer.invoke('ai:chat', payload),
  saveAiDraft: (payload) => ipcRenderer.invoke('ai:saveDraft', payload),
  transcribeAiAudio: (payload) => ipcRenderer.invoke('ai:transcribe', payload),
  generateReportsForPatients: (payload) => ipcRenderer.invoke('ai:generateReportsForPatients', payload),
  databaseStats: () => ipcRenderer.invoke('database:stats'),
  exportDatabase: () => ipcRenderer.invoke('database:export'),
  saveExportFile: (payload) => ipcRenderer.invoke('export:saveFile', payload),
  selectExportDirectory: () => ipcRenderer.invoke('export:selectDirectory'),
  writeExportFiles: (payload) => ipcRenderer.invoke('export:writeFiles', payload),
  onCardiacAnalysisProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cardiac:analysisProgress', listener);
    return () => ipcRenderer.removeListener('cardiac:analysisProgress', listener);
  },
  onImportProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('import:progress', listener);
    return () => ipcRenderer.removeListener('import:progress', listener);
  },
  onAiChatProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:chatProgress', listener);
    return () => ipcRenderer.removeListener('ai:chatProgress', listener);
  },
  onAiProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:progress', listener);
    return () => ipcRenderer.removeListener('ai:progress', listener);
  }
});
