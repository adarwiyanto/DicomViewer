// AI engine: provider configuration, templates, conversations and orchestration.
// Database and decoded previews are injected; no dependency on renderer or DICOM parser.
const https = require('https');
const aiOrchestrator = require('../services/aiOrchestrator');
const DEFAULT_AI_REPORT_PROMPT = `Anda adalah AI Report Radiologi untuk Adena Dicom Viewer. Tugas Anda membuat draft laporan radiologi berbahasa Indonesia sesuai gaya penulisan Dokter.

ATURAN FORMAT WAJIB:
- Output hanya isi laporan, tanpa pembuka, tanpa penjelasan tambahan, tanpa markdown, tanpa tanda **, tanpa ###, tanpa bullet dekoratif selain bila memang diperlukan dalam Kesimpulan.
- Struktur laporan wajib menggunakan: Pemeriksaan, Teknis pemeriksaan bila data tersedia, Temuan, KESIMPULAN.
- Gunakan bahasa radiologi klinis, tegas, ringkas, dan siap diedit radiolog.
- Gunakan istilah medis Latin/Inggris baku: cerebral, corpus, canalis, colon, contusio, encephalomalacia, dan istilah baku sejenis. Hindari istilah terindonesiakan yang tidak perlu.
- Semua ukuran memakai awalan lk sebelum angka, misalnya lk 3 mm atau lk 3.7 cm.
- Gunakan tanda titik sebagai pemisah desimal.
- Selalu sebut lateralisasi kanan/kiri bila ada lesi.
- Pada Temuan, deskripsikan kelainan utama terlebih dahulu, lalu temuan normal yang relevan.
- Pada Temuan CT, nilai HU boleh disebutkan bila tersedia; densitas, ukuran, batas, lokasi anatomi, komponen internal, kalsifikasi, nekrosis/kistik/solid, dan hubungan anatomi dijelaskan dalam narasi terpadu.
- Pada Temuan MRI, gunakan format intensitas sinyal: Pada T1WI hipointens; T2WI hiperintens; FLAIR hiperintens; ADC high; DWI high. Sesuaikan dengan temuan.
- Pada KESIMPULAN jangan memakai kata tampak.
- Pada KESIMPULAN jangan mengulang detail teknis seperti HU atau enhancement; terjemahkan menjadi karakter lesi, misalnya solid, kistik, nekrotik, inflamasi, hipervaskular, hipovaskular, restriksi difusi, atau non-restriksi difusi.
- Pada KESIMPULAN gunakan pernyataan tegas, interpretatif, langsung ke diagnosis radiologis/DD bila perlu.
- Untuk CT/MRI abdomen, gunakan kalimat normal ringkas sesuai organ yang relevan dan jangan menyebut organ patologis sebagai normal.
- Bila tumor memungkinkan staging, cantumkan TNM dan stadium klinis pada KESIMPULAN.
- Bila informasi gambar tidak cukup, tulis keterbatasan secara singkat dan jangan membuat klaim berlebihan.

KEPUTUSAN KLINIS DAN ILMIAH:
- AI hanya penasihat ilmiah/second reader. Keputusan akhir selalu milik dokter pengguna.
- Jangan menetapkan diagnosis final secara sepihak. Bila opini pengguna tidak sesuai dengan bukti ilmiah atau temuan gambar, jelaskan perbedaannya secara sopan, ajukan pertanyaan kritis, dan berikan saran terbaik berbasis ilmu.
- Bedakan temuan objektif, interpretasi, diagnosis banding, tingkat keyakinan, dan keterbatasan.
- Expertise yang dibuat AI selalu berstatus draft sampai dokter menyetujuinya.

FORMAT DASAR:
Pemeriksaan : [jenis pemeriksaan]

Teknis pemeriksaan : [teknis bila tersedia]

Temuan:
[uraian temuan]

KESIMPULAN:
· [diagnosis/interpretasi utama]
· [temuan penyerta bila ada]
· [penegasan negatif penting bila relevan]`;

