const LIMIT = 2_000_000;              // under 2 MB whether you count 1000s or 1024s
const MAX_WORK_PIXELS = 16_000_000;   // iOS Safari refuses canvases above ~16.7 MP
const MAX_OUT_WIDTH = 2400;           // 2400x3600 = a 4x6 inch print at 600 dpi
const HEIC_SRC = 'https://cdn.jsdelivr.net/npm/heic-to@1.6.7/dist/iife/heic-to.js';
const HEIC_SRI = 'sha384-f0j56i/85T2+bZ9Y5sSaw7lvxHImEr3LuncAm2tNkfvJdhfcNBPj7ES//QWvXCYC';

const $ = (selector) => document.querySelector(selector);
const stage = $('#stage'), preview = $('#preview'), mini = $('#mini');

let src;              // upright working canvas, capped at MAX_WORK_PIXELS
let original;         // {width, height, bytes, name, type}
let zoom = 1, cx = 0, cy = 0;
let result = null;    // {blob, quality, width, height}
let job = 0;          // newest upload wins
let version = 0;      // newest crop wins
let timer;

const clamp = (n, min, max) => Math.min(Math.max(n, min), max);
const megabytes = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(2)} MB`);

function makeCanvas(width, height) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  canvas.getContext('2d').imageSmoothingQuality = 'high';
  return canvas;
}

/* ---------- decode ---------- */

// Sniff the bytes: Windows often reports an empty MIME type for HEIC.
async function isHeic(file) {
  return /^ftyp(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(await file.slice(4, 12).text());
}

let heicReady;
function loadHeicDecoder() {
  return (heicReady ??= new Promise((resolve, reject) => {
    const script = Object.assign(document.createElement('script'), {
      src: HEIC_SRC, integrity: HEIC_SRI, crossOrigin: 'anonymous', onload: resolve,
      onerror: () => {
        heicReady = null;
        script.remove();
        reject(new Error('Couldn’t load the HEIC decoder. Check your connection and try again.'));
      },
    });
    document.head.append(script);
  }));
}

async function decode(file) {
  try {
    // Native path. Applies JPEG EXIF orientation; Safari also reads HEIC here.
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    if (!(await isHeic(file))) throw new Error('That file isn’t a photo this browser can read. Try HEIC, JPG, PNG or WebP.');
  }
  step('Decoding HEIC. Big ones can take 15 seconds.');
  await loadHeicDecoder();
  try {
    // libheif in a Web Worker. It applies the container's rotation itself.
    return await window.HeicTo({ blob: file, type: 'bitmap' });
  } catch {
    throw new Error('Couldn’t decode that HEIC. The file may be damaged.');
  }
}

async function open(file) {
  if (!file) return;
  if (file.size > 100e6) return toast('That file is over 100 MB.');
  const id = ++job;
  const back = src ? 'edit' : 'idle';
  clearTimeout(timer);
  version++;
  step('Reading file');
  show('busy');
  try {
    const bitmap = await decode(file);
    if (id !== job) return bitmap.close();
    step('Framing');
    const scale = Math.min(1, Math.sqrt(MAX_WORK_PIXELS / (bitmap.width * bitmap.height)));
    const canvas = makeCanvas(Math.max(1, Math.floor(bitmap.width * scale)), Math.max(1, Math.floor(bitmap.height * scale)));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // JPEG has no transparency
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    original = {
      width: bitmap.width, height: bitmap.height, bytes: file.size, name: file.name || 'photo',
      type: (await isHeic(file)) ? 'HEIC' : (file.type.split('/')[1] || 'image').toUpperCase(),
    };
    bitmap.close();
    src = canvas;
    autoFrame();
    await show('edit');
    if (id !== job) return;
    update();
  } catch (error) {
    if (id !== job) return;
    toast(error.message);
    await show(back);
    if (back === 'edit') update();
  }
}

/* ---------- crop ---------- */

function cropRect() {
  const width = Math.min(src.width, src.height / 1.5) / zoom;
  const height = width * 1.5;
  cx = clamp(cx, width / 2, src.width - width / 2);
  cy = clamp(cy, height / 2, src.height - height / 2);
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

// Slide the largest 4:6 window along each axis and keep the most detailed spot,
// with a mild pull toward the centre.
// ponytail: edge-energy heuristic, not face detection; swap in a face model if portraits miss.
function autoFrame() {
  zoom = 1;
  const s = 96 / Math.max(src.width, src.height);
  const w = Math.max(1, Math.round(src.width * s)), h = Math.max(1, Math.round(src.height * s));
  const small = makeCanvas(w, h).getContext('2d', { willReadFrequently: true });
  small.drawImage(src, 0, 0, w, h);
  const { data } = small.getImageData(0, 0, w, h);
  const luma = (x, y) => { const i = (y * w + x) * 4; return data[i] * .299 + data[i + 1] * .587 + data[i + 2] * .114; };
  const cols = new Array(w).fill(0), rows = new Array(h).fill(0);
  for (let y = 1; y < h; y++) {
    for (let x = 1; x < w; x++) {
      const edge = Math.abs(luma(x, y) - luma(x - 1, y)) + Math.abs(luma(x, y) - luma(x, y - 1));
      cols[x] += edge;
      rows[y] += edge;
    }
  }
  const bestCentre = (energy, size) => {
    const n = clamp(Math.round(size), 1, energy.length);
    const mid = (energy.length - n) / 2;
    const score = (start) => {
      let sum = 0;
      for (let i = start; i < start + n; i++) sum += energy[i];
      return sum * (1 - .4 * Math.abs(start - mid) / (mid || 1));
    };
    let best = Math.round(mid);
    for (let start = 0; start <= energy.length - n; start++) if (score(start) > score(best)) best = start;
    return best === Math.round(mid) ? energy.length / 2 : best + n / 2;
  };
  const width = Math.min(src.width, src.height / 1.5);
  cx = bestCentre(cols, width * s) / s;
  cy = bestCentre(rows, width * 1.5 * s) / s;
}

function rotate(direction) {
  const canvas = makeCanvas(src.height, src.width);
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(direction * Math.PI / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  [cx, cy] = direction > 0 ? [src.height - cy, cx] : [cy, src.width - cx];
  [original.width, original.height] = [original.height, original.width];
  src = canvas;
  update();
  preview.animate([{ transform: `rotate(${-90 * direction}deg) scale(1.5)` }, { transform: 'none' }],
    { duration: 450, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

function draw() {
  const r = cropRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.round(stage.clientWidth * dpr), height = Math.round(width * 1.5);
  if (preview.width !== width) Object.assign(preview, { width, height });
  preview.getContext('2d').drawImage(src, r.x, r.y, r.width, r.height, 0, 0, width, height);

  const s = 280 / Math.max(src.width, src.height);
  mini.width = Math.round(src.width * s);
  mini.height = Math.round(src.height * s);
  const ctx = mini.getContext('2d');
  ctx.drawImage(src, 0, 0, mini.width, mini.height);
  ctx.fillStyle = '#000b';
  ctx.fillRect(0, 0, mini.width, mini.height);
  ctx.drawImage(src, r.x, r.y, r.width, r.height, r.x * s, r.y * s, r.width * s, r.height * s);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.strokeRect(r.x * s, r.y * s, r.width * s, r.height * s);
}

/* ---------- compress ---------- */

function toJpeg(canvas, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => (blob ? resolve(blob) : reject(new Error('Export failed. The device may be out of memory.'))),
    'image/jpeg', quality));
}

// Keep pixels, trade quality first (binary search); shrink only if quality would drop too far.
async function compress(canvas) {
  for (;;) {
    const at = (blob, quality) => ({ blob, quality, width: canvas.width, height: canvas.height });
    const top = await toJpeg(canvas, .92);
    if (top.size <= LIMIT) return at(top, .92);
    let low = .6, high = .92, best = null;
    for (let i = 0; i < 5; i++) {
      const quality = (low + high) / 2;
      const blob = await toJpeg(canvas, quality);
      if (blob.size <= LIMIT) { best = at(blob, quality); low = quality; } else high = quality;
    }
    if (best) return best;
    const width = Math.floor(canvas.width * .85) & ~1;
    const smaller = makeCanvas(width, width * 1.5);
    smaller.getContext('2d').drawImage(canvas, 0, 0, smaller.width, smaller.height);
    canvas = smaller;
  }
}

function renderOutput() {
  const r = cropRect();
  const width = Math.max(2, Math.floor(Math.min(MAX_OUT_WIDTH, r.width)) & ~1); // even => exact 2:3
  const canvas = makeCanvas(width, width * 1.5);
  canvas.getContext('2d').drawImage(src, r.x, r.y, r.width, r.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function encode() {
  const v = version;
  try {
    const output = await compress(renderOutput());
    if (v !== version) return;
    result = output;
  } catch (error) {
    return toast(error.message);
  }
  countTo(result.blob.size);
  $('#fill').style.width = `${(result.blob.size / LIMIT) * 100}%`;
  $('#detail').textContent = `${result.width} × ${result.height} JPEG · quality ${Math.round(result.quality * 100)}`;
  $('#warn').hidden = result.width >= 1200;
  $('#warn').textContent = 'This crop is small: a 4×6 inch print would be below 300 dpi.';
  $('#download').disabled = false;
  $('#download').textContent = 'Download';
  $('#share').hidden = !canShare();
}

// Call after any change to the frame.
function update() {
  draw();
  $('#zoom').value = zoom;
  $('#name').textContent = original.name;
  $('#meta').textContent = `${original.type} · ${original.width} × ${original.height} · ${megabytes(original.bytes)}`;
  result = null;
  version++;
  const button = $('#download');
  button.disabled = true;
  button.classList.remove('done');
  button.textContent = 'Compressing…';
  clearTimeout(timer);
  timer = setTimeout(encode, 250);
}

/* ---------- ui ---------- */

function show(view) {
  const swap = () => { $('main').dataset.view = view; };
  if (!document.startViewTransition) return swap();
  const transition = document.startViewTransition(swap);
  transition.ready.catch(() => {}); // rejects when a newer transition skips this one
  return transition.updateCallbackDone;
}

function step(text) { $('#step').textContent = text; }

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 4500);
}

let shown = 0, frame;
function countTo(target) {
  const from = shown, start = performance.now();
  cancelAnimationFrame(frame);
  const tick = (now) => {
    const t = clamp((now - start) / 600, 0, 1);
    shown = from + (target - from) * (1 - (1 - t) ** 3);
    $('#size').textContent = megabytes(shown);
    if (t < 1) frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

function outputFile() {
  const base = original.name.replace(/\.[^.]+$/, '') || 'photo';
  return new File([result.blob], `${base}-4x6.jpg`, { type: 'image/jpeg' });
}

// Phones only: the share sheet is how you get a file into the camera roll.
function canShare() {
  return matchMedia('(pointer: coarse)').matches && !!navigator.canShare?.({ files: [outputFile()] });
}

$('#download').onclick = () => {
  const file = outputFile();
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  $('#download').classList.add('done');
  $('#download').textContent = '✓ Downloaded';
};
$('#share').onclick = () => navigator.share({ files: [outputFile()] }).catch(() => {}); // cancel is not an error

$('#input').onchange = (e) => { open(e.target.files[0]); e.target.value = ''; };
$('#again').onclick = () => $('#input').click();
$('#left').onclick = () => rotate(-1);
$('#right').onclick = () => rotate(1);
$('#auto').onclick = () => { autoFrame(); update(); };

function setZoom(value) { zoom = clamp(value, 1, 4); update(); }
function pan(dx, dy) { cx += dx; cy += dy; update(); }

$('#zoom').oninput = (e) => setZoom(+e.target.value);
stage.addEventListener('wheel', (e) => { e.preventDefault(); setZoom(zoom * Math.exp(-e.deltaY * .0015)); }, { passive: false });

// One finger drags, two fingers pinch.
const pointers = new Map();
stage.onpointerdown = (e) => {
  stage.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, e);
  stage.classList.add('dragging');
};
stage.onpointermove = (e) => {
  const previous = pointers.get(e.pointerId);
  if (!previous) return;
  pointers.set(e.pointerId, e);
  if (pointers.size > 1) {
    const other = [...pointers.values()].find((p) => p.pointerId !== e.pointerId);
    const distance = (p) => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY);
    return setZoom(zoom * distance(e) / (distance(previous) || 1));
  }
  const k = cropRect().width / stage.clientWidth;
  pan((previous.clientX - e.clientX) * k, (previous.clientY - e.clientY) * k);
};
stage.onpointerup = stage.onpointercancel = (e) => {
  pointers.delete(e.pointerId);
  if (!pointers.size) stage.classList.remove('dragging');
};
stage.onkeydown = (e) => {
  const d = cropRect().width * .04;
  const actions = {
    ArrowLeft: () => pan(-d, 0), ArrowRight: () => pan(d, 0), ArrowUp: () => pan(0, -d), ArrowDown: () => pan(0, d),
    '+': () => setZoom(zoom * 1.1), '=': () => setZoom(zoom * 1.1), '-': () => setZoom(zoom / 1.1),
  };
  if (actions[e.key]) { e.preventDefault(); actions[e.key](); }
};
mini.onclick = (e) => {
  cx = (e.offsetX / mini.clientWidth) * src.width;
  cy = (e.offsetY / mini.clientHeight) * src.height;
  update();
};

addEventListener('resize', () => { if (src && $('main').dataset.view === 'edit') draw(); });
addEventListener('paste', (e) => open(e.clipboardData.files[0]));
addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.add('over');
});
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('over');
  open(e.dataTransfer.files[0]);
});
