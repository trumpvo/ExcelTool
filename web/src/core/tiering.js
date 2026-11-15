/* Bản JS của src/core/tiering.py — phân loại độ khó của một dòng (deterministic).
 *
 * tiering.js nạp TRƯỚC models.js (xem manifest) nên hằng TIER_* viết thẳng giá trị, giống models.py:
 *   TIER_SIMPLE="A", TIER_SALT="B", TIER_MULTI="C", TIER_FREEFORM="D", TIER_EMPTY="E".
 */
(function (TX) {
  "use strict";
  const { py } = TX;
  const WS = py.WS, W = py.W, B = py.B;
  const { clean_ws, find_quantities, _plen, _re } = TX.normalize;

  const TIER_SIMPLE = "A", TIER_SALT = "B", TIER_MULTI = "C", TIER_FREEFORM = "D", TIER_EMPTY = "E";

  // tiering.py: RE_CONTAINS  "Mỗi viên nén bao phim 1155mg chứa:", "Mỗi 2ml dung dịch chứa:"
  const RE_CONTAINS = _re(`mỗi[${WS}]+[^\\n]{0,40}?[${WS}]*chứa`, "i");
  // tiering.py: RE_SALT  "(dưới dạng X)", "(dạng X)"
  const RE_SALT = _re(`\\([${WS}]*(?:dưới[${WS}]+)?dạng${B}`, "i");
  // tiering.py: RE_EQUIV  "tương đương", "tương ứng"
  const RE_EQUIV = _re(`tương[${WS}]*[đd]ương|tương[${WS}]*ứng`, "i");
  // tiering.py: RE_SEPARATOR
  const RE_SEPARATOR = _re(`[;+]|${B}và${B}`, "i");
  // tiering.py: RE_LABELLED_LIST  "Vitamin B1: 15 mg; B2: 15 mg"
  const RE_LABELLED_LIST = _re(`[${W}][${WS}]*:[${WS}]*\\p{Nd}`);

  const FREEFORM_LEN = 120;
  const FREEFORM_MAX_QTY = 4;

  // tiering.py: classify
  function classify(ingredient, strength) {
    const ing = clean_ws(ingredient);
    const st = clean_ws(strength);
    const both = `${ing} || ${st}`;

    if (!ing && !st) return TIER_EMPTY;

    const n_qty = find_quantities(both).length;

    if (RE_CONTAINS.test(both)
        || RE_LABELLED_LIST.test(both)
        || _plen(ing) > FREEFORM_LEN
        || n_qty > FREEFORM_MAX_QTY) {
      return TIER_FREEFORM;
    }

    if (n_qty >= 2 || RE_SEPARATOR.test(ing) || RE_SEPARATOR.test(st)) return TIER_MULTI;

    if (RE_SALT.test(both) || RE_EQUIV.test(both)) return TIER_SALT;

    return TIER_SIMPLE;
  }

  TX.tiering = {
    RE_CONTAINS, RE_SALT, RE_EQUIV, RE_SEPARATOR, RE_LABELLED_LIST,
    FREEFORM_LEN, FREEFORM_MAX_QTY, classify,
  };
})(globalThis.TX);
