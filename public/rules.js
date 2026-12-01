// Shop rules shared by the phone app and the server (so both always agree).
//
//   Shelf   = the count in Clover (what's out on the shelf)
//   Back    = boxes in the back room (kept in this app), each holding `boxSize`
//   RESTOCK = shelf at/below `restockAt` AND boxes in back   -> bring out a box
//   REORDER = shelf at/below `reorderAt` AND no boxes in back -> buy more
//             (never for items marked "not reordering", e.g. discontinued)
//
// Levels come from (most specific wins): the item's own levels, the levels
// saved for its category, then the built-in starting levels below.
(function (root) {
  const BUILTIN = [
    // [label, pattern on category name, restockAt, reorderAt, boxSize]
    ["Vape devices", /device|kit|\bmods?\b|batter/i, 1, 1, 1],
    ["Pods & coils", /pod|coil|cartridge/i, 3, 4, 5],
    ["E-liquid", /liquid|juice|\bsalt/i, 2, 3, 5],
    ["Disposable vapes", /disposable|vape|puff/i, 3, 4, 5],
    ["Wraps", /wrap|blunt/i, 10, 12, 25],
    ["Cigars", /cigar/i, 10, 12, 30],
    ["Papers & cones", /paper|cone|rolling/i, 6, 8, 24],
    ["Lighters", /lighter|torch|butane/i, 10, 12, 50],
    ["Glass", /glass|pipe|bong|\brigs?\b|bubbler/i, 1, 1, 1],
    ["Hookah", /hookah|shisha|charcoal/i, 2, 3, 10],
    ["Accessories", /accessor|grinder|tray|stash|storage/i, 2, 2, 1],
  ];
  const FALLBACK = { restockAt: 2, reorderAt: 2, boxSize: 1 };
  const FIELDS = ["restockAt", "reorderAt", "boxSize"];

  function builtinFor(category) {
    const hit = BUILTIN.find((b) => b[1].test(category || ""));
    if (!hit) return { ...FALLBACK };
    return { restockAt: hit[2], reorderAt: hit[3], boxSize: hit[4] };
  }

  function categoryLevels(category, s) {
    const base = builtinFor(category);
    const saved = (s.categoryRules || {})[category] || {};
    for (const f of FIELDS) if (saved[f] != null) base[f] = saved[f];
    return base;
  }

  function levels(item, s) {
    const lv = categoryLevels(item.categories?.[0] || "", s);
    const own = (s.itemRules || {})[item.id] || {};
    for (const f of FIELDS) if (own[f] != null) lv[f] = own[f];
    if (!(lv.boxSize >= 1)) lv.boxSize = 1;
    return lv;
  }

  function backBoxes(item, s) {
    return Math.max(0, Number((s.back || {})[item.id]) || 0);
  }

  // Everything the app needs to know about one item.
  function info(item, s) {
    const lv = levels(item, s);
    const back = backBoxes(item, s);
    const backUnits = back * lv.boxSize;
    const ignored = !!(s.ignored || {})[item.id];
    if (item.stock === null || item.stock === undefined) {
      return { status: "untracked", levels: lv, back, backUnits, total: null, ignored };
    }
    const shelf = item.stock;
    let status = "ok";
    if (back > 0 && shelf <= lv.restockAt) status = "restock";
    else if (back === 0 && (shelf <= lv.reorderAt || shelf <= lv.restockAt)) status = ignored ? "ok" : "reorder";
    return { status, levels: lv, back, backUnits, total: shelf + backUnits, ignored };
  }

  root.InvRules = { BUILTIN, FALLBACK, FIELDS, builtinFor, categoryLevels, levels, backBoxes, info };
})(typeof globalThis !== "undefined" ? globalThis : window);
