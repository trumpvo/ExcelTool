# core-parse — ghi chú

Files: `web/src/core/normalize.js`, `tiering.js`, `parser.js` (port of `src/core/normalize.py`, `tiering.py`, `parser.py`).

## Status
`units`, `units.members_of`, `tiering` and `parse` all match 100% on the public set and on `--local`.
Differential fuzzing against Python (about 200k mutated inputs: upper/lower case, NFD, swapped `,`/`.`,
Unicode whitespace, zero-width characters, `ſ` `K` `µ/μ/Μ` `İ/ı`, fullwidth and Arabic digits, `\x01`,
descriptive prefixes) found 0 mismatches. The one exception is spans for non-BMP characters (see below).

## API notes for other modules
- Every Python name is exported under the same name on `TX.normalize`, `TX.tiering` and `TX.parser`.
- Exported `RE_*` objects have NO `g` flag. They act like a compiled Python pattern for `.exec` and `.test`.
  For `re.sub` or `finditer`, use `TX.parser._g(RE_X)`, which returns a cached copy with the `g` flag.
  `TX.parser._sub(re, repl, s)` behaves like Python `re.sub`: `repl` is a literal string or a function
  `(m) => str`, where `m` is a JS match array with `.index` and `.groups`.
- `TX.normalize._re(src, flags)` builds a RegExp. It always adds `u`, and when `flags` has `i` it applies
  `_py_icase`, so the letter `i` matches the same characters as Python `re.IGNORECASE`. Python also
  matches `İ` (U+0130) and `ı` (U+0131) for `i`; JS `/i/iu` does not.
- `TX.normalize._plen(s)` gives Python `len()` (counts code points).
- `TX.normalize._py_decimal(s)` behaves like Python `Decimal(str)` and returns `null` where Python raises
  InvalidOperation. It accepts Unicode digits, underscores, exponents and Inf/NaN.
- Return values that are tuples in Python are JS arrays: `parse_number` → `[amount, warns]`,
  `to_base` → `[amount, unit]`, `split_components` → `[parts, warns]`, `_hide_parens` → `[text, store]`,
  `_qtys_with_per` → `[[q, per_amount, per_unit], …]`, `_prepare_descriptive` → `[text, [amount, unit] | null]`.
- `UNIT_WORDS` and `PACKAGING_WORDS` are `Set`s. `UNIT_FAMILIES`, `UNIT_ALIASES` and `SCALE_WORDS` are
  plain objects that keep the Python insertion order.
- `strip_accents` uses a table of every character where `unicodedata.combining(c) != 0`, generated from
  Python 3.9 (Unicode 13). It does not use `\p{Mn}`.

## Known divergence (by design)
- `find_quantities(...).span` uses JS UTF-16 indices; Python uses code points. All slicing in the JS code
  uses the same index system, so the resulting strings are identical. Only the span numbers differ, and
  only when the text contains non-BMP characters (emoji, mathematical digits). The golden data has none.

## Python quirks replicated as-is (not changed)
- `_extract_equivalents`, second loop: `m.start()` comes from `rest` before the loop, but `rest` is
  changed inside the loop (`rest.replace(m.group(0), " ")`). Later positions can therefore be off.
  `str.replace` also replaces EVERY identical occurrence, not only the matched one.
- `SALT_SUFFIXES` contains "trihydrate" twice. This has no effect.
- `RE_EQUIV_PAREN`, `RE_PACK_TAIL` and `W_COLUMN_CONFLICT` are defined but never used.
- `_show_parens`: if the input itself contains `\x01<digit>\x01`, Python raises IndexError. JS also throws.
- Under `re.IGNORECASE`, Python matches `İ`/`ı` as `i`. This is replicated, which is why `_py_icase` exists.
