const state = {
  studies: [],
  patients: [],
  activeStudy: null,
  viewerMode: 'general',
  seriesRows: [],
  activeViewport: 0,
  activeTool: 'window',
  layout: '1x1',
  linkMode: 'off',
  contextMeasurement: null,
  contextViewer: null,
  viewports: [],
  selectedPatientIds: new Set(),
  lastSelectedPatientId: null,
  patientPeriod: 'all',
  patientFacility: 'all',
  patientExamType: 'all',
  patientReadFilter: 'all',
  patientSortKey: 'latest_study_date',
  patientSortDirection: 'desc',
  seriesHidden: localStorage.getItem('adena.seriesHidden') === '1',
  readingFullscreen: false,
  autotext: [],
  aiRowStatus: new Map(),
  aiExamTypeByPatient: new Map(),
  aiCustomExamTypeByPatient: new Map(),
  aiExamTemplates: {},
  customAiExamOptions: [],
  activeAiTemplateExam: '',
  aiReportRunning: false,
  lastReportSelectionText: '',
  lastReportSelectionRange: null,
  lastReportSelectionRect: null,
  pendingAutotextContent: '',
  cardiacAnalysis: null,
  cardiacAnalysisRunning: false,
  cardiacProgressRows: new Map(),
  cardiacDataVisible: false,
  cardiacActivePhase: null,
  cardiacMpr: null,
  aiProviders: [],
  aiRuntime: { fallbackEnabled: true, multiAgentMode: 'visual-on-demand', maxAgents: 3, analysisProfile: 'economy', scientificChallenge: true },
  activeAiProviderId: '',
  aiChatScope: 'chat',
  aiChatMessages: [],
  aiChatBusy: false,
  lastAiAssistantText: '',
  aiChatUnreadCount: 0,
  aiChatFollowNew: true,
  aiChatLastSeenMessageId: 0,
  aiChatExpandedUserMessages: new Set(),
  mediaRecorder: null,
  mediaChunks: [],
  dictationStream: null
};

const DEFAULT_AI_MODEL = 'gpt-5.5';
const AI_MODEL_OPTIONS = ['gpt-5.5', 'gpt-5.5-thinking', 'gpt-5', 'gpt-4.1', 'gpt-4.1-mini'];
const AI_EXAM_STORAGE_KEY = 'adena.aiExamTypeByPatient.v1';
const AI_CUSTOM_EXAM_STORAGE_KEY = 'adena.aiCustomExamTypeByPatient.v1';
const DEFAULT_AI_EXAM_OPTIONS = [
  'CT Kepala', 'CT Thoraks', 'CT Cardio / CCTA', 'CT Abdomen cowok', 'CT Abdomen cewek',
  'CT Extremitas atas', 'CT Extremitas bawah', 'CT Spine', 'CT Angio', 'CT Angio Aorta Abdominalis',
  'CT Orbita', 'CT Leher / Nasofaring', 'MRI Kepala', 'MRI Orbita', 'MRI Whole Spine',
  'MRI Cervical', 'MRI Thorakal', 'MRI Thorakolumbal', 'MRI Lumbosakral', 'USG Abdomen',
  'USG Mammae', 'USG Tiroid', 'USG Thoraks', 'Foto Thoraks', 'Foto Panoramik', 'Lainnya / Custom'
];

function uniqueNonEmptyStrings(values = []) {
  const seen = new Set();
  const out = [];
  for (const item of values || []) {
    const value = String(item || '').trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function aiExamOptions() {
  return uniqueNonEmptyStrings([...(DEFAULT_AI_EXAM_OPTIONS || []), ...(state.customAiExamOptions || [])]);
}

function loadMapFromLocalStorage(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}');
    return new Map(Object.entries(raw).map(([k, v]) => [Number(k), String(v || '')]).filter(([k]) => Number.isFinite(k)));
  } catch (_) { return new Map(); }
}

function saveMapToLocalStorage(key, map) {
  try {
    const obj = {};
    for (const [k, v] of map.entries()) if (String(v || '').trim()) obj[String(k)] = String(v);
    localStorage.setItem(key, JSON.stringify(obj));
  } catch (_) {}
}

state.aiExamTypeByPatient = loadMapFromLocalStorage(AI_EXAM_STORAGE_KEY);
state.aiCustomExamTypeByPatient = loadMapFromLocalStorage(AI_CUSTOM_EXAM_STORAGE_KEY);

const seriesThumbnailCache = new Map();
const instancePixelCache = new Map();
const INSTANCE_PIXEL_CACHE_LIMIT = 48;

// Series interactions are kept separate from viewport interactions.
// Only drag-and-drop locks the sidebar position; normal wheel input remains native.
const seriesInteractionState = {
  draggingSeriesId: null,
  lockedScrollTop: 0,
  scrollLockFrame: null,
  suppressClickUntil: 0
};

function holdSeriesScrollPosition() {
  if (seriesInteractionState.draggingSeriesId === null || !els.seriesList) return;
  if (els.seriesList.scrollTop !== seriesInteractionState.lockedScrollTop) {
    els.seriesList.scrollTop = seriesInteractionState.lockedScrollTop;
  }
  seriesInteractionState.scrollLockFrame = requestAnimationFrame(holdSeriesScrollPosition);
}

function lockSeriesScrollForDrag(seriesId) {
  if (!els.seriesList) return;
  seriesInteractionState.draggingSeriesId = String(seriesId);
  seriesInteractionState.lockedScrollTop = els.seriesList.scrollTop;
  els.seriesList.classList.add('series-scroll-locked');
  if (seriesInteractionState.scrollLockFrame !== null) cancelAnimationFrame(seriesInteractionState.scrollLockFrame);
  seriesInteractionState.scrollLockFrame = requestAnimationFrame(holdSeriesScrollPosition);
}

function unlockSeriesScrollAfterDrag() {
  if (!els.seriesList) return;
  const wasLocked = seriesInteractionState.draggingSeriesId !== null;
  const lockedScrollTop = seriesInteractionState.lockedScrollTop;
  seriesInteractionState.draggingSeriesId = null;
  if (seriesInteractionState.scrollLockFrame !== null) cancelAnimationFrame(seriesInteractionState.scrollLockFrame);
  seriesInteractionState.scrollLockFrame = null;
  if (wasLocked) els.seriesList.scrollTop = lockedScrollTop;
  els.seriesList.classList.remove('series-scroll-locked');
}

function finishSeriesDrag() {
  document.querySelectorAll('#seriesList .series-card.dragging').forEach(card => card.classList.remove('dragging'));
  document.querySelectorAll('.viewport.drag-over').forEach(viewport => viewport.classList.remove('drag-over'));
  seriesInteractionState.suppressClickUntil = Date.now() + 150;
  unlockSeriesScrollAfterDrag();
}

function getCachedInstancePayload(instanceId) {
  const key = String(instanceId);
  if (!instancePixelCache.has(key)) return null;
  const value = instancePixelCache.get(key);
  instancePixelCache.delete(key);
  instancePixelCache.set(key, value);
  return value;
}

function setCachedInstancePayload(instanceId, payload) {
  const key = String(instanceId);
  instancePixelCache.set(key, payload);
  while (instancePixelCache.size > INSTANCE_PIXEL_CACHE_LIMIT) {
    const oldest = instancePixelCache.keys().next().value;
    instancePixelCache.delete(oldest);
  }
}

async function readInstancePixelsCached(instanceId) {
  const cached = getCachedInstancePayload(instanceId);
  if (cached) return cached;
  const payload = await window.adenaApi.readInstancePixels(instanceId);
  setCachedInstancePayload(instanceId, payload);
  return payload;
}

const $ = id => document.getElementById(id);
const els = {
  btnImport: $('btnImport'), btnImportZip: $('btnImportZip'), btnRefresh: $('btnRefresh'), btnExportDb: $('btnExportDb'), btnInvert: $('btnInvert'), btnReset: $('btnReset'), btnEllipsoidVolume: $('btnEllipsoidVolume'), btnRatio: $('btnRatio'), btnAi: $('btnAi'), btnDownload: $('btnDownload'), presetSelect: $('presetSelect'),
  btnLayoutPicker: $('btnLayoutPicker'), layoutPickerMenu: $('layoutPickerMenu'), layoutGridPicker: $('layoutGridPicker'), layoutGridPreview: $('layoutGridPreview'), layoutPickerLabel: $('layoutPickerLabel'), btnMeasurementMenu: $('btnMeasurementMenu'), measurementToolMenu: $('measurementToolMenu'), measurementToolLabel: $('measurementToolLabel'), linkSelect: $('linkSelect'), viewerGrid: $('viewerGrid'), globalSearch: $('globalSearch'), seriesList: $('seriesList'), generalSeriesSidebar: $('generalSeriesSidebar'), cardiacWorkflowSidebar: $('cardiacWorkflowSidebar'), cardiacWorkflowOverall: $('cardiacWorkflowOverall'), workflowDatasetText: $('workflowDatasetText'), workflowPhaseText: $('workflowPhaseText'), workflowVolumeText: $('workflowVolumeText'), cardiacRawDataDrawer: $('cardiacRawDataDrawer'), cardiacSeriesList: $('cardiacSeriesList'), btnCloseCardiacData: $('btnCloseCardiacData'),
  statusText: $('statusText'), huText: $('huText'), wlText: $('wlText'), sliceText: $('sliceText'), zoomText: $('zoomText'), measurementSummary: $('measurementSummary'),
  measurementMenu: $('measurementMenu'), btnDeleteMeasurement: $('btnDeleteMeasurement'), patientsTable: $('patientsTable'), databaseMiniStats: $('databaseMiniStats'),
  storageText: $('storageText'), storageBar: $('storageBar'), pageTitle: $('pageTitle'), pageSubtitle: $('pageSubtitle'),
  volumeModal: $('volumeModal'), btnCloseVolume: $('btnCloseVolume'), btnRecalcVolume: $('btnRecalcVolume'), btnCopyVolume: $('btnCopyVolume'), volAP: $('volAP'), volLL: $('volLL'), volCC: $('volCC'), volumeResult: $('volumeResult'), volumeSource: $('volumeSource'), ratioModal: $('ratioModal'), btnCloseRatio: $('btnCloseRatio'), btnCopyRatio: $('btnCopyRatio'), ratioResult: $('ratioResult'), ratioSource: $('ratioSource'), downloadModal: $('downloadModal'), btnCloseDownload: $('btnCloseDownload'), btnStartDownload: $('btnStartDownload'), downloadPrefix: $('downloadPrefix'), downloadKind: $('downloadKind'), downloadScope: $('downloadScope'), downloadFps: $('downloadFps'), downloadInfo: $('downloadInfo'),
  importProgressToast: $('importProgressToast'), importProgressTitle: $('importProgressTitle'), importProgressPct: $('importProgressPct'), importProgressBar: $('importProgressBar'), importProgressMsg: $('importProgressMsg'), importProgressLog: $('importProgressLog'),
  patientPeriodFilter: $('patientPeriodFilter'), patientFacilityFilter: $('patientFacilityFilter'), patientExamTypeFilter: $('patientExamTypeFilter'), btnDeletePatients: $('btnDeletePatients'), btnAiReport: $('btnAiReport'), selectedPatientsText: $('selectedPatientsText'),
  viewerLayout: $('viewerLayout'), cardiacModePanel: $('cardiacModePanel'), cardiacModeStudyText: $('cardiacModeStudyText'), btnCardiacPhase: $('btnCardiacPhase'), btnCardiacMpr: $('btnCardiacMpr'), cardiacModeStatus: $('cardiacModeStatus'), cardiacPhaseModal: $('cardiacPhaseModal'), btnCloseCardiacPhase: $('btnCloseCardiacPhase'), btnCloseCardiacPhaseAction: $('btnCloseCardiacPhaseAction'), btnReanalyzeCardiacPhase: $('btnReanalyzeCardiacPhase'), cardiacPhaseSummary: $('cardiacPhaseSummary'), cardiacPhaseList: $('cardiacPhaseList'), cardiacProgressText: $('cardiacProgressText'), cardiacProgressPct: $('cardiacProgressPct'), cardiacProgressBar: $('cardiacProgressBar'), cardiacInlineProgress: $('cardiacInlineProgress'), cardiacInlineProgressText: $('cardiacInlineProgressText'), cardiacInlineProgressBar: $('cardiacInlineProgressBar'), cardiacInlinePhase: $('cardiacInlinePhase'), btnReadingFullscreen: $('btnReadingFullscreen'), btnToggleSeries: $('btnToggleSeries'), reportPanel: $('reportPanel'), reportMeta: $('reportMeta'), reportEditor: $('reportEditor'), btnHideReportPanel: $('btnHideReportPanel'), btnShowReportPanel: $('btnShowReportPanel'), btnMaximizeReportPanel: $('btnMaximizeReportPanel'), reportResizeHandle: $('reportResizeHandle'), btnSaveReport: $('btnSaveReport'), btnClearReport: $('btnClearReport'), btnCopyReport: $('btnCopyReport'), autotextSelect: $('autotextSelect'), btnInsertAutotext: $('btnInsertAutotext'), btnImportDotm: $('btnImportDotm'), autotextPopup: $('autotextPopup'), aiReportEditInstruction: $('aiReportEditInstruction'), btnAiEditReport: $('btnAiEditReport'), btnAiQuickClean: $('btnAiQuickClean'), btnAiQuickImpression: $('btnAiQuickImpression'), btnAiQuickLanguage: $('btnAiQuickLanguage'), aiReportEditStatus: $('aiReportEditStatus'), aiModal: $('aiModal'), btnCloseAi: $('btnCloseAi'), aiContextText: $('aiContextText'), aiInstructionInput: $('aiInstructionInput'), aiAnswer: $('aiAnswer'), btnAiSend: $('btnAiSend'), btnAiApplyToReport: $('btnAiApplyToReport'), btnAiQuickReport: $('btnAiQuickReport'), btnAiQuickCleanModal: $('btnAiQuickCleanModal'), btnAiQuickLesion: $('btnAiQuickLesion'), aiProviderSelect: $('aiProviderSelect'), aiModelInput: $('aiModelInput'), aiKeyInput: $('aiKeyInput'), aiBaseUrlInput: $('aiBaseUrlInput'), aiPromptInput: $('aiPromptInput'), aiTemplateExamSelect: $('aiTemplateExamSelect'), aiTemplateInput: $('aiTemplateInput'), aiNewExamTypeInput: $('aiNewExamTypeInput'), btnAddAiExamType: $('btnAddAiExamType'), btnSaveAiTemplate: $('btnSaveAiTemplate'), btnSaveAiSettings: $('btnSaveAiSettings'), aiSettingsStatus: $('aiSettingsStatus'), importMetaModal: $('importMetaModal'), importFacility: $('importFacility'), importExamType: $('importExamType'), btnConfirmImportMeta: $('btnConfirmImportMeta'), btnCancelImportMeta: $('btnCancelImportMeta'), btnCancelImportMetaAction: $('btnCancelImportMetaAction')
};

Object.assign(els, {
  aiChatMessages: $('aiChatMessages'), aiChatNewMessageNotice: $('aiChatNewMessageNotice'), aiChatNewMessageText: $('aiChatNewMessageText'), aiChatInput: $('aiChatInput'), btnAiSendChat: $('btnAiSendChat'), btnAiDictate: $('btnAiDictate'),
  aiChatProgress: $('aiChatProgress'), aiChatProgressText: $('aiChatProgressText'), aiChatProgressPct: $('aiChatProgressPct'), aiChatProgressBar: $('aiChatProgressBar'),
  aiAgentModeBadge: $('aiAgentModeBadge'), aiActiveProviderLabel: $('aiActiveProviderLabel'), aiChatStatus: $('aiChatStatus'), btnClearAiChat: $('btnClearAiChat'),
  btnAiAnalyzeImage: $('btnAiAnalyzeImage'), btnAiAnalyzeSeries: $('btnAiAnalyzeSeries'), btnAiAnalyzeStudy: $('btnAiAnalyzeStudy'), btnAiSecondOpinion: $('btnAiSecondOpinion'),
  btnAiDraftExpertise: $('btnAiDraftExpertise'), btnCopyAiAnswer: $('btnCopyAiAnswer'), btnSaveAiDraft: $('btnSaveAiDraft'),
  aiProviderList: $('aiProviderList'), btnAddAiProvider: $('btnAddAiProvider'), btnDeleteAiProvider: $('btnDeleteAiProvider'), aiProviderNameInput: $('aiProviderNameInput'),
  aiProviderTypeSelect: $('aiProviderTypeSelect'), aiProviderPriorityInput: $('aiProviderPriorityInput'), aiProviderEnabledInput: $('aiProviderEnabledInput'),
  btnSyncAiModels: $('btnSyncAiModels'), aiModelSyncStatus: $('aiModelSyncStatus'), aiChatModelSelect: $('aiChatModelSelect'), aiVisionModelSelect: $('aiVisionModelSelect'),
  aiDictationModelSelect: $('aiDictationModelSelect'), aiCoordinatorModelSelect: $('aiCoordinatorModelSelect'), aiReviewerModelSelect: $('aiReviewerModelSelect'),
  aiFallbackEnabledInput: $('aiFallbackEnabledInput'), aiMultiAgentModeSelect: $('aiMultiAgentModeSelect'), aiMaxAgentsInput: $('aiMaxAgentsInput'),
  aiAnalysisProfileSelect: $('aiAnalysisProfileSelect'), aiScientificChallengeInput: $('aiScientificChallengeInput')
});

function setStatus(text) { els.statusText.textContent = text; }


function closeCardiacPhaseModal() {
  if (!els.cardiacPhaseModal) return;
  els.cardiacPhaseModal.classList.remove('visible');
  els.cardiacPhaseModal.setAttribute('aria-hidden', 'true');
}

function cardiacPhaseLabel(row) {
  if (Number.isFinite(row.phase_percent)) return `${row.phase_percent}% R–R`;
  if (Number.isFinite(row.trigger_time_ms)) return `${Math.round(row.trigger_time_ms)} ms`;
  return 'Fase tidak terbaca';
}

function setCardiacProgress(payload = {}) {
  updateCardiacWorkflowProgress(payload);
  const percent = Math.max(0, Math.min(100, Number(payload.percent) || 0));
  const message = payload.message || 'Memproses...';
  if (els.cardiacProgressBar) els.cardiacProgressBar.style.width = `${percent}%`;
  if (els.cardiacProgressPct) els.cardiacProgressPct.textContent = `${Math.round(percent)}%`;
  if (els.cardiacProgressText) els.cardiacProgressText.textContent = message;
  if (els.cardiacInlineProgressBar) els.cardiacInlineProgressBar.style.width = `${percent}%`;
  if (els.cardiacInlineProgressText) els.cardiacInlineProgressText.textContent = message;
  if (els.cardiacInlineProgress) {
    const active = state.viewerMode === 'ct_cardiac' && percent < 100 && payload.stage !== 'complete' && payload.stage !== 'error';
    els.cardiacInlineProgress.hidden = !active;
  }
}

function scoreCardiacCandidate(row) {
  let score = 0;
  const name = `${row?.series_description || ''} ${row?.protocol_name || ''}`.toLowerCase();
  if (row?.geometry_ready) score += 1000;
  if (Number.isFinite(row?.phase_percent)) {
    const preferred = [75, 70, 80, 40, 45, 35, 0];
    const idx = preferred.indexOf(Number(row.phase_percent));
    score += idx >= 0 ? 500 - idx * 40 : 260 - Math.abs(Number(row.phase_percent) - 75);
  }
  if (/calcium|score|scoring/.test(name)) score -= 900;
  if (/scout|topogram|surview|localizer/.test(name)) score -= 1200;
  score += Math.min(300, Number(row?.image_count || 0) / 2);
  return score;
}

function chooseBestCardiacCandidate(analysis) {
  const rows = (analysis?.phases?.length ? analysis.phases : analysis?.all_series || [])
    .filter(row => row?.is_likely_cardiac !== false);
  return [...rows].sort((a, b) => scoreCardiacCandidate(b) - scoreCardiacCandidate(a))[0] || null;
}

function updateCardiacReadyStatus(row, analysis) {
  state.cardiacActivePhase = row || null;
  const phase = row ? cardiacPhaseLabel(row) : 'Tidak ditemukan';
  const volume = row?.geometry_ready ? 'Volume ready' : 'Volume belum tervalidasi';
  const slices = row ? `${Number(row.image_count || 0)} slice` : `${analysis?.phases?.length || 0} kandidat`;
  if (els.cardiacModeStatus) els.cardiacModeStatus.textContent = `Fase aktif: ${phase} · ${volume} · ${slices}. Cardiac Phase digunakan untuk mengganti fase secara manual.`;
  if (els.cardiacInlinePhase) els.cardiacInlinePhase.textContent = `${phase} · ${volume}`;
  setWorkflowStepState('dataset', 'done', `${Number(analysis?.candidate_count || analysis?.all_series?.length || 0)} kandidat`);
  setWorkflowStepState('phase', row ? 'done' : 'warn', row ? `${phase} aktif` : 'Tidak ditemukan');
  setWorkflowStepState('volume', row?.geometry_ready ? 'done' : 'warn', row?.geometry_ready ? `${Number(row.rows || 0)}×${Number(row.columns || 0)}×${Number(row.image_count || 0)}` : 'Geometri perlu diperiksa');
  setMprWorkflowAvailability(Boolean(row?.geometry_ready), row?.geometry_ready ? 'Siap dibangun' : 'Menunggu volume valid');
  if (els.cardiacWorkflowOverall) { els.cardiacWorkflowOverall.textContent = row?.geometry_ready ? 'Ready' : 'Warning'; els.cardiacWorkflowOverall.className = `workflow-overall ${row?.geometry_ready ? 'ready' : 'warn'}`; }
  if (els.btnCardiacPhase) {
    const label = Number.isFinite(row?.phase_percent) ? `${row.phase_percent}% R–R` : 'Cardiac Phase';
    els.btnCardiacPhase.textContent = label;
    els.btnCardiacPhase.title = 'Ganti fase cardiac secara manual';
  }
}

async function prepareCardiacStudyAutomatically() {
  if (state.viewerMode !== 'ct_cardiac' || !state.activeStudy?.id || state.cardiacAnalysisRunning) return false;
  if (typeof window.adenaApi?.analyzeCardiacStudy !== 'function') {
    updateCardiacReadyStatus(null, null);
    setStatus('API persiapan CT Cardiac belum tersedia.');
    return false;
  }
  state.cardiacAnalysisRunning = true;
  state.cardiacProgressRows.clear();
  if (els.btnCardiacPhase) els.btnCardiacPhase.disabled = true;
  setCardiacProgress({ stage: 'loading', percent: 0, message: 'Menyiapkan dataset CT Cardiac...' });
  setStatus('Menyiapkan dataset CT Cardiac secara otomatis...');
  try {
    const studyId = Number(state.activeStudy.id);
    const analysis = await window.adenaApi.analyzeCardiacStudy(studyId);
    if (!state.activeStudy || Number(state.activeStudy.id) !== studyId) return false;
    state.cardiacAnalysis = analysis;
    const best = chooseBestCardiacCandidate(analysis);
    if (!best) {
      updateCardiacReadyStatus(null, analysis);
      setCardiacProgress({ stage: 'complete', percent: 100, message: 'Tidak ditemukan fase cardiac yang sesuai' });
      setStatus('CT Cardiac: fase cardiac tidak ditemukan. Gunakan menu Data untuk memilih series manual.');
      return false;
    }
    const series = state.seriesRows.find(x => Number(x.id) === Number(best.id)) || best;
    const opened = await selectSeries(series, activeVp());
    updateCardiacReadyStatus(best, analysis);
    setCardiacProgress({ stage: 'complete', percent: 100, message: `Siap — ${cardiacPhaseLabel(best)}` });
    setStatus(opened ? `CT Cardiac siap: ${cardiacPhaseLabel(best)} · ${best.geometry_ready ? 'volume tervalidasi' : 'geometri memiliki peringatan'}.` : `Fase ${cardiacPhaseLabel(best)} terpilih, tetapi pixel belum dapat ditampilkan.`);
    return opened;
  } catch (err) {
    const message = err?.message || String(err || 'Unknown error');
    updateCardiacReadyStatus(null, null);
    setCardiacProgress({ stage: 'error', percent: 0, message: 'Persiapan CT Cardiac gagal' });
    setStatus(`Persiapan CT Cardiac gagal: ${message}`);
    return false;
  } finally {
    state.cardiacAnalysisRunning = false;
    if (els.btnCardiacPhase) els.btnCardiacPhase.disabled = false;
  }
}

function renderCardiacPhaseRow(row, { append = true } = {}) {
  if (!els.cardiacPhaseList || !row) return;
  const key = String(row.id);
  let item = els.cardiacPhaseList.querySelector(`[data-series-id="${CSS.escape(key)}"]`);
  if (!item) {
    item = document.createElement('div');
    item.className = 'cardiac-phase-row';
    item.dataset.seriesId = key;
  }
  const warnings = row.warnings?.length ? row.warnings.join(' · ') : 'Geometri konsisten';
  item.classList.toggle('active', Number(state.cardiacActivePhase?.id) === Number(row.id));
  item.innerHTML = `<div class="cardiac-phase-value">${escapeHtml(cardiacPhaseLabel(row))}<small>${Number.isFinite(row.heart_rate_bpm) ? `${Math.round(row.heart_rate_bpm)} bpm` : 'HR tidak tersedia'}</small></div><div class="cardiac-phase-name" title="${escapeHtml(row.series_description || row.protocol_name || 'Series')}">${escapeHtml(row.series_description || row.protocol_name || 'Series')}</div><div class="cardiac-phase-meta">${Number(row.image_count || 0)} slice · ${row.rows || '?'}×${row.columns || '?'} · ${row.estimated_slice_spacing ? Number(row.estimated_slice_spacing).toFixed(2) : '?'} mm</div><div class="cardiac-phase-quality ${row.geometry_ready ? 'ok' : 'warn'}">${row.geometry_ready ? 'Siap volume' : escapeHtml(warnings)}</div><button class="cardiac-phase-open" type="button">Buka</button>`;
  item.querySelector('.cardiac-phase-open').addEventListener('click', async () => {
    const series = state.seriesRows.find(x => Number(x.id) === Number(row.id)) || row;
    closeCardiacPhaseModal();
    const opened = await selectSeries(series, activeVp());
    if (opened) {
      updateCardiacReadyStatus(row, state.cardiacAnalysis);
      if (els.cardiacPhaseList) [...els.cardiacPhaseList.querySelectorAll('.cardiac-phase-row')].forEach(el => el.classList.toggle('active', Number(el.dataset.seriesId) === Number(row.id)));
      setStatus(`CT Cardiac ${cardiacPhaseLabel(row)} dibuka: ${series.series_description || series.protocol_name || 'Series'}.`);
    }
  });
  if (append && !item.isConnected) els.cardiacPhaseList.appendChild(item);
}

function handleCardiacAnalysisProgress(payload = {}) {
  if (!state.activeStudy?.id || Number(payload.study_id) !== Number(state.activeStudy.id)) return;
  setCardiacProgress(payload);
  if (payload.stage === 'series-complete' && payload.result?.is_likely_cardiac) {
    state.cardiacProgressRows.set(String(payload.result.id), payload.result);
    if (els.cardiacPhaseList?.querySelector('.cardiac-phase-empty')) els.cardiacPhaseList.innerHTML = '';
    renderCardiacPhaseRow(payload.result);
    if (els.cardiacPhaseSummary) els.cardiacPhaseSummary.textContent = `${state.cardiacProgressRows.size} kandidat cardiac ditemukan sementara.`;
  }
  if (payload.stage === 'complete') {
    if (els.cardiacInlineProgress) els.cardiacInlineProgress.hidden = true;
    if (els.cardiacPhaseSummary) els.cardiacPhaseSummary.textContent = `${payload.detected_phase_count || 0} fase R–R · ${payload.candidate_count || 0} kandidat · ${payload.ready_count || 0} siap volume.`;
  }
}