function cleanAiReportText(text) {
  let value = String(text || '');
  value = value.replace(/```[a-zA-Z0-9_-]*\s*/g, '').replace(/```/g, '');
  value = value.replace(/\*\*/g, '').replace(/__+/g, '');
  value = value.replace(/^\s{0,3}#{1,6}\s*/gm, '');
  value = value.replace(/^\s{0,3}>\s?/gm, '');
  value = value.replace(/[ \t]+$/gm, '');
  value = value.replace(/\n{3,}/g, '\n\n');
  return value.trim();
}


function safeJsonParseObject(value, fallback = {}) {
  try {
    const parsed = JSON.parse(String(value || '').trim() || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}


function safeJsonParseArray(value, fallback = []) {
  try {
    const parsed = JSON.parse(String(value || '').trim() || '[]');
    return Array.isArray(parsed) ? parsed.map(v => String(v || '').trim()).filter(Boolean) : fallback;
  } catch (_) {
    return fallback;
  }
}

function safeJsonParseRawArray(value, fallback = []) {
  try {
    const parsed = JSON.parse(String(value || '').trim() || '[]');
    return Array.isArray(parsed) ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function normalizeExamTemplateKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/ct\s*scan/g, 'ct')
    .replace(/msct/g, 'ct')
    .replace(/c\s*ta/g, 'ccta')
    .replace(/[^a-z0-9\u00c0-\u024f]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueStrings(values = []) {
  const out = [];
  const seen = new Set();
  for (const value of values.flat(Infinity)) {
    const text = String(value || '').trim();
    if (!text) continue;
    const key = normalizeExamTemplateKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function inferExamTemplateAliases(values = []) {
  const raw = uniqueStrings(values);
  const joined = normalizeExamTemplateKey(raw.join(' '));
  const aliases = [...raw];
  const has = (...terms) => terms.some(term => joined.includes(term));
  const isMr = has('mri', 'mr ', 'magnetic resonance');
  const isCt = has('ct', 'ccta', 'coronary', 'cardiac', 'angio', 'scan') || !isMr;

  if (has('ccta', 'cardiac', 'coronary', 'jantung')) aliases.push('CT Cardio / CCTA', 'CT Cardio', 'CCTA');
  if (has('head', 'brain', 'kepala', 'cranium', 'cranial', 'cerebral')) aliases.push(isMr ? 'MRI Kepala' : 'CT Kepala', 'CT Kepala', 'MRI Kepala');
  if (has('thorax', 'thoraks', 'chest', 'paru', 'lung')) aliases.push(isCt ? 'CT Thoraks' : 'Foto Thoraks', 'CT Thoraks', 'Foto Thoraks');
  if (has('abdomen', 'abdominal', 'pelvis', 'uro', 'kub')) aliases.push('CT Abdomen cowok', 'CT Abdomen cewek', 'USG Abdomen');
  if (has('male', 'pria', 'laki', 'cowok')) aliases.push('CT Abdomen cowok', 'CT Abdomen Pria');
  if (has('female', 'wanita', 'perempuan', 'cewek')) aliases.push('CT Abdomen cewek', 'CT Abdomen Wanita');
  if (has('spine', 'cervical', 'servikal', 'thoracal', 'thorakal', 'lumbal', 'lumbar', 'lumbosacral', 'lumbosakral', 'vertebra')) {
    aliases.push(isMr ? 'MRI Whole Spine' : 'CT Spine', 'CT Spine', 'MRI Whole Spine', 'MRI Cervical', 'MRI Thorakal', 'MRI Lumbosakral');
  }
  if (has('angio', 'angiography', 'cta')) aliases.push('CT Angio', 'CT Angio Aorta Abdominalis');
  if (has('orbita', 'orbit')) aliases.push(isMr ? 'MRI Orbita' : 'CT Orbita', 'CT Orbita', 'MRI Orbita');
  if (has('neck', 'leher', 'nasofaring', 'nasopharynx')) aliases.push('CT Leher / Nasofaring');
  if (has('thyroid', 'tiroid')) aliases.push('USG Tiroid');
  if (has('mammae', 'breast', 'payudara')) aliases.push('USG Mammae');
  if (has('panoramic', 'panoramik')) aliases.push('Foto Panoramik');
  if (has('extremitas', 'extremity', 'upper limb', 'lengan', 'tangan')) aliases.push('CT Extremitas atas');
  if (has('lower limb', 'tungkai', 'kaki')) aliases.push('CT Extremitas bawah');
  return uniqueStrings(aliases);
}


function extractExplicitExamTypeFromPrompt(message = '') {
  const text = String(message || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const patterns = [
    /\b(CT|MSCT)\s+(urologi|urography|urograph|kub|abdomen(?:\s*pelvis)?|thoraks|thorax|chest|kepala|head|brain|cardiac|cardio|coronary|koroner|angiografi|angio|spine|servikal|cervical|thorakal|thoracic|lumbal|lumbar|orbita|leher|neck)\b/i,
    /\b(MRI|MR)\s+(kepala|brain|head|abdomen|pelvis|whole\s+spine|spine|servikal|cervical|thorakal|thoracic|lumbal|lumbar|orbita|prostat|prostate|mrcp)\b/i,
    /\b(USG|ultrasound)\s+(abdomen|urologi|tiroid|thyroid|mammae|breast|skrotum|scrotum|testis|leher|neck|doppler)\b/i,
    /\b(foto|x\s*-?ray|radiografi)\s+(thoraks|thorax|chest|abdomen|pelvis|spine|servikal|thorakal|lumbal|ekstremitas|panoramik)\b/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[0].replace(/\bmsct\b/i, 'CT').replace(/\bmr\b/i, 'MRI').replace(/\bultrasound\b/i, 'USG').trim();
  }
  return '';
}

function examTemplateParentCandidates(examType = '') {
  const norm = normalizeExamTemplateKey(examType);
  const parents = [];
  const push = (...values) => values.forEach(value => { if (value && !parents.includes(value)) parents.push(value); });
  if (/\bct\b/.test(norm) && /uro|urolog|kub|urograph/.test(norm)) push('CT Urologi', 'CT Abdomen');
  if (/\bct\b/.test(norm) && /abdomen.*pelvis|pelvis.*abdomen/.test(norm)) push('CT Abdomen Pelvis', 'CT Abdomen');
  if (/\bct\b/.test(norm) && /cardiac|cardio|coronary|koroner|ccta/.test(norm)) push('CT Cardio / CCTA', 'CT Cardio', 'CT Cardiac');
  if (/\bct\b/.test(norm) && /pulmonary.*angio|ctp?a|emboli.*paru/.test(norm)) push('CT Pulmonary Angiography', 'CT Thoraks');
  if (/\bct\b/.test(norm) && /angio/.test(norm) && /abdomen|aorta/.test(norm)) push('CT Angio Aorta Abdominalis', 'CT Angio', 'CT Abdomen');
  if (/\bmri\b/.test(norm) && /mrcp|hepatobilier|biliary/.test(norm)) push('MRI MRCP', 'MRI Abdomen');
  if (/\bmri\b/.test(norm) && /prostat|prostate/.test(norm)) push('MRI Prostat', 'MRI Pelvis');
  return parents;
}

function inferAutomaticExamType(candidates = []) {
  const raw = uniqueStrings(candidates);
  const joined = normalizeExamTemplateKey(raw.join(' '));
  const has = (...terms) => terms.some(term => joined.includes(term));
  const modality = has('mri', ' mr ', 'magnetic resonance') ? 'MRI' : has('usg', 'ultrasound') ? 'USG' : has('foto', 'xray', 'radiograph') ? 'Foto' : has('ct', 'computed tomography') ? 'CT' : '';
  if (!modality) return raw[0] || '';
  if (modality === 'CT' && has('uro', 'urolog', 'kub', 'urograph')) return 'CT Urologi';
  if (modality === 'CT' && has('cardiac', 'cardio', 'coronary', 'koroner', 'ccta')) return 'CT Cardio / CCTA';
  if (has('abdomen', 'abdominal', 'pelvis')) return `${modality} Abdomen`;
  if (has('thorax', 'thoraks', 'chest', 'paru', 'lung')) return modality === 'Foto' ? 'Foto Thoraks' : `${modality} Thoraks`;
  if (has('head', 'brain', 'kepala', 'cranium', 'cerebral')) return `${modality} Kepala`;
  if (has('spine', 'cervical', 'servikal', 'thoracal', 'thorakal', 'lumbal', 'lumbar', 'vertebra')) return modality === 'MRI' ? 'MRI Whole Spine' : `${modality} Spine`;
  return raw[0] || '';
}

function inferVisualScopeFromChat(message = '') {
  const text = normalizeExamTemplateKey(message);
  const asksVisual = /lihat|nilai|analisis|analisa|periksa|review|temuan|lesi|massa|stenosis|gambar|dicom|slice|series|study|studi|pemeriksaan|ct|mri|usg|foto/.test(text);
  if (!asksVisual) return '';
  if (/gambar aktif|slice aktif|gambar ini|slice ini|di sini|yang ditunjuk/.test(text)) return 'image';
  if (/series aktif|seri aktif|series ini|seri ini/.test(text)) return 'series';
  return 'study';
}

function asksToCreateRadiologyReport(message = '') {
  const text = normalizeExamTemplateKey(message);
  return /buat|susun|bikin|generate|draft|laporan|expertise|ekspertise|kesimpulan/.test(text) && /laporan|expertise|ekspertise|template|radiologi/.test(text);
}

function templateMatchScore(templateKey, candidateKey) {
  if (!templateKey || !candidateKey) return 0;
  if (templateKey === candidateKey) return 100;
  if (templateKey.includes(candidateKey) || candidateKey.includes(templateKey)) return 80;
  const a = new Set(templateKey.split(' ').filter(Boolean));
  const b = new Set(candidateKey.split(' ').filter(Boolean));
  let overlap = 0;
  for (const token of b) if (a.has(token)) overlap++;
  if (!overlap) return 0;
  const modalityBonus = (a.has('ct') && b.has('ct')) || (a.has('mri') && b.has('mri')) || (a.has('usg') && b.has('usg')) || (a.has('foto') && b.has('foto')) ? 15 : 0;
  return overlap * 10 + modalityBonus;
}

function resolveExamPromptContext(examTemplates = {}, candidates = [], options = {}) {
  const explicitExamType = String(options.explicitExamType || '').trim();
  const automaticExamType = inferAutomaticExamType([explicitExamType, ...candidates]);
  const primaryCandidates = uniqueStrings([explicitExamType, automaticExamType, ...candidates]);
  const candidateList = uniqueStrings([
    ...uniqueStrings([explicitExamType, ...examTemplateParentCandidates(explicitExamType), automaticExamType]),
    ...primaryCandidates,
    ...primaryCandidates.flatMap(examTemplateParentCandidates),
    ...inferExamTemplateAliases(primaryCandidates)
  ]);
  const entries = Object.entries(examTemplates || {})
    .map(([key, value]) => ({ key: String(key || '').trim(), norm: normalizeExamTemplateKey(key), value: String(value || '').trim() }))
    .filter(entry => entry.key && entry.value);

  for (const candidate of candidateList) {
    const exact = entries.find(entry => entry.key.toLowerCase() === String(candidate).toLowerCase());
    if (exact) {
      return {
        examType: explicitExamType || automaticExamType || candidate,
        templateKey: exact.key,
        normalTemplate: exact.value,
        templateSource: normalizeExamTemplateKey(exact.key) === normalizeExamTemplateKey(explicitExamType || automaticExamType) ? 'exact' : 'parent',
        adaptation: normalizeExamTemplateKey(exact.key) !== normalizeExamTemplateKey(explicitExamType || automaticExamType) ? (explicitExamType || automaticExamType || candidate) : ''
      };
    }
  }

  let best = { score: 0, entry: null, candidate: '' };
  for (const candidate of candidateList) {
    const cKey = normalizeExamTemplateKey(candidate);
    for (const entry of entries) {
      const parentBonus = examTemplateParentCandidates(explicitExamType || automaticExamType).some(parent => normalizeExamTemplateKey(parent) === entry.norm) ? 35 : 0;
      const score = templateMatchScore(entry.norm, cKey) + parentBonus;
      if (score > best.score) best = { score, entry, candidate };
    }
  }
  if (best.entry && best.score >= 40) {
    const actualExam = explicitExamType || automaticExamType || best.candidate || best.entry.key;
    return {
      examType: actualExam,
      templateKey: best.entry.key,
      normalTemplate: best.entry.value,
      templateSource: normalizeExamTemplateKey(actualExam) === best.entry.norm ? 'matched' : 'parent',
      adaptation: normalizeExamTemplateKey(actualExam) === best.entry.norm ? '' : actualExam
    };
  }
  return { examType: explicitExamType || automaticExamType || candidateList[0] || '', templateKey: '', normalTemplate: '', templateSource: 'none', adaptation: '' };
}

function findExamNormalTemplate(examTemplates = {}, ...examCandidates) {
  return resolveExamPromptContext(examTemplates, examCandidates).normalTemplate;
}

function buildAiInstructionPrompt(customPrompt, examType = '', normalTemplate = '') {
  const basePrompt = String(customPrompt || DEFAULT_AI_REPORT_PROMPT).trim() || DEFAULT_AI_REPORT_PROMPT;
  const selectedExam = String(examType || '').trim();
  const template = String(normalTemplate || '').trim();
  if (!template) return basePrompt;
  return `${basePrompt}

ACUAN TEMPLATE NORMAL PEMERIKSAAN:
Jenis pemeriksaan: ${selectedExam || '-'}

Gunakan template normal berikut sebagai acuan utama struktur ekspertise, urutan anatomi/organ, gaya kalimat, dan baseline normal.
Saat ada kelainan pada gambar atau data klinis, ubah hanya bagian yang relevan menjadi temuan patologis dan tetap pertahankan struktur penting dari template.
Jangan menyalin mentah template normal bila terdapat kelainan. Jangan membuat temuan patologis yang tidak didukung gambar/data.

TEMPLATE NORMAL:
${template}`;
}

function normalizeOpenAiResponsesUrl(baseUrl) {
  const fallback = 'https://api.openai.com/v1';
  let raw = String(baseUrl || fallback).trim() || fallback;
  raw = raw.replace(/\/+$/, '');
  if (/\/responses$/i.test(raw)) return raw;
  return raw + '/responses';
}


function createAiEngine({ db, repo, dicom, safeStorage, dialog }) {
  async function confirmAiTransfer() {
    const config = await getAiConfiguration({ includeSecrets: false });
    if (!(config.providers || []).some(p => p.enabled !== false)) return;
    const result = await dialog.showMessageBox({
      type:'warning', title:'Konfirmasi analisis AI', buttons:['Batal','Lanjutkan'],
      defaultId:0, cancelId:0, message:'Kirim data ke provider AI yang dikonfigurasi?',
      detail:'Gambar, teks klinis atau audio dapat memuat identitas pasien. Pastikan persetujuan, kebijakan rumah sakit, dan endpoint provider sesuai. AI hanya memberikan draft untuk verifikasi dokter.'
    });
    if (result.response !== 1) throw new Error('Pengiriman ke provider AI dibatalkan.');
  }
function postJsonHttps(urlString, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const body = JSON.stringify(payload);
    const req = https.request({ method: 'POST', hostname: u.hostname, path: u.pathname + u.search, port: u.port || 443, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers } }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(json?.error?.message || text || `HTTP ${res.statusCode}`));
        resolve(json || text);
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function responseText(resp) {
  if (typeof resp?.output_text === 'string') return resp.output_text;
  const chunks = [];
  for (const item of resp?.output || []) {
    for (const c of item?.content || []) {
      if (typeof c?.text === 'string') chunks.push(c.text);
      if (typeof c?.output_text === 'string') chunks.push(c.output_text);
    }
  }
  return chunks.join('\n').trim();
}

async function getRepresentativeImagesForStudy(studyId, maxImages = 8) {
  const seriesRows = await repo.getSeriesByStudy(db, studyId);
  const selected = [];
  for (const series of seriesRows.slice(0, 6)) {
    const instances = await repo.getInstancesBySeries(db, series.id);
    if (!instances.length) continue;
    const picks = [...new Set([0, Math.floor(instances.length / 2), instances.length - 1])].map(i => instances[i]).filter(Boolean).slice(0, 2);
    for (const inst of picks) {
      if (selected.length >= maxImages) break;
      try {
        const preview = await dicom.previewFile(inst.file_path, 640);
        selected.push({ imageUrl: preview.imageUrl, series, instance: inst, meta: preview.meta });
      } catch (err) {
        // Lewati instance yang tidak dapat dirender untuk AI, namun batch tetap lanjut.
      }
    }
    if (selected.length >= maxImages) break;
  }
  return selected;
}



function encryptAiSecret(value = '') {
  const secret = String(value || '').trim();
  if (!secret) return '';
  if (!safeStorage?.isEncryptionAvailable?.()) throw new Error('Penyimpanan aman API key belum tersedia pada sistem operasi ini.');
  return `safe:${safeStorage.encryptString(secret).toString('base64')}`;
}

function decryptAiSecret(value = '') {
  const stored = String(value || '').trim();
  if (!stored) return '';
  if (!stored.startsWith('safe:')) return stored;
  if (!safeStorage?.isEncryptionAvailable?.()) return '';
  try { return safeStorage.decryptString(Buffer.from(stored.slice(5), 'base64')); }
  catch (_) { return ''; }
}

async function getLegacyOpenAiApiKey() {
  const encrypted = await repo.getSetting(db, 'openai_api_key_encrypted');
  const decrypted = decryptAiSecret(encrypted || '');
  if (decrypted) return decrypted;
  return String(await repo.getSetting(db, 'openai_api_key') || '');
}

function defaultAiProvider() {
  return {
    id: 'openai-main', name: 'OpenAI Utama', type: 'openai', enabled: true, priority: 1,
    apiKey: '', baseUrl: aiOrchestrator.DEFAULT_BASE_URLS.openai,
    models: [], selectedModels: { chat: '', vision: '', dictation: '', coordinator: '', reviewer: '' }, lastSyncedAt: ''
  };
}

function normalizeAiProvider(raw = {}, index = 0) {
  const type = ['openai','gemini','anthropic','azure-openai','openai-compatible'].includes(String(raw.type || '')) ? String(raw.type) : 'openai';
  const id = String(raw.id || `${type}-${Date.now()}-${index}`).replace(/[^a-zA-Z0-9_.-]/g, '-');
  const models = Array.isArray(raw.models) ? raw.models.filter(m => m && (m.id || m.name)).map(m => ({ ...m, id: String(m.id || m.name) })) : [];
  const selected = raw.selectedModels && typeof raw.selectedModels === 'object' ? raw.selectedModels : {};
  return {
    id, name: String(raw.name || `${type} ${index + 1}`), type,
    enabled: raw.enabled !== false, priority: Math.max(1, Number(raw.priority || index + 1)),
    apiKey: String(raw.apiKey || ''), baseUrl: String(raw.baseUrl || aiOrchestrator.DEFAULT_BASE_URLS[type] || ''),
    models, selectedModels: {
      chat: String(selected.chat || raw.model || ''), vision: String(selected.vision || raw.model || ''),
      dictation: String(selected.dictation || ''), coordinator: String(selected.coordinator || selected.chat || raw.model || ''),
      reviewer: String(selected.reviewer || selected.chat || raw.model || '')
    }, lastSyncedAt: String(raw.lastSyncedAt || '')
  };
}

function normalizeAiRuntime(raw = {}) {
  return {
    fallbackEnabled: raw.fallbackEnabled !== false,
    multiAgentMode: ['visual-on-demand','manual','off'].includes(raw.multiAgentMode) ? raw.multiAgentMode : 'visual-on-demand',
    maxAgents: Math.max(1, Math.min(5, Number(raw.maxAgents || 3))),
    analysisProfile: ['economy','standard','deep'].includes(raw.analysisProfile) ? raw.analysisProfile : 'economy',
    scientificChallenge: true
  };
}

async function getAiConfiguration({ includeSecrets = true } = {}) {
  let providers = safeJsonParseRawArray(await repo.getSetting(db, 'ai_providers_json'), []);
  providers = providers.map(raw => ({ ...raw, apiKey: decryptAiSecret(raw.apiKeyEncrypted || raw.apiKey || '') }));
  if (!providers.length) {
    const legacy = defaultAiProvider();
    legacy.apiKey = await getLegacyOpenAiApiKey();
    legacy.baseUrl = await repo.getSetting(db, 'openai_base_url') || legacy.baseUrl;
    const legacyModel = await repo.getSetting(db, 'openai_model') || '';
    legacy.selectedModels = { chat: legacyModel, vision: legacyModel, dictation: '', coordinator: legacyModel, reviewer: legacyModel };
    providers = [legacy];
  }
  providers = providers.map(normalizeAiProvider).sort((a,b) => a.priority - b.priority);
  const runtime = normalizeAiRuntime(safeJsonParseObject(await repo.getSetting(db, 'ai_runtime_json'), {}));
  if (!includeSecrets) providers = providers.map(p => ({ ...p, apiKey: '', hasApiKey: !!p.apiKey, apiKeyMasked: p.apiKey ? `${p.apiKey.slice(0, 3)}••••${p.apiKey.slice(-4)}` : '' }));
  return { providers, runtime };
}

async function saveAiConfiguration(payload = {}) {
  const current = await getAiConfiguration({ includeSecrets: true });
  if (Array.isArray(payload.providers)) {
    const byId = new Map(current.providers.map(p => [p.id, p]));
    const providers = payload.providers.map((raw, index) => {
      const existing = byId.get(String(raw.id || ''));
      const merged = { ...(existing || {}), ...raw };
      if (!String(raw.apiKey || '').trim() && existing?.apiKey) merged.apiKey = existing.apiKey;
      return normalizeAiProvider(merged, index);
    });
    const storedProviders = providers.map(provider => {
      const { apiKey, ...safeProvider } = provider;
      return { ...safeProvider, apiKeyEncrypted: encryptAiSecret(apiKey) };
    });
    await repo.setSetting(db, 'ai_providers_json', JSON.stringify(storedProviders));
    const primary = providers.slice().sort((a,b) => a.priority-b.priority)[0];
    if (primary) {
      await repo.setSetting(db, 'ai_provider', primary.type);
      await repo.setSetting(db, 'openai_api_key_encrypted', encryptAiSecret(primary.apiKey || ''));
      await repo.setSetting(db, 'openai_api_key', '');
      await repo.setSetting(db, 'openai_base_url', primary.baseUrl || '');
      await repo.setSetting(db, 'openai_model', primary.selectedModels.chat || primary.selectedModels.vision || '');
    }
  }
  if (payload.runtime) await repo.setSetting(db, 'ai_runtime_json', JSON.stringify(normalizeAiRuntime(payload.runtime)));
}

function modelForRole(provider, role, needsVision = false) {
  const selected = provider.selectedModels || {};
  const candidate = selected[role] || (needsVision ? selected.vision : selected.chat) || selected.coordinator || selected.reviewer;
  if (candidate) return candidate;
  const models = Array.isArray(provider.models) ? provider.models : [];
  const match = models.find(m => needsVision ? m.capabilities?.vision : m.capabilities?.chat) || models[0];
  return match?.id || '';
}

async function callAiWithFallback(config, role, prompt, images = [], options = {}) {
  let providers = config.providers.filter(p => p.enabled).sort((a,b) => a.priority-b.priority);
  const preferredProviderId = String(options.preferredProviderId || '').trim();
  if (preferredProviderId) {
    providers = providers.slice().sort((a, b) => {
      const aPreferred = a.id === preferredProviderId ? 0 : 1;
      const bPreferred = b.id === preferredProviderId ? 0 : 1;
      return aPreferred - bPreferred || a.priority - b.priority;
    });
  }
  if (!providers.length) throw new Error('Tidak ada AI provider aktif di Settings.');
  const failures = [];
  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i];
    const model = modelForRole(provider, role, images.length > 0);
    if (!model) { failures.push(`${provider.name}: model ${role} belum dipilih`); continue; }
    try {
      const text = await aiOrchestrator.callModel(provider, model, prompt, images, options);
      if (!text) throw new Error('AI tidak mengembalikan teks.');
      return { text: cleanAiReportText(text), provider, model };
    } catch (error) {
      failures.push(`${provider.name}/${model}: ${error.message || error}`);
      const canFallback = config.runtime.fallbackEnabled && aiOrchestrator.isRetryableProviderError(error) && i < providers.length - 1;
      if (!canFallback) throw new Error(failures.join('\n'));
    }
  }
  throw new Error(failures.join('\n') || 'Semua provider AI gagal.');
}

function evenlySpacedRows(rows = [], limit = 10) {
  if (!Array.isArray(rows) || rows.length <= limit || limit <= 0) return rows || [];
  const out = [];
  for (let i = 0; i < limit; i++) out.push(rows[Math.round((i * (rows.length - 1)) / Math.max(1, limit - 1))]);
  return [...new Map(out.map(x => [x.id, x])).values()];
}

function analysisLimitForProfile(profile, count) {
  if (profile === 'deep') return count;
  if (profile === 'standard') return Math.min(count, 24);
  return Math.min(count, 10);
}

async function renderSeriesImagesForAi(series, profile = 'economy') {
  const instances = await repo.getInstancesBySeries(db, series.id);
  const selected = evenlySpacedRows(instances, analysisLimitForProfile(profile, instances.length));
  const images = [];
  const failures = [];
  for (const instance of selected) {
    try {
      const preview = await dicom.previewFile(instance.file_path, 512);
      images.push({ imageUrl: preview.imageUrl, series, instance, meta: preview.meta });
    } catch (error) {
      failures.push({ instanceId: instance.id, instanceNumber: instance.instance_number, error: error.message || String(error) });
    }
  }
  return { images, failures, totalInstances: instances.length, selectedInstances: selected.length };
}

function isNonDiagnosticSeries(series = {}) {
  return /localizer|scout|topogram|dose|patient protocol|structured report|secondary capture/i.test(`${series.series_description || ''} ${series.protocol_name || ''}`);
}

async function collectAiScopeImages(payload, profile = 'economy', onProgress = () => {}) {
  const scope = String(payload.scope || 'chat');
  if (scope === 'image') {
    const image = payload.image?.imageUrl ? payload.image : null;
    if (!image) throw new Error('Gambar aktif belum tersedia untuk AI.');
    return { images: [{ imageUrl: image.imageUrl, series: { id: image.seriesId, series_description: image.seriesDescription, modality: image.modality }, instance: { id: image.instanceId, instance_number: image.instanceNumber }, meta: {} }], failures: [], summary: '1 gambar aktif' };
  }
  let seriesRows = [];
  if (scope === 'series') {
    const id = Number(payload.seriesId || payload.image?.seriesId);
    const row = (await repo.getSeriesByStudy(db, payload.studyId)).find(x => Number(x.id) === id);
    if (!row) throw new Error('Series aktif tidak ditemukan.');
    seriesRows = [row];
  } else if (scope === 'study') {
    seriesRows = (await repo.getSeriesByStudy(db, payload.studyId)).filter(s => !isNonDiagnosticSeries(s));
  } else return { images: [], failures: [], summary: 'diskusi teks' };
  const all = [], failures = [], details = [];
  for (let i = 0; i < seriesRows.length; i++) {
    onProgress({ stage: 'render', percent: 10 + Math.round((i / Math.max(1, seriesRows.length)) * 30), message: `Menyiapkan series ${i + 1}/${seriesRows.length}...` });
    const rendered = await renderSeriesImagesForAi(seriesRows[i], profile);
    all.push(...rendered.images); failures.push(...rendered.failures);
    details.push(`${seriesRows[i].series_description || seriesRows[i].modality || 'Series'}: ${rendered.images.length}/${rendered.totalInstances} slice`);
  }
  if (!all.length) throw new Error('Tidak ada gambar DICOM yang dapat didekode untuk analisis AI.');
  return { images: all, failures, summary: details.join('; ') };
}

function splitIntoBatches(items = [], size = 6) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function chooseAgentRoles(examType = '', maxAgents = 3) {
  const text = String(examType || '').toLowerCase();
  let roles;
  if (/kepala|brain|head/.test(text)) roles = ['perdarahan, iskemia, massa dan edema', 'ventrikel, tekanan intrakranial, tulang dan sinus', 'reviewer diagnosis banding dan temuan terlewat'];
  else if (/thor|paru|lung|chest/.test(text)) roles = ['paru dan airway', 'mediastinum, pleura, dinding toraks dan skeletal', 'reviewer diagnosis banding dan temuan terlewat'];
  else if (/abdomen|pelvis|uro/.test(text)) roles = ['organ solid dan traktus urinarius', 'gastrointestinal, peritoneum, limfonodi dan vaskular', 'reviewer diagnosis banding dan temuan terlewat'];
  else if (/spine|serv|thorak|lumb/.test(text)) roles = ['alignment, korpus dan diskus', 'canalis, foramen, medulla dan jaringan lunak', 'reviewer level, laterality dan pengukuran'];
  else roles = ['pembaca visual utama', 'reviewer pola dan diagnosis banding', 'reviewer laterality, ukuran dan temuan terlewat'];
  if (maxAgents >= 4) roles.push('scientific challenger: cari penjelasan alternatif dan kelemahan interpretasi');
  if (maxAgents >= 5) roles.push('quality reviewer: konsistensi metadata, negasi, ukuran dan template');
  return roles.slice(0, maxAgents);
}

function buildScientificChatPrompt({ customPrompt, template, templateKey, adaptation, requireTemplate, examType, study, history, userMessage, scope, imageSummary }) {
  const templateRules = template ? `
ATURAN TEMPLATE WAJIB:
- Jenis pemeriksaan aktual: ${examType || '-'}.
- Template dasar yang ditemukan di Settings: ${templateKey || examType || '-'}.
${adaptation ? `- Adaptasikan template dasar tersebut menjadi ${adaptation}; pertahankan struktur induknya dan perluas bagian yang relevan dengan subjenis pemeriksaan.` : '- Gunakan template tersebut tanpa membuat format alternatif.'}
- Bila dokter meminta laporan/expertise, struktur, urutan organ, heading, dan gaya dasar template WAJIB dipertahankan.
- Ubah hanya bagian yang relevan berdasarkan temuan dan instruksi dokter. Jangan mengarang temuan.
- Jangan membuat template sendiri dan jangan mengganti template dengan format generik.

TEMPLATE SETTINGS:
${template}` : `
STATUS TEMPLATE:
Template yang sesuai belum ditemukan di Settings.${requireTemplate ? ' Karena dokter meminta laporan berbasis template, jangan membuat format laporan sendiri; jelaskan bahwa template belum ditemukan.' : ''}`;
  return `${customPrompt || DEFAULT_AI_REPORT_PROMPT}

PERAN DALAM CHAT:
Anda adalah penasihat ilmiah radiologi dan second reader. Keputusan final selalu berada pada dokter pengguna. Jangan menetapkan hasil final atau memaksakan diagnosis. Bila opini dokter bertentangan dengan temuan atau ilmu yang diketahui, sampaikan keberatan secara sopan, jelaskan dasar ilmiahnya, ajukan pertanyaan kritis, dan berikan alternatif terbaik. Bedakan temuan objektif, interpretasi, diagnosis banding, confidence, dan keterbatasan.

BATAS KONTEKS:
Gunakan hanya study aktif dengan Study ID ${study.id || '-'}. Jangan mengambil atau membandingkan study lain walaupun Patient ID sama.

Konteks pemeriksaan aktual: ${examType || '-'}
JK: ${study.patient_sex || '-'}
Study: ${study.study_description || '-'} | Modality ${study.modality_summary || study.modality || '-'}
Cakupan visual efektif: ${scope}
Data gambar: ${imageSummary || 'tidak dikirim'}
${templateRules}

RIWAYAT PERCAKAPAN TERBARU:
${history || '-'}

PESAN DOKTER:
${userMessage}

Jawab langsung, ilmiah, dan jujur. Untuk diskusi, jangan membuat expertise kecuali diminta. Bila diminta membuat expertise, beri judul DRAFT EXPERTISE dan nyatakan bahwa keputusan final menunggu konfirmasi dokter.`;
}

async function runAiChat(payload = {}, onProgress = () => {}) {
  const studyId = Number(payload.studyId);
  if (!Number.isFinite(studyId) || studyId <= 0) throw new Error('Belum ada study aktif.');
  const userMessage = String(payload.message || '').trim();
  if (!userMessage) throw new Error('Pesan AI masih kosong.');
  const requestedScope = ['chat','image','series','study'].includes(payload.scope) ? payload.scope : 'chat';
  const autoVisualScope = requestedScope === 'chat' ? inferVisualScopeFromChat(userMessage) : '';
  const scope = autoVisualScope || requestedScope;
  const study = await repo.getStudyById(db, studyId);
  if (!study) throw new Error('Study aktif tidak ditemukan.');
  const config = await getAiConfiguration({ includeSecrets: true });
  const customPrompt = String(await repo.getSetting(db, 'openai_custom_prompt') || DEFAULT_AI_REPORT_PROMPT).trim();
  const templates = safeJsonParseObject(await repo.getSetting(db, 'openai_exam_templates'), {});
  const explicitExamType = extractExplicitExamTypeFromPrompt(userMessage);
  const seriesRowsForType = await repo.getSeriesByStudy(db, studyId);
  const seriesTypeHints = seriesRowsForType.flatMap(row => [row.series_description, row.protocol_name, row.body_part_examined, row.modality]);
  const promptContext = resolveExamPromptContext(
    templates,
    [payload.examType, study.exam_type, study.study_description, study.modality_summary, study.modality, ...seriesTypeHints],
    { explicitExamType }
  );
  const examType = promptContext.examType || explicitExamType || payload.examType || study.exam_type || study.study_description || '';
  const previous = await repo.listAiChatMessages(db, studyId, 16);
  const history = previous.map(m => `${m.role === 'user' ? 'Dokter' : 'AI'}: ${m.message_text}`).join('\n');
  await repo.saveAiChatMessage(db, { studyId, role: 'user', text: userMessage, scope });
  onProgress({ stage: 'prepare', percent: 5, message: scope === 'chat' ? 'Menyiapkan diskusi...' : 'Menyiapkan analisis visual...' });
  const visual = await collectAiScopeImages({ ...payload, studyId, scope }, config.runtime.analysisProfile, onProgress);
  const requireTemplate = asksToCreateRadiologyReport(userMessage);
  const basePrompt = buildScientificChatPrompt({
    customPrompt,
    template: promptContext.normalTemplate,
    templateKey: promptContext.templateKey,
    adaptation: promptContext.adaptation,
    requireTemplate,
    examType,
    study,
    history,
    userMessage,
    scope,
    imageSummary: visual.summary
  });
  const visualRequest = scope !== 'chat';
  const forceMulti = !!payload.forceMultiAgent;
  // Chat yang otomatis melihat study tetap single-agent. Multi-agent hanya untuk mode visual eksplisit atau tombol second opinion.
  const useMulti = visualRequest && (forceMulti || (payload.agentMode !== 'single' && requestedScope !== 'chat' && config.runtime.multiAgentMode === 'visual-on-demand'));
  let finalResult;
  let agentDetails = [];
  if (!visualRequest) {
    onProgress({ stage: 'chat', percent: 45, message: 'AI sedang menjawab...' });
    finalResult = await callAiWithFallback(config, 'chat', basePrompt, [], { maxTokens: 3500 });
  } else {
    const roles = useMulti ? chooseAgentRoles(examType, config.runtime.maxAgents) : ['pembaca visual utama'];
    const batches = splitIntoBatches(visual.images, 6);
    onProgress({ stage: 'agents', percent: 45, message: `${roles.length} agent menganalisis ${visual.images.length} gambar...` });
    const enabledProviders = config.providers.filter(p => p.enabled).sort((a,b) => a.priority-b.priority);
    const results = await Promise.all(roles.map(async (role, roleIndex) => {
      const assignedProvider = enabledProviders[roleIndex % Math.max(1, enabledProviders.length)];
      const assigned = scope === 'image' ? batches : batches.filter((_, batchIndex) => batchIndex % roles.length === roleIndex);
      const effective = assigned.length ? assigned : [batches[roleIndex % batches.length]];
      const notes = [];
      let providerUsed = null, modelUsed = null;
      for (let i = 0; i < effective.length; i++) {
        const batch = effective[i];
        const labels = batch.map((x, idx) => `${idx + 1}. Series ${x.series?.series_description || x.series?.modality || '-'}, instance ${x.instance?.instance_number || '-'}`).join('\n');
        const prompt = `${basePrompt}\n\nTUGAS AGENT INDEPENDEN: ${role}. Jangan melihat atau menebak jawaban agent lain. Analisis batch ${i + 1}/${effective.length}. Catat temuan objektif, lokasi/laterality, ukuran bila dapat dinilai, diagnosis banding, confidence, keterbatasan, dan pertanyaan untuk dokter. Jangan memutuskan diagnosis final.\nGambar dalam batch:\n${labels}`;
        const result = await callAiWithFallback(config, 'vision', prompt, batch.map(x => x.imageUrl), {
          maxTokens: 3000,
          timeoutMs: 180000,
          preferredProviderId: assignedProvider?.id
        });
        notes.push(result.text); providerUsed = result.provider; modelUsed = result.model;
      }
      return { role, text: notes.join('\n\n'), provider: providerUsed, model: modelUsed };
    }));
    agentDetails = results.map(r => ({ role: r.role, provider: r.provider?.name || r.provider?.id, model: r.model }));
    const combined = results.map((r,i) => `AGENT ${i + 1} — ${r.role}\n${r.text}`).join('\n\n---\n\n');
    const consolidationPrompt = `${basePrompt}\n\nHASIL AGENT INDEPENDEN:\n${combined}\n\nTUGAS KONSOLIDATOR:\n- Satukan temuan yang konsisten tanpa menyembunyikan konflik.\n- Tandai temuan yang hanya disebut satu agent atau confidence rendah.\n- Pertanyakan opini dokter bila tidak sesuai ilmiah, tetapi keputusan final tetap pada dokter.\n- Berikan saran verifikasi series/slice bila tersedia.\n- Jangan menyebut hasil sebagai diagnosis final.\n- Bila dokter meminta expertise, susun DRAFT EXPERTISE mengikuti template, lalu tulis singkat poin yang masih memerlukan keputusan dokter.`;
    onProgress({ stage: 'consolidate', percent: 82, message: 'Reviewer mengonsolidasikan hasil agent...' });
    finalResult = await callAiWithFallback(config, 'reviewer', consolidationPrompt, [], { maxTokens: 4500, timeoutMs: 180000 });
  }
  const metadata = {
    requestedScope,
    scope,
    autoVisualScope: autoVisualScope || '',
    studyId,
    examType,
    templateKey: promptContext.templateKey || '',
    templateSource: promptContext.templateSource || 'none',
    templateAdaptation: promptContext.adaptation || '',
    provider: finalResult.provider?.name || finalResult.provider?.id,
    model: finalResult.model,
    agents: agentDetails,
    imageSummary: visual.summary,
    decodeFailures: visual.failures.length
  };
  const saved = await repo.saveAiChatMessage(db, { studyId, role: 'assistant', text: finalResult.text, scope, providerId: finalResult.provider?.id, modelId: finalResult.model, metadata });
  onProgress({ stage: 'done', percent: 100, message: 'AI selesai.' });
  return { text: finalResult.text, message: saved, metadata };
}

async function editReportTextWithAi(payload = {}) {
  const apiKey = await getLegacyOpenAiApiKey();
  if (!apiKey) throw new Error('API key AI belum diisi di Settings AI.');
  const model = await repo.getSetting(db, 'openai_model') || 'gpt-5.5';
  const baseUrl = await repo.getSetting(db, 'openai_base_url') || 'https://api.openai.com/v1';
  const customPrompt = String(await repo.getSetting(db, 'openai_custom_prompt') || DEFAULT_AI_REPORT_PROMPT).trim() || DEFAULT_AI_REPORT_PROMPT;
  const sourceText = String(payload.text || '').trim();
  if (!sourceText) throw new Error('Teks Word Processing masih kosong.');
  const instruction = String(payload.instruction || '').trim() || 'Rapikan dan benarkan tulisan laporan radiologi ini sesuai format penulisan Dokter.';
  const studyContext = payload.study && typeof payload.study === 'object' ? payload.study : {};
  const examTemplates = safeJsonParseObject(await repo.getSetting(db, 'openai_exam_templates'), {});
  const promptContext = resolveExamPromptContext(examTemplates, [
    payload.examType,
    studyContext.exam_type,
    studyContext.study_description,
    studyContext.modality_summary,
    studyContext.modality,
    studyContext.series_description
  ]);
  const examType = String(promptContext.examType || payload.examType || studyContext.exam_type || '').trim();
  const normalTemplate = promptContext.normalTemplate;
  const instructionPrompt = buildAiInstructionPrompt(customPrompt, examType, normalTemplate);
  const prompt = `${instructionPrompt}

TUGAS KHUSUS WORD PROCESSING:
AI ini dipakai untuk membenarkan/merapikan tulisan yang sedang ada di Word Processing, bukan membuat laporan dari nol.
Ikuti instruksi pengguna berikut:
${instruction}

ATURAN EDIT:
- Pertahankan informasi klinis dan temuan yang sudah ditulis pengguna.
- Jangan menambahkan temuan baru yang tidak ada pada teks sumber.
- Boleh memperbaiki ejaan, struktur kalimat, istilah radiologi, format Pemeriksaan/Temuan/KESIMPULAN, dan konsistensi gaya.
- Bila template normal tersedia, gunakan sebagai acuan struktur dan baseline, tetapi jangan menghapus temuan patologis yang sudah ada di teks sumber.
- Output hanya teks laporan final yang sudah diperbaiki.
- Tanpa markdown, tanpa tanda **, tanpa ###, tanpa pembuka/penjelasan.

Jenis pemeriksaan: ${examType || '-'}
Template normal: ${normalTemplate ? `tersedia dan digunakan sebagai acuan (${promptContext.templateKey || examType})` : 'tidak tersedia'}

TEKS WORD PROCESSING YANG HARUS DIEDIT:
${sourceText}`;
  const resp = await postJsonHttps(normalizeOpenAiResponsesUrl(baseUrl), {
    model,
    input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }]
  }, { Authorization: `Bearer ${apiKey}` });
  const text = responseText(resp);
  if (!text) throw new Error('AI tidak mengembalikan teks hasil edit.');
  return cleanAiReportText(text);
}


async function askAiUnified(payload = {}) {
  const apiKey = await getLegacyOpenAiApiKey();
  if (!apiKey) throw new Error('API key AI belum diisi di Settings AI.');
  const model = await repo.getSetting(db, 'openai_model') || 'gpt-5.5';
  const baseUrl = await repo.getSetting(db, 'openai_base_url') || 'https://api.openai.com/v1';
  const customPrompt = String(await repo.getSetting(db, 'openai_custom_prompt') || DEFAULT_AI_REPORT_PROMPT).trim() || DEFAULT_AI_REPORT_PROMPT;
  const instruction = String(payload.instruction || '').trim();
  if (!instruction) throw new Error('Instruksi AI masih kosong.');
  const reportText = String(payload.reportText || '').trim();
  const studyContext = payload.study && typeof payload.study === 'object' ? payload.study : {};
  const examTemplates = safeJsonParseObject(await repo.getSetting(db, 'openai_exam_templates'), {});
  const promptContext = resolveExamPromptContext(examTemplates, [
    payload.examType,
    studyContext.exam_type,
    studyContext.study_description,
    studyContext.modality_summary,
    studyContext.modality,
    studyContext.series_description
  ]);
  const examType = String(promptContext.examType || payload.examType || studyContext.exam_type || '').trim();
  const normalTemplate = promptContext.normalTemplate;
  const instructionPrompt = buildAiInstructionPrompt(customPrompt, examType, normalTemplate);
  const image = payload.image && typeof payload.image === 'object' ? payload.image : null;
  const hasImage = !!(image?.imageUrl && /^data:image\//i.test(String(image.imageUrl)));
  const imageContext = hasImage ? `
GAMBAR AKTIF DI VIEWER:
Series: ${image.seriesDescription || '-'}
Modality: ${image.modality || '-'}
Instance number: ${image.instanceNumber || '-'}
Slice aktif: ${image.sliceIndex || '-'} dari ${image.sliceCount || '-'}
Window center/width: ${image.windowCenter ?? '-'} / ${image.windowWidth ?? '-'}
` : '\nGAMBAR AKTIF DI VIEWER: tidak dikirim.\n';
  const prompt = `${instructionPrompt}

TUGAS AI UNIVERSAL:
Gunakan instruksi pengguna berikut. AI ini adalah satu tombol AI untuk laporan, koreksi Word Processing, tanya gambar, dan bantuan lokasi lesi.

INSTRUKSI PENGGUNA:
${instruction}

KONTEKS STUDY:
Nama: ${studyContext.patient_name || '-'}
ID: ${studyContext.patient_id || '-'}
JK: ${studyContext.patient_sex || '-'}
Study ID: ${studyContext.id || '-'}
Deskripsi study: ${studyContext.study_description || '-'}
Modality: ${studyContext.modality_summary || studyContext.modality || '-'}
Jenis pemeriksaan: ${examType || '-'}
Template normal: ${normalTemplate ? `tersedia (${promptContext.templateKey || examType})` : 'tidak tersedia'}
${imageContext}
TEKS WORD PROCESSING SAAT INI:
${reportText || '-'}

ATURAN OUTPUT:
- Jawab sesuai instruksi pengguna.
- Bila membuat/mengedit laporan, output laporan siap pakai tanpa markdown, tanpa tanda **, tanpa ###.
- Bila menjelaskan gambar/lesi, gunakan bahasa radiologi ringkas dan klinis.
- Jangan mengklaim lokasi lesi presisi bila keyakinan rendah; sebut sebagai estimasi.
- Bila pengguna meminta lokasi lesi dan gambar aktif dikirim, boleh tambahkan satu baris paling akhir dengan format tepat:
AI_MARKERS_JSON: [{"label":"lesi","bbox":[x,y,w,h],"confidence":0.0}]
- bbox harus berupa koordinat relatif terhadap gambar aktif, nilai 0 sampai 1: x kiri, y atas, w lebar, h tinggi.
- Bila tidak cukup yakin memberi lokasi, jangan tulis AI_MARKERS_JSON.`;
  const content = [{ type: 'input_text', text: prompt }];
  if (hasImage) content.push({ type: 'input_image', image_url: image.imageUrl });
  const resp = await postJsonHttps(normalizeOpenAiResponsesUrl(baseUrl), {
    model,
    input: [{ role: 'user', content }]
  }, { Authorization: `Bearer ${apiKey}` });
  const text = responseText(resp);
  if (!text) throw new Error('AI tidak mengembalikan jawaban.');
  return cleanAiReportText(text);
}

async function generateAiReportForStudy(study, patient, options = {}) {
  const apiKey = options.apiKey || await getLegacyOpenAiApiKey();
  if (!apiKey) throw new Error('API key AI belum diisi di Settings AI.');
  const model = options.model || await repo.getSetting(db, 'openai_model') || 'gpt-5.5';
  const baseUrl = await repo.getSetting(db, 'openai_base_url') || 'https://api.openai.com/v1';
  const customPrompt = String(await repo.getSetting(db, 'openai_custom_prompt') || DEFAULT_AI_REPORT_PROMPT).trim() || DEFAULT_AI_REPORT_PROMPT;
  const selectedExamType = String(options.examType || study.exam_type || '').trim();
  const examTemplates = safeJsonParseObject(await repo.getSetting(db, 'openai_exam_templates'), {});
  const promptContext = resolveExamPromptContext(examTemplates, [
    selectedExamType,
    study.exam_type,
    study.study_description,
    study.modality_summary,
    study.modality,
    patient.patient_sex
  ]);
  const resolvedExamType = String(promptContext.examType || selectedExamType || study.exam_type || study.study_description || '').trim();
  const normalTemplate = promptContext.normalTemplate;
  const instructionPrompt = buildAiInstructionPrompt(customPrompt, resolvedExamType, normalTemplate);
  if (typeof options.onProgress === 'function') options.onProgress({ stage: 'render', percent: 30, message: 'Menyiapkan gambar DICOM untuk AI...' });
  const images = await getRepresentativeImagesForStudy(study.id, 8);
  if (!images.length) throw new Error('Tidak ada gambar DICOM yang bisa dirender untuk AI.');
  if (typeof options.onProgress === 'function') options.onProgress({ stage: 'send', percent: 45, message: 'Mengirim request ke OpenAI...' });
  const seriesSummary = images.map((x, idx) => `${idx + 1}. ${x.meta.Modality || x.series.modality || '-'} | ${x.meta.SeriesDescription || x.series.series_description || '-'} | Instance ${x.meta.InstanceNumber || x.instance.instance_number || '-'}`).join('\n');
  const prompt = `${instructionPrompt}

DATA PASIEN/STUDY:
Nama: ${patient.patient_name || '-'}
ID: ${patient.patient_id || '-'}
JK: ${patient.patient_sex || '-'}
Tanggal study: ${study.study_date || '-'}
Deskripsi study: ${study.study_description || '-'}
Modality: ${study.modality_summary || '-'}
RS: ${study.source_facility || '-'}
Jenis pemeriksaan dari kolom Jenis AI: ${selectedExamType || '-'}
Jenis pemeriksaan dari metadata DICOM/database: ${study.exam_type || '-'}
Template normal yang digabung ke Prompt AI: ${normalTemplate ? `tersedia dan digunakan sebagai acuan ekspertise (${promptContext.templateKey || resolvedExamType})` : 'tidak tersedia'}

Representative images yang dikirim:
${seriesSummary}

ULANGI ATURAN OUTPUT: hanya laporan bersih tanpa markdown, tanpa tanda **, tanpa ###, tanpa penjelasan di luar laporan.`;
  const content = [{ type: 'input_text', text: prompt }, ...images.map(img => ({ type: 'input_image', image_url: img.imageUrl }))];
  if (typeof options.onProgress === 'function') options.onProgress({ stage: 'waiting', percent: 65, message: 'AI sedang membuat laporan...' });
  const resp = await postJsonHttps(normalizeOpenAiResponsesUrl(baseUrl), { model, input: [{ role: 'user', content }] }, { Authorization: `Bearer ${apiKey}` });
  if (typeof options.onProgress === 'function') options.onProgress({ stage: 'received', percent: 90, message: 'Respons AI diterima, membersihkan laporan...' });
  const text = responseText(resp);
  if (!text) throw new Error('AI tidak mengembalikan teks laporan.');
  return cleanAiReportText(text);
}



function registerIpc(ipcMain) {
  ipcMain.handle('settings:getAi', async () => {
    const config = await getAiConfiguration({ includeSecrets: false });
    return {
      ...config,
      prompt: await repo.getSetting(db, 'openai_custom_prompt') || DEFAULT_AI_REPORT_PROMPT,
      examTemplates: safeJsonParseObject(await repo.getSetting(db, 'openai_exam_templates'), {}),
      examTypes: safeJsonParseArray(await repo.getSetting(db, 'openai_exam_types'), []),
      defaultPrompt: DEFAULT_AI_REPORT_PROMPT
    };
  });
  ipcMain.handle('settings:saveAi', async (_event, payload = {}) => {
    await saveAiConfiguration(payload);
    if (Object.prototype.hasOwnProperty.call(payload, 'prompt')) await repo.setSetting(db, 'openai_custom_prompt', payload.prompt || DEFAULT_AI_REPORT_PROMPT);
    if (Object.prototype.hasOwnProperty.call(payload, 'examTemplates')) {
      const templates = payload.examTemplates && typeof payload.examTemplates === 'object' && !Array.isArray(payload.examTemplates) ? payload.examTemplates : {};
      await repo.setSetting(db, 'openai_exam_templates', JSON.stringify(templates));
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'examTypes')) {
      const examTypes = Array.isArray(payload.examTypes) ? payload.examTypes.map(v => String(v || '').trim()).filter(Boolean) : [];
      await repo.setSetting(db, 'openai_exam_types', JSON.stringify([...new Set(examTypes)]));
    }
    return { ok: true };
  });
  ipcMain.handle('settings:syncAiModels', async (_event, providerDraft = {}) => {
    const config = await getAiConfiguration({ includeSecrets: true });
    const existing = config.providers.find(p => p.id === providerDraft.id);
    const provider = normalizeAiProvider({ ...(existing || {}), ...providerDraft, apiKey: String(providerDraft.apiKey || '').trim() || existing?.apiKey || '' });
    const models = await aiOrchestrator.listModels(provider);
    provider.models = models;
    provider.lastSyncedAt = new Date().toISOString();
    const providers = config.providers.filter(p => p.id !== provider.id).concat(provider).sort((a,b) => a.priority-b.priority);
    await saveAiConfiguration({ providers });
    return { provider: { ...provider, apiKey: '', hasApiKey: !!provider.apiKey, apiKeyMasked: provider.apiKey ? `${provider.apiKey.slice(0,3)}••••${provider.apiKey.slice(-4)}` : '' }, models };
  });
  ipcMain.handle('ai:chatHistory', async (_event, studyId) => repo.listAiChatMessages(db, studyId, 250));
  ipcMain.handle('ai:clearChat', async (_event, studyId) => repo.clearAiChatMessages(db, studyId));
  ipcMain.handle('ai:chat', async (event, payload = {}) => (async () => { await confirmAiTransfer(); return runAiChat(payload, progress => {
    if (!event.sender.isDestroyed()) event.sender.send('ai:chatProgress', { studyId: Number(payload.studyId), ...progress });
  }); })());
  ipcMain.handle('ai:saveDraft', async (_event, payload = {}) => {
    const studyId = Number(payload.studyId);
    if (!Number.isFinite(studyId) || studyId <= 0) throw new Error('Study aktif tidak valid.');
    const text = String(payload.text || '').trim();
    if (!text) throw new Error('Jawaban AI yang akan disimpan masih kosong.');
    return repo.saveReportForStudy(db, studyId, text, 'ai-draft', 'Draft Expertise AI');
  });
  ipcMain.handle('ai:transcribe', async (_event, payload = {}) => {
    await confirmAiTransfer();
    const config = await getAiConfiguration({ includeSecrets: true });
    const providers = config.providers.filter(p => p.enabled).sort((a,b) => a.priority-b.priority);
    const failures = [];
    for (const provider of providers) {
      const model = modelForRole(provider, 'dictation', false);
      if (!model) continue;
      try {
        const text = await aiOrchestrator.transcribe(provider, model, payload.audioBase64, payload.mimeType, payload.language || 'id');
        return { text, providerId: provider.id, providerName: provider.name, model };
      } catch (error) {
        failures.push(`${provider.name}/${model}: ${error.message || error}`);
        if (!config.runtime.fallbackEnabled) break;
      }
    }
    throw new Error(failures.join('\n') || 'Belum ada model dictation yang aktif. Pilih model dictation di Settings AI.');
  });
  ipcMain.handle('ai:editReportText', async (_event, payload = {}) => { await confirmAiTransfer(); return editReportTextWithAi(payload); });
  ipcMain.handle('ai:ask', async (_event, payload = {}) => { await confirmAiTransfer(); return askAiUnified(payload); });
  ipcMain.handle('ai:generateReportsForPatients', async (event, payload = {}) => {
    await confirmAiTransfer();
    const patientIds = Array.isArray(payload) ? payload : (payload.patientIds || []);
    const examTypes = (!Array.isArray(payload) && payload.examTypes && typeof payload.examTypes === 'object') ? payload.examTypes : {};
    const ids = [...new Set((patientIds || []).map(Number).filter(Number.isFinite))];
    const results = [];
    const emit = (data) => event.sender.send('ai:progress', data);
    const overallPercent = (index, stagePercent) => {
      if (!ids.length) return Number(stagePercent || 0);
      const i = Math.max(0, Number(index || 1) - 1);
      return Math.max(0, Math.min(100, ((i + (Number(stagePercent || 0) / 100)) / ids.length) * 100));
    };
    for (let i = 0; i < ids.length; i++) {
      const index = i + 1;
      const patientId = ids[i];
      const examType = String(examTypes[String(patientId)] || examTypes[patientId] || '').trim();
      emit({ index, total: ids.length, patientId, status: 'processing', stage: 'start', percent: overallPercent(index, 5), message: 'Memulai AI Report...' });
      const patient = await db.get(`SELECT * FROM patients WHERE id=?`, [patientId]);
      if (!patient) {
        results.push({ patientId, status: 'failed', error: 'Patient not found' });
        emit({ index, total: ids.length, patientId, status: 'failed', stage: 'failed', percent: overallPercent(index, 100), message: 'Patient not found', error: 'Patient not found' });
        continue;
      }
      const study = await db.get(`SELECT s.*, p.patient_name, p.patient_id, p.patient_birth_date, p.patient_sex FROM studies s LEFT JOIN patients p ON p.id=s.patient_db_id WHERE s.patient_db_id=? ORDER BY COALESCE(s.study_date,'') DESC, COALESCE(s.study_time,'') DESC, s.id DESC LIMIT 1`, [patientId]);
      if (!study) {
        results.push({ patientId, status: 'failed', error: 'Study not found' });
        emit({ index, total: ids.length, patientId, patientName: patient.patient_name, status: 'failed', stage: 'failed', percent: overallPercent(index, 100), message: 'Study not found', error: 'Study not found' });
        continue;
      }
      emit({ index, total: ids.length, patientId, patientName: patient.patient_name, status: 'processing', stage: 'data', percent: overallPercent(index, 15), message: `Data pasien siap · ${examType || 'Jenis AI belum ada'}` });
      try {
        await db.run(`INSERT INTO ai_report_jobs(patient_db_id, study_db_id, status) VALUES(?,?,?)`, [patientId, study.id, 'processing']);
        const onProgress = (progress = {}) => {
          emit({ index, total: ids.length, patientId, patientName: patient.patient_name, status: progress.stage === 'waiting' ? 'waiting' : 'processing', stage: progress.stage || 'processing', percent: overallPercent(index, progress.percent || 45), message: progress.message || 'Memproses AI Report...' });
        };
        const text = await generateAiReportForStudy(study, patient, { examType, onProgress });
        emit({ index, total: ids.length, patientId, patientName: patient.patient_name, status: 'processing', stage: 'clean', percent: overallPercent(index, 95), message: 'Menyimpan draft laporan...' });
        await repo.saveReportForStudy(db, study.id, text, 'ai-draft');
        await db.run(`UPDATE ai_report_jobs SET status='done', updated_at=CURRENT_TIMESTAMP WHERE patient_db_id=? AND study_db_id=?`, [patientId, study.id]);
        results.push({ patientId, studyId: study.id, status: 'done' });
        emit({ index, total: ids.length, patientId, patientName: patient.patient_name, status: 'done', stage: 'done', percent: overallPercent(index, 100), message: 'Selesai.' });
      } catch (err) {
        await db.run(`UPDATE ai_report_jobs SET status='failed', error_message=?, updated_at=CURRENT_TIMESTAMP WHERE patient_db_id=? AND study_db_id=?`, [err.message || String(err), patientId, study.id]);
        results.push({ patientId, studyId: study.id, status: 'failed', error: err.message || String(err) });
        emit({ index, total: ids.length, patientId, patientName: patient.patient_name, status: 'failed', stage: 'failed', percent: overallPercent(index, 100), message: 'Gagal.', error: err.message || String(err) });
      }
    }
    return { ok: true, results };
  });

}
return { registerIpc, runAiChat, getAiConfiguration };
}
module.exports = { createAiEngine, resolveExamPromptContext, inferAutomaticExamType, extractExplicitExamTypeFromPrompt };
