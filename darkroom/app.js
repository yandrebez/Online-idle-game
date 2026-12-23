const API = 'https://aihorde.net/api/v2';
const ANONYMOUS_KEY = '0000000000';
const CLIENT = `Darkroom:2.0:${location.hostname}`;
const POLL_MS = 7000;
const AVOID = 'blurry, low quality, deformed hands, extra fingers, extra limbs, text, watermark';
const SDXL = { steps: 28, cfg_scale: 6, sampler_name: 'k_dpmpp_2m', karras: true };
// Only these models are offered. Each one is hidden when no volunteer is running it.
const MODELS = [
  { name: 'ICBINP XL', title: 'ICBINP XL (most realistic)', params: SDXL, avoid: AVOID },
  { name: 'AlbedoBase XL (SDXL)', title: 'AlbedoBase XL (all-rounder)', params: SDXL, avoid: AVOID },
  { name: 'Flux.1-Schnell fp8 (Compact)', title: 'FLUX.1 Schnell (follows prompts closely)', params: { steps: 4, cfg_scale: 1, sampler_name: 'k_euler', karras: true } },
  { name: 'SDXL 1.0', title: 'SDXL 1.0 (basic)', params: SDXL, avoid: AVOID },
];
const LOOKS = {
  '3D realistic': 'highly detailed realistic 3D render, physically based materials, global illumination, cinematic lighting, sharp focus',
  'Photo': 'photorealistic photograph, natural skin and material texture, 85mm lens, realistic lighting, shallow depth of field',
  'Game character': 'modern AAA video game character render, detailed materials, dramatic rim lighting, full body, clean background',
  'Illustration': 'polished digital illustration, confident linework, rich colour',
  'As written': '',
};
const SHAPES = { Portrait: '832x1216', Square: '1024x1024', Landscape: '1216x832' };

const $ = (id) => document.getElementById(id);
let current = null;
let viewing = null;

/* Options */
function renderOptions(id, name, values) {
  Object.keys(values).forEach((value, i) => {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'radio', name, value, checked: i === 0 });
    const span = Object.assign(document.createElement('span'), { textContent: value });
    label.append(input, span);
    $(id).append(label);
  });
}
const chosen = (name) => document.querySelector(`input[name="${name}"]:checked`).value;

function renderModels(models) {
  const previous = $('model').value;
  $('model').replaceChildren(...models.map((m) => new Option(m.title, m.name)));
  $('model').value = models.some((m) => m.name === previous) ? previous : models[0].name;
}
async function loadModels() {
  renderModels(MODELS);
  try {
    const res = await fetch(`${API}/status/models?type=image`, { headers: { 'Client-Agent': CLIENT } });
    if (!res.ok) return;
    const online = new Set((await res.json()).filter((m) => m.count > 0).map((m) => m.name));
    const models = MODELS.filter((m) => online.has(m.name));
    if (models.length) renderModels(models);
  } catch { /* the full list still works */ }
}

/* Generate */
const say = (text) => { $('message').textContent = text; };

function explain(status, error) {
  if (status === 401) return 'That AI Horde key is not valid. Fix it or clear it under Shorter wait.';
  if (status === 403) return `The free queue refused this one. ${error.message || ''} Try another model or a square image.`;
  if (status === 429) return 'Too many requests right now. Wait a minute and try again.';
  return error.message || 'The image service had a problem. Try again.';
}
function toBlob(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  return new Blob([bytes], { type });
}
function setBusy(busy) {
  $('busy').hidden = !busy;
  $('generate').disabled = $('again').disabled = busy;
}
const apiKey = () => localStorage.getItem('darkroom-apikey') || ANONYMOUS_KEY;
async function call(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', 'Client-Agent': CLIENT, apikey: apiKey() },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(explain(res.status, data)), { status: res.status });
  return data;
}
async function generate() {
  const prompt = $('prompt').value.trim();
  if (!prompt) { say('Describe the image first.'); $('prompt').focus(); return; }
  say('');
  $('busyText').textContent = 'Joining the queue…';
  setBusy(true);
  const look = LOOKS[chosen('look')];
  const model = MODELS.find((m) => m.name === $('model').value);
  const [width, height] = SHAPES[chosen('shape')].split('x').map(Number);
  const text = look ? `${prompt}. ${look}` : prompt;
  try {
    const { id } = await call('/generate/async', {
      method: 'POST',
      body: JSON.stringify({
        prompt: model.avoid ? `${text} ### ${model.avoid}` : text,
        params: { ...model.params, width, height, n: 1 },
        models: [model.name],
        nsfw: false,
        censor_nsfw: true,
        r2: false,
        slow_workers: true,
        allow_downgrade: true,
      }),
    });
    localStorage.setItem('darkroom-pending', JSON.stringify({ id, prompt }));
  } catch (error) {
    setBusy(false);
    say(problem(error));
    return;
  }
  await waitForImage();
}
function problem(error) {
  if (error.status || error.final) return error.message;
  return navigator.onLine ? 'Could not reach the image service. Try again.' : 'You are offline. Reconnect to generate.';
}
const stop = (message) => Object.assign(new Error(message), { final: true });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitText = (s) => (s < 60 ? `about ${Math.max(s, 5)} seconds` : `about ${Math.ceil(s / 60)} min`);

