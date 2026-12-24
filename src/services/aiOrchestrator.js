const DEFAULT_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  anthropic: 'https://api.anthropic.com/v1',
  'azure-openai': '',
  'openai-compatible': 'http://127.0.0.1:11434/v1'
};

function cleanBaseUrl(provider = {}) {
  return String(provider.baseUrl || DEFAULT_BASE_URLS[provider.type] || '').trim().replace(/\/+$/, '');
}

function withTimeout(ms = 90000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('AI request timeout.')), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

async function requestJson(url, options = {}, timeoutMs = 90000) {
  const timeout = withTimeout(timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: timeout.signal });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : {}; } catch (_) {}
    if (!response.ok) {
      const message = json?.error?.message || json?.message || text || `HTTP ${response.status}`;
      const err = new Error(message);
      err.status = response.status;
      err.code = json?.error?.code || json?.code || '';
      throw err;
    }
    return json ?? text;
  } finally {
    timeout.done();
  }
}

function modelCapabilityHeuristic(id = '', providerType = '') {
  const name = String(id).toLowerCase();
  const isAudio = /whisper|transcri|speech|audio/.test(name);
  const isEmbedding = /embed/.test(name);
  const isImageGen = /dall|image|imagen/.test(name) && !/vision/.test(name);
  const isVision = !isAudio && !isEmbedding && !isImageGen && (
    providerType === 'gemini' || providerType === 'anthropic' || /gpt-4o|gpt-4\.1|gpt-5|vision|vl|llava|pixtral|qwen.*vl|gemma.*vision/.test(name)
  );
  return {
    chat: !isAudio && !isEmbedding && !isImageGen,
    vision: isVision,
    dictation: isAudio,
    reasoning: /thinking|reason|o1|o3|o4|gpt-5|opus|pro/.test(name),
    structured: !isAudio && !isEmbedding && !isImageGen
  };
}

function normalizeModel(item, providerType) {
  const id = String(item?.id || item?.name || item?.model || '').replace(/^models\//, '').trim();
  if (!id) return null;
  const supported = item?.supportedGenerationMethods || item?.supportedActions || [];
  const heuristic = modelCapabilityHeuristic(id, providerType);
  if (providerType === 'gemini' && Array.isArray(supported)) {
    heuristic.chat = supported.includes('generateContent') || supported.includes('generateMessage') || heuristic.chat;
    heuristic.vision = heuristic.chat && !/embedding|aqa/.test(id.toLowerCase());
  }
  return {
    id,
    name: String(item?.displayName || item?.name || item?.id || id).replace(/^models\//, ''),
    description: String(item?.description || ''),
    capabilities: heuristic,
    inputTokenLimit: Number(item?.inputTokenLimit || item?.context_window || 0) || null
  };
}

async function listModels(provider = {}) {
  const type = provider.type || 'openai';
  const base = cleanBaseUrl(provider);
  const apiKey = String(provider.apiKey || '').trim();
  if (!base) throw new Error('Base URL provider belum diisi.');
  if (!apiKey && type !== 'openai-compatible') throw new Error('API key provider belum diisi.');
  let response;
  if (type === 'gemini') {
    const url = `${base}/models?key=${encodeURIComponent(apiKey)}&pageSize=1000`;
    response = await requestJson(url, { method: 'GET' });
    return (response.models || []).map(x => normalizeModel(x, type)).filter(Boolean);
  }
  if (type === 'anthropic') {
    response = await requestJson(`${base}/models?limit=1000`, {
      method: 'GET',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    });
    return (response.data || []).map(x => normalizeModel(x, type)).filter(Boolean);
  }
  if (type === 'azure-openai') {
    const separator = base.includes('?') ? '&' : '?';
    response = await requestJson(`${base}/openai/models${separator}api-version=2024-10-21`, {
      method: 'GET', headers: { 'api-key': apiKey }
    });
    return (response.data || response.value || []).map(x => normalizeModel(x, type)).filter(Boolean);
  }
  response = await requestJson(`${base}/models`, {
    method: 'GET',
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  });
  return (response.data || response.models || []).map(x => normalizeModel(x, type)).filter(Boolean);
}

function splitDataUrl(dataUrl = '') {
  const match = String(dataUrl).match(/^data:([^;,]+);base64,(.+)$/s);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function openAiResponseText(resp) {
  if (typeof resp?.output_text === 'string') return resp.output_text;
  const chunks = [];
  for (const item of resp?.output || []) {
    for (const content of item?.content || []) {
      if (typeof content?.text === 'string') chunks.push(content.text);
      if (typeof content?.output_text === 'string') chunks.push(content.output_text);
    }
  }
  return chunks.join('\n').trim();
}

async function callModel(provider, model, prompt, images = [], options = {}) {
  const type = provider.type || 'openai';
  const base = cleanBaseUrl(provider);
  const apiKey = String(provider.apiKey || '').trim();
  const modelId = String(model || '').replace(/^models\//, '').trim();
  if (!modelId) throw new Error(`Model belum dipilih untuk provider ${provider.name || type}.`);
  if (!apiKey && type !== 'openai-compatible') throw new Error(`API key ${provider.name || type} belum diisi.`);

  if (type === 'gemini') {
    const parts = [{ text: prompt }];
    for (const imageUrl of images) {
      const parsed = splitDataUrl(imageUrl);
      if (parsed) parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
    }
    const response = await requestJson(`${base}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: options.temperature ?? 0.2 } })
    }, options.timeoutMs || 120000);
    return String(response?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n') || '').trim();
  }

  if (type === 'anthropic') {
    const content = [{ type: 'text', text: prompt }];
    for (const imageUrl of images) {
      const parsed = splitDataUrl(imageUrl);
      if (parsed) content.push({ type: 'image', source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data } });
    }
    const response = await requestJson(`${base}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: modelId, max_tokens: options.maxTokens || 4000, temperature: options.temperature ?? 0.2, messages: [{ role: 'user', content }] })
    }, options.timeoutMs || 120000);
    return String((response?.content || []).map(c => c.text || '').join('\n')).trim();
  }

  if (type === 'openai-compatible') {
    const content = [{ type: 'text', text: prompt }];
    for (const imageUrl of images) content.push({ type: 'image_url', image_url: { url: imageUrl } });
    const response = await requestJson(`${base}/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model: modelId, temperature: options.temperature ?? 0.2, messages: [{ role: 'user', content }] })
    }, options.timeoutMs || 120000);
    return String(response?.choices?.[0]?.message?.content || '').trim();
  }

  if (type === 'azure-openai') {
    const content = [{ type: 'input_text', text: prompt }, ...images.map(image_url => ({ type: 'input_image', image_url }))];
    const separator = base.includes('?') ? '&' : '?';
    const response = await requestJson(`${base}/openai/responses${separator}api-version=2025-04-01-preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
      body: JSON.stringify({ model: modelId, input: [{ role: 'user', content }] })
    }, options.timeoutMs || 120000);
    return openAiResponseText(response);
  }

  const content = [{ type: 'input_text', text: prompt }, ...images.map(image_url => ({ type: 'input_image', image_url }))];
  const response = await requestJson(`${base}/responses`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model: modelId, input: [{ role: 'user', content }] })
  }, options.timeoutMs || 120000);
  return openAiResponseText(response);
}

