// Pre-rendered native street presentation.
//
// The 3D drive (same camera path, route, materials and car as
// native/presentation.mjs) is rendered offline, frame by frame, from that very
// module (marketing/tools/site-frames). The visitor's phone only draws one
// decoded image per scroll position: no WebGL context, no 2.5 MB engine boot,
// no shader compilation and no tile parsing while the visitor starts to scroll.
// Contract is identical to mountNativePresentation: the caller owns progress,
// easing and requestAnimationFrame; this adapter never runs an own animation.
const clamp = value => Math.max(0, Math.min(1, Number(value) || 0));
const FETCH_CONCURRENCY = 4;
const DECODE_CONCURRENCY = 2;
// Decoded-bitmap window around the current frame (about 5 MB each on phones).
const WINDOW_BEHIND = 2;
const WINDOW_AHEAD = 5;
const KEEP_BEHIND = 4;
const KEEP_AHEAD = 7;
const RELEASE_HIDDEN_MS = 4000;

export async function mountFramePresentation({host, manifestUrl = new URL('./frames/manifest.json', import.meta.url), reducedMotion} = {}) {
  if (!host?.ownerDocument) throw new TypeError('A connected native presentation host is required');
  const doc = host.ownerDocument, win = doc.defaultView || window;
  const query = typeof reducedMotion === 'object' && reducedMotion ? reducedMotion : win.matchMedia('(prefers-reduced-motion: reduce)');
  const isReduced = () => reducedMotion === true || query.matches === true;
  const abort = new AbortController();
  const manifestHref = new URL(manifestUrl, location.href);
  if (manifestHref.origin !== location.origin) throw new Error('Frame presentation assets must be same-origin');

  let disposed = false, requestedVisible = true, progress = 0, ready = false, drawCount = 0, lastKey = '';
  let manifest = null, setName = '', set = null, count = 0, blobs = [], bitmaps = new Map(), decoding = new Set(), fetching = new Set();
  let order = [], orderCursor = 0, loaded = 0, canvas, context, cssWidth = 0, cssHeight = 0, ratio = 1, crop = null, hiddenTimer = 0, generation = 0;
  let resolveReady;
  const whenReady = new Promise(resolve => { resolveReady = resolve; });
  const visible = () => requestedVisible && !doc.hidden && !disposed;
  const write = (name, value) => { if (host.dataset[name] !== value) host.dataset[name] = value; };

  canvas = doc.createElement('canvas');
  canvas.className = 'native-frames';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
  context = canvas.getContext('2d', {alpha: false, desynchronized: false});
  if (!context) throw new Error('2D canvas unavailable');
  host.append(canvas);
  write('nativeMode', 'frames');
  write('nativeReady', 'false');
  write('nativeState', 'loading');

  function fallback() {
    if (disposed) return;
    if (!ready) resolveReady({state: 'fallback'});
    dispose();
    write('nativeState', 'fallback');
  }

  function chooseSet() {
    const width = Math.max(1, host.clientWidth), height = Math.max(1, host.clientHeight), aspect = width / height;
    let best = '', distance = Infinity;
    for (const [name, candidate] of Object.entries(manifest.sets)) {
      const d = Math.abs(Math.log(aspect / (candidate.width / candidate.height)));
      if (d < distance) { distance = d; best = name; }
    }
    return best;
  }

  function measure() {
    cssWidth = Math.max(1, host.clientWidth);
    cssHeight = Math.max(1, host.clientHeight);
    const cover = Math.max(cssWidth / set.width, cssHeight / set.height);
    // Never allocate more canvas pixels than the frames themselves carry.
    ratio = Math.max(1, Math.min(win.devicePixelRatio || 1, 2, 1 / cover));
    const width = Math.max(1, Math.round(cssWidth * ratio)), height = Math.max(1, Math.round(cssHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; lastKey = ''; }
    // Centre crop of the frame onto the carrier, exactly like the live map's
    // centred camera at a different aspect ratio.
    const targetAspect = cssWidth / cssHeight, frameAspect = set.width / set.height;
    if (frameAspect > targetAspect) { const sw = set.height * targetAspect; crop = {sx: (set.width - sw) / 2, sy: 0, sw, sh: set.height}; }
    else { const sh = set.width / targetAspect; crop = {sx: 0, sy: (set.height - sh) / 2, sw: set.width, sh}; }
  }

  function frameUrl(index) {
    return new URL(set.path + String(index).padStart(3, '0') + '.' + set.ext, manifestHref).href;
  }

  function buildOrder() {
    // Coarse-to-fine: the first scroll already shows the whole drive, finer
    // frames fill in between while the visitor reads the opening.
    const seen = new Set(), list = [];
    for (const stride of [count - 1, 16, 8, 4, 2, 1]) for (let i = 0; i < count; i += stride) if (!seen.has(i)) { seen.add(i); list.push(i); }
    if (!seen.has(count - 1)) list.push(count - 1);
    return list;
  }

  function wanted() {
    const f = (isReduced() ? 0 : progress) * (count - 1), center = Math.round(f), list = [];
    for (let d = 0; d <= WINDOW_AHEAD; d++) { if (center + d < count) list.push(center + d); if (d && d <= WINDOW_BEHIND && center - d >= 0) list.push(center - d); }
    return list;
  }

  function pump() {
    if (disposed) return;
    const mine = generation;
    while (fetching.size < FETCH_CONCURRENCY) {
      // Frames around the current scroll position first, then the coarse-to-fine sweep.
      let next = wanted().find(i => !blobs[i] && !fetching.has(i));
      if (next === undefined) {
        while (orderCursor < order.length && (blobs[order[orderCursor]] || fetching.has(order[orderCursor]))) orderCursor++;
        if (orderCursor >= order.length) break;
        next = order[orderCursor++];
      }
      fetching.add(next);
      const options = {credentials: 'omit', signal: abort.signal, cache: 'force-cache'};
      try { options.priority = next === 0 ? 'high' : 'low'; } catch {}
      fetch(frameUrl(next), options).then(response => {
        if (!response.ok) throw new Error('frame unavailable');
        return response.blob();
      }).then(blob => {
        if (disposed || mine !== generation) return;
        blobs[next] = blob; loaded++;
        write('nativeFramesLoaded', String(loaded));
        fetching.delete(next);
        schedule();
        pump();
      }).catch(error => {
        fetching.delete(next);
        if (disposed || abort.signal.aborted || mine !== generation) return;
        if (next === 0) fallback();
        else setTimeout(pump, 1500);
      });
    }
  }

  function decode(index) {
    if (bitmaps.has(index) || decoding.has(index) || !blobs[index] || decoding.size >= DECODE_CONCURRENCY) return;
    const mine = generation;
    decoding.add(index);
    // Off-main-thread decode; the draw itself only composites a ready bitmap.
    createImageBitmap(blobs[index]).then(bitmap => {
      decoding.delete(index);
      if (disposed || mine !== generation) { bitmap.close?.(); return; }
      bitmaps.set(index, bitmap);
      write('nativeFramesDecoded', String(bitmaps.size));
      if (!ready && index === 0) {
        ready = true;
        draw(true);
        write('nativeReady', 'true');
        write('nativeState', 'ready');
        resolveReady({...snapshot(), ready: true});
      } else schedule();
      prepare();
    }).catch(() => {
      decoding.delete(index);
      if (!disposed && index === 0 && !ready) fallback();
    });
  }

  function prepare() {
    if (disposed) return;
    const f = (isReduced() ? 0 : progress) * (count - 1), center = Math.round(f);
    for (const index of wanted()) decode(index);
    // Bounded memory: decoded bitmaps outside the working window are released;
    // the compressed frames stay cached for a fast re-decode on the way back.
    for (const [index, bitmap] of bitmaps) if (index !== 0 && (index < center - KEEP_BEHIND || index > center + KEEP_AHEAD)) { bitmap.close?.(); bitmaps.delete(index); }
  }

  function nearestDecoded(f) {
    let best = -1, distance = Infinity;
    for (const index of bitmaps.keys()) { const d = Math.abs(index - f); if (d < distance) { distance = d; best = index; } }
    return best;
  }

  function draw(force = false) {
    if (disposed || !ready || !visible()) return;
    const f = (isReduced() ? 0 : progress) * (count - 1), i0 = Math.floor(f), i1 = Math.min(count - 1, i0 + 1), t = f - i0;
    let a = bitmaps.get(i0), b = t > .004 ? bitmaps.get(i1) : null, alpha = t, ia = i0, ib = i1;
    if (!a) {
      // Not decoded yet: show the closest ready frame instead of a blank plane.
      ia = nearestDecoded(f); a = bitmaps.get(ia); b = null; alpha = 0;
      if (!a) return;
    } else if (t > .004 && !b) { b = null; alpha = 0; }
    const key = ia + ':' + (b ? ib + ':' + Math.round(alpha * 48) : '') + ':' + canvas.width + 'x' + canvas.height;
    if (!force && key === lastKey) return;
    lastKey = key;
    const {sx, sy, sw, sh} = crop;
    context.globalAlpha = 1;
    context.drawImage(a, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    if (b && alpha > 0) {
      // Neighbouring frames differ by half a metre of travel; a short blend
      // keeps slow scrolling continuous between them.
      context.globalAlpha = alpha;
      context.drawImage(b, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      context.globalAlpha = 1;
    }
    drawCount++;
  }

  // Draws happen synchronously inside the owner's frame (setProgress), so the
  // frame and every other scroll-linked layer always move together.
  function schedule() { draw(); prepare(); }

  function snapshot() {
    return {progress, reducedMotion: isReduced(), visible: visible(), ready, modelReady: ready, frames: drawCount, canvas: [canvas?.width || 0, canvas?.height || 0], css: [cssWidth, cssHeight], dpr: ratio, set: setName, count, loaded, decoded: bitmaps.size, mode: 'frames'};
  }

  function releaseDecoded() {
    for (const [index, bitmap] of bitmaps) if (index !== 0) { bitmap.close?.(); bitmaps.delete(index); }
    write('nativeFramesDecoded', String(bitmaps.size));
  }

  function setVisible(value) {
    const next = Boolean(value);
    if (next === requestedVisible || disposed) return;
    requestedVisible = next;
    clearTimeout(hiddenTimer);
    if (next) { lastKey = ''; schedule(); }
    else hiddenTimer = setTimeout(releaseDecoded, RELEASE_HIDDEN_MS);
    write('nativeVisible', String(next));
  }

  function switchSet(name) {
    generation++;
    for (const bitmap of bitmaps.values()) bitmap.close?.();
    bitmaps = new Map(); decoding = new Set(); fetching = new Set(); blobs = []; loaded = 0; lastKey = '';
    setName = name; set = manifest.sets[name]; count = manifest.count;
    order = buildOrder(); orderCursor = 0;
    write('nativeFrameSet', name);
    measure();
    pump();
    decodeWhenAvailable(0);
  }

  function decodeWhenAvailable(index) {
    if (blobs[index]) { decode(index); return; }
    const mine = generation, wait = () => { if (disposed || mine !== generation) return; if (blobs[index]) decode(index); else setTimeout(wait, 60); };
    setTimeout(wait, 60);
  }

  function resize() {
    if (disposed || !manifest) return;
    const name = chooseSet();
    // An orientation change swaps to the other render; the last image stays
    // on the canvas until the new set's first frame is decoded.
    if (name !== setName) { ready = false; switchSet(name); return; }
    measure();
    lastKey = '';
    draw(true);
  }

  function setProgress(value) {
    if (disposed || !Number.isFinite(value)) return;
    const next = clamp(value);
    if (next === progress) return;
    progress = next;
    write('nativeProgress', progress.toFixed(4));
    draw();
    prepare();
    pump();
  }

  function onVisibility() { if (!doc.hidden && visible()) { lastKey = ''; draw(true); } }
  function onPreference() { lastKey = ''; draw(true); }
  doc.addEventListener('visibilitychange', onVisibility);
  query.addEventListener?.('change', onPreference);

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(hiddenTimer);
    abort.abort();
    doc.removeEventListener('visibilitychange', onVisibility);
    query.removeEventListener?.('change', onPreference);
    for (const bitmap of bitmaps.values()) bitmap.close?.();
    bitmaps.clear();
    blobs = [];
    canvas?.remove();
    credits?.remove();
    write('nativeState', 'disposed');
    if (!ready) resolveReady({state: 'disposed'});
  }

  // The same compact attribution mark the live map drew in this corner.
  const credits = doc.createElement('div');
  credits.className = 'native-frames-credits';
  credits.setAttribute('aria-hidden', 'true');
  credits.style.cssText = 'position:absolute;left:10px;bottom:10px;width:24px;height:24px;border-radius:12px;background:#fff center/24px no-repeat url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2224%22 height=%2224%22 fill-rule=%22evenodd%22 viewBox=%220 0 20 20%22%3E%3Cpath d=%22M4 10a6 6 0 1 0 12 0 6 6 0 1 0-12 0m5-3a1 1 0 1 0 2 0 1 1 0 1 0-2 0m0 3a1 1 0 1 1 2 0v3a1 1 0 1 1-2 0%22/%3E%3C/svg%3E");pointer-events:none;z-index:2';

  try {
    const response = await fetch(manifestHref.href, {credentials: 'omit', signal: abort.signal, cache: 'no-cache'});
    if (!response.ok) throw new Error('frame manifest unavailable');
    manifest = await response.json();
    if (!manifest?.sets || !Number.isInteger(manifest.count) || manifest.count < 2) throw new Error('frame manifest invalid');
    if (manifest.attribution) credits.title = manifest.attribution;
    host.append(credits);
    switchSet(chooseSet());
  } catch (error) {
    fallback();
    throw error;
  }
  return {setProgress, setVisible, resize, dispose, snapshot, whenReady};
}