/* Follows the queued image. The id is kept, so closing the app does not lose it. */
async function waitForImage() {
  const pending = JSON.parse(localStorage.getItem('darkroom-pending') || 'null');
  if (!pending) return;
  if (!$('prompt').value) $('prompt').value = pending.prompt;
  const active = () => localStorage.getItem('darkroom-pending')?.includes(pending.id);
  setBusy(true);
  try {
    while (active()) {
      let check;
      try {
        check = await call(`/generate/check/${pending.id}`);
      } catch (error) {
        if (error.status && error.status !== 429 && error.status < 500) throw stop('That request expired. Generate it again.');
        $('busyText').textContent = 'Connection dropped. Still trying…';
        await pause(POLL_MS);
        continue;
      }
      if (!active()) return;
      if (check.faulted) throw stop('The volunteer computer failed on this one. Try again.');
      if (check.is_possible === false) throw stop('Nobody online can run this right now. Try another model.');
      if (check.done) { await collect(pending); setBusy(false); return; }
      $('busyText').textContent = check.queue_position > 0
        ? `Number ${check.queue_position} in the queue, ${waitText(check.wait_time)}`
        : `Developing, ${waitText(check.wait_time)}`;
      await pause(POLL_MS);
    }
  } catch (error) {
    if (!active()) return;
    if (error.final) localStorage.removeItem('darkroom-pending');
    setBusy(false);
    say(problem(error));
  }
}
async function collect(pending) {
  const { generations } = await call(`/generate/status/${pending.id}`);
  const image = generations[0];
  if (!image) throw stop('No image came back. Try again.');
  if (image.censored) throw stop('The safety filter blocked that image. Reword the prompt and try again.');
  const item = { id: Date.now(), prompt: pending.prompt, blob: toBlob(image.img) };
  localStorage.removeItem('darkroom-pending');
  showResult(item);
  try {
    await store('readwrite', (s) => s.put(item));
    await renderGallery();
  } catch { say('Image made, but this browser would not store it. Save it now.'); }
}
async function cancel() {
  const pending = JSON.parse(localStorage.getItem('darkroom-pending') || 'null');
  localStorage.removeItem('darkroom-pending');
  setBusy(false);
  if (pending) call(`/generate/status/${pending.id}`, { method: 'DELETE' }).catch(() => {});
}
function showResult(item) {
  if ($('result').src) URL.revokeObjectURL($('result').src);
  current = item;
  $('result').src = URL.createObjectURL(item.blob);
  $('result').alt = item.prompt;
  $('result').hidden = false;
  $('empty').hidden = true;
  $('actions').hidden = false;
}
async function saveImage(item) {
  const name = `darkroom-${item.id}.${item.blob.type.split('/')[1].replace('jpeg', 'jpg')}`;
  const file = new File([item.blob], name, { type: item.blob.type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch { /* share sheet closed */ }
    return;
  }
  const url = URL.createObjectURL(item.blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* Gallery: IndexedDB */
const db = new Promise((resolve, reject) => {
  const req = indexedDB.open('darkroom', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('images', { keyPath: 'id' });
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
db.catch(() => {});
async function store(mode, action) {
  const tx = (await db).transaction('images', mode);
  const req = action(tx.objectStore('images'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
async function renderGallery() {
  const items = (await store('readonly', (s) => s.getAll())).reverse();
  document.querySelectorAll('#gallery img').forEach((img) => URL.revokeObjectURL(img.src));
  $('gallerySection').hidden = !items.length;
  $('gallery').replaceChildren(...items.map((item) => {
    const button = Object.assign(document.createElement('button'), { type: 'button' });
    button.append(Object.assign(document.createElement('img'), { src: URL.createObjectURL(item.blob), alt: item.prompt }));
    button.onclick = () => openViewer(item);
    return button;
  }));
}
function openViewer(item) {
  viewing = item;
  $('viewerImg').src = URL.createObjectURL(item.blob);
  $('viewerImg').alt = item.prompt;
  $('viewerPrompt').textContent = item.prompt;
  $('viewer').showModal();
}

/* Events */
$('form').onsubmit = (e) => { e.preventDefault(); generate(); };
$('again').onclick = generate;
$('save').onclick = () => saveImage(current);
$('cancel').onclick = cancel;
$('apikey').onchange = () => {
  const key = $('apikey').value.trim();
  if (key) localStorage.setItem('darkroom-apikey', key); else localStorage.removeItem('darkroom-apikey');
};
$('viewer').onclose = () => URL.revokeObjectURL($('viewerImg').src);
$('viewerClose').onclick = () => $('viewer').close();
$('viewerSave').onclick = () => saveImage(viewing);
$('viewerReuse').onclick = () => { $('prompt').value = viewing.prompt; $('viewer').close(); $('prompt').focus(); };
$('viewerDelete').onclick = async () => {
  await store('readwrite', (s) => s.delete(viewing.id));
  $('viewer').close();
  renderGallery();
};

/* Start */
renderOptions('looks', 'look', LOOKS);
renderOptions('shapes', 'shape', SHAPES);
$('apikey').value = localStorage.getItem('darkroom-apikey') || '';
loadModels();
renderGallery().catch(() => {});
waitForImage();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