async function openCardiacPhaseModal({ force = false } = {}) {
  if (state.viewerMode !== 'ct_cardiac' || !state.activeStudy?.id) {
    setStatus('Cardiac Phase hanya tersedia pada study CT Cardiac aktif.');
    return;
  }
  if (!els.cardiacPhaseModal) {
    setStatus('Modal Cardiac Phase tidak ditemukan. Muat ulang aplikasi.');
    return;
  }
  els.cardiacPhaseModal.classList.add('visible');
  els.cardiacPhaseModal.setAttribute('aria-hidden', 'false');
  if (!force && state.cardiacAnalysis?.study_id === Number(state.activeStudy.id)) {
    const rows = state.cardiacAnalysis.phases?.length ? state.cardiacAnalysis.phases : state.cardiacAnalysis.all_series || [];
    if (els.cardiacPhaseList) els.cardiacPhaseList.innerHTML = '';
    rows.forEach(row => renderCardiacPhaseRow(row));
    const ready = rows.filter(x => x.geometry_ready).length;
    if (els.cardiacPhaseSummary) els.cardiacPhaseSummary.textContent = `${state.cardiacAnalysis.detected_phase_count || 0} fase R–R · ${rows.length} kandidat · ${ready} siap volume.`;
    setCardiacProgress({ percent: 100, message: 'Analisis metadata selesai' });
    return;
  }
  if (state.cardiacAnalysisRunning) return;
  if (typeof window.adenaApi?.analyzeCardiacStudy !== 'function') {
    if (els.cardiacPhaseSummary) els.cardiacPhaseSummary.textContent = 'API analisis cardiac belum tersedia.';
    if (els.cardiacPhaseList) els.cardiacPhaseList.innerHTML = '<div class="cardiac-phase-empty">Pastikan seluruh file patch telah ditimpa, lalu jalankan ulang aplikasi.</div>';
    setCardiacProgress({ percent: 0, message: 'API tidak tersedia' });
    return;
  }
  state.cardiacAnalysisRunning = true;
  state.cardiacProgressRows.clear();
  if (els.btnCardiacPhase) els.btnCardiacPhase.disabled = true;
  if (els.btnReanalyzeCardiacPhase) els.btnReanalyzeCardiacPhase.disabled = true;
  if (els.cardiacPhaseSummary) els.cardiacPhaseSummary.textContent = 'Memeriksa fase dan kesiapan dataset cardiac...';
  if (els.cardiacPhaseList) els.cardiacPhaseList.innerHTML = '<div class="cardiac-phase-empty">Menunggu hasil series...</div>';
  setCardiacProgress({ percent: 0, message: 'Mengambil daftar series...' });
  setStatus('Menganalisis cardiac phase...');
  try {
    const analysis = await window.adenaApi.analyzeCardiacStudy(state.activeStudy.id);
    state.cardiacAnalysis = analysis;
    const rows = analysis.phases?.length ? analysis.phases : analysis.all_series || [];
    if (els.cardiacPhaseList) els.cardiacPhaseList.innerHTML = '';
    rows.forEach(row => renderCardiacPhaseRow(row));
    const ready = rows.filter(x => x.geometry_ready).length;
    if (els.cardiacPhaseSummary) els.cardiacPhaseSummary.textContent = `${analysis.detected_phase_count || 0} fase R–R · ${rows.length} kandidat · ${ready} siap volume.`;
    if (!rows.length && els.cardiacPhaseList) els.cardiacPhaseList.innerHTML = '<div class="cardiac-phase-empty">Tidak ditemukan series cardiac. Periksa nama series atau metadata ECG pada DICOM.</div>';
    setCardiacProgress({ percent: 100, message: `Selesai — ${analysis.detected_phase_count || 0} fase ditemukan` });
    setStatus('Analisis metadata cardiac selesai.');
  } catch (err) {
    const message = err?.message || String(err || 'Unknown error');
    if (els.cardiacPhaseSummary) els.cardiacPhaseSummary.textContent = `Analisis gagal: ${message}`;
    if (els.cardiacPhaseList) els.cardiacPhaseList.innerHTML = `<div class="cardiac-phase-empty">${escapeHtml(message)}</div>`;
    setCardiacProgress({ percent: 0, message: 'Analisis gagal' });
    setStatus(`Analisis cardiac phase gagal: ${message}`);
  } finally {
    state.cardiacAnalysisRunning = false;
    if (els.btnCardiacPhase) els.btnCardiacPhase.disabled = false;
    if (els.btnReanalyzeCardiacPhase) els.btnReanalyzeCardiacPhase.disabled = false;
  }
}



function setWorkflowStepState(step, stateName, detail) {
  const el = document.querySelector(`[data-workflow-step="${step}"]`);
  if (!el) return;
  el.classList.remove('active', 'done', 'warn', 'error');
  if (stateName) el.classList.add(stateName);
  const marker = el.querySelector('.workflow-step-state');
  if (marker) marker.textContent = stateName === 'done' ? '✓' : stateName === 'warn' ? '!' : stateName === 'error' ? '×' : stateName === 'active' ? '●' : '○';
  if (detail) {
    const small = el.querySelector('small');
    if (small) small.textContent = detail;
  }
}

function setMprWorkflowAvailability(available, detail = 'Belum tersedia') {
  const el = document.querySelector('[data-workflow-step="mpr"]');
  if (!el) return;
  el.disabled = !available;
  el.classList.toggle('locked', !available);
  if (available) {
    setWorkflowStepState('mpr', '', detail);
    el.title = 'Bangun true MPR dari fase cardiac aktif';
  } else {
    setWorkflowStepState('mpr', '', detail);
    el.title = 'MPR tersedia setelah geometri volume tervalidasi';
  }
  if (els.btnCardiacMpr) els.btnCardiacMpr.disabled = !available;
}

function resetCardiacWorkflow() {
  if (els.cardiacWorkflowOverall) {
    els.cardiacWorkflowOverall.textContent = 'Preparing';
    els.cardiacWorkflowOverall.className = 'workflow-overall pending';
  }
  setWorkflowStepState('dataset', 'active', 'Membaca series...');
  setWorkflowStepState('phase', '', 'Belum dipilih');
  setWorkflowStepState('volume', '', 'Belum divalidasi');
  setMprWorkflowAvailability(false, 'Menunggu volume valid');
}

function updateCardiacWorkflowProgress(payload = {}) {
  if (state.viewerMode !== 'ct_cardiac') return;
  const total = Number(payload.total || 0);
  const current = Number(payload.current || 0);
  if (payload.stage === 'series-complete' || payload.stage === 'analyzing' || payload.stage === 'start') {
    const detail = total ? `${current || 0}/${total} series` : 'Membaca metadata...';
    setWorkflowStepState('dataset', 'active', detail);
    if (els.cardiacWorkflowOverall) {
      els.cardiacWorkflowOverall.textContent = `${Math.max(0, Math.min(100, Math.round(Number(payload.percent || 0))))}%`;
      els.cardiacWorkflowOverall.className = 'workflow-overall running';
    }
  }
  if (payload.stage === 'complete') {
    setWorkflowStepState('dataset', 'done', `${Number(payload.candidate_count || 0)} kandidat`);
  }
  if (payload.stage === 'error') {
    setWorkflowStepState('dataset', 'error', 'Analisis gagal');
    if (els.cardiacWorkflowOverall) {
      els.cardiacWorkflowOverall.textContent = 'Error';
      els.cardiacWorkflowOverall.className = 'workflow-overall error';
    }
  }
}

function renderCardiacRawSeries(seriesRows = state.seriesRows) {
  if (!els.cardiacSeriesList) return;
  els.cardiacSeriesList.innerHTML = '';
  if (!seriesRows?.length) {
    els.cardiacSeriesList.innerHTML = '<div class="muted">Belum ada series.</div>';
    return;
  }
  for (const s of seriesRows) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `cardiac-data-row ${activeVp()?.series?.id === s.id ? 'active' : ''}`;
    const name = s.series_description || s.protocol_name || s.modality || 'Series';
    row.innerHTML = `<span>${escapeHtml(name)}</span><small>${Number(s.image_count || 0)} img</small>`;
    row.addEventListener('click', async () => {
      await selectSeries(s, activeVp());
      state.cardiacDataVisible = false;
      applySeriesPanelState();
    });
    els.cardiacSeriesList.appendChild(row);
  }
}

function normalizeViewerType(value) {
  return String(value || '').trim().toLowerCase() === 'ct_cardiac' ? 'ct_cardiac' : 'general';
}

function viewerTypeLabel(value) {
  return normalizeViewerType(value) === 'ct_cardiac' ? 'CT Cardiac' : 'CT/MRI Viewer';
}

function applyViewerMode(study = state.activeStudy) {
  const mode = normalizeViewerType(study?.viewer_type);
  state.viewerMode = mode;
  const cardiac = mode === 'ct_cardiac';
  if (!cardiac) {
    state.cardiacDataVisible = false;
    state.cardiacActivePhase = null;
    state.cardiacAnalysis = null;
    state.cardiacAnalysisRunning = false;
    state.cardiacProgressRows.clear();
    state.cardiacMpr = null;
    if (els.cardiacInlineProgress) els.cardiacInlineProgress.hidden = true;
    if (els.cardiacRawDataDrawer) els.cardiacRawDataDrawer.hidden = true;
  } else {
    state.cardiacDataVisible = false;
  }
  // Set the body mode first. CSS uses this as the authoritative guard, so the
  // cardiac workflow cannot flash or reserve space for a general CT/MR study.
  document.body.classList.toggle('ct-cardiac-mode', cardiac);
  if (els.cardiacModePanel) els.cardiacModePanel.hidden = !cardiac;
  if (els.generalSeriesSidebar) els.generalSeriesSidebar.hidden = cardiac;
  if (els.cardiacWorkflowSidebar) els.cardiacWorkflowSidebar.hidden = !cardiac;
  if (cardiac) resetCardiacWorkflow();
  if (els.cardiacModeStudyText) {
    const label = [study?.study_description, study?.patient_name].filter(Boolean).join(' · ');
    els.cardiacModeStudyText.textContent = label || 'Coronary analysis workspace';
  }
  if (activePage() === 'viewer') {
    els.pageSubtitle.textContent = cardiac ? 'CT Cardiac · Coronary analysis workspace' : 'DICOM Radiologi';
  }
  setTimeout(() => state.viewports.forEach(v => settleViewportFit(v)), 50);
}



function applySeriesPanelState() {
  if (!els.viewerLayout) return;
  const cardiac = state.viewerMode === 'ct_cardiac';
  const hidden = cardiac ? false : !!state.seriesHidden;
  els.viewerLayout.classList.toggle('series-hidden', hidden);
  els.viewerLayout.classList.toggle('cardiac-data-open', cardiac && !!state.cardiacDataVisible);
  if (els.cardiacRawDataDrawer) els.cardiacRawDataDrawer.hidden = !(cardiac && state.cardiacDataVisible);
  if (cardiac && state.cardiacDataVisible) renderCardiacRawSeries();
  if (els.btnToggleSeries) {
    const b = els.btnToggleSeries.querySelector('b');
    const small = els.btnToggleSeries.querySelector('small');
    if (b) b.textContent = cardiac ? 'Data' : 'Series';
    if (small) small.textContent = cardiac ? (state.cardiacDataVisible ? 'Close' : 'Open') : (hidden ? 'Show' : 'Hide');
    els.btnToggleSeries.title = cardiac ? 'Buka/tutup data series mentah' : 'Hide/show panel series kiri';
  }
  setTimeout(() => state.viewports.forEach(v => settleViewportFit(v)), 80);
}

function toggleSeriesPanel() {
  if (state.viewerMode === 'ct_cardiac') {
    state.cardiacDataVisible = !state.cardiacDataVisible;
  } else {
    state.seriesHidden = !state.seriesHidden;
    localStorage.setItem('adena.seriesHidden', state.seriesHidden ? '1' : '0');
  }
  applySeriesPanelState();
}

function applyReadingFullscreenState() {
  document.body.classList.toggle('reading-fullscreen', !!state.readingFullscreen);
  if (els.viewerLayout) els.viewerLayout.classList.toggle('reading-fullscreen-layout', !!state.readingFullscreen);
  if (els.btnReadingFullscreen) {
    els.btnReadingFullscreen.classList.toggle('active', !!state.readingFullscreen);
    const small = els.btnReadingFullscreen.querySelector('small');
    if (small) small.textContent = state.readingFullscreen ? 'Exit' : 'F11';
    els.btnReadingFullscreen.title = state.readingFullscreen ? 'Keluar fullscreen viewer' : 'Fullscreen viewer; panel expertise kanan disembunyikan';
  }
  setTimeout(() => state.viewports.forEach(v => settleViewportFit(v)), 100);
}

async function toggleReadingFullscreen(force) {
  const next = typeof force === 'boolean' ? force : !state.readingFullscreen;
  state.readingFullscreen = next;
  applyReadingFullscreenState();
  try {
    if (next && !document.fullscreenElement) await document.documentElement.requestFullscreen();
    if (!next && document.fullscreenElement) await document.exitFullscreen();
  } catch (err) {
    // CSS focus mode remains active if the OS/browser fullscreen request is rejected.
    console.warn('Fullscreen API:', err);
  }
}

function currentStudyLabel() {
  if (!state.activeStudy) return 'Belum ada pasien terbuka.';
  return `${state.activeStudy.patient_name || 'Unknown Patient'} · ${formatDate(state.activeStudy.study_date)} · ${state.activeStudy.modality_summary || '-'}${state.activeStudy.source_facility ? ' · ' + state.activeStudy.source_facility : ''}`;
}

async function loadReportForActiveStudy() {
  state.savedDraft = ''; setEditorContent('');
  if (els.reportEditor) els.reportEditor.disabled = !state.activeStudy?.id;
  if (state.activeStudy?.id) {
    try { const report = await window.adenaApi.getReportByStudy(state.activeStudy.id); setEditorContent(report?.report_body || ''); state.savedDraft = editorHtml(); }
    catch (error) { setStatus('Draft tidak dapat dimuat: ' + error.message); if (els.reportEditor) els.reportEditor.disabled = true; }
  }
  if (!state.activeStudy?.id) {
    state.aiChatMessages = []; state.lastAiAssistantText = '';
    if (els.reportMeta) els.reportMeta.textContent = 'Belum ada pasien terbuka.';
    renderAiChatMessages();
    return;
  }
  if (els.reportMeta) els.reportMeta.textContent = currentStudyLabel();
  try {
    state.aiChatMessages = await window.adenaApi.listAiChatHistory(state.activeStudy.id) || [];
  } catch (error) {
    state.aiChatMessages = [];
    setStatus(`Riwayat Chat AI tidak dapat dimuat: ${error.message || error}`);
  }
  const latestAssistantId = Number([...state.aiChatMessages].reverse().find(row => row.role !== 'user')?.id || 0);
  state.aiChatLastSeenMessageId = latestAssistantId;
  state.aiChatUnreadCount = 0;
  renderAiChatMessages({ focusLatestAssistant: !isAiChatPanelHidden(), suppressUnread: true });
  updateAiChatUnreadNotice();
  updateAiChatContext();
}

async function saveActiveReport() {
  if (!state.activeStudy?.id) { alert('Belum ada pasien/study terbuka.'); return; }
  if (state.studyOpening || state.draftSaving || els.reportEditor?.disabled) return;
  const body = editorHtml();
  state.draftSaving = true;
  let saved;
  try { saved = await window.adenaApi.saveReportForStudy(state.activeStudy.id, body); }
  catch(error) { setStatus('Gagal menyimpan draft: ' + error.message); return; }
  finally { state.draftSaving = false; }
  state.savedDraft = body;
  els.reportMeta.textContent = `${currentStudyLabel()} · tersimpan`;
  setStatus(`Laporan tersimpan untuk ${state.activeStudy.patient_name || 'pasien aktif'}.`);
  return saved;
}

async function loadAutotextList() {
  state.autotext = await window.adenaApi.listAutotext();
  if (!els.autotextSelect) return;
  els.autotextSelect.innerHTML = '<option value="">AutoText...</option>' + state.autotext.map(a => `<option value="${escapeHtml(a.name)}">${escapeHtml(a.name)}</option>`).join('');
}


function insertSelectedAutotext() {
  const name = els.autotextSelect?.value;
  const entry = state.autotext.find(a => a.name === name);
  if (!entry) return;
  ensureReportEditorReady();
  insertContentInReportEditor(entry.content || '');
  hideAutotextPopup();
}

async function saveSelectedTextAsAutotext() {
  const selected = currentOrLastReportSelectionText().trim();
  if (!selected) { alert('Blok tulisan terlebih dahulu, lalu tekan F4 atau klik ikon simpan AutoText.'); return; }
  openSaveAutotextModal(selected);
}

async function importNormalDotm() {
  const file = await window.adenaApi.selectNormalDotm();
  if (!file) return;
  const result = await window.adenaApi.importNormalDotm(file);
  await loadAutotextList();
  alert(result.imported ? `Import normal.dotm selesai: ${result.imported} AutoText.` : 'Tidak ditemukan AutoText yang dapat diimpor dari file tersebut.');
}


function populateAiTemplateExamSelect(preferredExam = '') {
  if (!els.aiTemplateExamSelect) return;
  const options = aiExamOptions();
  const current = preferredExam || state.activeAiTemplateExam || els.aiTemplateExamSelect.value || options[0] || '';
  els.aiTemplateExamSelect.innerHTML = options.map(opt => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`).join('');
  if (current && options.includes(current)) els.aiTemplateExamSelect.value = current;
  else if (options.length) els.aiTemplateExamSelect.value = options[0];
  state.activeAiTemplateExam = els.aiTemplateExamSelect.value || '';
}

function renderSelectedAiTemplate(examName = '') {
  if (!els.aiTemplateInput || !els.aiTemplateExamSelect) return;
  const key = examName || els.aiTemplateExamSelect.value || state.activeAiTemplateExam || '';
  if (key && els.aiTemplateExamSelect.value !== key) els.aiTemplateExamSelect.value = key;
  state.activeAiTemplateExam = key;
  els.aiTemplateInput.value = key ? (state.aiExamTemplates[key] || '') : '';
}

function storeCurrentAiTemplateDraft(examName = '') {
  if (!els.aiTemplateInput) return;
  const key = examName || state.activeAiTemplateExam || els.aiTemplateExamSelect?.value || '';
  if (!key) return;
  const value = els.aiTemplateInput.value || '';
  if (value.trim()) state.aiExamTemplates[key] = value;
  else delete state.aiExamTemplates[key];
}

function handleAiTemplateExamChange() {
  const previous = state.activeAiTemplateExam || '';
  if (previous) storeCurrentAiTemplateDraft(previous);
  renderSelectedAiTemplate(els.aiTemplateExamSelect?.value || '');
}

function activeAiProvider() {
  return state.aiProviders.find(p => p.id === state.activeAiProviderId) || state.aiProviders[0] || null;
}

function defaultBaseUrlForProvider(type) {
  return ({ openai:'https://api.openai.com/v1', gemini:'https://generativelanguage.googleapis.com/v1beta', anthropic:'https://api.anthropic.com/v1', 'azure-openai':'', 'openai-compatible':'http://127.0.0.1:11434/v1' })[type] || '';
}

function addSelectOptions(select, models, selected, capability) {
  if (!select) return;
  const eligible = (models || []).filter(m => !capability || m.capabilities?.[capability] || !(m.capabilities));
  const list = eligible.length ? eligible : (models || []);
  select.innerHTML = '<option value="">Pilih model...</option>' + list.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name || m.id)}</option>`).join('');
  if (selected && !list.some(m => m.id === selected)) select.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(selected)}">${escapeHtml(selected)} (tersimpan)</option>`);
  select.value = selected || '';
}

function storeActiveAiProviderDraft() {
  const provider = activeAiProvider();
  if (!provider) return;
  provider.name = String(els.aiProviderNameInput?.value || provider.name || '').trim() || 'AI Provider';
  const oldType = provider.type;
  provider.type = els.aiProviderTypeSelect?.value || provider.type || 'openai';
  if (oldType !== provider.type && (!els.aiBaseUrlInput?.value || els.aiBaseUrlInput.value === defaultBaseUrlForProvider(oldType))) els.aiBaseUrlInput.value = defaultBaseUrlForProvider(provider.type);
  provider.apiKey = String(els.aiKeyInput?.value || '').trim();
  provider.baseUrl = String(els.aiBaseUrlInput?.value || '').trim() || defaultBaseUrlForProvider(provider.type);
  provider.priority = Math.max(1, Number(els.aiProviderPriorityInput?.value || provider.priority || 1));
  provider.enabled = els.aiProviderEnabledInput?.checked !== false;
  provider.selectedModels = {
    chat: els.aiChatModelSelect?.value || '', vision: els.aiVisionModelSelect?.value || '', dictation: els.aiDictationModelSelect?.value || '',
    coordinator: els.aiCoordinatorModelSelect?.value || '', reviewer: els.aiReviewerModelSelect?.value || ''
  };
}

function renderAiProviderList() {
  if (!els.aiProviderList) return;
  els.aiProviderList.innerHTML = '';
  state.aiProviders.slice().sort((a,b) => Number(a.priority)-Number(b.priority)).forEach(provider => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `provider-list-item${provider.id === state.activeAiProviderId ? ' active' : ''}`;
    button.innerHTML = `<span><b>${escapeHtml(provider.name || provider.type)}</b><small>${escapeHtml(provider.type)} · prioritas ${Number(provider.priority || 1)}</small></span><i class="${provider.enabled === false ? 'off' : 'on'}">${provider.enabled === false ? 'Off' : 'On'}</i>`;
    button.addEventListener('click', () => { storeActiveAiProviderDraft(); state.activeAiProviderId = provider.id; renderAiProviderList(); renderActiveAiProvider(); });
    els.aiProviderList.appendChild(button);
  });
}

function renderActiveAiProvider() {
  const provider = activeAiProvider();
  const disabled = !provider;
  [els.aiProviderNameInput,els.aiProviderTypeSelect,els.aiKeyInput,els.aiBaseUrlInput,els.aiProviderPriorityInput,els.aiProviderEnabledInput,els.btnSyncAiModels,els.btnDeleteAiProvider].filter(Boolean).forEach(el => el.disabled = disabled);
  if (!provider) return;
  els.aiProviderNameInput.value = provider.name || '';
  els.aiProviderTypeSelect.value = provider.type || 'openai';
  els.aiKeyInput.value = '';
  els.aiKeyInput.placeholder = provider.hasApiKey ? `Tersimpan: ${provider.apiKeyMasked || '••••'} (kosongkan untuk mempertahankan)` : 'API key';
  els.aiBaseUrlInput.value = provider.baseUrl || defaultBaseUrlForProvider(provider.type);
  els.aiProviderPriorityInput.value = Number(provider.priority || 1);
  els.aiProviderEnabledInput.checked = provider.enabled !== false;
  const selected = provider.selectedModels || {};
  addSelectOptions(els.aiChatModelSelect, provider.models, selected.chat, 'chat');
  addSelectOptions(els.aiVisionModelSelect, provider.models, selected.vision, 'vision');
  addSelectOptions(els.aiDictationModelSelect, provider.models, selected.dictation, 'dictation');
  addSelectOptions(els.aiCoordinatorModelSelect, provider.models, selected.coordinator, 'chat');
  addSelectOptions(els.aiReviewerModelSelect, provider.models, selected.reviewer, 'chat');
  if (els.aiModelSyncStatus) els.aiModelSyncStatus.textContent = provider.lastSyncedAt ? `Model terakhir diperbarui ${new Date(provider.lastSyncedAt).toLocaleString('id-ID')}.` : 'Model belum disinkronkan.';
}

function buildAiSettingsPayload() {
  storeActiveAiProviderDraft();
  return {
    providers: state.aiProviders,
    runtime: {
      fallbackEnabled: els.aiFallbackEnabledInput?.checked !== false,
      multiAgentMode: els.aiMultiAgentModeSelect?.value || 'visual-on-demand',
      maxAgents: Math.max(1, Math.min(5, Number(els.aiMaxAgentsInput?.value || 3))),
      analysisProfile: els.aiAnalysisProfileSelect?.value || 'economy',
      scientificChallenge: true
    },
    prompt: els.aiPromptInput?.value || ''
  };
}

async function saveAiTemplateSettings(statusText = '') {
  storeCurrentAiTemplateDraft();
  await window.adenaApi.saveAiSettings({ examTemplates: state.aiExamTemplates || {}, examTypes: state.customAiExamOptions || [] });
  if (els.aiSettingsStatus) els.aiSettingsStatus.textContent = statusText || `Template pemeriksaan tersimpan: ${state.activeAiTemplateExam || '-'}`;
  setStatus('Template pemeriksaan AI tersimpan.');
}

async function addAiExamTypeFromSettings() {
  const input = els.aiNewExamTypeInput;
  const name = String(input?.value || '').trim();
  if (!name) { alert('Isi nama pemeriksaan baru terlebih dahulu.'); return; }
  const options = aiExamOptions();
  const exists = options.some(opt => opt.toLowerCase() === name.toLowerCase());
  if (exists) {
    if (input) input.value = '';
    populateAiTemplateExamSelect(options.find(opt => opt.toLowerCase() === name.toLowerCase()) || name);
    renderSelectedAiTemplate();
    if (els.aiSettingsStatus) els.aiSettingsStatus.textContent = `Pemeriksaan sudah ada: ${state.activeAiTemplateExam}`;
    return;
  }
  storeCurrentAiTemplateDraft();
  state.customAiExamOptions = uniqueNonEmptyStrings([...(state.customAiExamOptions || []), name]);
  if (input) input.value = '';
  populateAiTemplateExamSelect(name);
  renderSelectedAiTemplate(name);
  await saveAiTemplateSettings(`Pemeriksaan baru ditambahkan: ${name}. Isi template lalu klik Save Template Pemeriksaan.`);
}

async function loadAiSettings() {
  const settings = await window.adenaApi.getAiSettings();
  state.aiProviders = Array.isArray(settings.providers) ? settings.providers : [];
  state.aiRuntime = settings.runtime || state.aiRuntime;
  state.activeAiProviderId = state.aiProviders.some(p => p.id === state.activeAiProviderId) ? state.activeAiProviderId : (state.aiProviders[0]?.id || '');
  if (els.aiPromptInput) els.aiPromptInput.value = settings.prompt || settings.defaultPrompt || '';
  state.aiExamTemplates = settings.examTemplates && typeof settings.examTemplates === 'object' ? settings.examTemplates : {};
  state.customAiExamOptions = Array.isArray(settings.examTypes) ? uniqueNonEmptyStrings(settings.examTypes) : [];
  if (els.aiFallbackEnabledInput) els.aiFallbackEnabledInput.checked = state.aiRuntime.fallbackEnabled !== false;
  if (els.aiMultiAgentModeSelect) els.aiMultiAgentModeSelect.value = state.aiRuntime.multiAgentMode || 'visual-on-demand';
  if (els.aiMaxAgentsInput) els.aiMaxAgentsInput.value = Number(state.aiRuntime.maxAgents || 3);
  if (els.aiAnalysisProfileSelect) els.aiAnalysisProfileSelect.value = state.aiRuntime.analysisProfile || 'economy';
  populateAiTemplateExamSelect(); renderSelectedAiTemplate(); renderAiProviderList(); renderActiveAiProvider(); updateAiChatContext();
  if (els.aiSettingsStatus) els.aiSettingsStatus.textContent = 'Setting AI dimuat.';
}

async function saveAiSettings() {
  const payload = buildAiSettingsPayload();
  await window.adenaApi.saveAiSettings(payload);
  state.aiRuntime = payload.runtime;
  await loadAiSettings();
  if (els.aiSettingsStatus) els.aiSettingsStatus.textContent = 'Setting provider, model, fallback, dan agent tersimpan.';
  setStatus('Setting AI tersimpan.');
}

async function syncActiveAiProviderModels() {
  storeActiveAiProviderDraft();
  const provider = activeAiProvider();
  if (!provider) return;
  if (els.btnSyncAiModels) els.btnSyncAiModels.disabled = true;
  if (els.aiModelSyncStatus) els.aiModelSyncStatus.textContent = 'Menguji provider dan mengambil daftar model...';
  try {
    const result = await window.adenaApi.syncAiModels(provider);
    const index = state.aiProviders.findIndex(p => p.id === provider.id);
    if (index >= 0) state.aiProviders[index] = result.provider;
    state.activeAiProviderId = result.provider.id;
    renderAiProviderList(); renderActiveAiProvider();
    if (els.aiModelSyncStatus) els.aiModelSyncStatus.textContent = `${result.models?.length || 0} model tersedia dari server.`;
    setStatus(`Sinkronisasi model ${provider.name} selesai.`);
  } catch (error) {
    if (els.aiModelSyncStatus) els.aiModelSyncStatus.textContent = `Gagal: ${error.message || error}`;
    setStatus(`Sinkronisasi model gagal: ${error.message || error}`);
  } finally { if (els.btnSyncAiModels) els.btnSyncAiModels.disabled = false; }
}



function setAiReportEditStatus(message, isError = false) {
  if (els.aiReportEditStatus) {
    els.aiReportEditStatus.textContent = message || '';
    els.aiReportEditStatus.classList.toggle('error', !!isError);
  }
}

function currentWordProcessingExamType() {
  const study = state.activeStudy || {};
  return String(study.exam_type || study.study_description || study.modality_summary || study.modality || '').trim();
}

function currentWordProcessingStudyContext() {
  const study = state.activeStudy || {};
  return {
    id: study.id,
    patient_db_id: study.patient_db_id,
    exam_type: study.exam_type,
    study_description: study.study_description,
    modality_summary: study.modality_summary,
    modality: study.modality,
    patient_sex: study.patient_sex,
    patient_name: study.patient_name,
    patient_id: study.patient_id
  };
}


function setAiAnswer(text, isError = false) {
  if (!els.aiAnswer) return;
  els.aiAnswer.textContent = text || '';
  els.aiAnswer.classList.toggle('error', !!isError);
}

function stripAiMarkerProtocol(text) {
  return String(text || '').replace(/\n?AI_MARKERS_JSON\s*:\s*\[[\s\S]*?\]\s*$/i, '').trim();
}

function parseAiMarkers(text) {
  const raw = String(text || '');
  const match = raw.match(/AI_MARKERS_JSON\s*:\s*(\[[\s\S]*?\])\s*$/i);
  if (!match) return [];
  try {
    const markers = JSON.parse(match[1]);
    return Array.isArray(markers) ? markers : [];
  } catch (_) {
    return [];
  }
}

function clearAiMarkers() {
  document.querySelectorAll('.ai-lesion-marker').forEach(el => el.remove());
}

function drawAiMarkers(markers = []) {
  clearAiMarkers();
  const vp = activeVp();
  const wrap = vp?.root?.querySelector('.canvas-wrap');
  const img = vp?.viewer?.image;
  if (!wrap || !img || !markers.length) return;
  const panX = Number(vp.viewer.panX || 0);
  const panY = Number(vp.viewer.panY || 0);
  const zoom = Number(vp.viewer.zoom || 1);
  markers.slice(0, 4).forEach((m, index) => {
    const box = Array.isArray(m.bbox) ? m.bbox.map(Number) : [];
    if (box.length !== 4 || !box.every(Number.isFinite)) return;
    const [x, y, w, h] = box.map(v => Math.max(0, Math.min(1, v)));
    const el = document.createElement('div');
    el.className = 'ai-lesion-marker';
    el.style.left = `${panX + x * img.columns * zoom}px`;
    el.style.top = `${panY + y * img.rows * zoom}px`;
    el.style.width = `${Math.max(8, w * img.columns * zoom)}px`;
    el.style.height = `${Math.max(8, h * img.rows * zoom)}px`;
    el.dataset.label = String(m.label || `AI marker ${index + 1}`).slice(0, 80);
    wrap.appendChild(el);
  });
}