async function transcribe(provider, model, audioBase64, mimeType = 'audio/webm', language = 'id') {
  const type = provider.type || 'openai';
  if (!['openai', 'openai-compatible'].includes(type)) throw new Error('Dictation saat ini memerlukan provider OpenAI atau OpenAI-compatible dengan endpoint audio/transcriptions.');
  const base = cleanBaseUrl(provider);
  const apiKey = String(provider.apiKey || '').trim();
  if (!model) throw new Error('Model dictation belum dipilih.');
  const bytes = Buffer.from(String(audioBase64 || ''), 'base64');
  if (!bytes.length) throw new Error('Rekaman audio kosong.');
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mimeType || 'audio/webm' }), `dictation.${String(mimeType).includes('wav') ? 'wav' : 'webm'}`);
  form.append('model', model);
  form.append('language', language || 'id');
  form.append('prompt', 'Dictation radiologi Bahasa Indonesia. Pertahankan angka, negasi, laterality, HU, AP, LL, CC, DWI, ADC, nama anatomi, dan level vertebra.');
  const timeout = withTimeout(120000);
  try {
    const response = await fetch(`${base}/audio/transcriptions`, {
      method: 'POST', headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, body: form, signal: timeout.signal
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    if (!response.ok) throw new Error(json?.error?.message || text || `HTTP ${response.status}`);
    return String(json?.text || text || '').trim();
  } finally { timeout.done(); }
}

function isRetryableProviderError(error) {
  const status = Number(error?.status || 0);
  const text = String(error?.message || '').toLowerCase();
  return [401,403,404,408,409,429,500,502,503,504].includes(status) || /quota|rate limit|timeout|temporar|unavailable|overload|model.*not.*found|insufficient/.test(text);
}

module.exports = { DEFAULT_BASE_URLS, listModels, callModel, transcribe, isRetryableProviderError, modelCapabilityHeuristic };
