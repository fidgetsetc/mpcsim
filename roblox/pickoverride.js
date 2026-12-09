/*!
 * file-picker-override.js
 *
 * Intercepts file picker dialogs on a page and serves predefined files instead.
 *
 * Intercepts:
 *   - <input type="file"> (user clicks, labels, programmatic .click(), .showPicker())
 *   - window.showOpenFilePicker()
 *   - window.showSaveFilePicker()
 *   - window.showDirectoryPicker()
 *
 * USAGE
 *   Load it FIRST, before the page's own scripts:
 *     <script src="file-picker-override.js"></script>
 *
 *   Edit CONFIG below, or define window.FILE_PICKER_CONFIG before loading
 *   this script (it is merged over the defaults).
 *
 *   Runtime inspection / control from the console:
 *     FilePickerInspector.log            -> every picker invocation seen
 *     FilePickerInspector.addFile({...}) -> add a file entry at runtime
 *     FilePickerInspector.config         -> live config object
 *     FilePickerInspector.disable() / .enable()
 *
 * FILE ENTRY FORMAT (CONFIG.files)
 *   {
 *     name: 'data.json',            // required, file name
 *     // Content source: provide ONE of these
 *     url: 'assets/data.json',      // fetched lazily (must be same-origin or CORS-enabled)
 *     text: '{"hello":"world"}',    // inline text
 *     base64: 'iVBORw0KGgo...',     // inline binary
 *
 *     type: 'application/json',     // optional, guessed from extension if omitted
 *     lastModified: 1700000000000,  // optional
 *     path: 'sub/dir/data.json',    // optional, used for directory pickers
 *     for: ['#avatarInput', fn],    // optional, restrict to specific pickers:
 *                                   //   CSS selector string (inputs only), or
 *                                   //   function(ctx) => boolean
 *   }
 *
 *   ctx = { kind: 'input'|'open'|'save'|'directory', element, accept: [...],
 *           multiple, options }
 */