function activeViewportAiImage() {
  const vp = activeVp();
  const imageUrl = vp?.viewer?.exportImageDataUrl?.('image/jpeg', 0.9) || null;
  if (!imageUrl) return null;
  return {
    imageUrl,
    viewportIndex: vp.index,
    seriesId: vp.series?.id,
    seriesDescription: vp.series?.series_description,
    modality: vp.series?.modality,
    instanceId: vp.activeInstance?.id,
    instanceNumber: vp.activeInstance?.instance_number,
    sliceIndex: vp.activeIndex + 1,
    sliceCount: vp.instances?.length || 0,
    windowCenter: vp.viewer?.windowCenter,
    windowWidth: vp.viewer?.windowWidth
  };
}

function updateAiContextText() {
  if (!els.aiContextText) return;
  const vp = activeVp();
  const parts = [];
  if (state.activeStudy) parts.push(currentStudyLabel());
  if (vp?.series) parts.push(`Series: ${vp.series.series_description || vp.series.modality || '-'}`);
  if (vp?.instances?.length) parts.push(`Slice: ${vp.activeIndex + 1}/${vp.instances.length}`);
  parts.push(`Jenis AI: ${currentWordProcessingExamType() || '-'}`);
  els.aiContextText.textContent = parts.join(' · ') || 'Belum ada study aktif.';
}

function openAiModal(prefill = '') {
  if (!els.aiModal) return;
  updateAiContextText();
  setAiAnswer('AI siap. Tulis instruksi lalu klik Kirim ke AI.');
  els.aiModal.classList.add('visible');
  els.aiModal.setAttribute('aria-hidden', 'false');
  if (prefill && els.aiInstructionInput) els.aiInstructionInput.value = prefill;
  setTimeout(() => els.aiInstructionInput?.focus(), 30);
}

function closeAiModal() {
  if (!els.aiModal) return;
  els.aiModal.classList.remove('visible');
  els.aiModal.setAttribute('aria-hidden', 'true');
}

function setAiModalBusy(busy) {
  [els.btnAiSend, els.btnAiApplyToReport, els.btnAiQuickReport, els.btnAiQuickCleanModal, els.btnAiQuickLesion].filter(Boolean).forEach(btn => { btn.disabled = !!busy; });
}

async function runUnifiedAi(instructionOverride = '') {
  const instruction = String(instructionOverride || els.aiInstructionInput?.value || '').trim();
  if (!instruction) {
    setAiAnswer('Instruksi AI masih kosong.', true);
    return;
  }
  if (!state.activeStudy && !reportEditorValue().trim()) {
    setAiAnswer('Belum ada study aktif atau teks laporan untuk dikirim ke AI.', true);
    return;
  }
  clearAiMarkers();
  setAiModalBusy(true);
  setAiAnswer('AI sedang memproses...');
  setStatus('AI sedang memproses instruksi...');
  try {
    const image = activeViewportAiImage();
    const result = await window.adenaApi.askAi({
      instruction,
      reportText: reportEditorValue(),
      examType: currentWordProcessingExamType(),
      study: currentWordProcessingStudyContext(),
      image
    });
    const rawText = typeof result === 'string' ? result : (result?.text || '');
    const markers = parseAiMarkers(rawText);
    const cleanText = stripAiMarkerProtocol(rawText);
    setAiAnswer(cleanText || 'AI tidak mengembalikan jawaban teks.');
    if (markers.length) drawAiMarkers(markers);
    setStatus(markers.length ? 'AI selesai dan marker ditampilkan sebagai panduan.' : 'AI selesai.');
  } catch (err) {
    const msg = err?.message || String(err || 'AI gagal memproses instruksi.');
    setAiAnswer(msg, true);
    setStatus(msg);
  } finally {
    setAiModalBusy(false);
  }
}

function applyAiAnswerToReport() {
  const text = stripAiMarkerProtocol(els.aiAnswer?.textContent || '').trim();
  if (!text || els.aiAnswer?.classList.contains('error')) return;
  setReportEditorValue(text);
  ensureReportEditorReady();
  els.reportEditor?.focus();
  setStatus('Jawaban AI dimasukkan ke Word Processing.');
}

async function runAiReportEdit(instruction) {
  const text = reportEditorValue().trim();
  if (!text) {
    setAiReportEditStatus('Teks Word Processing masih kosong.', true);
    setStatus('Teks Word Processing masih kosong.');
    return;
  }
  ensureAiReportEditInputReady();
  const finalInstruction = String(instruction || els.aiReportEditInstruction?.value || '').trim() || 'Rapikan dan benarkan tulisan laporan radiologi ini sesuai format saya.';
  const btns = [els.btnAiEditReport, els.btnAiQuickClean, els.btnAiQuickImpression, els.btnAiQuickLanguage].filter(Boolean);
  btns.forEach(btn => { btn.disabled = true; });
  setAiReportEditStatus('AI sedang mengedit tulisan Word Processing...');
  setStatus('AI Word Processing sedang mengedit laporan...');
  try {
    const edited = await window.adenaApi.editReportTextWithAi({
      text,
      instruction: finalInstruction,
      examType: currentWordProcessingExamType(),
      study: currentWordProcessingStudyContext()
    });
    setReportEditorValue(edited || '');
    setAiReportEditStatus('Selesai. Teks Word Processing sudah diperbaiki.');
    setStatus('AI Word Processing selesai mengedit laporan.');
    els.reportEditor?.focus();
  } catch (err) {
    const msg = err?.message || String(err || 'AI gagal mengedit tulisan.');
    setAiReportEditStatus(msg, true);
    setStatus(msg);
  } finally {
    btns.forEach(btn => { btn.disabled = false; });
  }
}

function askImportMetadata() {
  return new Promise(resolve => {
    const fallbackMeta = { sourceFacility: '', examType: '' };
    if (!els.importMetaModal || !els.btnConfirmImportMeta || !els.btnCancelImportMeta) {
      setStatus('Metadata import tidak tersedia, lanjut import ZIP tanpa metadata.');
      return resolve(fallbackMeta);
    }
    const cleanup = () => {
      els.importMetaModal.classList.remove('visible');
      els.importMetaModal.setAttribute('aria-hidden', 'true');
      els.btnConfirmImportMeta.onclick = null;
      els.btnCancelImportMeta.onclick = null;
      if (els.btnCancelImportMetaAction) els.btnCancelImportMetaAction.onclick = null;
    };
    els.importMetaModal.classList.add('visible');
    els.importMetaModal.setAttribute('aria-hidden', 'false');
    els.btnConfirmImportMeta.onclick = () => {
      const meta = {
        sourceFacility: els.importFacility?.value || '',
        examType: els.importExamType?.value || ''
      };
      cleanup();
      resolve(meta);
    };
    const cancelImport = () => { cleanup(); resolve(null); };
    els.btnCancelImportMeta.onclick = cancelImport;
    if (els.btnCancelImportMetaAction) els.btnCancelImportMetaAction.onclick = cancelImport;
  });
}

function showAiProgress(payload = {}) {
  if (!els.importProgressToast || !els.importProgressBar) return;
  clearTimeout(importProgressHideTimer);
  const percent = Math.max(0, Math.min(100, Number(payload.percent || 0)));
  els.importProgressToast.classList.add('visible', 'ai-progress-toast');
  els.importProgressToast.classList.toggle('error', payload.stage === 'failed' || payload.status === 'failed');
  els.importProgressToast.classList.toggle('done', payload.stage === 'done' || payload.status === 'done');
  els.importProgressToast.classList.toggle('waiting', payload.stage === 'waiting' || payload.status === 'waiting');
  els.importProgressTitle.textContent = 'AI Report';
  els.importProgressPct.textContent = `${Math.round(percent)}%`;
  els.importProgressBar.style.width = `${percent}%`;
  els.importProgressMsg.textContent = payload.message || `${payload.patientName || payload.patientId || 'Pasien'} ${payload.status || ''}`;
  els.importProgressLog.textContent = payload.error ? `Error: ${payload.error}` : '';
  if (payload.stage === 'done' || payload.status === 'done' || payload.stage === 'failed' || payload.status === 'failed') {
    importProgressHideTimer = setTimeout(() => els.importProgressToast?.classList.remove('visible', 'ai-progress-toast', 'waiting', 'done', 'error'), 6000);
  }
}

function handleAiProgress(payload = {}) {
  if (payload.patientId) state.aiRowStatus.set(Number(payload.patientId), payload.status || 'processing');
  const pct = Number.isFinite(Number(payload.percent)) ? ` · ${Math.round(Number(payload.percent))}%` : '';
  setStatus(`AI Report ${payload.index || '-'} / ${payload.total || '-'}: ${payload.patientName || payload.patientId || ''} ${payload.message || payload.status || ''}${pct}${payload.error ? ' · ' + payload.error : ''}`);
  showAiProgress(payload);
  if (activePage() === 'viewer') renderPatientsTable(filterPatients());
}

function selectedAiExamTypeForPatient(patientId) {
  const id = Number(patientId);
  const type = String(state.aiExamTypeByPatient.get(id) || '').trim();
  if (type === 'Lainnya / Custom') return String(state.aiCustomExamTypeByPatient.get(id) || '').trim();
  return type;
}

function selectedAiExamLabelForPatient(patientId) {
  const id = Number(patientId);
  const type = String(state.aiExamTypeByPatient.get(id) || '').trim();
  if (type === 'Lainnya / Custom') return String(state.aiCustomExamTypeByPatient.get(id) || '').trim() || 'Lainnya / Custom';
  return type;
}

async function runAiReportForSelectedPatients() {
  const ids = [...state.selectedPatientIds].map(Number).filter(Number.isFinite);
  if (!ids.length || state.aiReportRunning) return;
  const missing = ids.filter(id => !selectedAiExamTypeForPatient(id));
  if (missing.length) {
    alert(`Jenis AI belum dipilih untuk ${missing.length} pasien/study. Pilih jenis pemeriksaan di kolom Jenis AI terlebih dahulu.`);
    setStatus('AI Report dibatalkan: Jenis AI belum lengkap.');
    return;
  }
  const examTypes = {};
  ids.forEach(id => { examTypes[id] = selectedAiExamTypeForPatient(id); });
  const summary = ids.map(id => `${id}: ${examTypes[id]}`).join('\n');
  const ok = confirm(`Kirim ${ids.length} pasien ke AI Report?\n\nJenis pemeriksaan:\n${summary}\n\nHasil draft akan disimpan ke masing-masing pasien/study dan bisa diedit di panel kanan.`);
  if (!ok) return;
  state.aiReportRunning = true;
  if (els.btnAiReport) els.btnAiReport.disabled = true;
  ids.forEach(id => state.aiRowStatus.set(id, 'queued'));
  renderPatientsTable(filterPatients());
  showAiProgress({ stage: 'start', status: 'processing', percent: 3, message: 'Menyiapkan AI Report...' });
  try {
    const result = await window.adenaApi.generateReportsForPatients({ patientIds: ids, examTypes });
    for (const r of result.results || []) state.aiRowStatus.set(Number(r.patientId), r.status === 'done' ? 'done' : 'failed');
    showAiProgress({ stage: 'done', status: 'done', percent: 100, message: 'AI Report selesai.' });
    await refreshAll();
    const done = (result.results || []).filter(r => r.status === 'done').length;
    const failed = (result.results || []).filter(r => r.status !== 'done').length;
    alert(`AI Report selesai. Berhasil: ${done}. Gagal: ${failed}.`);
  } catch (err) {
    showAiProgress({ stage: 'failed', status: 'failed', percent: 100, message: 'AI Report gagal.', error: err.message || String(err) });
    alert(`AI Report gagal: ${err.message || err}`);
  } finally {
    state.aiReportRunning = false;
    if (els.btnAiReport) els.btnAiReport.disabled = state.selectedPatientIds.size === 0;
    renderPatientsTable(filterPatients());
  }
}

let importProgressHideTimer = null;
function showImportProgress(payload = {}) {
  if (!els.importProgressToast) return;
  clearTimeout(importProgressHideTimer);
  const percent = Math.max(0, Math.min(100, Number(payload.percent || 0)));
  els.importProgressToast.classList.add('visible');
  els.importProgressToast.classList.remove('ai-progress-toast', 'waiting');
  els.importProgressToast.classList.toggle('error', payload.stage === 'error');
  els.importProgressToast.classList.toggle('done', payload.stage === 'done');
  els.importProgressTitle.textContent = payload.stage === 'error' ? 'Import error' : 'Import DICOM';
  els.importProgressPct.textContent = `${Math.round(percent)}%`;
  els.importProgressBar.style.width = `${percent}%`;
  els.importProgressMsg.textContent = payload.message || 'Memproses...';
  els.importProgressLog.textContent = payload.logPath ? `Log: ${payload.logPath}` : '';
  if (payload.stage === 'done' || payload.stage === 'error') {
    importProgressHideTimer = setTimeout(() => els.importProgressToast?.classList.remove('visible', 'done', 'error', 'ai-progress-toast', 'waiting'), 8000);
  }
}

function settleViewportFit(vp) {
  if (!vp?.viewer?.image) return;
  vp.viewer.resize();
  vp.viewer.fitToScreen();
  vp.viewer.render();
}

function formatDate(d) { if (!d || String(d).length !== 8) return d || '-'; return `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`; }
function escapeHtml(s) { return String(s ?? '').replace(/[&<>\"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;'}[c])); }

function decodeXmlEntities(text) {
  let value = String(text || '');
  const tmp = document.createElement('textarea');
  for (let i = 0; i < 3; i++) {
    tmp.innerHTML = value;
    const decoded = tmp.value;
    if (decoded === value) break;
    value = decoded;
  }
  return value;
}
function normalizeWordXmlBreaks(text) {
  return String(text || '')
    .replace(/<w:tab\b[^>]*(?:\/>|>[\s\S]*?<\/w:tab>)/gi, '\n')
    .replace(/<w:(?:br|cr)\b[^>]*(?:\/>|>[\s\S]*?<\/w:(?:br|cr)>)/gi, '\n')
    .replace(/<\/w:p\s*>/gi, '\n')
    .replace(/<w:p\b[^>]*>/gi, '')
    .replace(/<\/w:tr\s*>/gi, '\n')
    .replace(/<\/w:tc\s*>/gi, '\n');
}
function stripXmlTags(text) {
  return normalizeWordXmlBreaks(text).replace(/<[^>]+>/g, '');
}
function tidyPlainAutotextText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\t+/g, '\n')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim();
}
function cleanWordAutotextContent(content) {
  let raw = String(content || '');
  if (!raw) return '';
  const hasWordXml = /<\/?w:/i.test(raw) || /&lt;\/?w:/i.test(raw);
  if (!hasWordXml) return raw;
  raw = decodeXmlEntities(raw);
  const bodyMatch = raw.match(/<w:docPartBody\b[^>]*>([\s\S]*?)<\/w:docPartBody>/i);
  const body = bodyMatch ? bodyMatch[1] : raw;
  let cleaned = normalizeWordXmlBreaks(body)
    .replace(/<w:t\b[^>]*>/gi, '')
    .replace(/<\/w:t\s*>/gi, '')
    .replace(/<[^>]+>/g, '');
  cleaned = decodeXmlEntities(cleaned);
  cleaned = stripXmlTags(cleaned);
  return tidyPlainAutotextText(cleaned);
}

function looksLikeHtml(s) { return /<\s*(p|div|br|b|strong|i|em|u|ol|ul|li|table|span|h[1-6])\b|<br\s*\/?\s*>/i.test(String(s || '')); }
function plainTextToHtml(text) { return escapeHtml(text).replace(/\r?\n/g, '<br>'); }
function normalizeReportContent(content = '') {
  if (content == null) return '';
  if (typeof content === 'object') {
    return normalizeReportObject(content);
  }
  let raw = String(content || '');
  if (/<\/?w:/i.test(raw) || /&lt;\/?w:/i.test(raw)) raw = cleanWordAutotextContent(raw);
  const trimmed = raw.trim();
  if (/^[\[{]/.test(trimmed)) {
    try {
      return normalizeReportObject(JSON.parse(trimmed));
    } catch (_) {
      return raw;
    }
  }
  return raw;
}
function normalizeReportObject(obj) {
  if (obj == null) return '';
  if (typeof obj === 'string') return obj;
  if (Array.isArray(obj)) return obj.map(x => normalizeReportObject(x)).filter(Boolean).join('\n');
  const keys = ['report_body', 'body', 'content', 'report', 'draft', 'text', 'html', 'message'];
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] != null) return normalizeReportObject(obj[key]);
  }
  try { return JSON.stringify(obj, null, 2); } catch (_) { return String(obj); }
}

function isTextAreaReportEditor() {
  return els.reportEditor && String(els.reportEditor.tagName || '').toLowerCase() === 'textarea';
}
function htmlToPlainText(html = '') {
  const div = document.createElement('div');
  div.innerHTML = String(html || '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
    .replace(/<\/div\s*>/gi, '\n')
    .replace(/<\/li\s*>/gi, '\n');
  return (div.textContent || div.innerText || '')
    .replace(/\n{3,}/g, '\n\n')
    .trimStart();
}
function reportEditorValue() {
  if (!els.reportEditor) return '';
  return isTextAreaReportEditor() ? (els.reportEditor.value || '') : (els.reportEditor.innerText || '');
}
function setReportEditorValue(text = '') {
  if (!els.reportEditor) return;
  if (isTextAreaReportEditor()) els.reportEditor.value = String(text || '');
  else els.reportEditor.innerHTML = plainTextToHtml(String(text || ''));
}
function selectedTextAreaRangeInfo() {
  const editor = els.reportEditor;
  if (!editor || !isTextAreaReportEditor()) return null;
  const start = editor.selectionStart ?? 0;
  const end = editor.selectionEnd ?? 0;
  if (end <= start) return null;
  const text = editor.value.slice(start, end).replace(/\u00a0/g, ' ').trim();
  if (!text) return null;
  const rect = editor.getBoundingClientRect();
  return { text, start, end, rect: { left: rect.left + 12, right: rect.right - 48, top: rect.top + 36, bottom: rect.top + 64, width: Math.max(1, rect.width - 60), height: 28 } };
}

function isAiReportEditInputTarget(target) {
  return !!els.aiReportEditInstruction && (target === els.aiReportEditInstruction || els.aiReportEditInstruction.contains?.(target));
}

function ensureAiReportEditInputReady() {
  const input = els.aiReportEditInstruction;
  if (!input) return;
  input.setAttribute('spellcheck', 'false');
  input.spellcheck = false;
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('data-gramm', 'false');
  input.setAttribute('data-gramm_editor', 'false');
  input.setAttribute('data-enable-grammarly', 'false');
  input.setAttribute('tabindex', '0');
  input.removeAttribute('disabled');
  input.removeAttribute('readonly');
  input.readOnly = false;
  input.disabled = false;
  input.style.pointerEvents = 'auto';
  input.style.userSelect = 'text';
  input.style.webkitUserSelect = 'text';
  input.style.cursor = 'text';
}

function ensureReportEditorReady() {
  const editor = els.reportEditor;
  if (!editor) return;
  editor.setAttribute('spellcheck', 'false');
  editor.spellcheck = false;
  editor.setAttribute('autocorrect', 'off');
  editor.setAttribute('autocomplete', 'off');
  editor.setAttribute('autocapitalize', 'off');
  editor.setAttribute('data-gramm', 'false');
  editor.setAttribute('data-gramm_editor', 'false');
  editor.setAttribute('data-enable-grammarly', 'false');
  editor.setAttribute('tabindex', '0');
  editor.setAttribute('role', 'textbox');
  editor.setAttribute('aria-multiline', 'true');
  editor.removeAttribute('disabled');
  editor.removeAttribute('readonly');
  editor.readOnly = false;
  editor.disabled = false;
  editor.style.pointerEvents = 'auto';
  editor.style.userSelect = 'text';
  editor.style.webkitUserSelect = 'text';
  if (isTextAreaReportEditor()) {
    editor.setAttribute('wrap', 'soft');
  } else {
    editor.setAttribute('contenteditable', 'true');
    editor.contentEditable = 'true';
    editor.style.webkitUserModify = 'read-write-plaintext-only';
    editor.querySelectorAll('*').forEach(node => {
      node.setAttribute('spellcheck', 'false');
      node.setAttribute('autocorrect', 'off');
      node.setAttribute('autocomplete', 'off');
      node.setAttribute('autocapitalize', 'off');
      node.setAttribute('data-gramm', 'false');
      node.setAttribute('data-gramm_editor', 'false');
      node.setAttribute('data-enable-grammarly', 'false');
    });
  }
  ensureAiReportEditInputReady();
}
function editorPlainText() { ensureReportEditorReady(); return reportEditorValue(); }
function editorHtml() { ensureReportEditorReady(); return reportEditorValue(); }
function setEditorContent(content = '') {
  if (!els.reportEditor) return;
  ensureReportEditorReady();
  const raw = normalizeReportContent(content);
  const text = looksLikeHtml(raw) ? htmlToPlainText(raw) : raw;
  setReportEditorValue(text);
  ensureReportEditorReady();
  hideAutotextPopup();
}
function focusReportEditorToEnd() {
  const editor = els.reportEditor;
  if (!editor) return;
  ensureReportEditorReady();
  if (document.activeElement === els.aiReportEditInstruction) return;
  editor.focus();
  if (isTextAreaReportEditor()) {
    const pos = editor.value.length;
    editor.setSelectionRange(pos, pos);
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}
function insertContentInReportEditor(content) {
  const raw = normalizeReportContent(content);
  const text = looksLikeHtml(raw) ? htmlToPlainText(raw) : raw;
  insertTextInReportEditor(text);
}
function insertHtmlInReportEditor(html) {
  insertTextInReportEditor(htmlToPlainText(html));
}
function insertTextInReportEditor(text) {
  const editor = els.reportEditor;
  if (!editor) return;
  ensureReportEditorReady();
  editor.focus();
  const value = String(text || '');
  if (isTextAreaReportEditor()) {
    const start = editor.selectionStart ?? editor.value.length;
    const end = editor.selectionEnd ?? start;
    editor.value = editor.value.slice(0, start) + value + editor.value.slice(end);
    const pos = start + value.length;
    editor.setSelectionRange(pos, pos);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  const ok = document.execCommand && document.execCommand('insertText', false, value);
  if (!ok) {
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (range && editor.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      range.insertNode(document.createTextNode(value));
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      editor.append(document.createTextNode(value));
      focusReportEditorToEnd();
    }
  }
  ensureReportEditorReady();
}
function selectedReportText() {
  if (isTextAreaReportEditor()) return selectedTextAreaRangeInfo()?.text || '';
  const editor = els.reportEditor;
  const sel = window.getSelection();
  if (!editor || !sel || !sel.rangeCount) return '';
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return '';
  return sel.toString();
}
function hasReportEditorSelection() {
  if (isTextAreaReportEditor()) return !!selectedTextAreaRangeInfo();
  const editor = els.reportEditor;
  const sel = window.getSelection();
  if (!editor || !sel || !sel.rangeCount || sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  return editor.contains(range.commonAncestorContainer);
}
function isNodeInsideReportEditor(node) {
  const editor = els.reportEditor;
  if (!editor || !node) return false;
  if (node === editor) return true;
  if (isTextAreaReportEditor()) return false;
  return editor.contains(node.nodeType === Node.TEXT_NODE ? node.parentNode : node);
}
function activeReportSelection() {
  if (isTextAreaReportEditor()) return selectedTextAreaRangeInfo();
  const editor = els.reportEditor;
  const sel = window.getSelection();
  if (!editor || !sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!isNodeInsideReportEditor(range.commonAncestorContainer)) return null;
  const text = sel.toString().replace(/\u00a0/g, ' ').trim();
  if (!text) return null;
  return { text, range: range.cloneRange(), rect: range.getBoundingClientRect() };
}
function rememberReportSelection() {
  const info = activeReportSelection();
  if (!info) {
    const active = document.activeElement;
    if (active === els.reportEditor || isNodeInsideReportEditor(active)) hideSelectionAutotextButton();
    return false;
  }
  state.lastReportSelectionText = info.text;
  state.lastReportSelectionRange = info.range;
  state.lastReportSelectionRect = info.rect;
  showSelectionAutotextButton(info.rect);
  return true;
}
function currentOrLastReportSelectionText() {
  const info = activeReportSelection();
  if (info) {
    state.lastReportSelectionText = info.text;
    state.lastReportSelectionRange = info.range;
    state.lastReportSelectionRect = info.rect;
    return info.text;
  }
  return state.lastReportSelectionText || '';
}
function ensureSelectionAutotextButton() {
  let btn = document.getElementById('btnSaveSelectionAutotext');
  if (btn) return btn;
  btn = document.createElement('button');
  btn.id = 'btnSaveSelectionAutotext';
  btn.type = 'button';
  btn.className = 'selection-autotext-button';
  btn.title = 'Simpan sebagai AutoText (F4)';
  btn.setAttribute('aria-label', 'Simpan sebagai AutoText');
  btn.textContent = '💾';
  btn.hidden = true;
  btn.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
  btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); saveSelectedTextAsAutotext(); });
  document.body.appendChild(btn);
  return btn;
}
function showSelectionAutotextButton(rect) {
  if (!rect || (!rect.width && !rect.height)) return;
  const btn = ensureSelectionAutotextButton();
  const left = Math.min(window.innerWidth - 42, Math.max(8, rect.right + 8));
  const top = Math.min(window.innerHeight - 42, Math.max(8, rect.top - 2));
  btn.style.left = `${left}px`;
  btn.style.top = `${top}px`;
  btn.hidden = false;
}
function hideSelectionAutotextButton() {
  const btn = document.getElementById('btnSaveSelectionAutotext');
  if (btn) btn.hidden = true;
}
function suggestedAutotextKeyword(text) {
  return String(text || '')
    .replace(/[^A-Za-z0-9_\-\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join('_')
    .toLowerCase();
}
function ensureSaveAutotextModal() {
  let modal = document.getElementById('saveAutotextModal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'saveAutotextModal';
  modal.className = 'modal-backdrop autotext-save-backdrop';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="volume-modal autotext-save-modal" role="dialog" aria-modal="true" aria-labelledby="saveAutotextTitle">
      <div class="modal-head">
        <div>
          <h3 id="saveAutotextTitle">Simpan AutoText</h3>
          <p>Masukkan keyword untuk teks yang diblok. Shortcut: F4.</p>
        </div>
        <button id="btnCancelSaveAutotext" class="icon-only" title="Batal" aria-label="Batal">×</button>
      </div>
      <label class="autotext-save-label">Keyword AutoText
        <input id="saveAutotextKeyword" type="text" placeholder="contoh: ct_thoraks_normal" autocomplete="off" spellcheck="false" />
      </label>
      <label class="autotext-save-label">Isi AutoText
        <textarea id="saveAutotextPreview" rows="7" readonly></textarea>
      </label>
      <div class="modal-actions">
        <button id="btnSaveAutotextCancel">Cancel</button>
        <button id="btnSaveAutotextConfirm" class="primary">Save</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  const close = () => closeSaveAutotextModal();
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  modal.querySelector('#btnCancelSaveAutotext')?.addEventListener('click', close);
  modal.querySelector('#btnSaveAutotextCancel')?.addEventListener('click', close);
  modal.querySelector('#btnSaveAutotextConfirm')?.addEventListener('click', confirmSaveAutotextFromModal);
  modal.querySelector('#saveAutotextKeyword')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); confirmSaveAutotextFromModal(); }
    if (e.key === 'Escape') { e.preventDefault(); closeSaveAutotextModal(); }
  });
  return modal;
}
function openSaveAutotextModal(text) {
  const content = tidyPlainAutotextText(normalizeReportContent(text));
  if (!content) { alert('Blok tulisan terlebih dahulu, lalu tekan F4.'); return; }
  state.pendingAutotextContent = content;
  const modal = ensureSaveAutotextModal();
  const keyword = modal.querySelector('#saveAutotextKeyword');
  const preview = modal.querySelector('#saveAutotextPreview');
  if (keyword) keyword.value = suggestedAutotextKeyword(content);
  if (preview) preview.value = content;
  modal.classList.add('visible');
  modal.setAttribute('aria-hidden', 'false');
  hideSelectionAutotextButton();
  setTimeout(() => { keyword?.focus(); keyword?.select(); }, 30);
}
function restoreReportEditorFocus(reason = '') {
  const editor = els.reportEditor;
  if (!editor) return;
  hideAutotextPopup();
  hideSelectionAutotextButton();
  const restore = () => {
    ensureReportEditorReady();
    try { editor.blur(); } catch (_) {}
    try { editor.focus({ preventScroll: true }); } catch (_) { editor.focus(); }
    if (isTextAreaReportEditor()) {
      const pos = Math.min(editor.value.length, Math.max(0, editor.selectionStart ?? editor.value.length));
      try { editor.setSelectionRange(pos, pos); } catch (_) {}
    } else {
      focusReportEditorToEnd();
    }
  };
  [0, 30, 120].forEach(delay => setTimeout(restore, delay));
}
function restoreReportEditorAfterAutotextModal() {
  restoreReportEditorFocus('autotext-modal');
}
function closeSaveAutotextModal() {
  const modal = document.getElementById('saveAutotextModal');
  if (!modal) return;
  modal.classList.remove('visible');
  modal.setAttribute('aria-hidden', 'true');
  restoreReportEditorAfterAutotextModal();
}
async function confirmSaveAutotextFromModal() {
  const modal = ensureSaveAutotextModal();
  const keywordInput = modal.querySelector('#saveAutotextKeyword');
  const name = String(keywordInput?.value || '').trim();
  const content = String(state.pendingAutotextContent || '').trim();
  if (!name) { alert('Keyword AutoText harus diisi.'); keywordInput?.focus(); return; }
  if (!content) { alert('Isi AutoText kosong. Blok tulisan terlebih dahulu.'); return; }
  const existing = existingAutotextEntryByName(name);
  if (existing) {
    const ok = confirm(`Keyword AutoText "${existing.name || name}" sudah ada. Timpa isi AutoText lama?`);
    if (!ok) { keywordInput?.focus(); keywordInput?.select(); return; }
  }
  await window.adenaApi.saveAutotext({ name, content });
  await loadAutotextList();
  closeSaveAutotextModal();
  state.pendingAutotextContent = '';
  state.lastReportSelectionText = '';
  state.lastReportSelectionRange = null;
  state.lastReportSelectionRect = null;
  setStatus(`AutoText disimpan: ${name}`);
}
function isF4SaveAutotextEvent(e) {
  return !!e && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'F4' || e.code === 'F4' || e.keyCode === 115);
}
function isAltF3Event(e) {
  return !!e && (e.altKey || (e.getModifierState && e.getModifierState('Alt'))) && !e.ctrlKey && !e.metaKey && (e.key === 'F3' || e.code === 'F3' || e.keyCode === 114);
}
function handleSaveAutotextShortcut(e) {
  if (isAiReportEditInputTarget(e?.target)) return false;
  if (!isF4SaveAutotextEvent(e) && !isAltF3Event(e)) return false;
  const hasSelection = hasReportEditorSelection() || !!state.lastReportSelectionText;
  if (!hasSelection) return false;
  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
  saveSelectedTextAsAutotext();
  return true;
}
function matchingAutotextEntriesForKeyword(keyword) {
  const key = String(keyword || '').trim().toLowerCase();
  if (!key) return [];
  const list = Array.isArray(state.autotext) ? state.autotext : [];
  const exact = list.find(a => String(a.name || '').toLowerCase() === key);
  if (exact) return [exact];
  if (key.length < 3) return [];
  return list.filter(a => String(a.name || '').toLowerCase().startsWith(key));
}
function currentAutotextEntryForKeyword(keyword) {
  const matches = matchingAutotextEntriesForKeyword(keyword);
  return matches.length === 1 ? matches[0] : null;
}
function existingAutotextEntryByName(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  const list = Array.isArray(state.autotext) ? state.autotext : [];
  return list.find(a => String(a.name || '').trim().toLowerCase() === key) || null;
}
function editorTextPositionToRange(root, start, end) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let startNode = null, startOffset = 0, endNode = null, endOffset = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const next = pos + node.nodeValue.length;
    if (!startNode && start >= pos && start <= next) {
      startNode = node;
      startOffset = Math.max(0, Math.min(node.nodeValue.length, start - pos));
    }
    if (!endNode && end >= pos && end <= next) {
      endNode = node;
      endOffset = Math.max(0, Math.min(node.nodeValue.length, end - pos));
      break;
    }
    pos = next;
  }
  if (!startNode || !endNode) return null;
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}
function getTypedAutotextKeywordRange() {
  const editor = els.reportEditor;
  if (!editor) return null;
  if (isTextAreaReportEditor()) {
    const caret = editor.selectionStart ?? 0;
    if ((editor.selectionEnd ?? caret) !== caret) return null;
    const before = editor.value.slice(0, caret);
    const match = before.match(/([A-Za-z0-9_.\-]{2,})$/);
    if (!match) return null;
    const keyword = match[1];
    return { keyword, start: caret - keyword.length, end: caret };
  }
  const sel = window.getSelection();
  if (!editor || !sel || !sel.rangeCount || !sel.isCollapsed) return null;
  const caret = sel.getRangeAt(0);
  if (!editor.contains(caret.commonAncestorContainer)) return null;
  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(editor);
  beforeRange.setEnd(caret.endContainer, caret.endOffset);
  const before = beforeRange.toString();
  const match = before.match(/([A-Za-z0-9_.\-]{2,})$/);
  if (!match) return null;
  const keyword = match[1];
  const end = before.length;
  const start = end - keyword.length;
  const range = editorTextPositionToRange(editor, start, end);
  return range ? { keyword, range } : null;
}
function hideAutotextPopup() {
  if (!els.autotextPopup) return;
  els.autotextPopup.hidden = true;
  els.autotextPopup.dataset.keyword = '';
}
function showAutotextPopup(entry, range) {
  if (!els.autotextPopup || !entry || !range) return;
  const rect = range.rect || (range.getBoundingClientRect ? range.getBoundingClientRect() : els.reportEditor.getBoundingClientRect());
  const preview = cleanWordAutotextContent(entry.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  els.autotextPopup.innerHTML = `<b>${escapeHtml(entry.name)}</b><span>Enter / F3 untuk insert${preview ? ' · ' + escapeHtml(preview) : ''}</span>`;
  els.autotextPopup.dataset.keyword = entry.name || '';
  els.autotextPopup.hidden = false;
  const left = Math.min(window.innerWidth - 280, Math.max(10, rect.left));
  const top = Math.min(window.innerHeight - 56, Math.max(10, rect.bottom + 8));
  els.autotextPopup.style.left = `${left}px`;
  els.autotextPopup.style.top = `${top}px`;
}
function refreshAutotextPopup() {
  ensureReportEditorReady();
  const info = getTypedAutotextKeywordRange();
  if (!info) return hideAutotextPopup();
  const entry = currentAutotextEntryForKeyword(info.keyword);
  if (!entry) return hideAutotextPopup();
  showAutotextPopup(entry, info.range || info);
}
function expandTypedAutotextKeyword() {
  ensureReportEditorReady();
  const info = getTypedAutotextKeywordRange();
  if (!info) return false;
  const entry = currentAutotextEntryForKeyword(info.keyword);
  if (!entry) return false;
  if (isTextAreaReportEditor()) {
    const editor = els.reportEditor;
    editor.focus();
    editor.setSelectionRange(info.start, info.end);
    insertContentInReportEditor(entry.content || '');
    hideAutotextPopup();
    return true;
  }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(info.range);
  insertContentInReportEditor(entry.content || '');
  hideAutotextPopup();
  return true;
}
async function copyReportToClipboard() {
  const html = editorHtml();
  const text = editorPlainText();
  if (navigator.clipboard?.write && window.ClipboardItem) {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' })
    })]);
  } else {
    await navigator.clipboard.writeText(text);
  }
}
function activePage() { return document.querySelector('.page.active')?.id?.replace('page-', '') || 'viewer'; }
function visibleViewportCount() {
  if (state.layout === 'acs') return 3;
  const match = String(state.layout || '1x1').match(/^(\d)x(\d)$/);
  return match ? Number(match[1]) * Number(match[2]) : 1;
}
function activeVp() { return state.viewports[state.activeViewport]; }

