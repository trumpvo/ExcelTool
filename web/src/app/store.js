/* Lưu trữ dữ liệu người dùng trong trình duyệt (thay SQLite toolexcel.db + config.json của bản Python).
 *
 * Nơi lưu, thử lần lượt: IndexedDB -> localStorage -> bộ nhớ (mất khi đóng trang).
 * Mọi truy cập đều bọc try/catch: trình duyệt chặn lưu trữ (chế độ riêng tư, chính sách công ty, file://)
 * thì ứng dụng VẪN chạy, chỉ là không nhớ được giữa các lần mở.
 *
 * Mô hình: toàn bộ dữ liệu nằm trong một bản sao ở RAM (đọc đồng bộ: get()), ghi thì cập nhật RAM rồi ghi
 * xuống nơi lưu (set() async). Ghi xuống lỗi -> chuyển sang "memory" cho phần còn lại của phiên, lỗi ghi ở
 * lastError (giao diện có thể báo).
 *
 * Khoá dữ liệu (KEYS): products, import_log, import_rejects, aliases, special_rules, settings, runs, counters.
 */
(function (TX) {
  "use strict";

  const DB_NAME = "ToolExcel", DB_STORE = "kv", LS_PREFIX = "ToolExcel/";
  const KEYS = ["products", "import_log", "import_rejects", "aliases", "special_rules", "settings", "runs", "counters"];
  const isBrowser = () => typeof window !== "undefined" && typeof document !== "undefined";

  // ---------------------------------------------------------------- backends
  function memoryBackend() {
    const m = new Map();
    return {
      name: "memory",
      async getAll() { return new Map(m); },
      async put(k, v) { m.set(k, v); },
      async del(k) { m.delete(k); },
    };
  }

  function _req(r) {
    return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
  async function indexedDbBackend() {
    if (!isBrowser() || typeof indexedDB === "undefined" || !indexedDB) throw new Error("no indexedDB");
    const db = await new Promise((res, rej) => {
      let r;
      try { r = indexedDB.open(DB_NAME, 1); } catch (e) { rej(e); return; }
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(DB_STORE)) r.result.createObjectStore(DB_STORE); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error("indexedDB bị chặn"));
      setTimeout(() => rej(new Error("indexedDB không phản hồi")), 4000);
    });
    const tx = (mode) => db.transaction(DB_STORE, mode).objectStore(DB_STORE);
    const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error("abort")); });
    // thử ghi/đọc một lần để chắc chắn dùng được
    {
      const t = db.transaction(DB_STORE, "readwrite");
      t.objectStore(DB_STORE).put(Date.now(), "__probe__");
      await done(t);
    }
    return {
      name: "indexeddb",
      async getAll() {
        const s = tx("readonly");
        const keys = await _req(s.getAllKeys());
        const vals = await _req(s.getAll());
        const m = new Map();
        keys.forEach((k, i) => { if (k !== "__probe__") m.set(k, vals[i]); });
        return m;
      },
      async put(k, v) {
        const t = db.transaction(DB_STORE, "readwrite");
        t.objectStore(DB_STORE).put(v, k);
        await done(t);
      },
      async del(k) {
        const t = db.transaction(DB_STORE, "readwrite");
        t.objectStore(DB_STORE).delete(k);
        await done(t);
      },
    };
  }

  async function localStorageBackend() {
    if (!isBrowser()) throw new Error("no localStorage");
    const ls = window.localStorage;
    if (!ls) throw new Error("no localStorage");
    ls.setItem(LS_PREFIX + "__probe__", "1");
    ls.removeItem(LS_PREFIX + "__probe__");
    return {
      name: "localstorage",
      async getAll() {
        const m = new Map();
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          if (!k || !k.startsWith(LS_PREFIX)) continue;
          try { m.set(k.slice(LS_PREFIX.length), JSON.parse(ls.getItem(k))); } catch (e) { /* hỏng thì bỏ */ }
        }
        return m;
      },
      async put(k, v) { ls.setItem(LS_PREFIX + k, JSON.stringify(v)); },
      async del(k) { ls.removeItem(LS_PREFIX + k); },
    };
  }

  // ---------------------------------------------------------------- store
  const state = { backend: null, data: new Map(), lastError: null, opened: false };

  /** Mở nơi lưu. opts.prefer = "memory" (test) | undefined (tự chọn). -> tên backend */
  async function open(opts = {}) {
    const order = opts.prefer === "memory" ? [] : [indexedDbBackend, localStorageBackend];
    state.backend = null;
    for (const make of order) {
      try {
        const b = await make();
        const all = await b.getAll();
        state.backend = b; state.data = all;
        break;
      } catch (e) { state.lastError = e; }
    }
    if (!state.backend) { state.backend = memoryBackend(); state.data = new Map(); }
    state.opened = true;
    return state.backend.name;
  }

  const _clone = (v) => (v === undefined ? undefined : (typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v))));

  /** Đọc (đồng bộ, từ bản sao RAM). Trả bản sao để người gọi sửa thoải mái. */
  function get(key, dflt = undefined) {
    if (!state.data.has(key)) return dflt;
    return _clone(state.data.get(key));
  }
  function has(key) { return state.data.has(key); }

  async function _persist(fn) {
    try { await fn(state.backend); }
    catch (e) {
      state.lastError = e;
      if (state.backend && state.backend.name !== "memory") {
        // không ghi được (đầy bộ nhớ / bị chặn) -> chạy tiếp bằng RAM cho phần còn lại của phiên
        const mem = memoryBackend();
        for (const [k, v] of state.data) await mem.put(k, v);
        state.backend = mem;
      }
    }
  }

  async function set(key, value) {
    const v = _clone(value);
    state.data.set(key, v);
    await _persist((b) => b.put(key, v));
  }
  async function setMany(obj) {
    for (const [k, v] of Object.entries(obj)) await set(k, v);
  }
  async function del(key) {
    state.data.delete(key);
    await _persist((b) => b.del(key));
  }
  function snapshot() {
    const o = {};
    for (const k of KEYS) if (state.data.has(k)) o[k] = _clone(state.data.get(k));
    return o;
  }

  TX.store = {
    KEYS, open, get, has, set, setMany, del, snapshot,
    get backend() { return state.backend ? state.backend.name : "memory"; },
    get lastError() { return state.lastError; },
  };
})(globalThis.TX);