(() => {
  'use strict';

  /* ------------------------------------------------------------------ *
   * CONFIG
   * ------------------------------------------------------------------ */
  const DEFAULTS = {
    enabled: true,

    // 'auto' : silently supply every matching file (respecting "multiple")
    // 'ask'  : show a small in-page chooser listing the matching files
    mode: 'ask',

    // true : don't check files against the picker's accept filter; every
    //        configured file is offered to every picker
    ignoreAccept: true,

    // true : fully download each chosen file (showing a "Downloading…" toast)
    //        BEFORE handing it to the page. If the download fails, the page
    //        receives nothing.
    downloadFirst: true,

    // true : additionally save each downloaded file to the user's disk via a
    //        normal browser download before loading it into the page
    saveToDisk: false,

    // If no predefined file matches a picker, open the real native dialog?
    fallbackToNative: false,

    // Save picker behaviour:
    //   'memory'   : fake handle; written data is kept in memory
    //   'download' : fake handle; on close, the data is downloaded
    //   'native'   : don't intercept save pickers
    saveBehavior: 'memory',

    // Intercept showDirectoryPicker / <input webkitdirectory>
    interceptDirectory: true,

    logToConsole: true,

    files: [
      // Examples (replace with your own):
      // { name: 'sample.txt', text: 'Hello from a predefined file!' },
      // { name: 'photo.png', url: 'assets/photo.png' },
      // { name: 'config.json', text: '{"a":1}', for: ['#configInput'] },
    ],
  };

  const CONFIG = Object.assign({}, DEFAULTS, window.FILE_PICKER_CONFIG || {});
  CONFIG.files = (CONFIG.files || []).slice();

  /* ------------------------------------------------------------------ *
   * Utilities
   * ------------------------------------------------------------------ */
  const MIME = {
    txt: 'text/plain', md: 'text/markdown', html: 'text/html', htm: 'text/html',
    css: 'text/css', js: 'text/javascript', json: 'application/json',
    csv: 'text/csv', xml: 'application/xml', pdf: 'application/pdf',
    rbxlx: 'application/xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
    mp4: 'video/mp4', webm: 'video/webm',
    zip: 'application/zip', wasm: 'application/wasm',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  CONFIG.files = [
  { name: 'Note that maps are currently not interactable, but you can explore them and chat in multiplayer.', url: 'https://cdn.jsdelivr.net/gh/fidgetsetc/mpcgamestore@main/rbxl/Roblox HQ.rbxlx' },
  { name: 'Community Construction', url: 'https://cdn.jsdelivr.net/gh/fidgetsetc/mpcgamestore@main/rbxl/Community Construction.rbxlx' },
  { name: 'Crossroads', url: 'https://cdn.jsdelivr.net/gh/fidgetsetc/mpcgamestore@main/rbxl/Crossroads.rbxlx' },
  { name: 'Roblox HQ', url: 'https://cdn.jsdelivr.net/gh/fidgetsetc/mpcgamestore@main/rbxl/Roblox HQ.rbxlx' },
]

  const extOf = (name) => (name.split('.').pop() || '').toLowerCase();
  const guessType = (name) => MIME[extOf(name)] || 'application/octet-stream';

  const base64ToBytes = (b64) => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  const log = [];
  const record = (info) => {
    const entry = Object.assign({ time: new Date().toISOString() }, info);
    log.push(entry);
    if (CONFIG.logToConsole) console.log('[FilePickerOverride]', entry);
    try {
      window.dispatchEvent(new CustomEvent('filepicker:inspect', { detail: entry }));
    } catch (_) { /* ignore */ }
  };

  /* ------------------------------------------------------------------ *
   * Accept-filter matching
   * ------------------------------------------------------------------ */
  // Normalises tokens like ".png", "image/*", "image/png"
  const acceptMatches = (entry, tokens) => {
    if (!tokens || !tokens.length) return true;
    const name = entry.name.toLowerCase();
    const type = (entry.type || guessType(entry.name)).toLowerCase();
    return tokens.some((t) => {
      t = String(t).trim().toLowerCase();
      if (!t) return false;
      if (t.startsWith('.')) return name.endsWith(t);
      if (t.endsWith('/*')) return type.startsWith(t.slice(0, -1));
      return type === t;
    });
  };

  // From showOpenFilePicker options.types => flat token list
  const tokensFromPickerOptions = (options) => {
    if (!options || !options.types || !options.types.length) return [];
    if (options.excludeAcceptAllOption === false) return [];
    const tokens = [];
    for (const t of options.types) {
      for (const [mime, exts] of Object.entries(t.accept || {})) {
        tokens.push(mime);
        (Array.isArray(exts) ? exts : [exts]).forEach((e) => tokens.push(e));
      }
    }
    return tokens;
  };

  const forMatches = (entry, ctx) => {
    if (!entry.for) return true;
    const rules = Array.isArray(entry.for) ? entry.for : [entry.for];
    return rules.some((r) => {
      if (typeof r === 'function') {
        try { return !!r(ctx); } catch (_) { return false; }
      }
      if (typeof r === 'string') {
        return !!(ctx.element && ctx.element.matches && ctx.element.matches(r));
      }
      return false;
    });
  };

  const candidatesFor = (ctx) =>
    CONFIG.files.filter(
      (e) =>
        forMatches(e, ctx) &&
        (CONFIG.ignoreAccept || ctx.kind === 'directory' || acceptMatches(e, ctx.accept))
    );

  /* ------------------------------------------------------------------ *
   * Loading file content (in-memory VFS so saved edits persist)
   * ------------------------------------------------------------------ */
  const vfs = new Map(); // entry -> { bytes: Uint8Array, lastModified }

  async function loadBytes(entry) {
    if (vfs.has(entry)) return vfs.get(entry).bytes;
    let bytes;
    if (entry.bytes instanceof Uint8Array) bytes = entry.bytes;
    else if (typeof entry.text === 'string') bytes = new TextEncoder().encode(entry.text);
    else if (typeof entry.base64 === 'string') bytes = base64ToBytes(entry.base64);
    else if (entry.url) {
      const res = await fetch(entry.url);
      if (!res.ok) throw new Error(`Failed to fetch ${entry.url}: ${res.status}`);
      bytes = new Uint8Array(await res.arrayBuffer());
    } else bytes = new Uint8Array(0);
    vfs.set(entry, { bytes, lastModified: entry.lastModified || Date.now() });
    return bytes;
  }

  async function toFile(entry, { withPath = false } = {}) {
    const bytes = await loadBytes(entry);
    const meta = vfs.get(entry);
    const file = new File([bytes], entry.name, {
      type: entry.type || guessType(entry.name),
      lastModified: meta.lastModified,
    });
    if (withPath && entry.path) {
      Object.defineProperty(file, 'webkitRelativePath', { value: entry.path });
    }
    return file;
  }

  /* ------------------------------------------------------------------ *
   * Chooser UI (shadow DOM so page CSS can't interfere)
   * ------------------------------------------------------------------ */
  function showToast(msg) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;right:0;bottom:24px;z-index:2147483647;' +
      'display:flex;justify-content:center;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText = 'background:#222;color:#fff;font:14px system-ui,sans-serif;' +
      'padding:10px 18px;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.35)';
    box.textContent = msg;
    root.append(box);
    document.documentElement.append(host);
    return { set: (m) => { box.textContent = m; }, remove: () => host.remove() };
  }

  function saveToDisk(entry) {
    const bytes = vfs.get(entry).bytes;
    const url = URL.createObjectURL(new Blob([bytes], { type: entry.type || guessType(entry.name) }));
    const a = document.createElement('a');
    a.href = url;
    a.download = entry.name.split('/').pop();
    document.documentElement.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // Download everything first, then let the caller load it.
  async function prepare(entries) {
    if (!CONFIG.downloadFirst) return entries;
    const toast = showToast(
      `Downloading ${entries.length > 1 ? entries.length + ' files' : entries[0].name}…`
    );
    try {
      await Promise.all(entries.map(loadBytes));
      if (CONFIG.saveToDisk) entries.forEach(saveToDisk);
      record({ kind: 'downloaded', files: entries.map((e) => e.name) });
      toast.remove();
      return entries;
    } catch (err) {
      toast.set('Download failed: ' + err.message);
      setTimeout(toast.remove, 3500);
      throw err;
    }
  }

  function showChooser(candidates, { multiple, title }) {
    return new Promise((resolve) => {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;';
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `
        <style>
          .bg{position:absolute;inset:0;background:rgba(0,0,0,.45);display:flex;
              align-items:center;justify-content:center;font:14px system-ui,sans-serif}
          .box{background:#fff;color:#111;border-radius:10px;min-width:300px;max-width:90vw;
               max-height:80vh;display:flex;flex-direction:column;box-shadow:0 10px 40px rgba(0,0,0,.35)}
          h3{margin:0;padding:14px 18px;font-size:15px;border-bottom:1px solid #ddd}
          ul{list-style:none;margin:0;padding:6px 0;overflow:auto}
          li label{display:flex;gap:10px;align-items:center;padding:8px 18px;cursor:pointer}
          li label:hover{background:#f2f2f2}
          .sub{color:#777;font-size:12px}
          .row{display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid #ddd}
          button{font:inherit;padding:6px 14px;border-radius:6px;border:1px solid #bbb;background:#fafafa;cursor:pointer}
          button.ok{background:#2563eb;border-color:#2563eb;color:#fff}
          @media (prefers-color-scheme:dark){
            .box{background:#222;color:#eee}h3,.row{border-color:#444}
            li label:hover{background:#2e2e2e}button{background:#333;color:#eee;border-color:#555}
          }
        </style>
        <div class="bg"><div class="box" role="dialog" aria-modal="true">
          <h3></h3><ul></ul>
          <div class="row"><button class="cancel">Cancel</button><button class="ok">Open</button></div>
        </div></div>`;
      root.querySelector('h3').textContent = title;
      const ul = root.querySelector('ul');
      candidates.forEach((c, i) => {
        const li = document.createElement('li');
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = multiple ? 'checkbox' : 'radio';
        input.name = 'f';
        input.value = i;
        if (!multiple && i === 0) input.checked = true;
        const span = document.createElement('span');
        span.textContent = c.path || c.name;
        const sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = c.type || guessType(c.name);
        label.append(input, span, sub);
        li.append(label);
        ul.append(li);
      });
      const done = (result) => { host.remove(); document.removeEventListener('keydown', onKey, true); resolve(result); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
      document.addEventListener('keydown', onKey, true);
      root.querySelector('.cancel').onclick = () => done(null);
      root.querySelector('.bg').addEventListener('mousedown', (e) => {
        if (e.target === e.currentTarget) done(null);
      });
      root.querySelector('.ok').onclick = () => {
        const picked = [...ul.querySelectorAll('input:checked')].map((el) => candidates[+el.value]);
        done(picked.length ? picked : null);
      };
      document.documentElement.append(host);
    });
  }

  // Returns: array of entries, null (user cancelled), or undefined (use native)
  async function choose(ctx) {
    const candidates = candidatesFor(ctx);
    record({
      kind: ctx.kind,
      accept: ctx.accept,
      multiple: ctx.multiple,
      element: ctx.element
        ? `${ctx.element.tagName.toLowerCase()}${ctx.element.id ? '#' + ctx.element.id : ''}${ctx.element.name ? '[name=' + ctx.element.name + ']' : ''}`
        : null,
      candidates: candidates.map((c) => c.name),
    });

    if (typeof CONFIG.onPick === 'function') {
      try {
        const override = await CONFIG.onPick(ctx, candidates);
        if (Array.isArray(override)) return override;
      } catch (e) { console.error(e); }
    }

    if (!candidates.length) {
      console.warn(
        '[FilePickerOverride] No predefined file matched this picker, so it was ' +
          (CONFIG.fallbackToNative ? 'passed to the native dialog.' : 'cancelled.'),
        '\nPicker accepts:', ctx.accept.length ? ctx.accept : '(anything)',
        '\nWhy each file was rejected:',
        CONFIG.files.length
          ? CONFIG.files.map((f) => ({
              name: f.name,
              type: f.type || guessType(f.name),
              matchesAccept: ctx.kind === 'directory' || acceptMatches(f, ctx.accept),
              matchesFor: forMatches(f, ctx),
            }))
          : 'CONFIG.files is empty. Add entries to it.'
      );
      return CONFIG.fallbackToNative ? undefined : null;
    }

    if (ctx.kind === 'directory') return candidates; // whole "folder"

    if (CONFIG.mode === 'auto') return ctx.multiple ? candidates : [candidates[0]];

    if (candidates.length === 1 && !ctx.multiple) return candidates;
    return showChooser(candidates, {
      multiple: ctx.multiple,
      title: ctx.kind === 'save' ? 'Save as…' : ctx.multiple ? 'Choose files' : 'Choose a file',
    });
  }

  /* ------------------------------------------------------------------ *
   * <input type="file"> interception
   * ------------------------------------------------------------------ */
  const handling = new WeakSet();

  const inputCtx = (input) => ({
    kind: input.webkitdirectory ? 'directory' : 'input',
    element: input,
    accept: (input.accept || '').split(',').map((s) => s.trim()).filter(Boolean),
    multiple: input.multiple,
  });

  const shouldIntercept = (input) =>
    CONFIG.enabled &&
    input instanceof HTMLInputElement &&
    input.type === 'file' &&
    !input.disabled &&
    (!input.webkitdirectory || CONFIG.interceptDirectory);

  async function runInput(input) {
    if (handling.has(input)) return;
    handling.add(input);
    try {
      const ctx = inputCtx(input);
      const chosen = await choose(ctx);
      if (chosen === undefined) {
        // Fall back to native dialog
        handling.delete(input);
        nativeClick.call(input);
        return;
      }
      if (chosen === null) {
        input.dispatchEvent(new Event('cancel', { bubbles: true }));
        return;
      }
      await prepare(chosen);
      const dt = new DataTransfer();
      for (const entry of chosen) {
        dt.items.add(await toFile(entry, { withPath: ctx.kind === 'directory' }));
        if (!input.multiple && ctx.kind !== 'directory') break;
      }
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (err) {
      console.error('[FilePickerOverride] input error', err);
    } finally {
      handling.delete(input);
    }
  }

  const nativeClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (shouldIntercept(this)) { runInput(this); return; }
    return nativeClick.apply(this, arguments);
  };

  if (HTMLInputElement.prototype.showPicker) {
    const nativeShowPicker = HTMLInputElement.prototype.showPicker;
    HTMLInputElement.prototype.showPicker = function () {
      if (shouldIntercept(this)) { runInput(this); return; }
      return nativeShowPicker.apply(this, arguments);
    };
  }

  // Catches real clicks, and label -> input activation
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement) || !shouldIntercept(t)) return;
      if (handling.has(t)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      runInput(t);
    },
    true
  );

  /* ------------------------------------------------------------------ *
   * File System Access API: handles
   * ------------------------------------------------------------------ */
  class FakeWritable {
    constructor(entry, onClose) {
      this._entry = entry;
      this._onClose = onClose;
      this._buf = new Uint8Array(0);
      this._pos = 0;
    }
    async _bytesOf(data) {
      if (typeof data === 'string') return new TextEncoder().encode(data);
      if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
      if (data instanceof ArrayBuffer) return new Uint8Array(data);
      if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      return new Uint8Array(0);
    }
    async write(chunk) {
      let data = chunk;
      if (chunk && typeof chunk === 'object' && 'type' in chunk && !(chunk instanceof Blob)) {
        if (chunk.type === 'seek') { this._pos = chunk.position; return; }
        if (chunk.type === 'truncate') { this._buf = this._buf.slice(0, chunk.size); return; }
        if (typeof chunk.position === 'number') this._pos = chunk.position;
        data = chunk.data;
      }
      const bytes = await this._bytesOf(data);
      const end = this._pos + bytes.length;
      if (end > this._buf.length) {
        const nb = new Uint8Array(end);
        nb.set(this._buf);
        this._buf = nb;
      }
      this._buf.set(bytes, this._pos);
      this._pos = end;
    }
    async seek(p) { this._pos = p; }
    async truncate(s) { this._buf = this._buf.slice(0, s); }
    async close() { await this._onClose(this._buf); }
    async abort() {}
  }

  class FakeFileHandle {
    constructor(entry) {
      this.kind = 'file';
      this.name = entry.name.split('/').pop();
      this._entry = entry;
    }
    async getFile() { return toFile(this._entry); }
    async createWritable() {
      return new FakeWritable(this._entry, async (bytes) => {
        vfs.set(this._entry, { bytes, lastModified: Date.now() });
        if (CONFIG.saveBehavior === 'download') {
          const url = URL.createObjectURL(await toFile(this._entry));
          const a = document.createElement('a');
          a.href = url;
          a.download = this.name;
          document.documentElement.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        }
        record({ kind: 'write', file: this.name, size: bytes.length });
      });
    }
    async isSameEntry(other) { return other && other._entry === this._entry; }
    async queryPermission() { return 'granted'; }
    async requestPermission() { return 'granted'; }
  }

  class FakeDirHandle {
    constructor(name, entries) {
      this.kind = 'directory';
      this.name = name;
      this._entries = entries; // flat list with .path
    }
    async *entries() {
      const seen = new Set();
      for (const e of this._entries) {
        const parts = (e.path || e.name).split('/');
        if (parts.length === 1) {
          yield [parts[0], new FakeFileHandle(e)];
        } else if (!seen.has(parts[0])) {
          seen.add(parts[0]);
          yield [parts[0], await this.getDirectoryHandle(parts[0])];
        }
      }
    }
    async *keys() { for await (const [k] of this.entries()) yield k; }
    async *values() { for await (const [, v] of this.entries()) yield v; }
    [Symbol.asyncIterator]() { return this.entries(); }
    async getFileHandle(name) {
      const e = this._entries.find((x) => (x.path || x.name) === name);
      if (!e) throw new DOMException('File not found', 'NotFoundError');
      return new FakeFileHandle(e);
    }
    async getDirectoryHandle(name) {
      const sub = this._entries
        .filter((x) => (x.path || x.name).startsWith(name + '/'))
        .map((x) => Object.assign({}, x, { path: (x.path || x.name).slice(name.length + 1) }));
      if (!sub.length) throw new DOMException('Directory not found', 'NotFoundError');
      return new FakeDirHandle(name, sub);
    }
    async queryPermission() { return 'granted'; }
    async requestPermission() { return 'granted'; }
  }

  const abort = () => new DOMException('The user aborted a request.', 'AbortError');

  /* ------------------------------------------------------------------ *
   * Patch window.show*Picker
   * ------------------------------------------------------------------ */
  const native = {
    open: window.showOpenFilePicker && window.showOpenFilePicker.bind(window),
    save: window.showSaveFilePicker && window.showSaveFilePicker.bind(window),
    dir: window.showDirectoryPicker && window.showDirectoryPicker.bind(window),
  };

  window.showOpenFilePicker = async function (options = {}) {
    if (!CONFIG.enabled) return native.open ? native.open(options) : Promise.reject(abort());
    const ctx = {
      kind: 'open',
      element: null,
      accept: tokensFromPickerOptions(options),
      multiple: !!options.multiple,
      options,
    };
    const chosen = await choose(ctx);
    if (chosen === undefined && native.open) return native.open(options);
    if (!chosen) throw abort();
    const list = ctx.multiple ? chosen : [chosen[0]];
    await prepare(list);
    return list.map((e) => new FakeFileHandle(e));
  };

  if (CONFIG.saveBehavior !== 'native') {
    window.showSaveFilePicker = async function (options = {}) {
      if (!CONFIG.enabled) return native.save ? native.save(options) : Promise.reject(abort());
      const ctx = {
        kind: 'save',
        element: null,
        accept: tokensFromPickerOptions(options),
        multiple: false,
        options,
      };
      record({ kind: 'save', suggestedName: options.suggestedName, accept: ctx.accept });
      // Reuse a predefined entry if it matches suggestedName; else make a blank target.
      let entry = CONFIG.files.find((f) => f.name === options.suggestedName && forMatches(f, ctx));
      if (!entry) {
        entry = { name: options.suggestedName || 'untitled', text: '' };
      }
      return new FakeFileHandle(entry);
    };
  }

  if (CONFIG.interceptDirectory) {
    window.showDirectoryPicker = async function (options = {}) {
      if (!CONFIG.enabled) return native.dir ? native.dir(options) : Promise.reject(abort());
      const ctx = { kind: 'directory', element: null, accept: [], multiple: false, options };
      const chosen = await choose(ctx);
      if (chosen === undefined && native.dir) return native.dir(options);
      if (!chosen) throw abort();
      await prepare(chosen);
      return new FakeDirHandle(options.id || 'files', chosen);
    };
  }

  /* ------------------------------------------------------------------ *
   * Public inspector API
   * ------------------------------------------------------------------ */
  window.FilePickerInspector = {
    log,
    config: CONFIG,
    addFile(entry) { CONFIG.files.push(entry); return entry; },
    removeFile(name) {
      const i = CONFIG.files.findIndex((f) => f.name === name);
      if (i >= 0) CONFIG.files.splice(i, 1);
    },
    enable() { CONFIG.enabled = true; },
    disable() { CONFIG.enabled = false; },
  };
})();