function handleViewportWheel(vp, event) {
  // Pointer location owns the wheel gesture. Viewport scrolling never reaches
  // the series sidebar or another scrollable ancestor.
  event.stopPropagation();
  if (event.ctrlKey) return; // Ctrl+wheel zoom is handled by DicomCanvasViewer.

  event.preventDefault();
  const imageCount = vp?.instances?.length || 0;
  if (imageCount <= 1) {
    setActiveViewport(vp.index);
    updateViewportSliceScroll(vp);
    return;
  }

  const direction = event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0;
  if (direction) setViewportSlice(vp, vp.activeIndex + direction, { sync: true });
  else setActiveViewport(vp.index);
}

function createViewport(index) {
  const root = document.createElement('div');
  root.className = `viewport ${index === 0 ? 'active' : ''}`;
  root.dataset.index = index;
  root.innerHTML = `
    <div class="viewport-title"><span class="vp-plane">WINDOW ${index + 1}</span><b class="vp-series">No series</b></div>
    <div class="canvas-wrap">
      <canvas class="dicom-canvas"></canvas>
      <canvas class="overlay-canvas"></canvas>
      <div class="overlay tl"></div>
      <div class="overlay tr"></div>
      <div class="overlay bl"></div>
      <div class="overlay br"></div>
      <div class="cursor-hu">HU: -</div>
      <input class="slice-scroll" type="range" min="0" max="0" value="0" step="1" title="Scroll slice" aria-label="Scroll slice" hidden>
      <div class="empty-state"><h2>Viewport ${index + 1}</h2><p>Pilih series dari kiri</p></div>
    </div>`;
  els.viewerGrid.appendChild(root);
  const canvas = root.querySelector('.dicom-canvas');
  const overlayCanvas = root.querySelector('.overlay-canvas');
  const viewer = new DicomCanvasViewer(canvas, overlayCanvas);
  const vp = {
    index, root, viewer,
    series: null, instances: [], activeIndex: 0, activeInstance: null,
    payload: null, orientation: 'unknown', measurements: [], loadToken: 0, scheduledLoad: null, mpr: null,
    els: {
      plane: root.querySelector('.vp-plane'), series: root.querySelector('.vp-series'), emptyState: root.querySelector('.empty-state'),
      tl: root.querySelector('.tl'), tr: root.querySelector('.tr'), bl: root.querySelector('.bl'), br: root.querySelector('.br'), cursorHu: root.querySelector('.cursor-hu'), sliceScroll: root.querySelector('.slice-scroll')
    }
  };
  viewer.setTool(state.activeTool);
  viewer.onInteraction = () => setActiveViewport(index);
  viewer.onWindowChanged = (c, w) => { if (state.activeViewport === index) els.wlText.textContent = `W/L: ${Math.round(w)} / ${Math.round(c)}`; };
  viewer.onZoomChanged = z => { if (state.activeViewport === index) els.zoomText.textContent = `Zoom: ${Math.round(z * 100)}%`; };
  viewer.onMouseValue = info => {
    const text = info ? (info.rgb ? `X:${info.x} Y:${info.y} | RGB:${info.rgb.join(',')}` : `X:${info.x} Y:${info.y} | Pixel:${info.raw} | HU:${info.hu.toFixed(1)}`) : 'HU: -';
    vp.els.cursorHu.textContent = text;
    vp.els.cursorHu.classList.toggle('visible', !!info);
    if (state.activeViewport === index) els.huText.textContent = text;
  };
  viewer.onMeasurement = m => saveMeasurementForViewport(vp, m);
  viewer.onMeasurementUpdated = m => updateMeasurementForViewport(vp, m);
  viewer.onMeasurementContext = (m, x, y) => showMeasurementMenu(vp, m, x, y);
  root.addEventListener('mousedown', () => setActiveViewport(index));
  root.addEventListener('dragover', e => {
    if (e.dataTransfer?.types?.includes('application/x-adena-series-id')) {
      e.preventDefault();
      root.classList.add('drag-over');
    }
  });
  root.addEventListener('dragleave', () => root.classList.remove('drag-over'));
  root.addEventListener('drop', async e => {
    const seriesId = e.dataTransfer?.getData('application/x-adena-series-id');
    if (!seriesId) return;
    e.preventDefault();
    e.stopPropagation();
    finishSeriesDrag();
    const series = state.seriesRows.find(row => Number(row.id) === Number(seriesId));
    if (series) await selectSeries(series, vp);
  });
  root.querySelector('.canvas-wrap').addEventListener('wheel', event => handleViewportWheel(vp, event), { passive: false });
  vp.els.sliceScroll?.addEventListener('input', e => {
    e.stopPropagation();
    setViewportSlice(vp, Number(e.target.value), { sync: true });
  });
  state.viewports.push(vp);
  return vp;
}

for (let i = 0; i < 9; i++) createViewport(i);

function setActiveViewport(index) {
  const nextIndex = Number(index);
  if (!Number.isInteger(nextIndex) || !state.viewports[nextIndex]) return false;
  if (state.activeViewport === nextIndex) {
    hideMeasurementMenu();
    return false;
  }

  state.activeViewport = nextIndex;
  state.viewports.forEach(v => v.root.classList.toggle('active', v.index === nextIndex));
  syncSeriesCardStates();
  updateStatusForActiveViewport();
  hideMeasurementMenu();
  return true;
}
function updateViewportSliceScroll(vp) {
  const slider = vp?.els?.sliceScroll;
  if (!slider) return;
  const count = vp.instances?.length || 0;
  const hasStack = count > 1;
  vp.root?.classList.toggle('has-slice-scroll', hasStack);
  slider.hidden = !hasStack;
  slider.disabled = !hasStack;
  slider.max = String(Math.max(0, count - 1));
  slider.value = String(Math.max(0, Math.min(count - 1, vp.activeIndex || 0)));
  slider.title = hasStack ? `Slice ${Number(slider.value) + 1}/${count}` : 'Single slice';
}

function setViewportSlice(vp, nextIndex, options = {}) {
  const count = vp?.instances?.length || 0;
  if (!count) return false;
  const maxIndex = count - 1;
  const numericIndex = Number(nextIndex);
  const clamped = Math.max(0, Math.min(maxIndex, Math.round(Number.isFinite(numericIndex) ? numericIndex : vp.activeIndex || 0)));
  setActiveViewport(vp.index);
  if (count <= 1 || clamped === vp.activeIndex) {
    updateViewportSliceScroll(vp);
    return false;
  }
  vp.activeIndex = clamped;
  updateViewportSliceScroll(vp);
  scheduleViewportLoad(vp, { sync: options.sync === true, keepView: true, keepWindow: true, clearMeasurements: false });
  return true;
}


function updateStatusForActiveViewport() {
  const vp = activeVp();
  if (!vp) return;
  els.wlText.textContent = vp.viewer.image ? `W/L: ${Math.round(vp.viewer.windowWidth)} / ${Math.round(vp.viewer.windowCenter)}` : 'W/L: -';
  els.zoomText.textContent = `Zoom: ${Math.round((vp.viewer.zoom || 1) * 100)}%`;
  els.sliceText.textContent = vp.instances.length ? `Slice: ${vp.activeIndex + 1}/${vp.instances.length}` : 'Slice: -';
  updateViewportSliceScroll(vp);
  els.huText.textContent = 'HU: -';
  renderMeasurementSummary(vp.measurements || []);
}

function detectOrientationFromText(series, meta = {}) {
  const text = `${series?.series_description || ''} ${series?.protocol_name || ''} ${meta.SeriesDescription || ''} ${meta.ImageOrientationPatient || ''}`.toUpperCase();
  if (/\b(COR|CORONAL)\b/.test(text)) return 'coronal';
  if (/\b(SAG|SAGITTAL)\b/.test(text)) return 'sagittal';
  if (/\b(AX|AXI|AXIAL|TRA|TRANSVERSE)\b/.test(text)) return 'axial';
  const iop = String(meta.ImageOrientationPatient || '').split('\\').map(Number);
  if (iop.length >= 6 && iop.every(Number.isFinite)) {
    const row = iop.slice(0, 3), col = iop.slice(3, 6);
    const normal = [row[1]*col[2]-row[2]*col[1], row[2]*col[0]-row[0]*col[2], row[0]*col[1]-row[1]*col[0]].map(Math.abs);
    const max = normal.indexOf(Math.max(...normal));
    return max === 2 ? 'axial' : max === 1 ? 'coronal' : 'sagittal';
  }
  return 'unknown';
}

function planeLabel(o) {
  return ({ axial:'AXIAL', coronal:'CORONAL', sagittal:'SAGITTAL', unknown:'UNKNOWN' })[o] || 'UNKNOWN';
}


function transferSyntaxFamily(ts) {
  const value = String(ts || '').trim();
  if (!value) return 'unknown';
  if (value === '1.2.840.10008.1.2') return 'Implicit VR Little Endian';
  if (value === '1.2.840.10008.1.2.1') return 'Explicit VR Little Endian';
  if (value === '1.2.840.10008.1.2.2') return 'Explicit VR Big Endian';
  if (value === '1.2.840.10008.1.2.5') return 'RLE Lossless';
  if (value === '1.2.840.10008.1.2.4.50') return 'JPEG Baseline';
  if (value === '1.2.840.10008.1.2.4.51') return 'JPEG Extended';
  if (value === '1.2.840.10008.1.2.4.80' || value === '1.2.840.10008.1.2.4.81') return 'JPEG-LS';
  if (value === '1.2.840.10008.1.2.4.90' || value === '1.2.840.10008.1.2.4.91') return 'JPEG 2000';
  if (value.startsWith('1.2.840.10008.1.2.4.')) return 'JPEG compressed';
  return value;
}

function isUnsupportedPixelDisplayError(err, instance) {
  const msg = String(err?.message || err || '').toLowerCase();
  const ts = String(instance?.transfer_syntax_uid || '').trim();
  return msg.includes('unsupported') || msg.includes('compressed') || msg.includes('encapsulated') ||
    (!!ts && ts !== '1.2.840.10008.1.2' && ts !== '1.2.840.10008.1.2.1');
}

function viewportEmptyHtml(title = 'Viewport', message = 'Pilih series dari kiri') {
  return `<h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p>`;
}

async function refreshAll() {
  state.studies = await window.adenaApi.listStudies();
  await refreshPatients();
  setStatus(`${state.patients.length} pasien · ${state.studies.length} studies loaded.`);
}

async function refreshPatients() {
  state.patients = await window.adenaApi.listPatients();
  renderDatabase();
}

async function selectStudy(study, options = {}) {
  state.activeStudy = study;
  state.savedDraft = ''; setEditorContent('');
  state.aiChatMessages = []; state.lastAiAssistantText = ''; renderAiChatMessages();
  if (els.reportEditor) els.reportEditor.disabled = true;
  for (const vp of state.viewports) clearViewport(vp);
  state.seriesRows = []; renderSeries([]);
  updateActiveStudyIdentity();
  state.cardiacAnalysis = null;
  state.cardiacAnalysisRunning = false;
  state.cardiacProgressRows.clear();
  state.cardiacActivePhase = null;
  setCardiacProgress({ percent: 0, message: 'Siap' });
  applyViewerMode(study);
  try {
    await window.adenaApi.markStudyOpened(study.id);
    study.is_new = 0;
    // opened_at is the single source of truth for viewer status; read_at is legacy.
    study.opened_at = study.opened_at || new Date().toISOString();
    const cachedStudy = state.studies.find(row => Number(row.id) === Number(study.id));
    if (cachedStudy) { cachedStudy.is_new = 0; cachedStudy.opened_at = study.opened_at; }
    updateActiveStudyIdentity();
    renderPatientsTable(filterPatients());
  } catch (err) {
    console.warn('Gagal memperbarui status study baru:', err);
  }
  state.seriesRows = await window.adenaApi.listSeries(study.id);
  for (const vp of state.viewports) clearViewport(vp);
  renderSeries(state.seriesRows, { resetScroll: true });
  updateStatusForActiveViewport();
  await loadReportForActiveStudy();
  let opened = false;
  if (options.autoOpen !== false && state.seriesRows.length) {
    if (state.viewerMode === 'ct_cardiac') {
      opened = await prepareCardiacStudyAutomatically();
    } else {
      const ordered = [...state.seriesRows].sort((a, b) => Number(b.image_count || 0) - Number(a.image_count || 0));
      let target = 0;
      for (const series of ordered) {
        const vp = state.viewports[target];
        if (!vp) break;
        if (await selectSeries(series, vp)) { opened = true; target++; }
        if (state.layout === 'acs' || target >= visibleViewportCount()) break;
      }
      if (opened) setActiveViewport(0);
    }
    if (!opened && state.viewerMode !== 'ct_cardiac') setStatus('Study ditemukan dan series terindeks, tetapi pixel image belum bisa ditampilkan oleh decoder viewer. Cek pesan di viewport.');
  }
  return opened;
}

function clearViewport(vp) {
  vp.series = null; vp.instances = []; vp.activeIndex = 0; vp.activeInstance = null; vp.payload = null; vp.orientation = 'unknown'; vp.measurements = []; vp.loadToken++; if (vp.scheduledLoad) cancelAnimationFrame(vp.scheduledLoad); vp.scheduledLoad = null;
  vp.viewer.image = null; vp.viewer.setMeasurements([]); vp.viewer.setReferenceLines([]); vp.viewer.render();
  vp.els.plane.textContent = `WINDOW ${vp.index + 1}`;
  vp.els.series.textContent = 'No series';
  vp.els.emptyState.style.display = 'grid';
  vp.els.emptyState.innerHTML = viewportEmptyHtml(`Viewport ${vp.index + 1}`, 'Pilih series dari kiri');
  vp.els.tl.textContent = vp.els.tr.textContent = vp.els.bl.textContent = vp.els.br.textContent = '';
  if (vp.els.cursorHu) { vp.els.cursorHu.textContent = 'HU: -'; vp.els.cursorHu.classList.remove('visible'); }
  updateViewportSliceScroll(vp);
}

function maySwitchStudy() {
  if (state.aiChatBusy || state.studyOpening || state.draftSaving || state.mediaRecorder) { setStatus('Tunggu proses study/AI/dikte selesai.'); return false; }
  return !state.activeStudy || editorHtml() === (state.savedDraft || '') || confirm('Draft belum disimpan. Beralih studi dan buang perubahan?');
}
async function openPatient(patient) {
  if (!maySwitchStudy()) return;
  state.studyOpening = true;
  try { await openPatientInternal(patient); } catch (error) { setStatus('Gagal membuka studi: ' + error.message); } finally { state.studyOpening = false; }
}
async function openPatientInternal(patient) {
  const studiesForPatient = state.studies
    .filter(s => Number(s.patient_db_id) === Number(patient?.id) && Number(s.image_count || 0) > 0)
    .sort((a, b) => String(`${b.study_date || ''}${b.study_time || ''}${String(b.id).padStart(12, '0')}`).localeCompare(String(`${a.study_date || ''}${a.study_time || ''}${String(a.id).padStart(12, '0')}`)));
  const preferredStudyId = patient?.latest_study_id || studiesForPatient[0]?.id;
  const candidateIds = [preferredStudyId, ...studiesForPatient.map(s => s.id)].filter(Boolean);
  const uniqueIds = [...new Set(candidateIds.map(Number).filter(Number.isFinite))];
  if (!uniqueIds.length) {
    setStatus('Pasien ini ada di database, tetapi belum memiliki image DICOM yang bisa dibuka.');
    navigateTo('viewer');
    return;
  }
  // Opening one study must never silently mark the patient's other studies as opened.
  navigateTo('viewer');
  renderPatientsTable(filterPatients());
  for (const studyId of uniqueIds.slice(0,1)) {
    const study = state.studies.find(s => Number(s.id) === Number(studyId)) || await window.adenaApi.getStudy(studyId);
    if (!study) continue;
    const opened = await selectStudy(study, { autoOpen: true });
    if (opened) {
      setStatus(`Membuka ${viewerTypeLabel(study.viewer_type)}: ${study.patient_name || 'Unknown Patient'} · ${formatDate(study.study_date)}`);
      return;
    }
  }
  setStatus('Pasien ditemukan dan series terindeks, tetapi pixel image belum bisa ditampilkan oleh decoder viewer.');
}

function seriesRowById(seriesId) {
  return state.seriesRows.find(row => Number(row.id) === Number(seriesId)) || null;
}

function syncSeriesCardStates() {
  if (!els.seriesList) return;
  const activeSeriesId = Number(activeVp()?.series?.id);
  for (const card of els.seriesList.querySelectorAll('.series-card[data-series-id]')) {
    const seriesId = Number(card.dataset.seriesId);
    card.classList.toggle('active', Number.isFinite(activeSeriesId) && seriesId === activeSeriesId);

    const usedViewport = state.viewports.find(v => v.series && Number(v.series.id) === seriesId);
    const title = card.querySelector('.series-compact-title');
    let badge = title?.querySelector('.series-used');
    if (usedViewport && title) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'series-used';
        title.appendChild(badge);
      }
      badge.textContent = `W${usedViewport.index + 1}`;
    } else {
      badge?.remove();
    }
  }
}

function renderSeries(seriesRows = [], options = {}) {
  if (state.viewerMode === 'ct_cardiac') renderCardiacRawSeries(seriesRows);
  if (!els.seriesList) return;
  if ($('seriesCountLabel')) $('seriesCountLabel').textContent = String(seriesRows.length);
  updateActiveStudyIdentity();

  const resetScroll = options.resetScroll === true;
  const previousScrollTop = resetScroll ? 0 : els.seriesList.scrollTop;
  const fragment = document.createDocumentFragment();

  if (!seriesRows.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'Belum ada series.';
    fragment.appendChild(empty);
  } else {
    for (const series of seriesRows) {
      const card = document.createElement('div');
      card.className = 'card series-card';
      card.draggable = true;
      card.dataset.seriesId = series.id;
      const seriesName = series.series_description || series.protocol_name || series.modality || 'Series';
      card.innerHTML = `
        <div class="series-compact-title" title="${escapeHtml(seriesName)}">
          <span class="series-name">${escapeHtml(seriesName)}</span>
        </div>
        <div class="series-thumb" data-series-id="${escapeHtml(series.id)}"><span>IMG</span><em>${Number(series.image_count || 0)}</em></div>`;
      fragment.appendChild(card);
      hydrateSeriesThumbnail(series, card.querySelector('.series-thumb'));
    }
  }

  els.seriesList.replaceChildren(fragment);
  els.seriesList.scrollTop = previousScrollTop;
  syncSeriesCardStates();
}

function bindSeriesListInteractions() {
  if (!els.seriesList || els.seriesList.dataset.interactionsBound === '1') return;
  els.seriesList.dataset.interactionsBound = '1';

  els.seriesList.addEventListener('click', event => {
    if (Date.now() < seriesInteractionState.suppressClickUntil) return;
    const card = event.target.closest('.series-card[data-series-id]');
    if (!card || !els.seriesList.contains(card)) return;
    const series = seriesRowById(card.dataset.seriesId);
    if (series) selectSeries(series, activeVp());
  });

  els.seriesList.addEventListener('dragstart', event => {
    const card = event.target.closest('.series-card[data-series-id]');
    if (!card || !els.seriesList.contains(card)) return;
    const seriesId = card.dataset.seriesId;
    event.dataTransfer?.setData('application/x-adena-series-id', String(seriesId));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
    lockSeriesScrollForDrag(seriesId);
    card.classList.add('dragging');
  });

  els.seriesList.addEventListener('dragend', () => finishSeriesDrag());

  els.seriesList.addEventListener('wheel', event => {
    // Native scrolling is retained inside the series list. Stop propagation so
    // the same gesture cannot change a viewport slice or scroll the page shell.
    if (seriesInteractionState.draggingSeriesId !== null) {
      event.preventDefault();
      els.seriesList.scrollTop = seriesInteractionState.lockedScrollTop;
    }
    event.stopPropagation();
  }, { passive: false });
}

bindSeriesListInteractions();

async function hydrateSeriesThumbnail(series, target) {
  if (!target) return;
  const cacheKey = String(series.id);
  if (seriesThumbnailCache.has(cacheKey)) {
    target.innerHTML = `<img src="${seriesThumbnailCache.get(cacheKey)}" alt="thumbnail" />`;
    return;
  }
  target.classList.add('loading');
  try {
    const instances = await window.adenaApi.listInstances(series.id);
    if (!instances?.length) throw new Error('No image');
    const mid = Math.max(0, Math.floor((instances.length - 1) / 2));
    const payload = await readInstancePixelsCached(instances[mid].id);
    const url = makeThumbnailDataUrl(payload);
    seriesThumbnailCache.set(cacheKey, url);
    target.innerHTML = `<img src="${url}" alt="thumbnail" />`;
  } catch (_) {
    target.innerHTML = '<span>IMG</span>';
  } finally {
    target.classList.remove('loading');
  }
}

