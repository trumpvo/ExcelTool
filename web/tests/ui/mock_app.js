/* TX.app GIẢ cho phát triển giao diện (theo CONTRACT §5). Không đối chiếu thật: trạng thái và ứng viên
 * được sinh tất định từ nội dung dòng. Chỉ nạp khi web/tools/ui_shot.py chạy với --mock.
 */
(function (TX) {
  "use strict";
  if (TX.app && !TX.app.__mock && !globalThis.TX_FORCE_MOCK) return;   // đã có TX.app thật
  const M = TX.models;
  const D = TX.Decimal;
  const seed = globalThis.TX_SEED || { products: [] };
  let products = seed.products.slice();
  let aliases = [];
  let rules = { id: "mock", active_ingredients: ["Acid amin"], product_codes: [], representatives: {} };
  let settings = { saveMode: "ask", lastInput: { sheet: null, columnMap: { ActiveIngredient: "", Strength: "" }, startRow: 2 } };
  let importInfo = null;
  const history = [];
  let runSeq = 0;

  const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const letterIdx = (l) => (l.length === 1 ? l.charCodeAt(0) - 65 : 26 + l.charCodeAt(1) - 65);
  const cleanWs = (v) => (v === null || v === undefined ? "" : String(v).replace(/\s+/g, " ").trim());

  function readWb(ab, name) {
    const wb = XLSX.read(ab instanceof ArrayBuffer ? new Uint8Array(ab) : ab, { type: "array", cellDates: false });
    return { name: name || "input.xlsx", sheets: wb.SheetNames.slice(), _wb: wb };
  }
  async function toAb(file) {
    if (file instanceof ArrayBuffer) return file;
    if (file && file.arrayBuffer) return file.arrayBuffer();
    throw new Error("Không đọc được file.");
  }
  function grid(wb, sheet) {
    const ws = wb._wb.Sheets[sheet];
    if (!ws) throw new Error(`Không có sheet '${sheet}'.`);
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "", blankrows: true });
  }

  function mkResult(i, srcRow, ai, st) {
    const h = hash(ai + "|" + st);
    const statuses = ["MATCH", "MATCH", "MATCH", "REVIEW", "FOUND_NAME", "NO_MATCH", "INCOMPLETE", "MATCH", "REVIEW", "ERROR"];
    let status = statuses[h % statuses.length];
    if (!ai) status = "INCOMPLETE";
    const num = (st.match(/[\d.,]+/) || [""])[0].replace(",", ".");
    const ing = ai ? [new M.Ingredient({ name: ai.split(/[+,;]/)[0].trim(), amount: num && !isNaN(Number(num)) ? new D(num) : null,
      unit: (st.match(/(mg|g|ml|mcg|%|IU)/i) || [null])[0] }) ] : [];
    const parsed = new M.ParsedRow({ row_id: i, source_row: srcRow, raw_ingredient: ai, raw_strength: st,
      tier: "ABCDE"[h % 5], ingredients: ing, warnings: [] });
    const warnings = [];
    if (status === "INCOMPLETE") warnings.push("NO_QUANTITY");
    if (h % 7 === 0) warnings.push("PACK_SIZE_EXTRACTED");
    if (h % 11 === 0) warnings.push("[SPECIAL_ANY_ONE] Hoạt chất đặc thù — chỉ cần khớp 1 thành phần");
    const cands = [];
    if (["MATCH", "REVIEW", "FOUND_NAME", "NO_MATCH"].includes(status) && products.length) {
      const n = status === "MATCH" ? 1 + (h % 2) : 2 + (h % 4);
      for (let k = 0; k < n; k++) {
        const p = products[(h + k * 37) % products.length];
        const score = status === "MATCH" && k === 0 ? 1.0 : Math.max(0.2, 0.95 - k * 0.11 - (h % 13) / 100);
        cands.push(new M.Candidate({ product_code: p.ProductCode, product_name: p.ProductName,
          active_ingredient: p.ActiveIngredient, strength: p.Strength, score,
          reasons: [`tên khớp ${score.toFixed(2)}`, "hàm lượng khớp"],
          found_kind: status === "FOUND_NAME" ? ["SALT_ONLY", "STRENGTH_DIFF", "SALT_AND_STRENGTH"][k % 3] : "",
          alias_pairs: status === "FOUND_NAME" && k % 3 === 0 ? [[ing.length ? ing[0].name : ai, p.ActiveIngredient || ""]] : [],
          needs_review: status === "REVIEW" && k === 1, special_rule: h % 17 === 0 ? "ANY_ONE" : null }));
      }
    }
    const best = cands[0];
    return new M.MatchResult({ row_id: i, source_row: srcRow, parsed, status,
      score: best ? best.score : 0, decided_by: status === "MATCH" ? "rule" : "",
      matched_code: status === "MATCH" && best ? best.product_code : null, candidates: cands, warnings });
  }

  function likeHas(hay, needle) {
    const t = (needle || "").trim();
    if (!t) return true;
    const low = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
    return low(hay || "").includes(low(t));
  }

  TX.app = {
    __mock: true,
    async init() {
      await sleep(30);
      return { productCount: products.length, importInfo, health: this.masterHealth(), storage: "memory" };
    },
    info() {
      return { version: TX.VERSION + " (mock)", productCount: products.length, importInfo, aliasCount: aliases.length,
        rulesInfo: { id: rules.id, activeIngredients: (rules.active_ingredients || []).length,
          productCodes: (rules.product_codes || []).length, representatives: Object.keys(rules.representatives || {}).length },
        storage: "memory" };
    },
    async openWorkbook(file, name) { return readWb(await toAb(file), name || (file && file.name)); },
    peek(wb, sheet, nRows = 12, maxCols = 30) {
      const g = grid(wb, sheet).slice(0, nRows);
      const ncol = Math.min(maxCols, Math.max(1, ...g.map((r) => r.length)));
      const headers = [];
      for (let i = 0; i < ncol; i++) headers.push(i < 26 ? String.fromCharCode(65 + i) : "A" + String.fromCharCode(65 + i - 26));
      return { headers, rows: g.map((r) => headers.map((_h, i) => cleanWs(r[i]))) };
    },
    guessColumns(wb, sheet) {
      const hints = { ActiveIngredient: ["hoạt chất", "hoat chat", "active ingredient", "ingredient"],
        Strength: ["nồng độ", "hàm lượng", "strength"], ProductName: ["tên thuốc"], ProductCode: ["mã sp"] };
      const found = { ActiveIngredient: null, Strength: null, ProductName: null, ProductCode: null };
      const g = grid(wb, sheet).slice(0, 5);
      g.forEach((r) => r.forEach((v, ci) => {
        const t = cleanWs(v).toLowerCase();
        if (!t) return;
        for (const [f, ks] of Object.entries(hints)) {
          if (found[f] === null && ks.some((k) => t.includes(k))) found[f] = ci < 26 ? String.fromCharCode(65 + ci) : "A" + String.fromCharCode(65 + ci - 26);
        }
      }));
      return found;
    },
    async runCompare(o, onProgress) {
      const cb = onProgress || (() => true);
      cb("Đọc file", 0, 1);
      const g = grid(o.wb, o.sheet);
      const ai = letterIdx(o.columnMap.ActiveIngredient), st = o.columnMap.Strength ? letterIdx(o.columnMap.Strength) : -1;
      const rows = [];
      for (let r = o.startRow - 1; r < g.length; r++) {
        const a = cleanWs(g[r][ai]), s = st >= 0 ? cleanWs(g[r][st]) : "";
        if (!a && !s) continue;
        rows.push([r + 1, a, s]);
      }
      const delay = globalThis.TX_MOCK_DELAY || 0;
      if (!cb("Đọc file", 1, 1)) return { results: [], cancelled: true, counts: {}, runId: null, source: null };
      for (let i = 0; i < rows.length; i += 50) {
        if (!cb("Phân tích", i, rows.length)) return { results: [], cancelled: true, counts: {}, runId: null, source: null };
        await sleep(delay);
      }
      cb("Phân tích", rows.length, rows.length);
      cb("Đối chiếu", 0, rows.length);
      const results = [];
      for (let i = 0; i < rows.length; i++) {
        results.push(mkResult(i, ...rows[i]));
        if (i % 50 === 0) {
          if (!cb("Đối chiếu", i, rows.length)) return { results, cancelled: true, counts: {}, runId: null, source: null };
          await sleep(delay);
        }
      }
      cb("Đối chiếu", rows.length, rows.length);
      const counts = { MATCH: 0, REVIEW: 0, FOUND_NAME: 0, INCOMPLETE: 0, NO_MATCH: 0, ERROR: 0 };
      for (const r of results) counts[r.status]++;
      const runId = ++runSeq;
      const source = { name: o.wb.name, sheet: o.sheet, columnMap: o.columnMap, startRow: o.startRow };
      history.push({ runId, at: new Date().toISOString().slice(0, 19).replace("T", " "), source, counts });
      return { results, cancelled: false, counts, runId, source };
    },
    decide(res, decision, chosenCode) {
      res.review_decision = decision || null;
      res.chosen_code = decision === "ACCEPT" ? (chosenCode || null) : null;
    },
    aliasPairsOf(res) {
      if (res.status !== "FOUND_NAME") return [];
      const out = [];
      for (const c of res.candidates) for (const p of c.alias_pairs) out.push(p);
      return out;
    },
    async approveAliases(pairs) {
      let added = 0;
      for (const [a, b] of pairs) if (!aliases.some((x) => x[0] === a && x[1] === b)) { aliases.push([a, b]); added++; }
      return { added };
    },
    rematch(results) {
      return results.map((r) => {
        if (r.status === "FOUND_NAME" && this.aliasPairsOf(r).some(([a, b]) => aliases.some((x) => x[0] === a && x[1] === b))) {
          return new M.MatchResult({ ...r, status: "MATCH", decided_by: "alias", matched_code: r.candidates[0].product_code,
            review_decision: null, chosen_code: null });
        }
        return r;
      });
    },
    defaultOutName(src, suffix = "ketqua") {
      const d = new Date(), p = (n) => String(n).padStart(2, "0");
      const stem = String(src).replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "");
      return `${stem}_${suffix}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.xlsx`;
    },
    async exportPlain(results, fileName) {
      globalThis.TX_MOCK_EXPORTS = (globalThis.TX_MOCK_EXPORTS || []).concat([{ kind: "plain", n: results.length, fileName }]);
      return { fileName, how: "download" };
    },
    async exportWithTemplate(results, tpl, fileName) {
      globalThis.TX_MOCK_EXPORTS = (globalThis.TX_MOCK_EXPORTS || []).concat([{ kind: "template", n: results.length, fileName, tpl: tpl && tpl.name }]);
      return { fileName, how: "download" };
    },
    async openMasterWorkbook(file, name) { return readWb(await toAb(file), name || (file && file.name)); },
    masterDefaults() { return { sheet: "Products", startRow: 4, columnMap: { ProductCode: "C", ProductName: "D", ActiveIngredient: "K", Strength: "L" } }; },
    async importMaster(wb, o, onProgress) {
      const g = grid(wb, o.sheet);
      const ix = {}; for (const [k, v] of Object.entries(o.columnMap)) ix[k] = letterIdx(v);
      const out = [], rejects = [];
      for (let r = o.startRow - 1; r < g.length; r++) {
        const rec = {}; for (const k of Object.keys(ix)) rec[k] = cleanWs(g[r][ix[k]]) || null;
        if (Object.values(rec).every((v) => v === null)) continue;
        if (!rec.ProductCode) { rejects.push({ SourceRow: r + 1, Reason: "thiếu ProductCode", RawValues: rec }); continue; }
        out.push({ ...rec, SourceRow: r + 1 });
        if (onProgress && out.length % 200 === 0) { onProgress("Đọc file", out.length, g.length); await sleep(0); }
      }
      if (!out.length) throw new Error("Không có dòng sản phẩm hợp lệ nào — kiểm tra sheet và các cột.");
      products = out;
      importInfo = { ImportedAt: new Date().toISOString().slice(0, 19).replace("T", " "), SourceName: wb.name, SheetName: o.sheet,
        RowsInserted: out.length, RowsSkipped: rejects.length };
      return { import_id: 1, inserted: out.length, rejected: rejects.length, stats: { added: out.length, updated: 0, deleted: 0, unchanged: 0 },
        rejects, normalize: { products: out.length, ingredients: out.length + 12, products_review: 3, kept_reviewed: 0 } };
    },
    masterHealth() { const n = products.length; return { OK: n - 20, NEEDS_REVIEW: 15, NO_DATA: 5, special: 7 }; },
    searchMaster(ai, st, limit = 3000) {
      const out = [];
      for (const p of products) {
        if (!likeHas(p.ActiveIngredient || "", ai) || !likeHas(p.Strength || "", st)) continue;
        const h = hash(p.ProductCode);
        out.push({ ProductCode: p.ProductCode, ProductName: p.ProductName, ActiveIngredient: p.ActiveIngredient, Strength: p.Strength,
          Parsed: `${p.ActiveIngredient || ""} ${p.Strength || ""}`, Status: ["OK", "OK", "OK", "NEEDS_REVIEW", "NO_DATA"][h % 5],
          IsSpecial: h % 23 === 0 });
        if (out.length >= limit) break;
      }
      return out;
    },
    getSettings() { return JSON.parse(JSON.stringify(settings)); },
    async saveSettings(p) { settings = { ...settings, ...p }; },
    getSpecialRules() { return JSON.parse(JSON.stringify(rules)); },
    async setSpecialRules(obj) {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("special_rules.json phải là một object JSON.");
      rules = obj;
    },
    async exportBackup() { return { fileName: "ToolExcel_saoluu_mock.json" }; },
    async importBackup(_f) { await sleep(10); },
    async resetToSeed() { products = seed.products.slice(); importInfo = null; },
    runHistory() { return history.slice(-50); },
  };
})(globalThis.TX);
