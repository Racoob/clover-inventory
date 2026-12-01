// Clover Inventory backend (Cloudflare Worker)
// - Holds your Clover API token(s) so they never live on your phone
// - Reads items + shelf stock from Clover, updates shelf counts
// - Keeps back-room stock (boxes), restock/reorder levels and orders
//   (shared across all your devices)
// - Every 30 min checks for items to REORDER and sends a push alert (via ntfy)

import "../public/rules.js"; // defines globalThis.InvRules (same rules the app uses)
const R = globalThis.InvRules;

const CLOVER_HOSTS = {
  us: "https://api.clover.com",
  eu: "https://api.eu.clover.com",
  la: "https://api.la.clover.com",
  sandbox: "https://apisandbox.dev.clover.com",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    try {
      return await handleApi(request, env, url, ctx);
    } catch (err) {
      const status = err.status || 500;
      return json({ error: err.message || "Something went wrong" }, status);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkAllLocations(env));
  },
};

// ---------------------------------------------------------------- API routes

async function handleApi(request, env, url, ctx) {
  if (!env.APP_PASSWORD) {
    throw httpError(500, "APP_PASSWORD is not set on the server. See SETUP.md step 5.");
  }
  if (!(await passwordOk(request.headers.get("X-App-Password"), env.APP_PASSWORD))) {
    await new Promise((r) => setTimeout(r, 800)); // slow down guessing
    throw httpError(401, "Wrong password");
  }

  const path = url.pathname;
  const method = request.method;

  if (path === "/api/locations" && method === "GET") {
    const locs = getLocations(env).map((l) => ({ id: l.id, name: l.name, demo: !!l.demo }));
    return json({ locations: locs, alertsConfigured: !!env.NTFY_TOPIC });
  }

  if (path === "/api/items" && method === "GET") {
    const loc = getLocation(env, url.searchParams.get("loc"));
    const items = await fetchItems(env, loc); // first, so demo seeding can create settings
    const settings = await getSettings(env, loc.id);
    const a = applyShelfChanges(items, settings); // before orders, so a box moved out doesn't look like a shipment
    const b = reconcileOrders(items, settings);
    if (a || b) await saveSettings(env, loc.id, settings);
    return json({ items, settings, fetchedAt: new Date().toISOString() });
  }

  const body = method === "POST" ? await request.json().catch(() => ({})) : {};
  const loc = getLocation(env, body.loc);
  if (path.startsWith("/api/") && !["/api/test-alert", "/api/check-now"].includes(path) && !body.itemId && !body.category) {
    throw httpError(400, "itemId is required");
  }

  // Change the shelf count (in Clover).
  if (path === "/api/stock" && method === "POST") {
    let quantity, before = null;
    if (typeof body.delta === "number") {
      // Re-read the live count first so a sale that happened meanwhile isn't lost.
      const current = await fetchStock(env, loc, body.itemId);
      before = current;
      quantity = (current ?? 0) + body.delta;
    } else if (typeof body.quantity === "number") {
      quantity = body.quantity;
    } else {
      throw httpError(400, "Send either quantity or delta");
    }
    if (!Number.isFinite(quantity)) throw httpError(400, "Invalid quantity");
    const saved = await setStock(env, loc, body.itemId, quantity);
    const item = await fetchItem(env, loc, body.itemId);
    item.stock = saved;
    const settings = await getSettings(env, loc.id);
    settings.lastShelf[body.itemId] = before ?? saved; // count before this change
    applyShelfChanges([item], settings);
    reconcileOrders([item], settings);
    await saveSettings(env, loc.id, settings);
    ctx.waitUntil(checkLocation(env, loc).catch(() => {}));
    return json({ itemId: body.itemId, stock: saved, settings });
  }

  // Set the number of boxes in the back.
  if (path === "/api/back" && method === "POST") {
    const boxes = Number(body.boxes);
    if (!Number.isInteger(boxes) || boxes < 0) throw httpError(400, "Boxes must be a whole number, 0 or more");
    const item = await fetchItem(env, loc, body.itemId);
    const settings = await getSettings(env, loc.id);
    if (boxes === 0) delete settings.back[body.itemId];
    else settings.back[body.itemId] = boxes;
    reconcileOrders([item], settings);
    await saveSettings(env, loc.id, settings);
    ctx.waitUntil(checkLocation(env, loc).catch(() => {}));
    return json({ settings });
  }

  // Move boxes from the back onto the shelf: back goes down, Clover shelf count goes up.
  if (path === "/api/move" && method === "POST") {
    const n = Math.max(1, Math.floor(Number(body.boxes) || 1));
    const settings = await getSettings(env, loc.id);
    const item = await fetchItem(env, loc, body.itemId);
    const have = R.backBoxes(item, settings);
    if (have < n) throw httpError(400, `Only ${have} box${have === 1 ? "" : "es"} in the back`);
    const { boxSize } = R.levels(item, settings);
    const current = await fetchStock(env, loc, body.itemId);
    const saved = await setStock(env, loc, body.itemId, (current ?? 0) + n * boxSize);
    if (have - n === 0) delete settings.back[body.itemId];
    else settings.back[body.itemId] = have - n;
    item.stock = saved;
    settings.lastShelf[body.itemId] = saved; // this box is already taken off the back
    reconcileOrders([item], settings); // shelf went up, so an open order clears
    await saveSettings(env, loc.id, settings);
    ctx.waitUntil(checkLocation(env, loc).catch(() => {}));
    return json({ itemId: body.itemId, stock: saved, settings });
  }

  // Stop (or start again) reordering an item, e.g. a discontinued vape.
  if (path === "/api/ignore" && method === "POST") {
    const settings = await getSettings(env, loc.id);
    if (body.ignored) settings.ignored[body.itemId] = { at: new Date().toISOString() };
    else delete settings.ignored[body.itemId];
    await saveSettings(env, loc.id, settings);
    ctx.waitUntil(checkLocation(env, loc).catch(() => {}));
    return json({ settings });
  }

  // Restock/reorder levels and box size, for one item or a whole category.
  // body.levels: { restockAt, reorderAt, boxSize } (null = use default)
  if (path === "/api/levels" && method === "POST") {
    const settings = await getSettings(env, loc.id);
    const clean = {};
    for (const f of R.FIELDS) {
      const v = body.levels?.[f];
      if (v === null || v === undefined || v === "") continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || (f === "boxSize" && n < 1)) throw httpError(400, `Invalid value for ${f}`);
      clean[f] = n;
    }
    if (body.scope === "category") {
      if (!body.category) throw httpError(400, "category is required");
      if (Object.keys(clean).length) settings.categoryRules[body.category] = clean;
      else delete settings.categoryRules[body.category];
      if (body.itemId) delete settings.itemRules[body.itemId]; // this item now follows its category
    } else {
      if (Object.keys(clean).length) settings.itemRules[body.itemId] = clean;
      else delete settings.itemRules[body.itemId];
    }
    await saveSettings(env, loc.id, settings);
    return json({ settings });
  }

  // Orders. action: "set" (mark ordered), "cancel", or "receive"
  // (receive adds the ordered quantity to the shelf in Clover, then clears the order).
  if (path === "/api/order" && method === "POST") {
    const settings = await getSettings(env, loc.id);
    let stock;
    if (body.action === "set") {
      const qty = body.qty === null || body.qty === "" || body.qty === undefined ? null : Number(body.qty);
      if (qty !== null && (!Number.isFinite(qty) || qty <= 0)) throw httpError(400, "Quantity must be more than 0");
      const item = await fetchItem(env, loc, body.itemId);
      const { total } = R.info(item, settings);
      settings.orders[body.itemId] = { qty, at: new Date().toISOString(), lowest: total, lowestShelf: item.stock };
    } else if (body.action === "cancel" || body.action === "receive") {
      const order = settings.orders[body.itemId];
      if (body.action === "receive" && order?.qty) {
        const current = await fetchStock(env, loc, body.itemId);
        stock = await setStock(env, loc, body.itemId, (current ?? 0) + order.qty);
        settings.lastShelf[body.itemId] = stock; // came from the shipment, not the back
      }
      delete settings.orders[body.itemId];
    } else {
      throw httpError(400, "Unknown order action");
    }
    await saveSettings(env, loc.id, settings);
    return json({ settings, ...(stock !== undefined ? { stock } : {}) });
  }

  if (path === "/api/test-alert" && method === "POST") {
    if (!env.NTFY_TOPIC) throw httpError(400, "Push alerts aren't set up yet (NTFY_TOPIC). See SETUP.md step 7.");
    await sendPush(env, "Test alert", "Your inventory alerts are working.", "white_check_mark");
    return json({ ok: true });
  }

  if (path === "/api/check-now" && method === "POST") {
    const count = await checkLocation(env, loc, { resend: true });
    return json({ reorderCount: count });
  }

  throw httpError(404, "Unknown API route");
}