function makeThumbnailDataUrl(payload) {
  const meta = payload.meta || {};
  const rows = Number(meta.Rows), cols = Number(meta.Columns);
  if (!rows || !cols || !payload.pixels) throw new Error('Invalid image');
  const maxSide = 92;
  const scale = Math.min(maxSide / cols, maxSide / rows, 1);
  const w = Math.max(1, Math.round(cols * scale));
  const h = Math.max(1, Math.round(rows * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const pixels = payload.pixels;
  const slope = Number(meta.RescaleSlope ?? 1);
  const intercept = Number(meta.RescaleIntercept ?? 0);
  const wc = Number(meta.WindowCenter ?? 40);
  const ww = Math.max(1, Number(meta.WindowWidth ?? 400));
  const photo = String(meta.PhotometricInterpretation || 'MONOCHROME2').toUpperCase();
  const isColor = Number(meta.SamplesPerPixel || 1) >= 3 || photo === 'RGB' || photo.startsWith('YBR');
  for (let y = 0; y < h; y++) {
    const sy = Math.min(rows - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(cols - 1, Math.floor(x / scale));
      const idx = (y * w + x) * 4;
      if (isColor) {
        const p = (sy * cols + sx) * 3;
        img.data[idx] = pixels[p] || 0;
        img.data[idx + 1] = pixels[p + 1] || 0;
        img.data[idx + 2] = pixels[p + 2] || 0;
        img.data[idx + 3] = 255;
        continue;
      }
      const raw = Number(pixels[sy * cols + sx] || 0);
      const hu = raw * slope + intercept;
      let v = Math.round(((hu - (wc - ww / 2)) / ww) * 255);
      v = Math.max(0, Math.min(255, v));
      if (photo === 'MONOCHROME1') v = 255 - v;
      img.data[idx] = img.data[idx + 1] = img.data[idx + 2] = v;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}



async function buildTrueMpr() {
  if (state.viewerMode !== 'ct_cardiac') return;
  const series = state.cardiacActivePhase || activeVp()?.series || state.cardiacAnalysis?.phases?.find(x => x.geometry_ready) || state.seriesRows[0];
  if (!series?.id) { setStatus('Pilih fase/series cardiac terlebih dahulu.'); return; }
  if (els.btnCardiacMpr) els.btnCardiacMpr.disabled = true;
  setWorkflowStepState('mpr', 'active', 'Membangun volume...');
  setStatus('Membangun volume true MPR...');
  if (els.cardiacModeStatus) els.cardiacModeStatus.textContent = 'Mendekode seluruh slice dan membangun volume 3D...';
  try {
    const info = await window.adenaApi.buildCardiacMpr(series.id);
    state.cardiacMpr = { ...info, seriesId: series.id };
    applyLayout('acs');
    const planes = ['axial','coronal','sagittal'];
    for (let i=0;i<3;i++) {
      const vp=state.viewports[i], plane=planes[i];
      const count = plane==='axial' ? info.depth : plane==='coronal' ? info.height : info.width;
      const center = info.center[plane];
      vp.series = { ...series, series_description: `TRUE MPR ${plane.toUpperCase()}` };
      vp.mpr = { volumeId: info.volumeId, plane };
      vp.instances = Array.from({length:count},(_,idx)=>({id:`mpr:${info.volumeId}:${plane}:${idx}`,instance_number:idx+1}));
      vp.activeIndex = center;
      await loadViewportInstance(vp,{resetView:true,keepWindow:false,clearMeasurements:true,tryNearby:false});
    }
    setActiveViewport(0);
    setWorkflowStepState('volume','done',`${info.width}×${info.height}×${info.depth}`);
    setWorkflowStepState('mpr','done','Axial · Coronal · Sagittal aktif');
    setStatus(`True MPR siap: ${info.width}×${info.height}×${info.depth} voxel.`);
    if (els.cardiacModeStatus) els.cardiacModeStatus.textContent = `True MPR aktif · voxel spacing ${info.spacing.map(v=>Number(v).toFixed(2)).join(' × ')} mm`;
  } catch(err) {
    console.error(err);
    setWorkflowStepState('mpr','error',String(err?.message || err || 'Gagal membangun MPR'));
    setStatus(`True MPR gagal: ${err.message || err}`);
    if (els.cardiacModeStatus) els.cardiacModeStatus.textContent = `True MPR gagal: ${err.message || err}`;
  } finally {
    const ready = Boolean(state.cardiacActivePhase?.geometry_ready);
    const el = document.querySelector('[data-workflow-step="mpr"]');
    if (el) {
      el.disabled = !ready;
      el.classList.toggle('locked', !ready);
    }
    if (els.btnCardiacMpr) els.btnCardiacMpr.disabled = !ready;
  }
}

async function selectSeries(series, vp = activeVp()) {
  if (!state.activeStudy || !vp) return false;
  setActiveViewport(vp.index);
  vp.series = series;
  vp.mpr = null;
  vp.instances = await window.adenaApi.listInstances(series.id);
  vp.activeIndex = 0;
  updateViewportSliceScroll(vp);
  syncSeriesCardStates();
  return await loadViewportInstance(vp, { sync: false, resetView: true, clearMeasurements: true, tryNearby: true });
}

function scheduleViewportLoad(vp, options = {}) {
  if (vp.scheduledLoad) cancelAnimationFrame(vp.scheduledLoad);
  vp.scheduledLoad = requestAnimationFrame(() => {
    vp.scheduledLoad = null;
    loadViewportInstance(vp, options);
  });
}

async function loadViewportInstance(vp, options = {}) {
  if (!vp.instances.length) {
    updateViewportSliceScroll(vp);
    vp.activeInstance = null;
    vp.viewer.setMeasurements([]);
    vp.measurements = [];
    vp.els.emptyState.style.display = 'grid';
    setStatus('Series tidak memiliki image.');
    return false;
  }
  vp.activeIndex = Math.max(0, Math.min(vp.instances.length - 1, vp.activeIndex));
  updateViewportSliceScroll(vp);
  vp.activeInstance = vp.instances[vp.activeIndex];
  hideMeasurementMenu();
  if (state.activeViewport === vp.index) clearAiMarkers();
  setStatus(`Loading W${vp.index + 1}...`);
  try {
    const token = (vp.loadToken || 0) + 1;
    vp.loadToken = token;
    const payload = vp.mpr
      ? await window.adenaApi.readCardiacMprSlice(vp.mpr.volumeId, vp.mpr.plane, vp.activeIndex)
      : await readInstancePixelsCached(vp.activeInstance.id);
    if (token !== vp.loadToken) return;
    vp.payload = payload;
    vp.orientation = vp.mpr?.plane || detectOrientationFromText(vp.series, payload.meta);
    const previousImage = vp.viewer.image;
    const rows = Number(payload.meta?.Rows || 0);
    const columns = Number(payload.meta?.Columns || 0);
    const sameImageSize = previousImage && previousImage.rows === rows && previousImage.columns === columns;
    const resetView = options.resetView === true || !sameImageSize;
    vp.viewer.setImage(payload, {
      keepView: !resetView,
      keepWindow: options.keepWindow === true && !resetView,
      clearMeasurements: options.clearMeasurements !== false ? resetView : false
    });
    vp.els.emptyState.style.display = 'none';
    if (resetView) {
      requestAnimationFrame(() => {
        settleViewportFit(vp);
        if (state.activeViewport === vp.index) updateStatusForActiveViewport();
      });
    }
    updateViewportOverlays(vp, payload.meta);
    if (vp.mpr) { vp.measurements = []; vp.viewer.setMeasurements([]); } else { await reloadMeasurements(vp); }
    if (state.activeViewport === vp.index) updateStatusForActiveViewport();
    refreshReferenceLines(vp);
    setStatus(`W${vp.index + 1}: ${planeLabel(vp.orientation)} loaded.`);
    if (options.sync) syncLinkedViewports(vp);
    refreshReferenceLines(vp);
    return true;
  } catch (err) {
    const failedIndex = vp.activeIndex;
    const tried = options.triedIndexes instanceof Set ? options.triedIndexes : new Set();
    tried.add(failedIndex);
    if (options.tryNearby !== false && tried.size < vp.instances.length) {
      const nextIndex = vp.instances.findIndex((_instance, index) => !tried.has(index));
      if (nextIndex >= 0) {
        vp.activeIndex = nextIndex;
        updateViewportSliceScroll(vp);
        return loadViewportInstance(vp, { ...options, resetView: true, triedIndexes: tried });
      }
    }
    vp.els.emptyState.style.display = 'grid';
    const ts = vp.activeInstance?.transfer_syntax_uid || '';
    if (isUnsupportedPixelDisplayError(err, vp.activeInstance)) {
      const family = transferSyntaxFamily(ts);
      vp.els.emptyState.innerHTML = viewportEmptyHtml(
        'DICOM compressed belum dapat ditampilkan',
        `Series sudah terindeks (${vp.instances.length} image), tetapi pixel memakai Transfer Syntax ${family}${ts ? ` (${ts})` : ''}. Database dan series sudah benar; perlu decoder tambahan untuk menampilkan pixel.`
      );
      setStatus(`Series terindeks, tetapi decoder belum mendukung Transfer Syntax: ${family}${ts ? ` (${ts})` : ''}.`);
    } else {
      vp.els.emptyState.innerHTML = viewportEmptyHtml('Gagal membuka gambar', err.message || String(err));
      setStatus(`Failed to load image: ${err.message}`);
    }
    console.error('Failed to load DICOM instance', vp.activeInstance, err);
    return false;
  }
}

async function syncLinkedViewports(sourceVp) {
  if (state.linkMode !== 'same' || !sourceVp.orientation || sourceVp.orientation === 'unknown') return;
  const ratio = sourceVp.instances.length > 1 ? sourceVp.activeIndex / (sourceVp.instances.length - 1) : 0;
  for (const vp of state.viewports) {
    if (vp.index === sourceVp.index || !isViewportVisible(vp.index)) continue;
    if (vp.orientation !== sourceVp.orientation || !vp.instances.length) continue;
    const next = Math.round(ratio * (vp.instances.length - 1));
    if (next === vp.activeIndex) continue;
    vp.activeIndex = next;
    updateViewportSliceScroll(vp);
    scheduleViewportLoad(vp, { sync: false, keepView: true, keepWindow: true, clearMeasurements: false });
  }
  refreshReferenceLines(sourceVp);
}

function refreshReferenceLines(sourceVp = activeVp()) {
  const visible = state.viewports.filter(v => isViewportVisible(v.index));
  const loaded = visible.filter(v => v.instances?.length && v.viewer?.image);
  if (loaded.length < 2) {
    state.viewports.forEach(v => v.viewer.setReferenceLines([]));
    return;
  }
  const active = sourceVp?.instances?.length ? sourceVp : (loaded.find(v => v.index === state.activeViewport) || loaded[0]);
  const ratio = active.instances.length > 1 ? active.activeIndex / (active.instances.length - 1) : 0.5;
  const label = `W${active.index + 1} ${active.activeIndex + 1}/${active.instances.length}`;
  for (const vp of visible) {
    if (!vp.viewer?.image) continue;
    if (vp.index === active.index) {
      vp.viewer.setReferenceLines([]);
      continue;
    }
    const geometryLine = referenceLineFromDicomGeometry(vp, active, label);
    if (geometryLine) {
      vp.viewer.setReferenceLines([geometryLine]);
      continue;
    }
    const axis = referenceAxisFor(vp.orientation, active.orientation);
    vp.viewer.setReferenceLines([{ ratio, axis, label }]);
  }
}

function referenceAxisFor(targetOrientation, sourceOrientation) {
  if (targetOrientation === 'sagittal' && sourceOrientation === 'axial') return 'horizontal';
  if (targetOrientation === 'sagittal') return 'vertical';
  if (sourceOrientation === 'sagittal' && targetOrientation !== 'sagittal') return 'vertical';
  return 'horizontal';
}

function referenceLineFromDicomGeometry(targetVp, sourceVp, label) {
  const targetGeo = dicomImageGeometry(targetVp?.viewer?.image?.meta);
  const sourceGeo = dicomImageGeometry(sourceVp?.payload?.meta || sourceVp?.viewer?.image?.meta || sourceVp?.activeInstance);
  if (!targetGeo || !sourceGeo) return null;

  const a = dot(sourceGeo.normal, targetGeo.origin) - dot(sourceGeo.normal, sourceGeo.origin);
  const b = targetGeo.colSpacing * dot(sourceGeo.normal, targetGeo.rowDir);
  const c = targetGeo.rowSpacing * dot(sourceGeo.normal, targetGeo.colDir);
  const points = lineRectangleIntersections(a, b, c, targetGeo.columns - 1, targetGeo.rows - 1);
  if (points.length < 2) return null;
  return {
    imagePoints: [points[0], points[1]],
    label,
    axis: Math.abs(points[0].x - points[1].x) < Math.abs(points[0].y - points[1].y) ? 'vertical' : 'horizontal'
  };
}

function dicomImageGeometry(meta = {}) {
  const origin = dicomVector(meta, 'ImagePositionPatient', 'image_position_patient', 3);
  const iop = dicomVector(meta, 'ImageOrientationPatient', 'image_orientation_patient', 6);
  const spacing = dicomVector(meta, 'PixelSpacing', 'pixel_spacing', 2);
  const rows = Number(meta.Rows ?? meta.rows);
  const columns = Number(meta.Columns ?? meta.columns);
  if (!origin || !iop || !spacing || !Number.isFinite(rows) || !Number.isFinite(columns) || rows <= 1 || columns <= 1) return null;
  const rowDir = normalize(iop.slice(0, 3));
  const colDir = normalize(iop.slice(3, 6));
  const normal = normalize(cross(rowDir, colDir));
  if (!rowDir || !colDir || !normal) return null;
  return {
    origin, rowDir, colDir, normal, rows, columns,
    rowSpacing: Math.abs(Number(spacing[0])) || 1,
    colSpacing: Math.abs(Number(spacing[1])) || 1
  };
}

function dicomVector(meta, camelKey, snakeKey, minLength) {
  const raw = meta?.[camelKey] ?? meta?.[snakeKey];
  if (raw === undefined || raw === null || raw === '') return null;
  const values = Array.isArray(raw) ? raw.map(Number) : String(raw).split('\\').map(Number);
  if (values.length < minLength || !values.slice(0, minLength).every(Number.isFinite)) return null;
  return values.slice(0, minLength);
}

function lineRectangleIntersections(a, b, c, maxX, maxY) {
  const candidates = [];
  const add = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const eps = 1e-4;
    if (x < -eps || x > maxX + eps || y < -eps || y > maxY + eps) return;
    x = Math.max(0, Math.min(maxX, x));
    y = Math.max(0, Math.min(maxY, y));
    if (!candidates.some(p => Math.hypot(p.x - x, p.y - y) < 0.5)) candidates.push({ x, y });
  };
  if (Math.abs(c) > 1e-8) {
    add(0, -a / c);
    add(maxX, -(a + b * maxX) / c);
  }
  if (Math.abs(b) > 1e-8) {
    add(-a / b, 0);
    add(-(a + c * maxY) / b, maxY);
  }
  if (candidates.length < 2) return candidates;
  let best = [candidates[0], candidates[1]], bestDistance = -1;
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const d = Math.hypot(candidates[i].x - candidates[j].x, candidates[i].y - candidates[j].y);
      if (d > bestDistance) { bestDistance = d; best = [candidates[i], candidates[j]]; }
    }
  }
  return best;
}

function dot(a, b) { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }
function cross(a, b) { return [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]]; }
function normalize(v) {
  const len = Math.hypot(v?.[0] || 0, v?.[1] || 0, v?.[2] || 0);
  return len > 1e-8 ? [v[0]/len, v[1]/len, v[2]/len] : null;
}

function isViewportVisible(index) { return index < visibleViewportCount(); }

async function reloadMeasurements(vp = activeVp()) {
  if (!vp?.activeInstance) { vp.viewer.setMeasurements([]); vp.measurements = []; renderMeasurementSummary([]); return; }
  const instanceId = vp.activeInstance.id;
  const rows = await window.adenaApi.listMeasurements(instanceId);
  if (!vp.activeInstance || Number(vp.activeInstance.id) !== Number(instanceId)) return;
  vp.measurements = rows;
  vp.viewer.setMeasurements(rows);
  if (state.activeViewport === vp.index) renderMeasurementSummary(rows);
}

function renderMeasurementSummary(rows) {
  if (!rows?.length) { els.measurementSummary.textContent = 'Measurements: -'; return; }
  const last = rows[rows.length - 1];
  els.measurementSummary.textContent = `Measurements: ${rows.length} · #${last.id} ${Number(last.value).toFixed(1)} ${last.unit || ''}`;
}

async function saveMeasurementForViewport(vp, m) {
  if (!state.activeStudy || !vp.series || !vp.activeInstance) return;
  const isCircle = m.toolType === 'circle_hu';
  const isCobb = m.toolType === 'cobb';
  const payload = isCircle
    ? { studyId: state.activeStudy.id, seriesId: vp.series.id, instanceId: vp.activeInstance.id, toolType: 'circle_hu', value: m.mean, unit: 'HU', label: m.label, coordinates: [m.cx, m.cy, m.r, m.labelDx || 0, m.labelDy || 0] }
    : isCobb
      ? { studyId: state.activeStudy.id, seriesId: vp.series.id, instanceId: vp.activeInstance.id, toolType: 'cobb', value: m.value, unit: '°', label: m.label || `Cobb ${Number(m.value || 0).toFixed(1)}°`, coordinates: [m.x1, m.y1, m.x2, m.y2, m.x3, m.y3, m.x4, m.y4, m.labelDx || 0, m.labelDy || 0] }
      : { studyId: state.activeStudy.id, seriesId: vp.series.id, instanceId: vp.activeInstance.id, toolType: 'length', value: m.value, unit: m.unit, coordinates: [m.x1, m.y1, m.x2, m.y2, m.labelDx || 0, m.labelDy || 0] };
  const id = await window.adenaApi.saveMeasurement(payload);
  m.id = id;
  if (isCircle) setStatus(`Circle HU saved: mean ${m.mean.toFixed(1)} HU, min ${m.min.toFixed(1)}, max ${m.max.toFixed(1)}.`);
  else if (isCobb) setStatus(`Cobb angle saved: ${Number(m.value || 0).toFixed(1)}°.`);
  else setStatus(`Measurement saved: ${m.value.toFixed(1)} mm.`);
  await reloadMeasurements(vp);
}

async function updateMeasurementForViewport(vp, m) {
  if (!m?.id || !vp?.activeInstance) return;
  const isCircle = m.toolType === 'circle_hu';
  const isCobb = m.toolType === 'cobb';
  const payload = isCircle
    ? { toolType: 'circle_hu', value: m.mean ?? m.value, unit: 'HU', label: m.label, coordinates: [m.cx, m.cy, m.r, m.labelDx || 0, m.labelDy || 0] }
    : isCobb
      ? { toolType: 'cobb', value: m.value, unit: '°', label: m.label || `Cobb ${Number(m.value || 0).toFixed(1)}°`, coordinates: [m.x1, m.y1, m.x2, m.y2, m.x3, m.y3, m.x4, m.y4, m.labelDx || 0, m.labelDy || 0] }
      : { toolType: 'length', value: m.value, unit: 'mm', label: m.label, coordinates: [m.x1, m.y1, m.x2, m.y2, m.labelDx || 0, m.labelDy || 0] };
  await window.adenaApi.updateMeasurement(m.id, payload);
  setStatus(`Measurement #${m.id} updated.`);
  await reloadMeasurements(vp);
}

function showMeasurementMenu(vp, m, x, y) {
  state.contextViewer = vp;
  state.contextMeasurement = m;
  const vpRect = vp.root.getBoundingClientRect();
  els.measurementMenu.style.left = `${vpRect.left + x}px`;
  els.measurementMenu.style.top = `${vpRect.top + y}px`;
  els.measurementMenu.style.display = 'block';
}
function hideMeasurementMenu() { els.measurementMenu.style.display = 'none'; state.contextMeasurement = null; state.contextViewer = null; }
async function deleteMeasurement(id) {
  const vp = state.contextViewer || activeVp();
  await window.adenaApi.deleteMeasurement(id);
  vp?.viewer.removeMeasurement(id);
  hideMeasurementMenu();
  if (vp) await reloadMeasurements(vp);
  setStatus(`Measurement #${id} deleted.`);
}


function lengthRowsForVolume() {
  const rows = [];
  for (const vp of state.viewports.filter(v => isViewportVisible(v.index))) {
    const ms = (vp.measurements || []).filter(m => {
      const type = m.tool_type || m.toolType;
      return type === 'length' && Number.isFinite(Number(m.value));
    });
    for (const m of ms) rows.push({ ...m, viewportIndex: vp.index, plane: vp.orientation || 'unknown', seriesText: vp.series?.series_description || vp.series?.protocol_name || `W${vp.index + 1}` });
  }
  rows.sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
  return rows;
}

function calculateEllipsoidVolume(ap, ll, cc) {
  const a = Number(ap), b = Number(ll), c = Number(cc);
  if (![a, b, c].every(v => Number.isFinite(v) && v > 0)) return null;
  const mm3 = Math.PI / 6 * a * b * c;
  return { mm3, ml: mm3 / 1000, cm3: mm3 / 1000 };
}

function updateVolumeResult() {
  const v = calculateEllipsoidVolume(els.volAP.value, els.volLL.value, els.volCC.value);
  if (!v) {
    els.volumeResult.textContent = 'Volume: masukkan AP, LL, dan CC yang valid.';
    return null;
  }
  els.volumeResult.textContent = `Volume ellipsoid: ${v.ml.toFixed(2)} mL / cm³ (${Math.round(v.mm3).toLocaleString('id-ID')} mm³)`;
  return v;
}

function showEllipsoidVolumePopup() {
  const last3 = lengthRowsForVolume().slice(-3);
  if (last3.length < 3) {
    alert('Belum cukup pengukuran length. Buat 3 diameter terlebih dahulu: AP, LL, dan CC. Setelah itu tekan V.');
    return;
  }
  const [ap, ll, cc] = last3.map(m => Number(m.value));
  els.volAP.value = ap.toFixed(1);
  els.volLL.value = ll.toFixed(1);
  els.volCC.value = cc.toFixed(1);
  els.volumeSource.innerHTML = last3.map((m, i) => {
    const label = ['AP','LL','CC'][i];
    return `<div>${label}: #${escapeHtml(m.id || '-')} · W${m.viewportIndex + 1} ${planeLabel(m.plane)} · ${Number(m.value).toFixed(1)} mm</div>`;
  }).join('') + '<small>Urutan memakai 3 pengukuran length terakhir. Nilai bisa diedit sebelum dihitung ulang.</small>';
  updateVolumeResult();
  els.volumeModal.classList.add('visible');
  els.volumeModal.setAttribute('aria-hidden', 'false');
}

function closeVolumePopup() {
  els.volumeModal.classList.remove('visible');
  els.volumeModal.setAttribute('aria-hidden', 'true');
}

function resetVolumeLines() {
  els.volAP.value = '';
  els.volLL.value = '';
  els.volCC.value = '';
  els.volumeResult.textContent = 'Volume: pengukuran AP, LL, dan CC direset. Buat 3 garis length baru lalu tekan V.';
  els.volumeSource.innerHTML = '<small>Reset ini tidak menghapus measurement dari gambar/database.</small>';
  setStatus('Volume ellipsoid direset. Buat ulang 3 garis AP, LL, dan CC.');
}

async function copyVolumeResult() {
  const text = els.volumeResult.textContent || '';
  try {
    await navigator.clipboard.writeText(text);
    setStatus('Hasil volume ellipsoid disalin ke clipboard.');
  } catch (_) {
    setStatus(text);
  }
}


function showRatioPopup() {
  const last2 = lengthRowsForVolume().slice(-2);
  if (last2.length < 2) {
    alert('Belum cukup pengukuran length. Buat 2 garis terlebih dahulu: A dan B. Setelah itu tekan Shift+R.');
    return;
  }
  const [aRow, bRow] = last2;
  const a = Number(aRow.value);
  const b = Number(bRow.value);
  if (![a, b].every(v => Number.isFinite(v) && v > 0)) {
    alert('Nilai garis A dan B belum valid.');
    return;
  }
  const aToB = a / b;
  const bToA = b / a;
  els.ratioResult.innerHTML = `
    <div>A:B = ${a.toFixed(1)}:${b.toFixed(1)} = ${aToB.toFixed(3)} (${(aToB * 100).toFixed(1)}%)</div>
    <div>B:A = ${b.toFixed(1)}:${a.toFixed(1)} = ${bToA.toFixed(3)} (${(bToA * 100).toFixed(1)}%)</div>`;
  els.ratioSource.innerHTML = `
    <div>A: #${escapeHtml(aRow.id || '-')} · W${aRow.viewportIndex + 1} ${planeLabel(aRow.plane)} · ${a.toFixed(1)} mm</div>
    <div>B: #${escapeHtml(bRow.id || '-')} · W${bRow.viewportIndex + 1} ${planeLabel(bRow.plane)} · ${b.toFixed(1)} mm</div>
    <small>Urutan memakai 2 pengukuran length terakhir.</small>`;
  els.ratioModal.classList.add('visible');
  els.ratioModal.setAttribute('aria-hidden', 'false');
}

function closeRatioPopup() {
  els.ratioModal.classList.remove('visible');
  els.ratioModal.setAttribute('aria-hidden', 'true');
}

async function copyRatioResult() {
  const text = (els.ratioResult.textContent || '').replace(/\s+/g, ' ').trim();
  try {
    await navigator.clipboard.writeText(text);
    setStatus('Hasil perbandingan A:B/B:A disalin ke clipboard.');
  } catch (_) {
    setStatus(text);
  }
}

function makeRenderedCanvasFromPayload(payload, windowCenter, windowWidth, invert = false) {
  const meta = payload.meta || {};
  const rows = Number(meta.Rows);
  const columns = Number(meta.Columns);
  const samplesPerPixel = Number(meta.SamplesPerPixel || 1);
  const photometric = String(meta.PhotometricInterpretation || 'MONOCHROME2').toUpperCase();
  const isColor = samplesPerPixel >= 3 || photometric === 'RGB' || photometric.startsWith('YBR');
  const slope = Number(meta.RescaleSlope ?? 1);
  const intercept = Number(meta.RescaleIntercept ?? 0);
  const c = Number(windowCenter ?? meta.WindowCenter ?? 40);
  const w = Math.max(1, Number(windowWidth ?? meta.WindowWidth ?? 400));
  const canvas = document.createElement('canvas');
  canvas.width = columns;
  canvas.height = rows;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(columns, rows);
  const pixels = payload.pixels;
  if (isColor) {
    for (let i = 0, p = 0; i < rows * columns; i++, p += 3) {
      const o = i * 4;
      img.data[o] = pixels[p] || 0;
      img.data[o + 1] = pixels[p + 1] || 0;
      img.data[o + 2] = pixels[p + 2] || 0;
      img.data[o + 3] = 255;
    }
  } else {
    const mono1 = photometric === 'MONOCHROME1';
    const inv = mono1 ? !invert : invert;
    const min = c - 0.5 - (w - 1) / 2;
    const max = c - 0.5 + (w - 1) / 2;
    for (let i = 0; i < pixels.length; i++) {
      const hu = pixels[i] * slope + intercept;
      let gray = hu <= min ? 0 : hu > max ? 255 : ((hu - (c - 0.5)) / (w - 1) + 0.5) * 255;
      gray = Math.max(0, Math.min(255, gray));
      if (inv) gray = 255 - gray;
      const o = i * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = gray;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function safeFilePart(value, fallback = 'dicom') {
  const text = String(value || fallback).trim().replace(/[^a-z0-9_.-]+/gi, '_').replace(/^_+|_+$/g, '');
  return text || fallback;
}

function defaultDownloadPrefix() {
  const patient = state.activeStudy?.patient_name || state.activeStudy?.patient_id || 'dicom';
  const study = state.activeStudy?.study_date || new Date().toISOString().slice(0, 10);
  return `${safeFilePart(patient)}_${safeFilePart(study)}`;
}

function openDownloadModal() {
  if (!els.downloadModal) return;
  if (!activeVp()?.payload && !state.activeStudy) { alert('Belum ada study/series aktif untuk didownload.'); return; }
  els.downloadPrefix.value = defaultDownloadPrefix();
  updateDownloadModalInfo();
  els.downloadModal.classList.add('visible');
  els.downloadModal.setAttribute('aria-hidden', 'false');
}

function closeDownloadModal() {
  if (!els.downloadModal) return;
  els.downloadModal.classList.remove('visible');
  els.downloadModal.setAttribute('aria-hidden', 'true');
}

function updateDownloadModalInfo() {
  if (!els.downloadInfo) return;
  const kind = els.downloadKind?.value || 'jpg';
  const scope = els.downloadScope?.value || 'active-image';
  if (kind === 'mp4' && scope === 'active-image') els.downloadScope.value = 'active-series';
  if (els.downloadFps) els.downloadFps.disabled = kind !== 'mp4';
  if (els.downloadInfo) {
    els.downloadInfo.textContent = kind === 'mp4'
      ? 'MP4 memakai encoder bawaan Electron. Bila encoder MP4 valid tidak tersedia, aplikasi akan membatalkan export agar tidak membuat file korup.'
      : 'JPG gambar aktif memakai Save As. Series/multi-series JPG memakai folder tujuan.';
  }
}

function canvasToJpgDataUrl(canvas) {
  if (!canvas) return null;
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0);
  return out.toDataURL('image/jpeg', 0.92);
}

function getOpenSeriesTargets() {
  const map = new Map();
  for (const vp of state.viewports) {
    if (vp.series?.id && vp.instances?.length) map.set(Number(vp.series.id), { series: vp.series, instances: vp.instances, viewport: vp });
  }
  return Array.from(map.values());
}

async function getStudySeriesTargets() {
  if (!state.seriesRows?.length) return [];
  const targets = [];
  for (const series of state.seriesRows) {
    const open = state.viewports.find(vp => Number(vp.series?.id) === Number(series.id));
    const instances = open?.instances?.length ? open.instances : await window.adenaApi.listInstances(series.id);
    if (instances?.length) targets.push({ series, instances, viewport: open || activeVp() });
  }
  return targets;
}

async function exportActiveJpg() {
  const vp = activeVp();
  if (!vp?.payload || !vp?.viewer?.image) { alert('Belum ada gambar aktif untuk didownload.'); return; }
  const dataUrl = vp.viewer.exportImageDataUrl('image/jpeg', 0.92);
  if (!dataUrl) { alert('Gagal membuat JPG dari gambar aktif.'); return; }
  const defaultName = `${defaultDownloadPrefix()}_${safeFilePart(vp.series?.series_number || vp.series?.id || 'series')}_${safeFilePart(vp.activeInstance?.instance_number || vp.activeIndex + 1)}.jpg`;
  const result = await window.adenaApi.saveExportFile({ kind: 'jpg', defaultName, dataUrl });
  if (result?.ok) setStatus(`JPG tersimpan: ${result.path}`);
}

function isMp4RecorderSupported() {
  return !!(window.MediaRecorder && (MediaRecorder.isTypeSupported('video/mp4;codecs="avc1.42E01E"') || MediaRecorder.isTypeSupported('video/mp4;codecs=h264') || MediaRecorder.isTypeSupported('video/mp4')));
}

function bestMp4MimeType() {
  const candidates = ['video/mp4;codecs="avc1.42E01E"', 'video/mp4;codecs=h264', 'video/mp4'];
  return candidates.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
}

function bytesLookLikeMp4(bytes) {
  if (!bytes || bytes.length < 12) return false;
  const head = Array.from(bytes.slice(0, 64)).map(b => String.fromCharCode(b)).join('');
  return head.includes('ftyp');
}

async function buildMp4BytesForSeries(target, fps = 10) {
  if (!isMp4RecorderSupported()) throw new Error('Encoder MP4 bawaan Electron/Chromium tidak tersedia atau tidak valid pada sistem ini.');
  const firstPayload = await readInstancePixelsCached(target.instances[0].id);
  const refViewer = target.viewport?.viewer || activeVp()?.viewer;
  const wc = refViewer?.windowCenter ?? firstPayload.meta?.WindowCenter;
  const ww = refViewer?.windowWidth ?? firstPayload.meta?.WindowWidth;
  const invert = !!refViewer?.invert;
  const firstCanvas = makeRenderedCanvasFromPayload(firstPayload, wc, ww, invert);
  const canvas = document.createElement('canvas');
  canvas.width = firstCanvas.width;
  canvas.height = firstCanvas.height;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(fps);
  const mime = bestMp4MimeType();
  if (!mime || !mime.startsWith('video/mp4')) throw new Error('Encoder MP4 bawaan Electron/Chromium tidak tersedia.');
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2500000 });
  const chunks = [];
  recorder.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
  const done = new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = e => reject(e.error || new Error('Gagal merekam MP4'));
  });
  recorder.start();
  for (let i = 0; i < target.instances.length; i++) {
    const payload = i === 0 ? firstPayload : await readInstancePixelsCached(target.instances[i].id);
    const frame = makeRenderedCanvasFromPayload(payload, wc, ww, invert);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(frame, 0, 0);
    setStatus(`Export MP4 ${safeFilePart(target.series?.series_description || target.series?.series_number || target.series?.id)}: ${i + 1}/${target.instances.length} frame...`);
    await new Promise(r => setTimeout(r, 1000 / fps));
  }
  recorder.stop();
  await done;
  stream.getTracks().forEach(track => track.stop());
  const blob = new Blob(chunks, { type: mime });
  const arrayBuffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  if (!bytesLookLikeMp4(bytes)) throw new Error('Output encoder bawaan bukan MP4 valid. Export dibatalkan agar tidak membuat file yang tidak bisa dibuka player.');
  return Array.from(bytes);
}

async function exportSeriesJpgFiles(targets, prefix) {
  const files = [];
  for (const target of targets) {
    const refViewer = target.viewport?.viewer || activeVp()?.viewer;
    for (let i = 0; i < target.instances.length; i++) {
      const payload = await readInstancePixelsCached(target.instances[i].id);
      const frame = makeRenderedCanvasFromPayload(payload, refViewer?.windowCenter, refViewer?.windowWidth, !!refViewer?.invert);
      const seriesPart = safeFilePart(target.series?.series_number || target.series?.id || 'series');
      const instancePart = safeFilePart(target.instances[i]?.instance_number || i + 1);
      files.push({ name: `${prefix}_S${seriesPart}_I${String(instancePart).padStart(4, '0')}.jpg`, dataUrl: canvasToJpgDataUrl(frame) });
      setStatus(`Export JPG: ${files.length} file...`);
    }
  }
  return files;
}

async function runDownloadExport() {
  const kind = els.downloadKind?.value || 'jpg';
  let scope = els.downloadScope?.value || 'active-image';
  const prefix = safeFilePart(els.downloadPrefix?.value || defaultDownloadPrefix());
  const fps = Math.max(1, Math.min(30, Number(els.downloadFps?.value || 10)));
  const vp = activeVp();
  try {
    if (kind === 'jpg' && scope === 'active-image') {
      await exportActiveJpg();
      closeDownloadModal();
      return;
    }

    if (kind === 'mp4' && scope === 'active-image') scope = 'active-series';
    let targets = [];
    if (scope === 'active-series') {
      if (!vp?.series?.id || !vp.instances?.length) throw new Error('Belum ada series aktif.');
      targets = [{ series: vp.series, instances: vp.instances, viewport: vp }];
    } else if (scope === 'open-series') {
      targets = getOpenSeriesTargets();
    } else if (scope === 'study-series') {
      targets = await getStudySeriesTargets();
    }
    if (!targets.length) throw new Error('Tidak ada series yang bisa didownload.');

    if (kind === 'jpg') {
      const targetDir = await window.adenaApi.selectExportDirectory();
      if (!targetDir) return;
      const files = await exportSeriesJpgFiles(targets, prefix);
      const result = await window.adenaApi.writeExportFiles({ targetDir, files });
      if (result?.ok) setStatus(`JPG tersimpan: ${result.count} file di ${targetDir}`);
      closeDownloadModal();
      return;
    }

    if (kind === 'mp4') {
      if (!isMp4RecorderSupported()) {
        alert('Encoder MP4 bawaan Electron/Chromium tidak tersedia. Export MP4 dibatalkan agar tidak membuat file rusak. Untuk MP4 yang selalu kompatibel di semua player, perlu encoder tambahan seperti ffmpeg, tetapi ukuran aplikasi akan naik.');
        return;
      }
      if (targets.length === 1) {
        const bytes = await buildMp4BytesForSeries(targets[0], fps);
        const defaultName = `${prefix}_S${safeFilePart(targets[0].series?.series_number || targets[0].series?.id || 'series')}.mp4`;
        const result = await window.adenaApi.saveExportFile({ kind: 'mp4', defaultName, bytes });
        if (result?.ok) setStatus(`MP4 tersimpan: ${result.path}`);
      } else {
        const targetDir = await window.adenaApi.selectExportDirectory();
        if (!targetDir) return;
        const files = [];
        for (const target of targets) {
          const bytes = await buildMp4BytesForSeries(target, fps);
          files.push({ name: `${prefix}_S${safeFilePart(target.series?.series_number || target.series?.id || 'series')}.mp4`, bytes });
        }
        const result = await window.adenaApi.writeExportFiles({ targetDir, files });
        if (result?.ok) setStatus(`MP4 tersimpan: ${result.count} file di ${targetDir}`);
      }
      closeDownloadModal();
    }
  } catch (err) {
    console.error(err);
    alert(`Download gagal: ${err.message || err}`);
    setStatus(`Download gagal: ${err.message || err}`);
  }
}

function updateViewportOverlays(vp, meta = vp.viewer.image?.meta) {
  if (!meta || !state.activeStudy) { vp.els.tl.textContent = vp.els.tr.textContent = vp.els.bl.textContent = vp.els.br.textContent = ''; return; }
  vp.els.plane.textContent = planeLabel(vp.orientation);
  vp.els.series.textContent = `${meta.Modality || '-'} #${meta.SeriesNumber || '-'} · ${meta.SeriesDescription || vp.series?.series_description || '-'}`;
  vp.els.tl.textContent = `${state.activeStudy.patient_name || 'Unknown'}\nID: ${state.activeStudy.patient_id || '-'}\n${state.activeStudy.patient_sex || '-'} ${state.activeStudy.patient_birth_date || ''}`;
  vp.els.tr.textContent = `${meta.Modality || '-'}\n${formatDate(meta.StudyDate)}\nSeries: ${meta.SeriesNumber || '-'}`;
  vp.els.bl.textContent = `${meta.SeriesDescription || ''}\n${meta.Rows || '-'} x ${meta.Columns || '-'} · ${meta.BitsAllocated || '-'} bit`;
  vp.els.br.textContent = `Instance: ${meta.InstanceNumber || '-'}\n${vp.activeIndex + 1}/${vp.instances.length}`;
  if (state.activeViewport === vp.index) els.sliceText.textContent = `Slice: ${vp.activeIndex + 1}/${vp.instances.length}`;
  updateViewportSliceScroll(vp);
}

async function applyAcsLayout() {
  if (!state.seriesRows.length) return;
  const wanted = ['axial', 'coronal', 'sagittal'];
  for (let i = 0; i < 3; i++) {
    const plane = wanted[i];
    const found = state.seriesRows.find(s => detectOrientationFromText(s) === plane) || state.seriesRows.find(s => String(s.series_description || s.protocol_name || '').toLowerCase().includes(plane.slice(0, 3)));
    if (found) await selectSeries(found, state.viewports[i]);
  }
}

async function renderDatabase() {
  const stats = await window.adenaApi.databaseStats();
  const patients = Number(stats?.tables?.patients || 0);
  const studies = Number(stats?.tables?.studies || 0);
  const series = Number(stats?.tables?.series || 0);
  const images = Number(stats?.tables?.instances || 0);
  if (els.databaseMiniStats) {
    els.databaseMiniStats.textContent = `${patients} pasien · ${studies} study · ${series} series · ${images} image · DB ${stats.dbSizeText || '0 MB'}`;
  }
  els.storageText.textContent = `${stats.dbSizeText} local SQLite`;
  els.storageBar.style.width = `${Math.min(100, Math.max(8, Number(stats.dbSizeMb || 0) * 5))}%`;
  renderPatientsTable(filterPatients());
}

function todayParts() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function dicomDateFromDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function patientMatchesPeriod(p) {
  const period = state.patientPeriod || 'all';
  if (period === 'all') return true;
  const studyDate = String(p.latest_study_date || '');
  if (studyDate.length !== 8) return false;
  const today = todayParts();
  const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const startOfLastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const endOfLastMonth = new Date(today.getFullYear(), today.getMonth(), 0);
  const daysAgo = n => { const d = new Date(today); d.setDate(d.getDate() - n); return d; };
  const between = (a, b) => studyDate >= dicomDateFromDate(a) && studyDate <= dicomDateFromDate(b);
  if (period === 'today') return studyDate === dicomDateFromDate(today);
  if (period === 'yesterday') return studyDate === dicomDateFromDate(daysAgo(1));
  if (period === 'last7') return between(daysAgo(6), today);
  if (period === 'last30') return between(daysAgo(29), today);
  if (period === 'thisMonth') return between(startOfMonth, today);
  if (period === 'lastMonth') return between(startOfLastMonth, endOfLastMonth);
  return true;
}

function patientSearchText(p) {
  return [
    p.patient_name, p.patient_id, p.patient_sex, formatDate(p.patient_birth_date),
    String(p.study_count || 0), String(p.image_count || 0), formatDate(p.latest_study_date),
    p.modality_summary, p.exam_type, p.source_facility, p.latest_study_description
  ].map(v => String(v || '').toLowerCase()).join(' ');
}

function filterPatients() {
  const q = els.globalSearch.value.toLowerCase().trim();
  let rows = state.patients.filter(patientMatchesPeriod);
  if (state.patientFacility !== 'all') rows = rows.filter(p => String(p.source_facility || '') === state.patientFacility);
  if (state.patientExamType !== 'all') rows = rows.filter(p => String(p.exam_type || '') === state.patientExamType);
  if (q) rows = rows.filter(p => patientSearchText(p).includes(q));
  if (state.patientReadFilter !== 'all') rows = rows.filter(p => patientReadStatus(p) === state.patientReadFilter);
  const direction = state.patientSortDirection === 'asc' ? 1 : -1;
  rows = [...rows].sort((a, b) => {
    if (state.patientSortKey === 'patient_name') {
      const nameCompare = String(a.patient_name || '').localeCompare(String(b.patient_name || ''), 'id', { sensitivity: 'base', numeric: true });
      if (nameCompare !== 0) return nameCompare * direction;
    } else {
      const aKey = `${a.latest_study_date || ''}${a.latest_study_time || ''}${String(a.latest_study_id || a.id || '').padStart(12, '0')}`;
      const bKey = `${b.latest_study_date || ''}${b.latest_study_time || ''}${String(b.latest_study_id || b.id || '').padStart(12, '0')}`;
      const dateCompare = aKey.localeCompare(bKey);
      if (dateCompare !== 0) return dateCompare * direction;
    }
    return Number(a.id || 0) - Number(b.id || 0);
  });
  const visibleIds = new Set(rows.map(p => Number(p.id)));
  state.selectedPatientIds = new Set([...state.selectedPatientIds].filter(id => visibleIds.has(Number(id))));
  if (state.lastSelectedPatientId && !visibleIds.has(Number(state.lastSelectedPatientId))) state.lastSelectedPatientId = null;
  updatePatientSelectionUi(rows);
  return rows;
}

function syncPatientSelectAllCheckbox(rows = []) {
  const cb = $('selectAllPatientsCheckbox');
  if (!cb) return;
  const visibleIds = rows.map(p => Number(p.id)).filter(Number.isFinite);
  const selectedVisibleCount = visibleIds.filter(id => state.selectedPatientIds.has(id)).length;
  cb.disabled = visibleIds.length === 0;
  cb.checked = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;
  cb.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleIds.length;
  cb.title = cb.checked ? 'Unselect all pasien yang tampil' : 'Select all pasien yang tampil';
}

function updatePatientSelectionUi(rows) {
  const visibleRows = Array.isArray(rows) ? rows : [];
  const count = state.selectedPatientIds.size;
  if (els.selectedPatientsText) els.selectedPatientsText.textContent = count ? `${count} pasien dipilih` : 'Belum ada pasien dipilih';
  if (els.btnDeletePatients) els.btnDeletePatients.disabled = count === 0;
  const bulkAll = $('worklistSelectAll');
  if (bulkAll) { const selected = visibleRows.filter(p => state.selectedPatientIds.has(Number(p.id))).length; bulkAll.checked = !!visibleRows.length && selected === visibleRows.length; bulkAll.indeterminate = selected > 0 && selected < visibleRows.length; bulkAll.disabled = !visibleRows.length; }
  if (els.btnAiReport) els.btnAiReport.disabled = count === 0;
  syncPatientSelectAllCheckbox(visibleRows);
  return visibleRows;
}

function selectPatientRow(patient, event, visibleRows) {
  const id = Number(patient.id);
  if (event?.shiftKey && state.lastSelectedPatientId) {
    const ids = visibleRows.map(p => Number(p.id));
    const a = ids.indexOf(Number(state.lastSelectedPatientId));
    const b = ids.indexOf(id);
    if (a >= 0 && b >= 0) {
      const [from, to] = a < b ? [a, b] : [b, a];
      for (const row of visibleRows.slice(from, to + 1)) state.selectedPatientIds.add(Number(row.id));
    } else {
      state.selectedPatientIds.add(id);
    }
  } else if (event?.ctrlKey || event?.metaKey) {
    if (state.selectedPatientIds.has(id)) state.selectedPatientIds.delete(id);
    else state.selectedPatientIds.add(id);
    state.lastSelectedPatientId = id;
  } else {
    state.selectedPatientIds = new Set([id]);
    state.lastSelectedPatientId = id;
  }
  renderPatientsTable(visibleRows);
}

function selectAllVisiblePatients() {
  if (activePage() !== 'viewer') return;
  const rows = filterPatients();
  state.selectedPatientIds = new Set(rows.map(p => Number(p.id)));
  if (rows.length) state.lastSelectedPatientId = Number(rows[rows.length - 1].id);
  renderPatientsTable(rows);
}

function toggleAllVisiblePatients(rows) {
  if (activePage() !== 'viewer') return;
  const visibleRows = Array.isArray(rows) ? rows : filterPatients();
  const visibleIds = visibleRows.map(p => Number(p.id)).filter(Number.isFinite);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => state.selectedPatientIds.has(id));
  if (allVisibleSelected) {
    visibleIds.forEach(id => state.selectedPatientIds.delete(id));
    state.lastSelectedPatientId = null;
  } else {
    visibleIds.forEach(id => state.selectedPatientIds.add(id));
    if (visibleRows.length) state.lastSelectedPatientId = Number(visibleRows[visibleRows.length - 1].id);
  }
  renderPatientsTable(visibleRows);
}

async function deleteSelectedPatients() {
  if (!maySwitchStudy()) return;
  const ids = [...state.selectedPatientIds].map(Number).filter(Number.isFinite);
  if (!ids.length) return;
  const label = ids.length === 1 ? '1 pasien' : `${ids.length} pasien`;
  const ok = confirm(`Hapus ${label} dari database?\n\nStudy, series, image index, pengukuran, anotasi, report, dan tag DICOM terkait ikut terhapus dari database lokal.`);
  if (!ok) return;
  try {
    const deletingActive = state.activeStudy && ids.includes(Number(state.activeStudy.patient_db_id));
    const result = await window.adenaApi.deletePatients(ids);
    if (deletingActive) {
      state.activeStudy = null;
      state.seriesRows = [];
      for (const viewport of state.viewports) clearViewport(viewport);
      renderSeries([], { resetScroll: true });
      updateActiveStudyIdentity();
      await loadReportForActiveStudy();
    }
    state.selectedPatientIds.clear();
    state.lastSelectedPatientId = null;
    await refreshAll();
    setStatus(`Hapus pasien selesai: ${result?.deleted ?? ids.length} pasien.`);
  } catch (err) {
    alert(`Gagal menghapus pasien: ${err.message || err}`);
    setStatus(`Gagal menghapus pasien: ${err.message || err}`);
  }
}