// ---------------------------------------------------------------- Locations

function getLocations(env) {
  if (!env.CLOVER_LOCATIONS) {
    return [{ id: "demo", name: "Clouds Smoke Shop", demo: true }];
  }
  let list;
  try {
    list = JSON.parse(env.CLOVER_LOCATIONS);
  } catch {
    throw httpError(500, "CLOVER_LOCATIONS is not valid JSON. See SETUP.md step 6.");
  }
  if (!Array.isArray(list)) list = [list];
  return list.map((l, i) => ({
    id: String(l.id || l.merchantId || `loc${i + 1}`),
    name: l.name || `Location ${i + 1}`,
    merchantId: l.merchantId,
    token: l.token,
    region: (l.region || "us").toLowerCase(),
    demo: !!l.demo,
  }));
}

function getLocation(env, id) {
  const locs = getLocations(env);
  const loc = id ? locs.find((l) => l.id === id) : locs[0];
  if (!loc) throw httpError(404, "Unknown location");
  return loc;
}

// ---------------------------------------------------------------- Clover API

function cloverBase(loc) {
  const host = CLOVER_HOSTS[loc.region] || CLOVER_HOSTS.us;
  return `${host}/v3/merchants/${encodeURIComponent(loc.merchantId)}`;
}

async function clover(loc, path, init = {}) {
  if (!loc.merchantId || !loc.token) {
    throw httpError(500, `Location "${loc.name}" is missing merchantId or token`);
  }
  const res = await fetch(cloverBase(loc) + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${loc.token}`,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = `Clover returned ${res.status}`;
    if (res.status === 401) msg = "Clover rejected the API token (401). Check the token and its permissions.";
    if (res.status === 403) msg = "The Clover API token doesn't have permission for this (403). It needs Inventory read + write.";
    if (res.status === 429) msg = "Clover is rate-limiting requests (429). Try again in a moment.";
    throw httpError(502, `${msg} ${text.slice(0, 200)}`.trim());
  }
  return res.json();
}

function normalizeItem(it) {
  // Items with no itemStock aren't tracked in Clover inventory -> stock = null.
  const stockObj = it.itemStock;
  let stock = null;
  if (stockObj && typeof stockObj.quantity === "number") stock = stockObj.quantity;
  else if (stockObj && typeof stockObj.stockCount === "number") stock = stockObj.stockCount;
  return {
    id: it.id,
    name: it.name || "(no name)",
    sku: it.sku || "",
    code: it.code || "",
    price: typeof it.price === "number" ? it.price : null, // cents
    hidden: !!it.hidden,
    categories: (it.categories?.elements || []).map((c) => c.name).filter(Boolean),
    stock,
  };
}

async function fetchItems(env, loc) {
  if (loc.demo) return demoItems(env, loc);
  const out = [];
  const limit = 1000;
  for (let offset = 0; offset < 50000; offset += limit) {
    const page = await clover(loc, `/items?expand=itemStock,categories&limit=${limit}&offset=${offset}`);
    const els = page.elements || [];
    out.push(...els.map(normalizeItem));
    if (els.length < limit) break;
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

async function fetchStock(env, loc, itemId) {
  if (loc.demo) {
    const items = await demoItems(env, loc);
    return items.find((i) => i.id === itemId)?.stock ?? null;
  }
  try {
    const s = await clover(loc, `/item_stocks/${encodeURIComponent(itemId)}`);
    return typeof s.quantity === "number" ? s.quantity : s.stockCount ?? null;
  } catch (e) {
    if (String(e.message).includes("404")) return null; // item has never had stock set
    throw e;
  }
}

async function setStock(env, loc, itemId, quantity) {
  if (loc.demo) {
    const items = await demoItems(env, loc);
    const item = items.find((i) => i.id === itemId);
    if (!item) throw httpError(404, "Item not found");
    item.stock = quantity;
    await env.KV.put(`demo:items:${loc.id}`, JSON.stringify(items));
    return quantity;
  }
  const res = await clover(loc, `/item_stocks/${encodeURIComponent(itemId)}`, {
    method: "POST",
    body: JSON.stringify({ item: { id: itemId }, quantity }),
  });
  return typeof res.quantity === "number" ? res.quantity : quantity;
}

async function fetchItem(env, loc, itemId) {
  if (loc.demo) {
    const item = (await demoItems(env, loc)).find((i) => i.id === itemId);
    if (!item) throw httpError(404, "Item not found");
    return item;
  }
  return normalizeItem(await clover(loc, `/items/${encodeURIComponent(itemId)}?expand=itemStock,categories`));
}

// ---------------------------------------------------------------- Settings (KV)

async function getSettings(env, locId) {
  const raw = (await env.KV.get(`settings:${locId}`, "json")) || {};
  return {
    back: raw.back || {}, // itemId -> boxes in the back room
    itemRules: raw.itemRules || {}, // itemId -> levels
    categoryRules: raw.categoryRules || {}, // category name -> levels
    orders: raw.orders || {}, // itemId -> { qty, at, lowest }
    lastShelf: raw.lastShelf || {}, // itemId -> shelf count last time we looked
    ignored: raw.ignored || {}, // itemId -> { at } items you've stopped reordering
  };
}

async function saveSettings(env, locId, settings) {
  await env.KV.put(`settings:${locId}`, JSON.stringify(settings));
}

// When the shelf count goes up by about a box (at least half a box's worth),
// assume it was restocked from the back and take that many boxes off the back.
// Compares against the shelf count we saw last time. Returns true if anything changed.
function applyShelfChanges(items, settings) {
  let changed = false;
  for (const item of items) {
    if (item.stock === null || item.stock === undefined) continue;
    const last = settings.lastShelf[item.id];
    if (last === item.stock) continue;
    if (last !== undefined && last !== null && item.stock > last) {
      const back = R.backBoxes(item, settings);
      if (back > 0) {
        const { boxSize } = R.levels(item, settings);
        const take = Math.min(back, Math.round((item.stock - last) / boxSize));
        if (take > 0) {
          if (back - take === 0) delete settings.back[item.id];
          else settings.back[item.id] = back - take;
        }
      }
    }
    settings.lastShelf[item.id] = item.stock;
    changed = true;
  }
  return changed;
}

// An order stays open while sales bring the count down. It clears as soon as
// either goes up compared with the lowest point since it was ordered:
//   - the SHELF count (restocked, e.g. 0 -> 5 or 2 -> 3), or
//   - the TOTAL, shelf + back (e.g. the new boxes were added to the back).
// Returns true if anything changed.
function reconcileOrders(items, settings) {
  let changed = false;
  for (const item of items) {
    const order = settings.orders[item.id];
    if (!order) continue;
    const { total } = R.info(item, settings);
    if (total === null) continue;
    const shelf = item.stock;
    const fresh = order.lowest === null || order.lowest === undefined
      || order.lowestShelf === null || order.lowestShelf === undefined;
    if (fresh) {
      order.lowest = order.lowest ?? total;
      order.lowestShelf = order.lowestShelf ?? shelf;
      changed = true;
      continue;
    }
    if (shelf > order.lowestShelf || total > order.lowest) {
      delete settings.orders[item.id];
      changed = true;
      continue;
    }
    if (total < order.lowest) { order.lowest = total; changed = true; }
    if (shelf < order.lowestShelf) { order.lowestShelf = shelf; changed = true; }
  }
  return changed;
}

// ---------------------------------------------------------------- Alerts

async function checkAllLocations(env) {
  for (const loc of getLocations(env)) {
    try {
      await checkLocation(env, loc);
    } catch (e) {
      console.log(`Alert check failed for ${loc.name}: ${e.message}`);
    }
  }
}

// Pushes a REORDER alert only for items that *newly* need reordering, so you
// aren't spammed every 30 minutes. Items already marked as ordered are skipped.
async function checkLocation(env, loc, { resend = false } = {}) {
  const items = await fetchItems(env, loc);
  const settings = await getSettings(env, loc.id);
  const a = applyShelfChanges(items, settings);
  const b = reconcileOrders(items, settings);
  if (a || b) await saveSettings(env, loc.id, settings);
  const due = items.filter((i) => !settings.orders[i.id] && R.info(i, settings).status === "reorder");
  const key = `alerted:${loc.id}`;
  const before = new Set((await env.KV.get(key, "json")) || []);
  const now = new Set(due.map((i) => i.id));
  const fresh = resend ? due : due.filter((i) => !before.has(i.id));

  if (fresh.length && env.NTFY_TOPIC) {
    const lines = fresh.slice(0, 25).map((i) => `- ${i.name}: ${fmtQty(i.stock)} on shelf, none in back`);
    if (fresh.length > 25) lines.push(`...and ${fresh.length - 25} more`);
    const title = `Reorder: ${fresh.length} item${fresh.length === 1 ? "" : "s"} at ${loc.name}`;
    await sendPush(env, title, lines.join("\n"), "package");
  }

  const changed = before.size !== now.size || [...now].some((id) => !before.has(id));
  if (changed) await env.KV.put(key, JSON.stringify([...now]));
  return due.length;
}

async function sendPush(env, title, message, tag) {
  const topic = env.NTFY_TOPIC.trim();
  const url = topic.startsWith("http") ? topic : `https://ntfy.sh/${encodeURIComponent(topic)}`;
  // Header values must be plain ASCII; the message body can contain anything.
  const asciiTitle = title.replace(/[^\x20-\x7E]/g, "?");
  const res = await fetch(url, {
    method: "POST",
    body: message,
    headers: { Title: asciiTitle, Tags: tag, Priority: "high" },
  });
  if (!res.ok) throw httpError(502, `Push service returned ${res.status}`);
}

function fmtQty(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

// ---------------------------------------------------------------- Demo data

async function demoItems(env, loc) {
  const key = `demo:items:${loc.id}`;
  const saved = await env.KV.get(key, "json");
  if (saved) return saved;
  // [name, category, price in cents, shelf (Clover), boxes in back, own levels (optional)]
  const seed = [
    ["Disposable Vape 5000 Puffs – Blue Razz Ice", "Disposable Vapes", 1999, 7, 3],
    ["Disposable Vape 5000 Puffs – Watermelon Ice", "Disposable Vapes", 1999, 3, 2],
    ["Disposable Vape 5000 Puffs – Strawberry Banana", "Disposable Vapes", 1999, 6, 0],
    ["Disposable Vape 5000 Puffs – Mint", "Disposable Vapes", 1999, 0, 4],
    ["Disposable Vape 10000 Puffs – Mango Peach", "Disposable Vapes", 2499, 4, 0],
    ["Disposable Vape 10000 Puffs – Grape Ice", "Disposable Vapes", 2499, 2, 0],
    ["Disposable Vape 10000 Puffs – Tobacco", "Disposable Vapes", 2499, 8, 1, { boxSize: 10 }],
    ["Salt Nic E-Liquid 30ml – Menthol 35mg", "E-Liquid", 1599, 5, 2],
    ["Salt Nic E-Liquid 30ml – Strawberry Kiwi 50mg", "E-Liquid", 1599, 2, 1],
    ["Freebase E-Liquid 100ml – Vanilla Custard 3mg", "E-Liquid", 2199, 3, 0],
    ["Freebase E-Liquid 100ml – Mixed Berries 6mg", "E-Liquid", 2199, 6, 1],
    ["Pod System Starter Kit – Black", "Vape Devices", 2999, 2, 1],
    ["Pod System Starter Kit – Silver", "Vape Devices", 2999, 1, 0],
    ["Box Mod Kit 200W", "Vape Devices", 5999, 2, 1],
    ["Replacement Pods 0.8Ω (4pk)", "Pods & Coils", 1299, 6, 2],
    ["Replacement Coils 0.15Ω (5pk)", "Pods & Coils", 1499, 3, 0],
    ["Tobacco Wraps – Honey (2pk)", "Wraps", 199, 18, 3],
    ["Tobacco Wraps – Grape (2pk)", "Wraps", 199, 8, 2],
    ["Tobacco Wraps – Russian Cream (2pk)", "Wraps", 199, 20, 0],
    ["Hemp Wraps – Natural (2pk)", "Wraps", 249, 11, 0],
    ["Cigarillos – Sweet (2pk)", "Cigars & Cigarillos", 129, 26, 4],
    ["Cigarillos – Wine (2pk)", "Cigars & Cigarillos", 129, 9, 2],
    ["Premium Cigar – Maduro Robusto", "Cigars & Cigarillos", 899, 5, 1, { restockAt: 2, reorderAt: 3, boxSize: 20 }],
    ["Rolling Papers 1¼ Size", "Papers & Cones", 199, 20, 3],
    ["Rolling Papers King Size Slim", "Papers & Cones", 249, 5, 1],
    ["Pre-Rolled Cones King Size (3pk)", "Papers & Cones", 299, 15, 2],
    ["Butane Lighter – Assorted Colors", "Lighters & Torches", 149, 40, 2],
    ["Refillable Torch Lighter", "Lighters & Torches", 1999, 3, 2, { restockAt: 1, reorderAt: 1, boxSize: 1 }],
    ["Butane Fuel 300ml", "Lighters & Torches", 799, 2, 0, { restockAt: 2, reorderAt: 3, boxSize: 12 }],
    ["Glass Hand Pipe 4in", "Glass", 1499, 4, 2],
    ["Glass Water Pipe 10in", "Glass", 5999, 1, 1],
    ["4-Piece Metal Grinder 55mm", "Accessories", 2499, 3, 2],
    ["Rolling Tray – Medium", "Accessories", 1299, 4, 0],
    ["Smell-Proof Storage Jar", "Accessories", 999, 0, 0],
    ["Hookah Charcoal – Quick Light (10ct)", "Hookah", 699, 7, 3],
    ["Hookah Shisha 50g – Double Apple", "Hookah", 999, 2, 0],
    ["Gift Card", "Other", null, null, 0],
  ];
  const id = (i) => `DEMO${String(i + 1).padStart(3, "0")}`;
  const items = seed.map(([name, cat, price, stock], i) => ({
    id: id(i),
    name,
    sku: `SKU-${1000 + i}`,
    code: "",
    price,
    hidden: false,
    categories: [cat],
    stock,
  }));
  const settingsKey = `settings:${loc.id}`;
  if (!(await env.KV.get(settingsKey))) {
    const settings = { back: {}, itemRules: {}, categoryRules: {}, orders: {}, lastShelf: {}, ignored: {} };
    seed.forEach((s, i) => {
      if (s[4]) settings.back[id(i)] = s[4];
      if (s[5]) settings.itemRules[id(i)] = s[5];
    });
    // One item already on order, to show the Ordered tag.
    settings.orders[id(4)] = { qty: 20, at: new Date().toISOString(), lowest: 4, lowestShelf: 4 };
    await env.KV.put(settingsKey, JSON.stringify(settings));
  }
  await env.KV.put(key, JSON.stringify(items));
  return items;
}

// ---------------------------------------------------------------- Helpers

async function passwordOk(given, expected) {
  if (!given) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