function facilityOptionsHtml(selectedFacility) {
  const selected = String(selectedFacility || '');
  const options = ['', 'RSUD HM Judono', 'RSUD Syamsudin'];
  return options.map(value => {
    const label = value || '-';
    return `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
}

async function updatePatientFacilityFromSelect(patient, selectEl) {
  const id = Number(patient?.id);
  if (!Number.isFinite(id) || !selectEl) return;
  const oldValue = String(patient.source_facility || '');
  const newValue = selectEl.value || '';
  selectEl.disabled = true;
  try {
    await window.adenaApi.updatePatientFacility(id, newValue);
    patient.source_facility = newValue;
    const stored = state.patients.find(p => Number(p.id) === id);
    if (stored) stored.source_facility = newValue;
    setStatus(`RS pasien ${patient.patient_name || id} diubah menjadi ${newValue || '-'}.`);
    renderPatientsTable(filterPatients());
  } catch (err) {
    selectEl.value = oldValue;
    alert(`Gagal mengubah RS pasien: ${err.message || err}`);
    setStatus(`Gagal mengubah RS pasien: ${err.message || err}`);
  } finally {
    selectEl.disabled = false;
  }
}


function viewerTypeOptionsHtml(selectedType) {
  const selected = normalizeViewerType(selectedType);
  return [
    ['general', 'CT/MRI Viewer'],
    ['ct_cardiac', 'CT Cardiac']
  ].map(([value, label]) => `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`).join('');
}

async function updateStudyViewerTypeFromSelect(patient, selectEl) {
  const studyId = Number(patient?.latest_study_id);
  if (!Number.isFinite(studyId) || studyId <= 0 || !selectEl) {
    setStatus('Study terakhir pasien tidak ditemukan; tipe viewer tidak dapat diubah.');
    return;
  }
  const oldValue = normalizeViewerType(patient.viewer_type);
  const newValue = normalizeViewerType(selectEl.value);
  selectEl.disabled = true;
  try {
    await window.adenaApi.updateStudyViewerType(studyId, newValue);
    patient.viewer_type = newValue;
    const storedPatient = state.patients.find(p => Number(p.id) === Number(patient.id));
    if (storedPatient) storedPatient.viewer_type = newValue;
    const storedStudy = state.studies.find(study => Number(study.id) === studyId);
    if (storedStudy) storedStudy.viewer_type = newValue;
    if (Number(state.activeStudy?.id) === studyId) {
      state.activeStudy.viewer_type = newValue;
      applyViewerMode(state.activeStudy);
    }
    setStatus(`Viewer ${patient.patient_name || studyId} diubah menjadi ${viewerTypeLabel(newValue)}.`);
  } catch (err) {
    selectEl.value = oldValue;
    alert(`Gagal mengubah tipe viewer: ${err.message || err}`);
    setStatus(`Gagal mengubah tipe viewer: ${err.message || err}`);
  } finally {
    selectEl.disabled = false;
  }
}

function aiStatusBadgeHtml(status) {
  const value = String(status || '').trim().toLowerCase();
  if (!value) return '<span class="report-status-badge neutral">-</span>';
  const map = {
    processing: ['Proses', 'running'], waiting: ['Menunggu', 'running'], queued: ['Antri', 'running'],
    draft: ['Draft', 'draft'], 'ai-draft': ['Draft AI', 'draft'], done: ['Selesai', 'done'], completed: ['Selesai', 'done'],
    failed: ['Gagal', 'failed'], error: ['Gagal', 'failed']
  };
  const [label, cls] = map[value] || [status, 'neutral'];
  return `<span class="report-status-badge ${cls}">${escapeHtml(label)}</span>`;
}

function patientSortIndicator(key) {
  if (state.patientSortKey !== key) return '';
  return state.patientSortDirection === 'asc' ? '▲' : '▼';
}

function togglePatientSort(key) {
  if (state.patientSortKey === key) {
    state.patientSortDirection = state.patientSortDirection === 'asc' ? 'desc' : 'asc';
  } else {
    state.patientSortKey = key;
    state.patientSortDirection = key === 'latest_study_date' ? 'desc' : 'asc';
  }
  renderPatientsTable(filterPatients());
}

function studiesForPatient(patientId) {
  return state.studies.filter(study => Number(study.patient_db_id) === Number(patientId));
}
// The patient worklist displays the latest study status. Other studies retain
// independent opened_at values and are never marked opened by patient selection.
function patientReadStatus(patient) {
  const studies = studiesForPatient(patient.id);
  const latest = studies.find(study => Number(study.id) === Number(patient.latest_study_id)) || studies[0];
  if (latest) return latest.opened_at ? 'opened' : 'new';
  return Number(patient.has_new_study || 0) ? 'new' : 'opened';
}
function studyStatusText(value) {
  return value === 'opened' ? 'Sudah Dibuka' : 'Baru';
}
function refreshWorklistStats() {
  const all = state.patients.filter(patientMatchesPeriod)
    .filter(p => state.patientFacility === 'all' || p.source_facility === state.patientFacility)
    .filter(p => state.patientExamType === 'all' || p.exam_type === state.patientExamType);
  const count = status => all.filter(p => patientReadStatus(p) === status).length;
  const target = $('worklistStats');
  if (!target) return;
  target.innerHTML = `<div class="count-card"><small>Total</small><b>${all.length}</b></div><div class="count-card count-new"><small>Baru</small><b>${count('new')}</b></div><div class="count-card count-read"><small>Sudah Dibuka</small><b>${count('opened')}</b></div>`;
}
function updateActiveStudyIdentity() {
  const study = state.activeStudy;
  const name = $('activePatientIdentity'), details = $('activeStudyIdentity');
  if (!name || !details) return;
  name.textContent = study ? `${study.patient_name || 'Unknown Patient'} · ID: ${study.patient_id || '-'}` : 'Pilih pasien dari database';
  details.textContent = study ? `Acc. No: ${study.accession_number || '-'} · ${formatDate(study.study_date)} · ${study.modality_summary || ''} ${study.study_description || ''}` : '';
  const detail = $('studyDetail'), picker = $('studyPicker');
  if (detail) detail.innerHTML = study ? `<b>${escapeHtml(study.patient_name || '-')}</b><span>ID: ${escapeHtml(study.patient_id || '-')}</span><span>${escapeHtml(study.modality_summary || '')} · ${escapeHtml(study.study_description || '-')}</span><span>${escapeHtml(formatDate(study.study_date))} · ${Number(state.seriesRows?.length || 0)} series</span>` : 'Belum ada studi dipilih.';
  if (picker) {
    const rows = study ? state.studies.filter(x => Number(x.patient_db_id) === Number(study.patient_db_id)) : [];
    picker.replaceChildren(...rows.map(row => { const option = document.createElement('option'); option.value = String(row.id); option.textContent = formatDate(row.study_date) + ' · ' + (row.study_description || row.modality_summary || 'Study'); return option; }));
    picker.disabled = !rows.length; picker.value = study ? String(study.id) : '';
  }
  for (const id of ['btnDetailViewer','btnDetailReport','btnDetailExport']) if ($(id)) $(id).disabled = !study;

}
function renderPatientsTable(rows) {
  if (!els.patientsTable) return;
  refreshWorklistStats();
  const table = els.patientsTable;
  table.innerHTML = `<thead><tr><th>Status</th><th>Pasien / ID</th><th>Studi</th><th>Tanggal</th></tr></thead><tbody></tbody>`;
  const body = table.querySelector('tbody');
  updatePatientSelectionUi(rows);
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="4" class="muted">Tidak ada pasien sesuai filter.</td></tr>';
    return;
  }
  for (const patient of rows) {
    const id = Number(patient.id), checked = state.selectedPatientIds.has(id);
    const status = patientReadStatus(patient);
    const tr = document.createElement('tr');
    tr.className = `worklist-patient-row ${checked ? 'selected' : ''} ${status === 'new' ? 'patient-new' : ''} ${Number(state.activeStudy?.patient_db_id) === id ? 'active-patient-row' : ''}`;
    tr.dataset.patientId = String(id);
    tr.innerHTML = `<td><div class="patient-cell-status"><input type="checkbox" class="patient-check" aria-label="Pilih ${escapeHtml(patient.patient_name || '')}" ${checked ? 'checked' : ''}/><span class="status-dot ${status}" title="${studyStatusText(status)}"></span></div></td><td><div class="patient-primary-text"><b title="${escapeHtml(patient.patient_name || '')}">${escapeHtml(patient.patient_name || 'Unknown Patient')}</b><small>${escapeHtml(patient.patient_id || '-')}</small></div></td><td class="patient-exam"><b>${escapeHtml(patient.modality_summary || '-')}</b><small title="${escapeHtml(patient.latest_study_description || '')}">${escapeHtml(patient.latest_study_description || patient.exam_type || '-')}</small></td><td class="patient-exam"><small>${escapeHtml(formatDate(patient.latest_study_date))}</small></td>`;
    tr.querySelector('.patient-check').addEventListener('click', event => { event.stopPropagation(); if (event.target.checked) state.selectedPatientIds.add(id); else state.selectedPatientIds.delete(id); updatePatientSelectionUi(rows); tr.classList.toggle('selected',event.target.checked); });
    tr.addEventListener('click', () => openPatient(patient));
    body.appendChild(tr);
  }
  updateActiveStudyIdentity();
}


async function importFolderFromDialog() {
  const folder = await window.adenaApi.selectFolder();
  if (!folder) return;
  setStatus(`Importing folder: ${folder}...`);
  showImportProgress({ stage: 'start', percent: 1, message: 'Mulai import folder...' });
  const summary = await window.adenaApi.importFolder(folder);
  setStatus(`Import folder done: ${summary.imported}/${summary.total} imported, ${summary.skipped} skipped.`);
  showImportProgress({ stage: 'done', percent: 100, message: `Import folder selesai: ${summary.imported}/${summary.total} imported, ${summary.skipped} skipped.` });
  if (summary.errors?.length) console.warn(summary.errors);
  await refreshAll();
}

async function importZipFromDialog() {
  const selected = await window.adenaApi.selectZipFile();
  const zips = (Array.isArray(selected) ? selected : [selected]).filter(Boolean);
  if (!zips.length) return;
  const importMeta = await askImportMetadata();
  if (!importMeta) {
    setStatus('Import ZIP dibatalkan.');
    return;
  }
  const batchLabel = zips.length === 1 ? '1 ZIP' : `${zips.length} ZIP`;
  showImportProgress({ stage: 'start', percent: 1, message: `Mulai import ${batchLabel}...` });
  const totals = { imported: 0, total: 0, skipped: 0, errors: [] };
  let lastLogPath = '';
  try {
    for (let idx = 0; idx < zips.length; idx += 1) {
      const zip = zips[idx];
      setStatus(`Importing ZIP ${idx + 1}/${zips.length}: ${zip}...`);
      showImportProgress({ stage: 'extract', percent: Math.max(1, Math.round((idx / zips.length) * 90)), message: `Import ZIP ${idx + 1}/${zips.length}...` });
      const summary = await window.adenaApi.importZip(zip, importMeta);
      totals.imported += Number(summary.imported || 0);
      totals.total += Number(summary.total || 0);
      totals.skipped += Number(summary.skipped || 0);
      if (summary.logPath) lastLogPath = summary.logPath;
      if (summary.extractPath) console.info('ZIP extracted to:', summary.extractPath);
      if (summary.errors?.length) {
        totals.errors.push(...summary.errors.map(err => ({ zip, ...err })));
        console.warn(summary.errors);
      }
    }
    setStatus(`Import ${batchLabel} done: ${totals.imported}/${totals.total} imported, ${totals.skipped} skipped.`);
    showImportProgress({ stage: 'done', percent: 100, message: `Import ${batchLabel} selesai: ${totals.imported}/${totals.total} imported, ${totals.skipped} skipped.`, logPath: lastLogPath });
    if (totals.errors.length) console.warn(totals.errors);
    await refreshAll();
  } catch (err) {
    console.error(err);
    const logPath = err.logPath || err?.data?.logPath || lastLogPath || '';
    showImportProgress({ stage: 'error', percent: 100, message: `Import ZIP gagal: ${err.message || err}`, logPath });
    setStatus(`Import ZIP gagal: ${err.message || err}`);
    alert(`Import ZIP gagal:\n${err.message || err}${logPath ? `\n\nLog: ${logPath}` : ''}`);
  }
}

function showDraftPane(show) {
  els.reportPanel.classList.toggle('show-draft', !!show);
  $('draftEditorPane').hidden = !show;
  $('btnTabChat').classList.toggle('active', !show);
  $('btnTabDraft').classList.toggle('active', !!show);
  setReportPanelHidden(false);
  if (show) setTimeout(() => els.reportEditor?.focus(), 60);
}
function navigateTo(page) {
  if (page === 'database') page = 'worklist';
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  $(page === 'setting' ? 'page-setting' : 'page-viewer').classList.add('active');
  if (page === 'worklist' && $('workstationLayout').classList.contains('worklist-collapsed')) $('btnCollapseWorklist').click();
  if (page === 'ai') showDraftPane(false);
  if (page === 'report') showDraftPane(true);
  if (page !== 'setting') { applySeriesPanelState(); renderDatabase(); ensureReportEditorReady(); }
  hideAutotextPopup();
  setTimeout(() => state.viewports.forEach(v => settleViewportFit(v)), 50);
}

function refreshViewerAfterPanelChange(delay = 80) {
  setTimeout(() => {
    state.viewports.forEach(v => settleViewportFit(v));
    refreshReferenceLines(activeVp());
    window.dispatchEvent(new Event('resize'));
  }, delay);
}
function setReportPanelMaximized(maximized) {
  if (!els.viewerLayout || !els.reportPanel) return;
  const next = !!maximized;
  els.viewerLayout.classList.toggle('report-maximized', next);
  els.reportPanel.classList.toggle('is-maximized', next);
  if (els.btnMaximizeReportPanel) {
    els.btnMaximizeReportPanel.textContent = next ? '❐' : '⛶';
    els.btnMaximizeReportPanel.title = next ? 'Restore AI Chat' : 'Maximize AI Chat';
    els.btnMaximizeReportPanel.setAttribute('aria-label', els.btnMaximizeReportPanel.title);
  }
  if (next) setReportPanelHidden(false, { keepMaximized: true });
  ensureReportEditorReady();
  refreshViewerAfterPanelChange(100);
}
function setReportPanelHidden(hidden, opts = {}) {
  if (!els.viewerLayout || !els.reportPanel) return;
  const nextHidden = !!hidden;
  if (nextHidden && !opts.keepMaximized) setReportPanelMaximized(false);
  els.viewerLayout.classList.toggle('report-hidden', nextHidden);
  els.reportPanel.hidden = nextHidden;
  if (els.btnShowReportPanel) els.btnShowReportPanel.hidden = !nextHidden;
  if (!nextHidden) {
    ensureReportEditorReady();
    if (state.aiChatUnreadCount > 0) requestAnimationFrame(() => focusLatestAiAnswer({ markRead: true }));
    setTimeout(() => els.aiChatInput?.focus(), 30);
  }
  refreshViewerAfterPanelChange(80);
}
function initReportPanelControls() {
  if (els.aiChatNewMessageNotice) els.aiChatNewMessageNotice.addEventListener('click', () => focusLatestAiAnswer({ markRead: true }));
  if (els.aiChatMessages) {
    els.aiChatMessages.addEventListener('scroll', () => {
      const latest = els.aiChatMessages.querySelector('.ai-chat-message.assistant.is-latest');
      if (!latest || isAiChatPanelHidden()) return;
      const box = els.aiChatMessages.getBoundingClientRect();
      const item = latest.getBoundingClientRect();
      if (item.top < box.bottom && item.bottom > box.top) markAiChatRead(Number(latest.dataset.messageId || 0));
    }, { passive: true });
    els.aiChatMessages.addEventListener('click', event => {
      const toggle = event.target.closest('.ai-chat-expand-toggle');
      if (!toggle) return;
      const card = toggle.closest('.ai-chat-message.user');
      if (!card) return;
      const messageId = String(card.dataset.messageId || '');
      const expanded = card.classList.toggle('is-expanded');
      toggle.textContent = expanded ? 'Ringkas kembali' : 'Lihat selengkapnya';
      toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      if (messageId) {
        if (expanded) state.aiChatExpandedUserMessages.add(messageId);
        else state.aiChatExpandedUserMessages.delete(messageId);
      }
    });
  }
  if (els.btnHideReportPanel) els.btnHideReportPanel.addEventListener('click', () => setReportPanelHidden(true));
  if (els.btnShowReportPanel) els.btnShowReportPanel.addEventListener('click', () => setReportPanelHidden(false));
  if (els.btnMaximizeReportPanel) els.btnMaximizeReportPanel.addEventListener('click', () => setReportPanelMaximized(!els.viewerLayout?.classList.contains('report-maximized')));
  const handle = els.reportResizeHandle;
  if (!handle || !els.viewerLayout) return;
  let dragging = false;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const onMove = e => {
    if (!dragging || !els.viewerLayout) return;
    els.viewerLayout.classList.remove('report-maximized');
    els.reportPanel?.classList.remove('is-maximized');
    if (els.btnMaximizeReportPanel) {
      els.btnMaximizeReportPanel.textContent = '⛶';
      els.btnMaximizeReportPanel.title = 'Maximize AI Chat';
      els.btnMaximizeReportPanel.setAttribute('aria-label', 'Maximize AI Chat');
    }
    const rect = els.viewerLayout.getBoundingClientRect();
    const width = clamp(rect.right - e.clientX, 260, Math.max(680, Math.floor(rect.width * 0.78)));
    els.viewerLayout.style.setProperty('--report-panel-width', `${Math.round(width)}px`);
    state.viewports.forEach(v => settleViewportFit(v));
    refreshReferenceLines(activeVp());
  };
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('resizing-report-panel');
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', stop);
    refreshViewerAfterPanelChange(60);
  };
  handle.addEventListener('mousedown', e => {
    e.preventDefault();
    dragging = true;
    document.body.classList.add('resizing-report-panel');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
  });
}

function applyLayout(layout) {
  const allowed = new Set(['1x1','1x2','1x3','2x1','2x2','2x3','3x1','3x2','3x3','acs']);
  state.layout = allowed.has(layout) ? layout : '1x1';
  els.viewerGrid.className = `viewer-grid layout-${state.layout}`;
  const count = visibleViewportCount();
  state.viewports.forEach(v => v.root.style.display = v.index < count ? 'block' : 'none');
  if (state.activeViewport >= count) setActiveViewport(0);
  if (els.layoutPickerLabel) els.layoutPickerLabel.textContent = state.layout === 'acs' ? 'ACS' : state.layout.replace('x', '×');
  document.querySelectorAll('[data-layout]').forEach(btn => btn.classList.toggle('active', btn.dataset.layout === state.layout));
  const m = state.layout.match(/^(\d)x(\d)$/);
  if (m) updateLayoutGridHighlight(Number(m[1]), Number(m[2]));
  setTimeout(() => { state.viewports.forEach(v => settleViewportFit(v)); refreshReferenceLines(activeVp()); }, 80);
  if (state.layout === 'acs') applyAcsLayout().catch(err => setStatus(err.message));
}

// User-specific window presets are UI settings, not study/DB modifications.
const CUSTOM_WL_STORAGE = 'adena.viewer.customWlPresets.v1';
let customWlPresets = [];
try { const parsed = JSON.parse(localStorage.getItem(CUSTOM_WL_STORAGE) || '[]'); if (Array.isArray(parsed)) customWlPresets = parsed.filter(p => p && typeof p.id === 'string' && Number.isFinite(Number(p.center)) && Number(p.width) > 0); } catch (_) {}
let editingWlPresetId = null;
function saveCustomWlPresets() { localStorage.setItem(CUSTOM_WL_STORAGE, JSON.stringify(customWlPresets)); }
function renderWlPresets() {
  const target = document.getElementById('wlPresetItems'); if (!target) return;
  target.replaceChildren();
  const builtins = [['custom','Default DICOM'],['brain','Brain'],['bone','Bone'],['lung','Lung'],['abdomen','Abdomen'],['soft','Soft Tissue'],['mediastinum','Mediastinum']];
  for (const [id,label] of [...builtins,...customWlPresets.map(p => [p.id,p.name])]) {
    const preset = window.WINDOW_PRESETS[id] || customWlPresets.find(p => p.id === id);
    const row = document.createElement('div'); row.className = 'adena-preset-row';
    const select = document.createElement('button'); select.type = 'button'; select.className = 'adena-preset-select';
    const name = document.createElement('span'); name.textContent = label; select.appendChild(name);
    const values = document.createElement('span'); values.className = 'adena-preset-values'; values.textContent = preset ? `${preset.width} / ${preset.center}` : 'DICOM'; select.appendChild(values);
    select.addEventListener('click', () => { applyWindowPreset(id); closeViewerToolbarMenus(); }); row.appendChild(select);
    if (id.startsWith('user-wl-')) {
      const edit = document.createElement('button'); edit.type='button'; edit.className='adena-preset-icon'; edit.textContent='✎'; edit.title='Edit preset'; edit.addEventListener('click', () => openWlPresetDialog(id)); row.appendChild(edit);
      const del = document.createElement('button'); del.type='button'; del.className='adena-preset-icon'; del.textContent='×'; del.title='Hapus preset'; del.addEventListener('click', () => { if (!confirm(`Hapus preset "${label}"?`)) return; customWlPresets=customWlPresets.filter(p=>p.id!==id); saveCustomWlPresets(); renderWlPresets(); }); row.appendChild(del);
    }
    target.appendChild(row);
  }
}
function openWlPresetDialog(id = null) {
  closeViewerToolbarMenus(); editingWlPresetId = id;
  const p = customWlPresets.find(x=>x.id===id), vp = activeVp();
  document.getElementById('wlPresetDialogTitle').textContent = p ? 'Edit Window Level' : 'Tambah Window Level';
  document.getElementById('wlPresetName').value = p?.name || '';
  document.getElementById('wlPresetWidth').value = p?.width ?? Math.round(vp?.viewer?.windowWidth ?? 400);
  document.getElementById('wlPresetCenter').value = p?.center ?? Math.round(vp?.viewer?.windowCenter ?? 40);
  document.getElementById('wlPresetDialog').hidden = false;
  document.getElementById('wlPresetName').focus();
}
function closeWlPresetDialog() { document.getElementById('wlPresetDialog').hidden=true; editingWlPresetId=null; }
function persistWlPreset() {
  const name = document.getElementById('wlPresetName').value.trim(), width = Number(document.getElementById('wlPresetWidth').value), center = Number(document.getElementById('wlPresetCenter').value);
  if (!name || !Number.isFinite(width) || width<=0 || width>1000000 || !Number.isFinite(center)) { alert('Isi nama, WW > 0, dan WL dengan angka yang valid.'); return; }
  const existing = customWlPresets.find(x=>x.id===editingWlPresetId);
  if (existing) Object.assign(existing,{name,width,center}); else customWlPresets.push({id:`user-wl-${Date.now()}-${Math.floor(Math.random()*1000)}`,name,width,center});
  saveCustomWlPresets(); renderWlPresets(); closeWlPresetDialog();
}
// Captures are images only: imported JPG/PNG never become DICOM instances.
let latestCaptureDataUrl = null;
function openCapturePreview(dataUrl, title) {
  latestCaptureDataUrl = dataUrl; document.getElementById('capturePreviewImage').src=dataUrl;
  document.getElementById('capturePreviewTitle').textContent=title;
  document.getElementById('capturePreviewDialog').hidden=false; closeViewerToolbarMenus();
}
function captureActiveImage() {
  const vp=activeVp(); if (!vp?.viewer?.image) { alert('Pilih gambar DICOM terlebih dahulu.'); return; }
  const url=vp.viewer.exportImageDataUrl('image/png');
  if (url) openCapturePreview(url,'Capture DICOM (PNG)');
}
async function exportCapture(kind='png') {
  if (!latestCaptureDataUrl) { captureActiveImage(); return; }
  const img = new Image(); img.src = latestCaptureDataUrl;
  try { await img.decode(); } catch (_) { alert('Gambar capture tidak dapat dibaca.'); return; }
  const canvas=document.createElement('canvas'); canvas.width=img.naturalWidth; canvas.height=img.naturalHeight;
  const ctx=canvas.getContext('2d'); if (kind==='jpg') { ctx.fillStyle='#000'; ctx.fillRect(0,0,canvas.width,canvas.height); } ctx.drawImage(img,0,0);
  try { const result=await window.adenaApi.saveExportFile({kind, defaultName:`${defaultDownloadPrefix()}_capture.${kind==='jpg'?'jpg':'png'}`,dataUrl:canvas.toDataURL(kind==='jpg'?'image/jpeg':'image/png',.94)}); if(result?.ok) setStatus('Capture berhasil disimpan.'); }
  catch(err) { alert(`Gagal export capture: ${err.message}`); }
}
function handleCaptureMenu(action) {
  closeViewerToolbarMenus();
  if(action==='import') document.getElementById('captureImportInput').click();
  if(action==='capture') captureActiveImage();
  if(action==='export') { if (latestCaptureDataUrl) document.getElementById('capturePreviewDialog').hidden=false; else captureActiveImage(); }
  if(action==='download') openDownloadModal();
}
function closeViewerToolbarMenus(except = null) {
  [[els.measurementToolMenu, els.btnMeasurementMenu], [els.layoutPickerMenu, els.btnLayoutPicker], [document.getElementById('wlPresetMenu'), document.getElementById('btnWlPresetMenu')], [document.getElementById('captureMenu'), document.getElementById('btnCaptureMenu')]].forEach(([menu, button]) => {
    if (!menu || menu === except) return;
    menu.hidden = true;
    button?.classList.remove('menu-open');
    button?.setAttribute('aria-expanded', 'false');
    if (menu.classList.contains('adena-float-menu') || menu.classList.contains('toolbar-popup-menu') || menu.classList.contains('layout-picker-menu')) { menu.style.position = 'fixed'; }
  });
}

function toggleToolbarMenu(menu, button) {
  if (!menu || !button) return;
  const opening = menu.hidden;
  // Portaling only the menu avoids clipping by toolbar overflow and grid panels.
  if (menu.parentElement !== document.body) document.body.appendChild(menu);
  closeViewerToolbarMenus(menu);
  menu.hidden = !opening;
  button.classList.toggle('menu-open', opening);
  button.setAttribute('aria-expanded', String(opening));
  if (opening) positionViewerPopup(menu, button);
}

function positionViewerPopup(menu, button) {
  if (!menu || !button) return;
  menu.style.position = 'fixed';
  menu.style.zIndex = '10050';
  menu.style.right = 'auto';
  menu.style.bottom = 'auto';
  const rect = button.getBoundingClientRect();
  const gap = 6;
  const width = Math.min(menu.offsetWidth || 190, window.innerWidth - 16);
  const height = Math.min(menu.offsetHeight || 200, window.innerHeight - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const availableBelow = window.innerHeight - rect.bottom - gap - 8;
  const availableAbove = rect.top - gap - 8;
  const openAbove = availableBelow < Math.min(height, 220) && availableAbove > availableBelow;
  const top = openAbove ? Math.max(8, rect.top - height - gap) : Math.min(rect.bottom + gap, window.innerHeight - height - 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}


function activateViewerTool(tool, sourceButton = null) {
  document.querySelectorAll('.tool').forEach(b => b.classList.remove('active'));
  document.querySelectorAll(`.tool[data-tool="${tool}"]`).forEach(b => b.classList.add('active'));
  sourceButton?.classList.add('active');
  state.activeTool = tool;
  state.viewports.forEach(v => v.viewer.setTool(tool));
  const labels = { window: 'W/L', pan: 'Pan', length: 'Length', cobb: 'Cobb', 'circle-hu': 'ROI / HU' };
  if (['length','cobb','circle-hu'].includes(tool) && els.measurementToolLabel) els.measurementToolLabel.textContent = labels[tool];
}

function applyWindowPreset(name) {
  const vp = activeVp();
  if (!vp?.viewer) return false;
  if (els.presetSelect) els.presetSelect.value = name;
  if (name === 'custom') {
    const meta = vp.payload?.meta || {};
    const center = Number(Array.isArray(meta.WindowCenter) ? meta.WindowCenter[0] : meta.WindowCenter);
    const width = Number(Array.isArray(meta.WindowWidth) ? meta.WindowWidth[0] : meta.WindowWidth);
    vp.viewer.setWindow(Number.isFinite(center) ? center : 40, Number.isFinite(width) && width > 0 ? width : 400);
    setStatus('Window preset: Default DICOM.');
    return true;
  }
  const p = window.WINDOW_PRESETS[name] || customWlPresets.find(item => item.id === name);
  if (!p) return false;
  vp.viewer.setWindow(p.center, p.width);
  setStatus(`Window preset: ${name === 'soft' ? 'Soft Tissue' : name.charAt(0).toUpperCase() + name.slice(1)}.`);
  return true;
}


function parseChatMetadata(row = {}) {
  try { return row.metadata_json ? JSON.parse(row.metadata_json) : (row.metadata || {}); } catch (_) { return {}; }
}

function isAiChatPanelHidden() {
  return !!els.reportPanel?.hidden || !!els.viewerLayout?.classList.contains('report-hidden');
}

function isAiChatNearBottom(threshold = 72) {
  if (!els.aiChatMessages) return true;
  const remaining = els.aiChatMessages.scrollHeight - els.aiChatMessages.scrollTop - els.aiChatMessages.clientHeight;
  return remaining <= threshold;
}

function updateAiChatUnreadNotice() {
  const count = Math.max(0, Number(state.aiChatUnreadCount || 0));
  if (els.aiChatNewMessageNotice) els.aiChatNewMessageNotice.hidden = count < 1;
  if (els.aiChatNewMessageText) els.aiChatNewMessageText.textContent = count === 1 ? '1 jawaban baru belum dilihat' : `${count} jawaban baru belum dilihat`;
  if (els.btnShowReportPanel) {
    els.btnShowReportPanel.classList.toggle('has-unread', count > 0);
    els.btnShowReportPanel.dataset.unreadCount = count > 0 ? String(count) : '';
    els.btnShowReportPanel.setAttribute('aria-label', count > 0 ? `Tampilkan AI Chat, ${count} jawaban baru` : 'Tampilkan AI Chat');
  }
}

function markAiChatRead(messageId = 0) {
  state.aiChatUnreadCount = 0;
  state.aiChatLastSeenMessageId = Math.max(Number(state.aiChatLastSeenMessageId || 0), Number(messageId || 0));
  updateAiChatUnreadNotice();
}

function focusLatestAiExchange({ markRead = true } = {}) {
  if (!els.aiChatMessages) return;
  const answer = els.aiChatMessages.querySelector('.ai-chat-message.assistant.is-latest');
  if (!answer) return;
  let anchor = answer.previousElementSibling;
  while (anchor && !anchor.classList.contains('ai-chat-message')) anchor = anchor.previousElementSibling;
  if (!anchor || !anchor.classList.contains('user')) anchor = answer;
  const topPadding = 6;
  els.aiChatMessages.scrollTop = Math.max(0, anchor.offsetTop - els.aiChatMessages.offsetTop - topPadding);
  if (markRead) markAiChatRead(Number(answer.dataset.messageId || 0));
}

function focusLatestAiAnswer(options = {}) {
  focusLatestAiExchange(options);
}

function renderAiChatMessages(options = {}) {
  if (!els.aiChatMessages) return;
  const previousScrollTop = els.aiChatMessages.scrollTop;
  const messages = Array.isArray(state.aiChatMessages) ? state.aiChatMessages : [];
  const latestAssistant = [...messages].reverse().find(row => row.role !== 'user' && !row.pending);
  const latestAssistantId = Number(latestAssistant?.id || 0);
  const hasNewAssistant = latestAssistantId > Number(options.previousLatestAssistantId || state.aiChatLastSeenMessageId || 0);
  els.aiChatMessages.innerHTML = '';
  if (!messages.length) {
    els.aiChatMessages.innerHTML = '<div class="ai-chat-empty"><b>AI siap berdiskusi.</b><span>Keputusan akhir tetap pada dokter. Multiple agent hanya berjalan saat analisis visual diminta.</span></div>';
    state.lastAiAssistantText = '';
    markAiChatRead(0);
    return;
  }
  for (const row of messages) {
    const role = row.role === 'user' ? 'user' : 'assistant';
    const metadata = parseChatMetadata(row);
    const card = document.createElement('article');
    card.className = `ai-chat-message ${role}`;
    card.dataset.messageId = String(row.id || row.client_id || '');
    if (row.pending) card.classList.add('is-pending');
    if (row.failed) card.classList.add('is-failed');
    if (role === 'assistant' && ((row.pending && row.client_id === options.pendingAssistantId) || Number(row.id || 0) === latestAssistantId)) card.classList.add('is-latest');
    const provider = metadata.provider || row.provider_id || '';
    const model = metadata.model || row.model_id || '';
    const agents = Array.isArray(metadata.agents) ? metadata.agents.length : 0;
    const displayText = stripAiMarkerProtocol(row.message_text || '');
    const pendingDots = row.pending && role === 'assistant' ? '<span class="ai-chat-typing" aria-label="AI sedang menjawab"><i></i><i></i><i></i></span>' : '';
    const messageId = String(row.id || row.client_id || '');
    const userNeedsCollapse = role === 'user' && (displayText.length > 420 || displayText.split(/\r?\n/).length > 7);
    const userExpanded = userNeedsCollapse && state.aiChatExpandedUserMessages.has(messageId);
    if (userNeedsCollapse) card.classList.add('is-collapsible');
    if (userExpanded) card.classList.add('is-expanded');
    const bodyClass = role === 'user' ? 'ai-chat-message-body ai-chat-user-message-body' : 'ai-chat-message-body';
    const expandButton = userNeedsCollapse ? `<button type="button" class="ai-chat-expand-toggle" aria-expanded="${userExpanded ? 'true' : 'false'}">${userExpanded ? 'Ringkas kembali' : 'Lihat selengkapnya'}</button>` : '';
    card.innerHTML = `<header><b>${role === 'user' ? 'Dokter' : 'AI Advisor'}</b><span>${escapeHtml(row.scope || 'chat')}${provider ? ` · ${escapeHtml(provider)}` : ''}${model ? ` / ${escapeHtml(model)}` : ''}${agents ? ` · ${agents} agent` : ''}</span></header><div class="${bodyClass}">${escapeHtml(displayText).replace(/\n/g, '<br>')}${pendingDots}</div>${expandButton}`;
    els.aiChatMessages.appendChild(card);
    if (role === 'assistant') state.lastAiAssistantText = row.message_text || '';
  }
  if (options.focusMessageId && !isAiChatPanelHidden()) {
    requestAnimationFrame(() => {
      const target = [...els.aiChatMessages.querySelectorAll('.ai-chat-message')].find(node => node.dataset.messageId === String(options.focusMessageId));
      if (target) els.aiChatMessages.scrollTop = Math.max(0, target.offsetTop - els.aiChatMessages.offsetTop - 4);
    });
  } else if (options.focusLatestAssistant && !isAiChatPanelHidden()) {
    requestAnimationFrame(() => focusLatestAiAnswer({ markRead: true }));
  } else {
    els.aiChatMessages.scrollTop = Math.min(previousScrollTop, Math.max(0, els.aiChatMessages.scrollHeight - els.aiChatMessages.clientHeight));
    if (hasNewAssistant && !options.suppressUnread) {
      state.aiChatUnreadCount += 1;
      updateAiChatUnreadNotice();
    }
  }
}

function setAiChatProgress(payload = {}) {
  if (!els.aiChatProgress) return;
  const pct = Math.max(0, Math.min(100, Number(payload.percent || 0)));
  const done = payload.stage === 'done' || payload.stage === 'failed';
  els.aiChatProgress.hidden = !state.aiChatBusy && done;
  if (els.aiChatProgressText) els.aiChatProgressText.textContent = payload.message || 'Memproses...';
  if (els.aiChatProgressPct) els.aiChatProgressPct.textContent = `${Math.round(pct)}%`;
  if (els.aiChatProgressBar) els.aiChatProgressBar.style.width = `${pct}%`;
  if (els.aiChatStatus) els.aiChatStatus.textContent = payload.message || (done ? 'Selesai.' : 'Memproses...');
}

function updateAiChatContext() {
  if (els.reportMeta) els.reportMeta.textContent = currentStudyLabel();
  const provider = state.aiProviders.filter(p => p.enabled !== false).sort((a,b) => Number(a.priority)-Number(b.priority))[0];
  if (els.aiActiveProviderLabel) els.aiActiveProviderLabel.textContent = provider ? `${provider.name || provider.type} · scientific advisor` : 'provider belum aktif';
  const visual = state.aiChatScope !== 'chat';
  const mode = $('aiExecutionMode')?.value || 'auto';
  const multi = visual && (mode === 'multi' || (mode === 'auto' && state.aiRuntime?.multiAgentMode === 'visual-on-demand'));
  if (els.aiAgentModeBadge) {
    els.aiAgentModeBadge.textContent = multi ? `Multi-agent ≤${Number(state.aiRuntime.maxAgents || 3)}` : 'Single AI';
    els.aiAgentModeBadge.classList.toggle('multi', multi);
  }
  document.querySelectorAll('.ai-scope-button').forEach(button => button.classList.toggle('active', button.dataset.aiScope === state.aiChatScope));
}

function setAiChatScope(scope) {
  state.aiChatScope = ['chat','image','series','study'].includes(scope) ? scope : 'chat';
  updateAiChatContext();
  if (els.aiChatInput) {
    const placeholders = {
      chat: 'Diskusikan temuan atau hipotesis. AI akan memberi pertanyaan dan saran ilmiah; keputusan final tetap pada dokter.',
      image: 'Instruksi untuk analisis gambar aktif...', series: 'Instruksi untuk analisis series aktif...', study: 'Instruksi untuk analisis seluruh study...'
    };
    els.aiChatInput.placeholder = placeholders[state.aiChatScope];
  }
}

function setAiChatBusy(busy) {
  state.aiChatBusy = !!busy;
  [els.btnAiSendChat, els.btnAiDictate, els.btnAiAnalyzeImage, els.btnAiAnalyzeSeries, els.btnAiAnalyzeStudy, els.btnAiSecondOpinion, els.btnAiDraftExpertise].filter(Boolean).forEach(button => button.disabled = !!busy);
  if (els.aiChatInput) els.aiChatInput.disabled = !!busy;
  if (!busy && els.aiChatProgress) setTimeout(() => { if (!state.aiChatBusy) els.aiChatProgress.hidden = true; }, 1800);
}

async function reloadAiChatHistory(options = {}) {
  if (!state.activeStudy?.id) { state.aiChatMessages = []; renderAiChatMessages(options); return; }
  state.aiChatMessages = await window.adenaApi.listAiChatHistory(state.activeStudy.id) || [];
  renderAiChatMessages(options);
}

async function sendAiChatMessage(messageOverride = '', options = {}) {
  if (state.aiChatBusy || state.studyOpening) return;
  if (!state.activeStudy?.id) { alert('Buka pasien/study terlebih dahulu.'); return; }
  const message = String(messageOverride || els.aiChatInput?.value || '').trim();
  if (!message) { if (els.aiChatStatus) els.aiChatStatus.textContent = 'Pesan masih kosong.'; return; }
  const scope = options.scope || state.aiChatScope || 'chat';
  const image = activeViewportAiImage();
  if (scope !== 'chat' && !image && scope !== 'study') { alert('Gambar atau series aktif belum tersedia.'); return; }
  if (els.aiChatInput) els.aiChatInput.value = '';
  const previousLatestAssistantId = Number([...state.aiChatMessages].reverse().find(row => row.role !== 'user' && !row.pending)?.id || 0);
  state.aiChatFollowNew = !isAiChatPanelHidden() && isAiChatNearBottom();
  const pendingToken = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const pendingUserId = `${pendingToken}-user`;
  const pendingAssistantId = `${pendingToken}-assistant`;
  state.aiChatMessages = [
    ...(Array.isArray(state.aiChatMessages) ? state.aiChatMessages.filter(row => !row.pending) : []),
    { client_id: pendingUserId, id: pendingUserId, role: 'user', scope, message_text: message, pending: true },
    { client_id: pendingAssistantId, id: pendingAssistantId, role: 'assistant', scope, message_text: 'Sedang menyiapkan jawaban', pending: true }
  ];
  renderAiChatMessages({ focusMessageId: pendingUserId, pendingAssistantId, suppressUnread: true });
  setAiChatBusy(true);
  if (els.aiChatProgress) els.aiChatProgress.hidden = false;
  setAiChatProgress({ stage: 'prepare', percent: 3, message: scope === 'chat' ? 'Menyiapkan diskusi...' : 'Menyiapkan analisis visual...' });
  try {
    const result = await window.adenaApi.sendAiChat({
      studyId: state.activeStudy.id, message, scope, examType: currentWordProcessingExamType(), image,
      seriesId: image?.seriesId || activeVp()?.series?.id, agentMode: $('aiExecutionMode').value, forceMultiAgent: !!options.forceMultiAgent || $('aiExecutionMode').value === 'multi'
    });
    const markers = parseAiMarkers(result?.text || '');
    if (markers.length) drawAiMarkers(markers);
    await reloadAiChatHistory({ previousLatestAssistantId, focusLatestAssistant: state.aiChatFollowNew });
    if (els.aiChatStatus) {
      const meta = result?.metadata || {};
      const contextLabel = meta.autoVisualScope ? ` · melihat ${meta.autoVisualScope} aktif` : '';
      const templateLabel = meta.templateKey ? ` · template ${meta.templateKey}${meta.templateAdaptation ? ` → ${meta.templateAdaptation}` : ''}` : '';
      const agentLabel = meta.agents?.length ? ` · ${meta.agents.length} agent` : ' · single agent';
      els.aiChatStatus.textContent = `Selesai${contextLabel}${templateLabel}${agentLabel} · final tetap pada dokter.`;
    }
    setStatus('AI Chat selesai. Keputusan akhir tetap pada dokter.');
  } catch (error) {
    const failureText = `Jawaban gagal dibuat: ${error.message || error}`;
    state.aiChatMessages = (Array.isArray(state.aiChatMessages) ? state.aiChatMessages : []).map(row =>
      row.client_id === pendingAssistantId ? { ...row, pending: false, failed: true, message_text: failureText } : row
    );
    renderAiChatMessages({ focusMessageId: pendingAssistantId, suppressUnread: true });
    if (els.aiChatStatus) els.aiChatStatus.textContent = `Gagal: ${error.message || error}`;
    setStatus(`AI Chat gagal: ${error.message || error}`);
  } finally {
    setAiChatBusy(false);
    setTimeout(() => els.aiChatInput?.focus(), 30);
  }
}

async function clearActiveAiChat() {
  if (state.aiChatBusy || state.studyOpening) return;
  if (!state.activeStudy?.id) return;
  if (!confirm('Kosongkan riwayat Chat AI untuk study aktif? Draft expertise yang sudah disimpan tidak ikut dihapus.')) return;
  await window.adenaApi.clearAiChat(state.activeStudy.id);
  await reloadAiChatHistory();
  if (els.aiChatStatus) els.aiChatStatus.textContent = 'Riwayat percakapan dikosongkan.';
}

async function copyLastAiAnswer() {
  const text = String(state.lastAiAssistantText || '').trim();
  if (!text) return;
  await navigator.clipboard.writeText(stripAiMarkerProtocol(text));
  if (els.aiChatStatus) els.aiChatStatus.textContent = 'Jawaban AI terakhir disalin.';
}

async function saveLastAiAnswerAsDraft() {
  const text = String(state.lastAiAssistantText || '').trim();
  if (state.studyOpening || state.aiChatBusy || state.draftSaving) return;
  if (!state.activeStudy?.id || !text) { alert('Belum ada jawaban AI untuk disimpan.'); return; }
  const ok = confirm('Simpan jawaban AI terakhir sebagai Draft Expertise? Status tetap draft dan keputusan final tetap pada dokter.');
  if (!ok) return;
  state.draftSaving = true;
  try { await window.adenaApi.saveAiDraft({ studyId: state.activeStudy.id, text: stripAiMarkerProtocol(text) }); }
  catch(error) { setStatus('Gagal menyimpan draft AI: ' + error.message); return; }
  finally { state.draftSaving = false; }
  setEditorContent(stripAiMarkerProtocol(text)); state.savedDraft = editorHtml(); showDraftPane(true);
  if (els.aiChatStatus) els.aiChatStatus.textContent = 'Draft Expertise tersimpan.';
  setStatus('Draft Expertise AI tersimpan; belum final.');
}

async function toggleAiDictation() {
  if (state.mediaRecorder?.state === 'recording') {
    state.mediaRecorder.stop();
    if (els.btnAiDictate) { els.btnAiDictate.classList.remove('recording'); els.btnAiDictate.textContent = '🎙'; }
    if (els.aiChatStatus) els.aiChatStatus.textContent = 'Mengubah suara menjadi teks...';
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    alert('Perangkat/Chromium ini tidak menyediakan perekaman mikrofon.'); return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.dictationStream = stream; state.mediaChunks = [];
    const recorder = new MediaRecorder(stream);
    state.mediaRecorder = recorder;
    recorder.ondataavailable = event => { if (event.data?.size) state.mediaChunks.push(event.data); };
    recorder.onstop = async () => {
      try {
        const blob = new Blob(state.mediaChunks, { type: recorder.mimeType || 'audio/webm' });
        const buffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(buffer); let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.length; i += chunkSize) binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
        const result = await window.adenaApi.transcribeAiAudio({ audioBase64: btoa(binary), mimeType: blob.type || 'audio/webm', language: 'id' });
        const prefix = els.aiChatInput?.value ? `${els.aiChatInput.value.trim()} ` : '';
        if (els.aiChatInput) els.aiChatInput.value = `${prefix}${result.text || ''}`.trim();
        if (els.aiChatStatus) els.aiChatStatus.textContent = `Dictation selesai · ${result.providerName || result.providerId} / ${result.model}`;
      } catch (error) {
        if (els.aiChatStatus) els.aiChatStatus.textContent = `Dictation gagal: ${error.message || error}`;
      } finally {
        state.dictationStream?.getTracks().forEach(track => track.stop()); state.dictationStream = null; state.mediaRecorder = null; state.mediaChunks = [];
        els.aiChatInput?.focus();
      }
    };
    recorder.start();
    if (els.btnAiDictate) { els.btnAiDictate.classList.add('recording'); els.btnAiDictate.textContent = '■'; }
    if (els.aiChatStatus) els.aiChatStatus.textContent = 'Dictation aktif. Klik mikrofon kembali atau tekan Esc untuk berhenti.';
  } catch (error) {
    if (els.aiChatStatus) els.aiChatStatus.textContent = `Mikrofon gagal: ${error.message || error}`;
  }
}

function toggleAiChatPanel() { navigateTo('ai'); }

if (window.adenaApi?.onImportProgress) window.adenaApi.onImportProgress(showImportProgress);
if (window.adenaApi?.onAiProgress) window.adenaApi.onAiProgress(handleAiProgress);
if (window.adenaApi?.onAiChatProgress) window.adenaApi.onAiChatProgress(payload => { if (!state.activeStudy || Number(payload.studyId) === Number(state.activeStudy.id)) setAiChatProgress(payload); });
els.btnImport.addEventListener('click', importFolderFromDialog);

function setupPatientTableHorizontalScroll() {
  const wrap = document.querySelector('.patient-table-wrap');
  if (!wrap || wrap.dataset.shiftWheelBound === '1') return;
  wrap.dataset.shiftWheelBound = '1';
  wrap.addEventListener('wheel', e => {
    if (!e.shiftKey) return;
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!delta) return;
    wrap.scrollLeft += delta;
    e.preventDefault();
  }, { passive: false });
}

els.btnImportZip.addEventListener('click', importZipFromDialog);
setupPatientTableHorizontalScroll();
els.btnRefresh.addEventListener('click', refreshAll);
els.btnExportDb.addEventListener('click', async () => { const result = await window.adenaApi.exportDatabase(); if (result?.ok) setStatus(`Database exported: ${result.path}`); });
els.globalSearch.addEventListener('input', () => { if (activePage() === 'viewer') renderPatientsTable(filterPatients()); });
if (els.patientPeriodFilter) els.patientPeriodFilter.addEventListener('change', e => { state.patientPeriod = e.target.value || 'all'; renderPatientsTable(filterPatients()); });
if (els.patientFacilityFilter) els.patientFacilityFilter.addEventListener('change', e => { state.patientFacility = e.target.value || 'all'; renderPatientsTable(filterPatients()); });
if (els.patientExamTypeFilter) els.patientExamTypeFilter.addEventListener('change', e => { state.patientExamType = e.target.value || 'all'; renderPatientsTable(filterPatients()); });
if (els.btnDeletePatients) els.btnDeletePatients.addEventListener('click', deleteSelectedPatients);
if (els.btnAiReport) els.btnAiReport.addEventListener('click', runAiReportForSelectedPatients);
if (els.btnToggleSeries) els.btnToggleSeries.addEventListener('click', toggleSeriesPanel);
if (els.btnCloseCardiacData) els.btnCloseCardiacData.addEventListener('click', () => { state.cardiacDataVisible = false; applySeriesPanelState(); });
if (els.btnCardiacPhase) els.btnCardiacPhase.addEventListener('click', () => openCardiacPhaseModal());
if (els.btnCloseCardiacPhase) els.btnCloseCardiacPhase.addEventListener('click', closeCardiacPhaseModal);
if (els.btnCloseCardiacPhaseAction) els.btnCloseCardiacPhaseAction.addEventListener('click', closeCardiacPhaseModal);
if (els.btnReanalyzeCardiacPhase) els.btnReanalyzeCardiacPhase.addEventListener('click', () => openCardiacPhaseModal({ force: true }));
if (typeof window.adenaApi?.onCardiacAnalysisProgress === 'function') window.adenaApi.onCardiacAnalysisProgress(handleCardiacAnalysisProgress);
if (els.cardiacPhaseModal) els.cardiacPhaseModal.addEventListener('click', e => { if (e.target === els.cardiacPhaseModal) closeCardiacPhaseModal(); });
if (els.btnSaveReport) els.btnSaveReport.addEventListener('click', saveActiveReport);
if (els.btnClearReport) els.btnClearReport.addEventListener('click', () => {
  if (confirm('Kosongkan isi editor laporan?')) {
    setEditorContent('');
    restoreReportEditorFocus('clear-report');
  }
});
if (els.btnCopyReport) els.btnCopyReport.addEventListener('click', async () => { await copyReportToClipboard(); setStatus('Isi laporan disalin ke clipboard.'); });
if (els.btnInsertAutotext) els.btnInsertAutotext.addEventListener('click', insertSelectedAutotext);
if (els.btnImportDotm) els.btnImportDotm.addEventListener('click', importNormalDotm);
if (els.aiTemplateExamSelect) els.aiTemplateExamSelect.addEventListener('change', handleAiTemplateExamChange);
if (els.aiTemplateInput) els.aiTemplateInput.addEventListener('input', () => storeCurrentAiTemplateDraft());
if (els.btnAddAiExamType) els.btnAddAiExamType.addEventListener('click', addAiExamTypeFromSettings);
if (els.aiNewExamTypeInput) els.aiNewExamTypeInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addAiExamTypeFromSettings(); } });
if (els.btnSaveAiTemplate) els.btnSaveAiTemplate.addEventListener('click', () => saveAiTemplateSettings());
if (els.btnSaveAiSettings) els.btnSaveAiSettings.addEventListener('click', saveAiSettings);
if (els.btnAddAiProvider) els.btnAddAiProvider.addEventListener('click', () => {
  storeActiveAiProviderDraft();
  const type = 'openai';
  const provider = { id: `provider-${Date.now()}`, name: `AI Provider ${state.aiProviders.length + 1}`, type, enabled: true, priority: state.aiProviders.length + 1, apiKey: '', baseUrl: defaultBaseUrlForProvider(type), models: [], selectedModels: {}, lastSyncedAt: '' };
  state.aiProviders.push(provider); state.activeAiProviderId = provider.id; renderAiProviderList(); renderActiveAiProvider();
});
if (els.btnDeleteAiProvider) els.btnDeleteAiProvider.addEventListener('click', () => {
  const provider = activeAiProvider(); if (!provider) return;
  if (!confirm(`Hapus konfigurasi provider ${provider.name}?`)) return;
  state.aiProviders = state.aiProviders.filter(p => p.id !== provider.id); state.activeAiProviderId = state.aiProviders[0]?.id || ''; renderAiProviderList(); renderActiveAiProvider();
});
if (els.btnSyncAiModels) els.btnSyncAiModels.addEventListener('click', syncActiveAiProviderModels);
if (els.aiProviderTypeSelect) els.aiProviderTypeSelect.addEventListener('change', () => {
  const provider = activeAiProvider(); if (!provider) return;
  const oldBase = provider.baseUrl || defaultBaseUrlForProvider(provider.type); provider.type = els.aiProviderTypeSelect.value;
  if (!els.aiBaseUrlInput.value || els.aiBaseUrlInput.value === oldBase) els.aiBaseUrlInput.value = defaultBaseUrlForProvider(provider.type);
});
document.querySelectorAll('.ai-scope-button').forEach(button => button.addEventListener('click', () => setAiChatScope(button.dataset.aiScope)));
if (els.btnAiSendChat) els.btnAiSendChat.addEventListener('click', () => sendAiChatMessage());
if (els.aiChatInput) els.aiChatInput.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAiChatMessage(); }
  if (e.key === 'Escape' && state.mediaRecorder?.state === 'recording') { e.preventDefault(); toggleAiDictation(); }
});
if (els.btnAiDictate) els.btnAiDictate.addEventListener('click', toggleAiDictation);
if (els.btnAiAnalyzeImage) els.btnAiAnalyzeImage.addEventListener('click', () => { setAiChatScope('image'); sendAiChatMessage(els.aiChatInput?.value || 'Analisis gambar aktif ini. Jelaskan temuan objektif, diagnosis banding, confidence, keterbatasan, dan pertanyaan yang perlu saya verifikasi.', { scope:'image' }); });
if (els.btnAiAnalyzeSeries) els.btnAiAnalyzeSeries.addEventListener('click', () => { setAiChatScope('series'); sendAiChatMessage(els.aiChatInput?.value || 'Analisis series aktif ini secara sistematis. Jangan memutuskan diagnosis final; berikan saran ilmiah dan bagian yang perlu saya verifikasi.', { scope:'series' }); });
if (els.btnAiAnalyzeStudy) els.btnAiAnalyzeStudy.addEventListener('click', () => { setAiChatScope('study'); sendAiChatMessage(els.aiChatInput?.value || 'Analisis seluruh study aktif secara sistematis. Bandingkan antarseries, tampilkan konflik atau keterbatasan, dan berikan saran ilmiah. Keputusan final tetap pada saya.', { scope:'study' }); });
if (els.btnAiSecondOpinion) els.btnAiSecondOpinion.addEventListener('click', () => { const scope = state.aiChatScope === 'chat' ? 'image' : state.aiChatScope; setAiChatScope(scope); sendAiChatMessage(els.aiChatInput?.value || 'Berikan second opinion independen terhadap gambar yang dipilih. Gunakan beberapa agent, cari temuan terlewat dan jelaskan bila ada ketidaksesuaian ilmiah.', { scope, forceMultiAgent:true }); });
if (els.btnAiDraftExpertise) els.btnAiDraftExpertise.addEventListener('click', () => { setAiChatScope('study'); sendAiChatMessage(els.aiChatInput?.value || 'Susun DRAFT EXPERTISE berdasarkan analisis study dan keputusan yang sudah saya sampaikan dalam percakapan. Ikuti template Settings. Jangan menetapkan bagian yang masih konflik sebagai final; tandai yang masih memerlukan keputusan saya.', { scope:'study' }); });
if (els.btnClearAiChat) els.btnClearAiChat.addEventListener('click', clearActiveAiChat);
if (els.btnCopyAiAnswer) els.btnCopyAiAnswer.addEventListener('click', copyLastAiAnswer);
if (els.btnSaveAiDraft) els.btnSaveAiDraft.addEventListener('click', saveLastAiAnswerAsDraft);
if (els.btnAiEditReport) els.btnAiEditReport.addEventListener('click', () => runAiReportEdit());
if (els.btnAiQuickClean) els.btnAiQuickClean.addEventListener('click', () => runAiReportEdit('Rapikan format, ejaan, dan bahasa laporan. Pertahankan semua informasi klinis dan temuan yang sudah tertulis.'));
if (els.btnAiQuickImpression) els.btnAiQuickImpression.addEventListener('click', () => runAiReportEdit('Buat atau perbaiki bagian KESIMPULAN dari teks yang ada. Jangan menambahkan temuan baru yang tidak tertulis.'));
if (els.btnAiQuickLanguage) els.btnAiQuickLanguage.addEventListener('click', () => runAiReportEdit('Perbaiki bahasa radiologi, istilah medis, tanda baca, dan hilangkan markdown/tanda **. Pertahankan isi laporan.'));
if (els.btnAi) els.btnAi.addEventListener('click', toggleAiChatPanel);
if (els.btnCloseAi) els.btnCloseAi.addEventListener('click', closeAiModal);
if (els.aiModal) els.aiModal.addEventListener('click', e => { if (e.target === els.aiModal) closeAiModal(); });
if (els.btnAiSend) els.btnAiSend.addEventListener('click', () => runUnifiedAi());
if (els.btnAiApplyToReport) els.btnAiApplyToReport.addEventListener('click', applyAiAnswerToReport);
if (els.btnAiQuickReport) els.btnAiQuickReport.addEventListener('click', () => { if (els.aiInstructionInput) els.aiInstructionInput.value = 'Buat laporan radiologi dari gambar aktif dan konteks study. Gunakan format penulisan saya, template pemeriksaan bila tersedia, tanpa markdown.'; runUnifiedAi(); });
if (els.btnAiQuickCleanModal) els.btnAiQuickCleanModal.addEventListener('click', () => { if (els.aiInstructionInput) els.aiInstructionInput.value = 'Rapikan dan perbaiki laporan di Word Processing. Pertahankan informasi klinis dan temuan, hilangkan markdown/tanda **, sesuaikan format saya.'; runUnifiedAi(); });
if (els.btnAiQuickLesion) els.btnAiQuickLesion.addEventListener('click', () => { if (els.aiInstructionInput) els.aiInstructionInput.value = 'Tunjukkan lokasi lesi yang dimaksud pada gambar aktif. Jelaskan lesinya dan berikan marker bila lokasi cukup yakin.'; runUnifiedAi(); });
if (els.aiInstructionInput) els.aiInstructionInput.addEventListener('keydown', e => { e.stopPropagation(); if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runUnifiedAi(); } });
initReportPanelControls();
document.addEventListener('keydown', handleSaveAutotextShortcut, true);
if (els.reportEditor) {
  ensureReportEditorReady();
  els.reportEditor.addEventListener('keydown', e => {
    ensureReportEditorReady();
    if (handleSaveAutotextShortcut(e)) return;
    if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'F3') {
      if (expandTypedAutotextKeyword()) e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && els.autotextPopup && !els.autotextPopup.hidden) {
      if (expandTypedAutotextKeyword()) e.preventDefault();
      return;
    }
    if (e.key === 'Escape') hideAutotextPopup();
  });
  els.reportEditor.addEventListener('input', () => { refreshAutotextPopup(); rememberReportSelection(); });
  els.reportEditor.addEventListener('select', () => setTimeout(rememberReportSelection, 0));
  els.reportEditor.addEventListener('keyup', e => { if (!['Enter', 'Escape', 'F3', 'F4'].includes(e.key)) refreshAutotextPopup(); setTimeout(rememberReportSelection, 0); });
  els.reportEditor.addEventListener('mouseup', () => setTimeout(rememberReportSelection, 0));
  els.reportEditor.addEventListener('mousedown', e => { e.stopPropagation(); ensureReportEditorReady(); });
  els.reportEditor.addEventListener('click', () => { ensureReportEditorReady(); els.reportEditor.focus(); refreshAutotextPopup(); setTimeout(rememberReportSelection, 0); });
  els.reportEditor.addEventListener('blur', () => setTimeout(hideAutotextPopup, 120));
}
if (els.aiReportEditInstruction) {
  ensureAiReportEditInputReady();
  const keepAiInputReady = e => {
    ensureAiReportEditInputReady();
    hideAutotextPopup();
    e.stopPropagation();
  };
  els.aiReportEditInstruction.addEventListener('mousedown', keepAiInputReady);
  els.aiReportEditInstruction.addEventListener('click', e => { keepAiInputReady(e); els.aiReportEditInstruction.focus(); });
  els.aiReportEditInstruction.addEventListener('focus', () => { ensureAiReportEditInputReady(); hideAutotextPopup(); });
  els.aiReportEditInstruction.addEventListener('keydown', e => { ensureAiReportEditInputReady(); e.stopPropagation(); });
  els.aiReportEditInstruction.addEventListener('input', e => { ensureAiReportEditInputReady(); e.stopPropagation(); });
}
document.addEventListener('selectionchange', () => { if (document.activeElement === els.reportEditor || isNodeInsideReportEditor(window.getSelection()?.anchorNode)) setTimeout(rememberReportSelection, 0); });
if (els.btnReadingFullscreen) els.btnReadingFullscreen.addEventListener('click', () => toggleReadingFullscreen());
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && state.readingFullscreen) { state.readingFullscreen = false; applyReadingFullscreenState(); }
});
// Floating menus can escape toolbar overflow (menus are portaled into body).
const wlButton=document.getElementById('btnWlPresetMenu'), captureButton=document.getElementById('btnCaptureMenu');
wlButton.addEventListener('click',e=>{e.stopPropagation();renderWlPresets();toggleToolbarMenu(document.getElementById('wlPresetMenu'),wlButton);});
captureButton.addEventListener('click',e=>{e.stopPropagation();toggleToolbarMenu(document.getElementById('captureMenu'),captureButton);});
document.getElementById('btnCapture').addEventListener('click',captureActiveImage);
document.getElementById('btnAddWlPreset').addEventListener('click',()=>openWlPresetDialog());
document.getElementById('wlPresetCancel').addEventListener('click',closeWlPresetDialog);
document.getElementById('wlPresetSave').addEventListener('click',persistWlPreset);
document.getElementById('wlPresetDialog').addEventListener('click',e=>{if(e.target.id==='wlPresetDialog')closeWlPresetDialog();});
document.getElementById('captureMenu').addEventListener('click',e=>{const action=e.target.closest('[data-capture]')?.dataset.capture;if(action)handleCaptureMenu(action);});
document.getElementById('captureImportInput').addEventListener('change',e=>{const file=e.target.files?.[0]; if(!file)return; if(!['image/png','image/jpeg'].includes(file.type)){alert('Hanya JPG dan PNG yang didukung.'); e.target.value='';return;} const reader=new FileReader(); reader.onload=()=>openCapturePreview(reader.result,`Imported Capture: ${file.name}`);reader.readAsDataURL(file);e.target.value='';});
document.getElementById('captureClosePreview').addEventListener('click',()=>document.getElementById('capturePreviewDialog').hidden=true);
document.getElementById('captureSavePng').addEventListener('click',()=>exportCapture('png'));
document.getElementById('captureSaveJpg').addEventListener('click',()=>exportCapture('jpg'));
document.getElementById('capturePreviewDialog').addEventListener('click',e=>{if(e.target.id==='capturePreviewDialog') e.target.hidden=true;});
window.addEventListener('resize',()=>closeViewerToolbarMenus());
window.addEventListener('scroll', e => {
  if (e.target instanceof Element && e.target.closest('.adena-float-menu, .toolbar-popup-menu, .layout-picker-menu')) return;
  closeViewerToolbarMenus();
}, true);
els.btnInvert.addEventListener('click', () => activeVp()?.viewer.toggleInvert());
els.btnReset.addEventListener('click', () => { activeVp()?.viewer.reset(); refreshReferenceLines(activeVp()); });
els.btnEllipsoidVolume.addEventListener('click', showEllipsoidVolumePopup);
els.btnRatio.addEventListener('click', showRatioPopup);
// The Download toolbar button was replaced by the Capture split button.
// The legacy JPG/MP4 export remains available from Capture > Export series and shortcut D.
els.btnCloseVolume.addEventListener('click', closeVolumePopup);
els.btnRecalcVolume.addEventListener('click', resetVolumeLines);
els.btnCopyVolume.addEventListener('click', copyVolumeResult);
els.volumeModal.addEventListener('click', e => { if (e.target === els.volumeModal) closeVolumePopup(); });
els.btnCloseRatio.addEventListener('click', closeRatioPopup);
els.btnCopyRatio.addEventListener('click', copyRatioResult);
els.ratioModal.addEventListener('click', e => { if (e.target === els.ratioModal) closeRatioPopup(); });
if (els.btnCloseDownload) els.btnCloseDownload.addEventListener('click', closeDownloadModal);
if (els.btnStartDownload) els.btnStartDownload.addEventListener('click', runDownloadExport);
if (els.downloadModal) els.downloadModal.addEventListener('click', e => { if (e.target === els.downloadModal) closeDownloadModal(); });
if (els.downloadKind) els.downloadKind.addEventListener('change', updateDownloadModalInfo);
if (els.downloadScope) els.downloadScope.addEventListener('change', updateDownloadModalInfo);
[els.volAP, els.volLL, els.volCC].forEach(input => input.addEventListener('input', updateVolumeResult));
// Window presets use the floating split-button menu.
els.linkSelect.addEventListener('change', e => { state.linkMode = e.target.value; setStatus(state.linkMode === 'same' ? 'Link aktif: viewport dengan plane sama akan sinkron posisi slice relatif.' : 'Link off.'); });
els.btnDeleteMeasurement.addEventListener('click', () => { if (state.contextMeasurement?.id) deleteMeasurement(state.contextMeasurement.id); });
document.addEventListener('click', e => { if (!els.measurementMenu.contains(e.target)) hideMeasurementMenu(); if (!e.target.closest('.toolbar-menu-wrap, .split-control, .toolbar-popup-menu, .layout-picker-menu, .adena-float-menu')) closeViewerToolbarMenus(); });
document.querySelectorAll('.tool').forEach(btn => btn.addEventListener('click', () => {
  activateViewerTool(btn.dataset.tool, btn);
  closeViewerToolbarMenus();
}));
if (els.btnMeasurementMenu) els.btnMeasurementMenu.addEventListener('click', e => { e.stopPropagation(); toggleToolbarMenu(els.measurementToolMenu, els.btnMeasurementMenu); });
function updateLayoutGridHighlight(rows, cols) {
  if (!els.layoutGridPicker) return;
  els.layoutGridPicker.querySelectorAll('.layout-grid-cell').forEach(cell => {
    const r = Number(cell.dataset.row || 0);
    const c = Number(cell.dataset.col || 0);
    cell.classList.toggle('selected', r <= rows && c <= cols);
  });
  if (els.layoutGridPreview) els.layoutGridPreview.textContent = `${rows} × ${cols}`;
}
if (els.btnLayoutPicker) els.btnLayoutPicker.addEventListener('click', e => {
  e.stopPropagation();
  toggleToolbarMenu(els.layoutPickerMenu, els.btnLayoutPicker);
  const m = String(state.layout).match(/^(\d)x(\d)$/);
  updateLayoutGridHighlight(m ? Number(m[1]) : 1, m ? Number(m[2]) : 1);
});
if (els.layoutGridPicker) {
  els.layoutGridPicker.addEventListener('mouseover', e => {
    const cell = e.target.closest('.layout-grid-cell');
    if (cell) updateLayoutGridHighlight(Number(cell.dataset.row), Number(cell.dataset.col));
  });
  els.layoutGridPicker.addEventListener('click', e => {
    const cell = e.target.closest('.layout-grid-cell');
    if (!cell) return;
    applyLayout(`${cell.dataset.row}x${cell.dataset.col}`);
    closeViewerToolbarMenus();
  });
}
document.querySelectorAll('[data-layout]').forEach(btn => btn.addEventListener('click', () => { applyLayout(btn.dataset.layout); closeViewerToolbarMenus(); }));
document.querySelectorAll('.nav-item').forEach(btn => btn.addEventListener('click', () => navigateTo(btn.dataset.page)));
document.addEventListener('keydown', e => {
  const tag = String(e.target?.tagName || '').toLowerCase();
  const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
  if (!isTyping && activePage() === 'database' && (e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); selectAllVisiblePatients(); return; }
  if (!isTyping && (e.key === 'v' || e.key === 'V')) { e.preventDefault(); showEllipsoidVolumePopup(); return; }
  if (!isTyping && e.shiftKey && (e.key === 'r' || e.key === 'R')) { e.preventDefault(); showRatioPopup(); return; }
  if (e.key === 'Escape') { closeViewerToolbarMenus(); closeWlPresetDialog(); document.getElementById('capturePreviewDialog').hidden=true; closeVolumePopup(); closeRatioPopup(); closeDownloadModal(); closeCardiacPhaseModal(); hideMeasurementMenu(); if (state.readingFullscreen) toggleReadingFullscreen(false); }
  if (isTyping) return;
  if (e.key === 'F11') { e.preventDefault(); toggleReadingFullscreen(); return; }
  if (e.key === 'w' || e.key === 'W') document.querySelector('[data-tool="window"]').click();
  if (e.key === 'p' || e.key === 'P') document.querySelector('[data-tool="pan"]').click();
  if (e.key === 'l' || e.key === 'L') document.querySelector('[data-tool="length"]').click();
  if (e.key === 'c' || e.key === 'C') document.querySelector('[data-tool="cobb"]').click();
  if (e.key === 'h' || e.key === 'H') document.querySelector('[data-tool="circle-hu"]').click();
  if (e.key === 'r' || e.key === 'R') els.btnReset.click();
  if (e.key === 'i' || e.key === 'I') els.btnInvert.click();
  if (e.key === 'd' || e.key === 'D') { openDownloadModal(); return; }
  const presetKeys = { '1':'custom', '2':'soft', '3':'lung', '4':'bone', '5':'brain', '6':'abdomen', '7':'mediastinum' };
  if (presetKeys[e.key]) { applyWindowPreset(presetKeys[e.key]); return; }
  if (e.key === 'a' || e.key === 'A') { applyLayout('acs'); return; }
  if (e.key === 'Delete' && state.contextMeasurement?.id) deleteMeasurement(state.contextMeasurement.id);
});

applyLayout('2x2');
applySeriesPanelState();
loadAutotextList().catch(err => setStatus(err.message));
loadAiSettings().catch(err => setStatus(err.message));
ensureReportEditorReady();
refreshAll().catch(err => setStatus(err.message));

const mprWorkflowStep = document.querySelector('[data-workflow-step="mpr"]');
if (mprWorkflowStep) mprWorkflowStep.addEventListener('click', () => {
  if (!mprWorkflowStep.disabled) buildTrueMpr();
});
if (els.btnCardiacMpr) els.btnCardiacMpr.addEventListener('click', buildTrueMpr);


// Unified workstation: independent, persistent worklist sizing and straightforward bulk actions.
(function initializeUnifiedWorkstation() {
  const search = document.getElementById('globalSearch');
  const searchSlot = document.querySelector('.worklist-search-area');
  if (search && searchSlot) {
    searchSlot.appendChild(search);
    // Select the entire query on click, without interfering with drag/keyboard selection.
    search.addEventListener('click', () => search.select());
  }
  const topActions = document.querySelector('.top-actions');
  const controls = document.querySelector('.database-controls');
  if (topActions && controls) { topActions.classList.remove('is-hidden'); document.querySelector('.worklist-heading').insertAdjacentElement('afterend', topActions); }
  $('aiExecutionMode').addEventListener('change', updateAiChatContext);
  $('btnTabChat').addEventListener('click', () => navigateTo('ai'));
  $('btnTabDraft').addEventListener('click', () => navigateTo('report'));
  $('btnTabTemplate').addEventListener('click', () => { navigateTo('setting'); els.aiTemplateInput?.scrollIntoView({block:'center'}); els.aiTemplateInput?.focus(); });
  $('btnDetailViewer').addEventListener('click', () => navigateTo('viewer'));
  $('btnDetailReport').addEventListener('click', () => navigateTo('report'));
  $('btnDetailExport').addEventListener('click', () => openDownloadModal());
  $('studyPicker').addEventListener('change', async () => {
    const study = state.studies.find(x => String(x.id) === $('studyPicker').value);
    if (!study || !maySwitchStudy()) { updateActiveStudyIdentity(); return; }
    state.studyOpening = true;
    try { await selectStudy(study); } catch(error) { setStatus(error.message); } finally { state.studyOpening = false; }
  });
  if (els.reportEditor) els.reportEditor.disabled = true;
  const all = document.getElementById('worklistSelectAll');
  if (all) all.addEventListener('click', () => toggleAllVisiblePatients(filterPatients()));
  const statusFilter = document.getElementById('patientReadFilter');
  if (statusFilter) statusFilter.addEventListener('change', () => { state.patientReadFilter = statusFilter.value; renderPatientsTable(filterPatients()); });
  const layout = document.getElementById('workstationLayout');
  const grip = document.getElementById('worklistResizeHandle');
  const hide = document.getElementById('btnCollapseWorklist');
  const saved = Number(localStorage.getItem('adena.worklistWidth'));
  const setWidth = width => { const next = Math.min(620, Math.max(280, width)); layout.style.setProperty('--worklist-width', `${next}px`); localStorage.setItem('adena.worklistWidth', String(next)); refreshViewerAfterPanelChange(100); };
  if (Number.isFinite(saved) && saved >= 280) setWidth(saved);
  if (grip && layout) {
    grip.addEventListener('pointerdown', event => {
      if (layout.classList.contains('worklist-collapsed')) return;
      event.preventDefault(); grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove', event => {
      if (!grip.hasPointerCapture(event.pointerId)) return;
      const left = layout.getBoundingClientRect().left;
      setWidth(event.clientX - left - 4);
    });
    grip.addEventListener('keydown', event => { if (!['ArrowLeft','ArrowRight'].includes(event.key)) return; event.preventDefault(); setWidth((document.getElementById('patientWorklist')?.getBoundingClientRect().width || 400) + (event.key === 'ArrowLeft' ? -20 : 20)); });
  }
  if (hide && layout) hide.addEventListener('click', () => {
    const collapsed = layout.classList.toggle('worklist-collapsed');
    hide.textContent = collapsed ? '❯❯' : '❮❮';
    hide.title = collapsed ? 'Tampilkan daftar pasien' : 'Sembunyikan daftar pasien';
    refreshViewerAfterPanelChange();
  });
  // The normal study selection pipeline remains unchanged; refresh the banner after selection.
  document.addEventListener('click', event => {
    if (event.target.closest('.worklist-patient-row')) setTimeout(updateActiveStudyIdentity, 250);
  });
  setTimeout(() => { renderPatientsTable(filterPatients()); updateActiveStudyIdentity(); }, 400);
})();
