// Clover Inventory - phone app
// Shelf count lives in Clover. Back-room boxes, levels and orders live on the
// server (shared by every phone). Restock/Reorder rules are in rules.js.
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const R = window.InvRules;

  const emptySettings = () => ({ back: {}, itemRules: {}, categoryRules: {}, orders: {}, lastShelf: {}, ignored: {} });
  const state = {
    password: localStorage.getItem("inv.pw") || "",
    locations: [],
    alertsConfigured: false,
    loc: localStorage.getItem("inv.loc") || "",
    items: [],
    s: emptySettings(),
    fetchedAt: null,
    filter: "all",
    category: "",
    query: "",
    openItem: null,
    stockOriginal: null,
  };

  // ------------------------------------------------------------ API
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: {
        "X-App-Password": state.password,
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      signOut();
      throw new Error("Wrong password");
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // Applies a server reply that may carry new settings and/or a new shelf count.
  function applyReply(res, item) {
    if (res.settings) state.s = { ...emptySettings(), ...res.settings };
    if (item && typeof res.stock === "number") {
      item.stock = res.stock;
      state.stockOriginal = res.stock;
    }
    saveCache();
    render();
    if (item && state.openItem === item) fillSheet(item);
  }

  // ------------------------------------------------------------ Helpers
  const money = (cents) => (cents == null ? "" : `$${(cents / 100).toFixed(2)}`);
  const qty = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : word.endsWith("x") ? "es" : "s"}`;
  const info = (item) => R.info(item, state.s);

  let toastTimer;
  function toast(msg, bad = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "toast" + (bad ? " bad" : "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), bad ? 4500 : 2500);
  }

  function timeAgo(iso) {
    if (!iso) return "";
    const s = Math.round((Date.now() - new Date(iso)) / 1000);
    if (s < 60) return "Updated just now";
    if (s < 3600) return `Updated ${Math.floor(s / 60)} min ago`;
    return `Updated ${new Date(iso).toLocaleString([], { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" })}`;
  }
  const shortDate = (iso) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });

  // ------------------------------------------------------------ Screens
  function show(id) {
    $("#login").hidden = id !== "login";
    $("#main").hidden = id !== "main";
  }

  function signOut() {
    localStorage.removeItem("inv.pw");
    state.password = "";
    closeSheets();
    show("login");
  }

  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#login-error");
    err.hidden = true;
    state.password = $("#password").value;
    try {
      await loadLocations();
      localStorage.setItem("inv.pw", state.password);
      $("#password").value = "";
      show("main");
      await loadItems();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });

  // ------------------------------------------------------------ Data loading
  async function loadLocations() {
    const data = await api("/api/locations");
    state.locations = data.locations;
    state.alertsConfigured = data.alertsConfigured;
    if (!state.locations.some((l) => l.id === state.loc)) state.loc = state.locations[0]?.id || "";
    renderLocation();
  }

  const cacheKey = () => `inv.cache2.${state.loc}`;

  function loadFromCache() {
    try {
      const c = JSON.parse(localStorage.getItem(cacheKey()) || "null");
      if (c) applyData(c);
    } catch {}
  }

  function saveCache() {
    localStorage.setItem(cacheKey(), JSON.stringify({ items: state.items, settings: state.s, fetchedAt: state.fetchedAt }));
  }

  function applyData(data) {
    state.items = data.items || [];
    state.s = { ...emptySettings(), ...(data.settings || {}) };
    state.fetchedAt = data.fetchedAt;
    renderCategories();
    render();
  }

  let firstLoad = true;
  async function loadItems() {
    const btn = $("#refresh-btn");
    btn.classList.add("spinning");
    try {
      const data = await api(`/api/items?loc=${encodeURIComponent(state.loc)}`);
      applyData(data);
      saveCache();
      if (firstLoad) {
        const restock = state.items.filter((i) => info(i).status === "restock").length;
        const reorder = state.items.filter((i) => info(i).status === "reorder" && !state.s.orders[i.id]).length;
        const parts = [restock && `${restock} to restock`, reorder && `${reorder} to reorder`].filter(Boolean);
        if (parts.length) toast(parts.join(", "));
      }
      firstLoad = false;
      if (state.openItem) {
        const fresh = state.items.find((i) => i.id === state.openItem.id);
        if (fresh) { state.openItem = fresh; state.stockOriginal = fresh.stock; fillSheet(fresh); }
      }
    } catch (e) {
      toast(e.message, true);
      $("#sync-status").textContent = state.fetchedAt ? `Offline · ${timeAgo(state.fetchedAt).toLowerCase()}` : "Couldn't load";
    } finally {
      btn.classList.remove("spinning");
    }
  }

  // ------------------------------------------------------------ Rendering
  function renderLocation() {
    const loc = state.locations.find((l) => l.id === state.loc);
    const sel = $("#loc-select");
    if (state.locations.length > 1) {
      sel.innerHTML = state.locations.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join("");
      sel.value = state.loc;
      sel.hidden = false;
      $("#loc-name").hidden = true;
    } else {
      sel.hidden = true;
      $("#loc-name").hidden = false;
      $("#loc-name").textContent = loc ? loc.name : "Inventory";
    }
  }

  function renderCategories() {
    const cats = [...new Set(state.items.flatMap((i) => i.categories))].sort();
    if (!cats.includes(state.category)) state.category = "";
    const box = $("#cat-chips");
    box.innerHTML = ["", ...cats].map((c) =>
      `<button class="cat-chip${c === state.category ? " active" : ""}" data-cat="${esc(c)}">${c ? esc(c) : "All"}</button>`
    ).join("");
    box.hidden = cats.length === 0;
  }

  function matchesFilter(item, inf) {
    if (state.filter === "restock") return inf.status === "restock";
    if (state.filter === "reorder") return inf.status === "reorder" && !state.s.orders[item.id];
    if (state.filter === "ordered") return !!state.s.orders[item.id];
    if (state.filter === "ignored") return !!state.s.ignored[item.id];
    return true;
  }

  function render() {
    $("#sync-status").textContent = timeAgo(state.fetchedAt);

    const infos = new Map(state.items.map((i) => [i.id, info(i)]));
    const count = (st) => state.items.filter((i) => infos.get(i.id).status === st).length;
    const restock = count("restock");
    const reorder = state.items.filter((i) => infos.get(i.id).status === "reorder" && !state.s.orders[i.id]).length;
    const ordered = state.items.filter((i) => state.s.orders[i.id]).length;
    $("#stat-all").textContent = state.items.length;
    $("#stat-restock").textContent = restock;
    $("#stat-reorder").textContent = reorder;
    $("#stat-ordered").textContent = ordered;
    $(".stat-restock").classList.toggle("alert", restock > 0);
    $(".stat-reorder").classList.toggle("alert", reorder > 0);
    $(".stat-ordered").classList.toggle("has", ordered > 0);
    const ignoredCount = state.items.filter((i) => state.s.ignored[i.id]).length;
    $("#stat-ignored").textContent = ignoredCount;
    // Only shown when something is marked; stays visible while viewing so there's a way back.
    $("#ignored-bar").hidden = ignoredCount === 0 && state.filter !== "ignored";

    const q = state.query.trim().toLowerCase();
    const list = state.items.filter((i) => {
      if (state.category && !i.categories.includes(state.category)) return false;
      if (!matchesFilter(i, infos.get(i.id))) return false;
      if (q && !`${i.name} ${i.sku} ${i.code}`.toLowerCase().includes(q)) return false;
      return true;
    });
    if (state.filter === "restock" || state.filter === "reorder") list.sort((a, b) => (a.stock ?? 0) - (b.stock ?? 0));

    $("#list-count").textContent = state.filter === "ignored"
      ? `${plural(list.length, "item")} you stopped reordering. To undo one, tap it and choose Reorder this item again. Tap Not reordering again to see everything.`
      : plural(list.length, "item");
    $("#empty").hidden = list.length > 0;
    $("#item-list").innerHTML = list.map((i) => {
      const inf = infos.get(i.id);
      const order = state.s.orders[i.id];
      const cls = inf.status === "restock" ? "restock" : inf.status === "reorder" ? (order ? "reorder ordered" : "reorder") : "";
      const sub = [i.categories[0], money(i.price)].filter(Boolean).join(" · ");
      const tags = [];
      if (inf.status === "restock") tags.push(`<span class="tag tag-restock">Restock: bring out a box</span>`);
      if (inf.status === "reorder" && !order) tags.push(`<span class="tag tag-reorder">Reorder</span>`);
      if (order) tags.push(`<span class="tag">Ordered${order.qty ? " " + qty(order.qty) : ""} · ${shortDate(order.at)}</span>`);
      if (inf.ignored) tags.push(`<span class="tag tag-muted">Not reordering</span>`);
      const qtyHtml = i.stock === null
        ? `<span class="qty untracked">Not tracked</span>`
        : `<span class="qty">${qty(i.stock)}</span>`;
      const backHtml = i.stock === null ? "" : `<div class="back-mini">${inf.back ? `Back ${plural(inf.back, "box")}` : "Back: none"}</div>`;
      return `<li class="item ${cls}" data-id="${esc(i.id)}">
        <div class="item-main"><div class="item-name">${esc(i.name)}</div><div class="item-sub">${esc(sub)}</div>${tags.length ? `<div class="tags">${tags.join("")}</div>` : ""}</div>
        <div class="item-stock">${qtyHtml}${backHtml}</div>
      </li>`;
    }).join("");
  }

  // ------------------------------------------------------------ Item sheet
  function openItem(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.openItem = item;
    state.stockOriginal = item.stock;
    fillSheet(item);
    openSheet("#item-sheet");
  }

  function fillSheet(item) {
    const inf = info(item);
    $("#sheet-name").textContent = item.name;
    $("#sheet-meta").textContent = [item.categories.join(", "), money(item.price), item.sku && `SKU ${item.sku}`, item.code && `Code ${item.code}`]
      .filter(Boolean).join(" · ");

    const st = $("#sheet-status");
    st.className = "sheet-status";
    if (inf.status === "restock") { st.textContent = "Restock: bring out a box from the back."; st.classList.add("restock"); st.hidden = false; }
    else if (inf.status === "reorder") {
      st.textContent = state.s.orders[item.id] ? "Low and nothing in the back, but already ordered." : "Reorder: low on the shelf and nothing in the back.";
      st.classList.add(state.s.orders[item.id] ? "ordered" : "reorder");
      st.hidden = false;
    } else st.hidden = true;

    // Shelf
    if (document.activeElement !== $("#stock-input")) {
      $("#stock-input").value = item.stock === null ? "" : qty(item.stock);
    }
    $("#stock-input").placeholder = item.stock === null ? "Not tracked yet" : "";
    updateStockChange();

    // Back
    const box = inf.levels.boxSize;
    $("#back-boxes").textContent = plural(inf.back, "box");
    $("#back-detail").textContent = `${box} per box${inf.back ? ` · ${inf.backUnits} total` : ""}`;
    $("#back-minus").disabled = inf.back === 0;
    $("#move-box").disabled = inf.back === 0 || item.stock === null;
    $("#move-box").textContent = `Move 1 box to shelf (+${box})`;
    $("#total-line").textContent = inf.total === null ? "" : `Total on hand: ${qty(inf.total)} (shelf ${qty(item.stock)} + back ${inf.backUnits})`;

    renderOrder(item);
    renderLevels(item, inf);
    $("#ignore-note").textContent = inf.ignored
      ? "This item never shows in Reorder and never sends an alert. Restock still works if there are boxes in the back."
      : "Discontinued or not buying it again? Take it off the Reorder list and stop its alerts.";
    $("#ignore-btn").textContent = inf.ignored ? "Reorder this item again" : "Stop reordering this item";
    $("#ignore-btn").classList.toggle("danger", !inf.ignored);
  }

  $("#ignore-btn").addEventListener("click", async () => {
    const item = state.openItem;
    if (!item) return;
    const ignored = !state.s.ignored[item.id];
    try {
      const res = await api("/api/ignore", { method: "POST", body: { loc: state.loc, itemId: item.id, ignored } });
      applyReply(res, item);
      toast(ignored ? "Won't be reordered" : "Back on the reorder list");
    } catch (e) { toast(e.message, true); }
  });

  // Shelf count
  function currentStockInput() {
    const v = $("#stock-input").value.trim();
    return v === "" ? null : Number(v);
  }

  function updateStockChange() {
    const v = currentStockInput();
    const orig = state.stockOriginal;
    const changed = v !== null && Number.isFinite(v) && v !== orig;
    $("#save-stock").disabled = !changed;
    if (!changed) { $("#stock-change").textContent = ""; return; }
    if (orig === null) { $("#stock-change").textContent = `Will set shelf to ${qty(v)}`; return; }
    const d = v - orig;
    $("#stock-change").textContent = `${qty(orig)} → ${qty(v)} (${d > 0 ? "+" : ""}${qty(d)})`;
  }

  $("#stock-input").addEventListener("input", updateStockChange);
  $$("[data-step]").forEach((b) =>
    b.addEventListener("click", () => {
      const cur = currentStockInput() ?? state.stockOriginal ?? 0;
      $("#stock-input").value = qty(Math.max(0, cur + Number(b.dataset.step)));
      updateStockChange();
    })
  );

  $("#save-stock").addEventListener("click", async () => {
    const item = state.openItem;
    const v = currentStockInput();
    if (!item || v === null || !Number.isFinite(v)) return;
    const btn = $("#save-stock");
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      // Send a +/- change when we know the old number, so sales that happened
      // since you opened the item are kept. Otherwise set an exact number.
      const body = state.stockOriginal === null
        ? { loc: state.loc, itemId: item.id, quantity: v }
        : { loc: state.loc, itemId: item.id, delta: v - state.stockOriginal };
      const wasOrdered = !!state.s.orders[item.id];
      const backBefore = R.backBoxes(item, state.s);
      const res = await api("/api/stock", { method: "POST", body });
      $("#stock-input").blur();
      applyReply(res, item);
      const cleared = wasOrdered && !state.s.orders[item.id];
      const taken = backBefore - R.backBoxes(item, state.s);
      const notes = [taken > 0 && `${plural(taken, "box")} taken from the back`, cleared && "order cleared"].filter(Boolean);
      toast(`Saved: shelf now ${qty(res.stock)}${notes.length ? ` (${notes.join(", ")})` : ""}`);
    } catch (e) {
      toast(e.message, true);
      btn.disabled = false;
    } finally {
      btn.textContent = "Save to Clover";
    }
  });

  // Back room
  async function setBack(delta) {
    const item = state.openItem;
    if (!item) return;
    const boxes = Math.max(0, R.backBoxes(item, state.s) + delta);
    const wasOrdered = !!state.s.orders[item.id];
    try {
      const res = await api("/api/back", { method: "POST", body: { loc: state.loc, itemId: item.id, boxes } });
      applyReply(res, item);
      if (wasOrdered && !state.s.orders[item.id]) toast("Order cleared: stock went up");
    } catch (e) { toast(e.message, true); }
  }
  $("#back-minus").addEventListener("click", () => setBack(-1));
  $("#back-plus").addEventListener("click", () => setBack(1));

  $("#move-box").addEventListener("click", async () => {
    const item = state.openItem;
    if (!item) return;
    const btn = $("#move-box");
    btn.disabled = true;
    try {
      const wasOrdered = !!state.s.orders[item.id];
      const res = await api("/api/move", { method: "POST", body: { loc: state.loc, itemId: item.id, boxes: 1 } });
      applyReply(res, item);
      const cleared = wasOrdered && !state.s.orders[item.id];
      toast(`Moved a box out. Shelf now ${qty(res.stock)}${cleared ? " (order cleared)" : ""}`);
    } catch (e) {
      toast(e.message, true);
      btn.disabled = false;
    }
  });

  // Orders
  function renderOrder(item) {
    const o = state.s.orders[item.id];
    $("#order-none").hidden = !!o;
    $("#order-open").hidden = !o;
    if (!o) return;
    $("#order-info").innerHTML = `Ordered${o.qty ? " " + qty(o.qty) : ""} <span class="muted">on ${shortDate(o.at)}</span>`;
    $("#order-receive").textContent = o.qty ? `Received: add ${qty(o.qty)} to shelf` : "Mark as received";
  }

  async function orderAction(action) {
    const item = state.openItem;
    if (!item) return;
    const body = { loc: state.loc, itemId: item.id, action };
    if (action === "set") {
      const raw = $("#order-qty").value.trim();
      body.qty = raw === "" ? null : Number(raw);
    }
    try {
      const res = await api("/api/order", { method: "POST", body });
      $("#order-qty").value = "";
      applyReply(res, item);
      toast(action === "set" ? "Marked as ordered"
        : action === "cancel" ? "Order cancelled"
        : typeof res.stock === "number" ? `Received: shelf now ${qty(res.stock)}` : "Marked as received");
    } catch (e) {
      toast(e.message, true);
    }
  }
  $("#order-btn").addEventListener("click", () => orderAction("set"));
  $("#order-receive").addEventListener("click", () => orderAction("receive"));
  $("#order-cancel").addEventListener("click", () => orderAction("cancel"));

  // Levels
  function renderLevels(item, inf) {
    const cat = item.categories[0] || "";
    const own = state.s.itemRules[item.id];
    const catLv = R.categoryLevels(cat, state.s);
    for (const f of R.FIELDS) {
      const input = $(`#lv-${f}`);
      if (document.activeElement !== input) input.value = inf.levels[f];
    }
    $("#levels-note").textContent = own
      ? `Custom levels for this item. Default is restock ${catLv.restockAt}, reorder ${catLv.reorderAt}, ${catLv.boxSize} per box.`
      : `Using the default levels${cat ? ` for ${cat}` : ""}.`;
    $("#lv-reset").hidden = !own;
  }

  function readLevels() {
    const out = {};
    for (const f of R.FIELDS) {
      const v = $(`#lv-${f}`).value.trim();
      out[f] = v === "" ? null : Number(v);
    }
    return out;
  }

  async function saveLevels(scope, levels) {
    const item = state.openItem;
    if (!item) return;
    const category = item.categories[0] || "";
    try {
      const res = await api("/api/levels", {
        method: "POST",
        body: { loc: state.loc, itemId: item.id, category, scope, levels },
      });
      document.activeElement?.blur();
      applyReply(res, item);
      toast(levels ? "Levels saved" : "Back to default levels");
    } catch (e) { toast(e.message, true); }
  }
  $("#lv-save-item").addEventListener("click", () => saveLevels("item", readLevels()));
  $("#lv-reset").addEventListener("click", () => saveLevels("item", null));

  // ------------------------------------------------------------ Settings sheet
  function openSettings() {
    $("#alert-status").textContent = state.alertsConfigured
      ? "Push alerts are on. You'll get a notification in the ntfy app when an item needs reordering (checked every 30 minutes). Items marked as ordered don't alert."
      : "Push alerts aren't set up yet. You'll still see Restock and Reorder in this app. See SETUP.md step 7 to get notifications on your phone.";
    $("#test-alert").disabled = !state.alertsConfigured;
    $("#check-now").disabled = !state.alertsConfigured;
    const n = state.items.filter((i) => state.s.ignored[i.id]).length;
    $("#ignored-count").textContent = n
      ? `${plural(n, "item")} won't show in Reorder or send alerts.`
      : "None yet. Open an item and tap Stop reordering at the bottom.";
    $("#show-ignored").hidden = n === 0;
    openSheet("#settings-sheet");
  }

  $("#test-alert").addEventListener("click", async () => {
    try { await api("/api/test-alert", { method: "POST", body: { loc: state.loc } }); toast("Test alert sent. Check your phone"); }
    catch (e) { toast(e.message, true); }
  });

  $("#check-now").addEventListener("click", async () => {
    try {
      const r = await api("/api/check-now", { method: "POST", body: { loc: state.loc } });
      toast(r.reorderCount ? `Sent alert for ${plural(r.reorderCount, "item")} to reorder` : "Nothing needs reordering right now");
    } catch (e) { toast(e.message, true); }
  });

  // ------------------------------------------------------------ Export
  function csvCell(v) {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function buildCsv() {
    const header = [
      "Name", "Category", "SKU", "Barcode", "Price", "On shelf (Clover)", "Boxes in back", "Per box",
      "In back (units)", "Total on hand", "Restock at", "Reorder at", "Status", "Ordered qty", "Ordered on",
      "Not reordering", "Clover item ID",
    ];
    const statusText = { restock: "Restock", reorder: "Reorder", ok: "OK", untracked: "Not tracked" };
    const rows = state.items.map((i) => {
      const inf = info(i);
      const o = state.s.orders[i.id];
      return [
        i.name, i.categories.join(" / "), i.sku, i.code,
        i.price == null ? "" : (i.price / 100).toFixed(2),
        i.stock, inf.back, inf.levels.boxSize, inf.backUnits, inf.total,
        inf.levels.restockAt, inf.levels.reorderAt, statusText[inf.status] || inf.status,
        o ? o.qty ?? "" : "", o ? new Date(o.at).toLocaleDateString() : "",
        inf.ignored ? "Yes" : "", i.id,
      ];
    });
    // BOM first so Excel reads accented characters correctly
    return "\uFEFF" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
  }

  $("#export-btn").addEventListener("click", async () => {
    const btn = $("#export-btn");
    btn.disabled = true;
    btn.textContent = "Getting latest counts…";
    try {
      await loadItems(); // export what's true right now
      const loc = state.locations.find((l) => l.id === state.loc);
      const day = new Date().toISOString().slice(0, 10);
      const name = `inventory-${(loc?.name || "store").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${day}.csv`;
      const file = new File([buildCsv()], name, { type: "text/csv" });
      // Phones: open the share menu (Save to Files, email, AirDrop). Computers: normal download.
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: name }); }
        catch (e) { if (e.name !== "AbortError") throw e; }
      } else {
        const url = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        toast(`Saved ${name}`);
      }
    } catch (e) {
      toast(e.message || "Export failed", true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Export spreadsheet";
    }
  });

  $("#sign-out").addEventListener("click", signOut);
  $("#show-ignored").addEventListener("click", () => { closeSheets(); setFilter("ignored"); window.scrollTo(0, 0); });

  // ------------------------------------------------------------ Wiring
  // While a menu is open, freeze the list behind it so scrolling always moves
  // the menu, then put the list back exactly where it was.
  let savedScroll = 0;
  function lockScroll() {
    if (document.body.classList.contains("locked")) return;
    savedScroll = window.scrollY;
    document.body.style.top = `-${savedScroll}px`;
    document.body.classList.add("locked");
  }
  function unlockScroll() {
    if (!document.body.classList.contains("locked")) return;
    document.body.classList.remove("locked");
    document.body.style.top = "";
    window.scrollTo(0, savedScroll);
  }

  function openSheet(id) {
    const bd = $(id);
    const sheet = bd.querySelector(".sheet");
    sheet.style.transform = "";
    sheet.style.transition = "";
    bd.style.background = "";
    if (bd.hidden) sheet.scrollTop = 0;
    bd.hidden = false;
    lockScroll();
  }

  function closeSheets() {
    $("#item-sheet").hidden = true;
    $("#settings-sheet").hidden = true;
    state.openItem = null;
    unlockScroll();
  }

  // Swipe a menu down to close it. Only starts when the menu is scrolled to its
  // top; otherwise the swipe scrolls the menu like normal.
  $$(".sheet").forEach((sheet) => {
    const bd = sheet.parentElement;
    let y0 = null, dy = 0, t0 = 0, dragging = false;
    sheet.addEventListener("touchstart", (e) => {
      y0 = sheet.scrollTop <= 0 ? e.touches[0].clientY : null;
      dy = 0;
      t0 = Date.now();
      dragging = false;
    }, { passive: true });
    sheet.addEventListener("touchmove", (e) => {
      if (y0 === null) return;
      dy = e.touches[0].clientY - y0;
      if (!dragging) {
        if (dy < 0) { y0 = null; return; } // swiping up: let the menu scroll
        if (dy < 8) return;
        dragging = true;
        if (document.activeElement && sheet.contains(document.activeElement)) document.activeElement.blur();
        sheet.style.transition = "none";
      }
      e.preventDefault();
      const d = Math.max(0, dy);
      sheet.style.transform = `translateY(${d}px)`;
      bd.style.background = `rgba(0,0,0,${Math.max(0.1, 0.6 - d / 800)})`;
    }, { passive: false });
    const end = () => {
      if (!dragging) { y0 = null; return; }
      const flick = dy > 40 && Date.now() - t0 < 250;
      sheet.style.transition = "transform .2s ease-out";
      if (dy > 110 || flick) {
        sheet.style.transform = "translateY(110%)";
        setTimeout(closeSheets, 190);
      } else {
        sheet.style.transform = "";
        bd.style.background = "";
      }
      y0 = null;
      dragging = false;
    };
    sheet.addEventListener("touchend", end);
    sheet.addEventListener("touchcancel", end);
  });
  $$(".sheet-close").forEach((b) => b.addEventListener("click", closeSheets));
  $$(".sheet-backdrop").forEach((bd) => bd.addEventListener("click", (e) => { if (e.target === bd) closeSheets(); }));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheets(); });

  $("#item-list").addEventListener("click", (e) => {
    const li = e.target.closest(".item");
    if (li) openItem(li.dataset.id);
  });
  $("#search").addEventListener("input", (e) => { state.query = e.target.value; render(); });
  $("#cat-chips").addEventListener("click", (e) => {
    const chip = e.target.closest(".cat-chip");
    if (!chip) return;
    state.category = chip.dataset.cat;
    $$(".cat-chip").forEach((x) => x.classList.toggle("active", x === chip));
    render();
  });
  $$(".stat").forEach((c) =>
    // Tapping the active tile again goes back to showing everything.
    c.addEventListener("click", () => setFilter(state.filter === c.dataset.filter ? "all" : c.dataset.filter))
  );
  function setFilter(f) {
    state.filter = f;
    $$(".stat").forEach((x) => x.classList.toggle("active", x.dataset.filter === f));
    $("#ignored-bar").classList.toggle("active", f === "ignored");
    render();
  }
  $("#ignored-bar").addEventListener("click", () => setFilter(state.filter === "ignored" ? "all" : "ignored"));
  $("#refresh-btn").addEventListener("click", loadItems);
  $("#settings-btn").addEventListener("click", openSettings);
  $("#loc-select").addEventListener("change", (e) => {
    state.loc = e.target.value;
    localStorage.setItem("inv.loc", state.loc);
    state.items = [];
    firstLoad = true;
    loadFromCache();
    loadItems();
  });

  // Refresh when you come back to the app.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.password && !$("#main").hidden) {
      if (!state.fetchedAt || Date.now() - new Date(state.fetchedAt) > 60_000) loadItems();
    }
  });
  setInterval(() => { if (!$("#main").hidden) $("#sync-status").textContent = timeAgo(state.fetchedAt); }, 30_000);

  // Auto-refresh every 2 minutes while the app is open on screen, so counts
  // changed on the Clover station show up without pulling down. Skips while
  // you're typing so it never overwrites a number you're entering.
  const AUTO_REFRESH_MS = 2 * 60_000;
  let refreshing = false;
  setInterval(async () => {
    if (refreshing || document.visibilityState !== "visible" || !state.password || $("#main").hidden) return;
    const typing = document.activeElement && ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName);
    if (typing) return;
    if (state.fetchedAt && Date.now() - new Date(state.fetchedAt) < AUTO_REFRESH_MS - 5_000) return;
    refreshing = true;
    try { await loadItems(); } finally { refreshing = false; }
  }, 15_000);

  // Keep the installed app up to date: check for a new version on start and
  // whenever it's reopened, and reload once when a new version takes over.
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((reg) => {
      reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    }).catch(() => {});
  }

  // Pull down from the top of the list to refresh.
  (function pullToRefresh() {
    const bar = $("#ptr");
    const THRESHOLD = 70;
    let startY = null, pulled = 0;
    const sheetOpen = () => !$("#item-sheet").hidden || !$("#settings-sheet").hidden;
    window.addEventListener("touchstart", (e) => {
      if (window.scrollY > 0 || sheetOpen() || $("#main").hidden) return;
      startY = e.touches[0].clientY;
      pulled = 0;
    }, { passive: true });
    window.addEventListener("touchmove", (e) => {
      if (startY === null) return;
      pulled = Math.max(0, e.touches[0].clientY - startY);
      if (window.scrollY > 0) pulled = 0;
      const h = Math.min(pulled * 0.5, 60);
      bar.style.height = h + "px";
      bar.textContent = pulled > THRESHOLD ? "Release to refresh" : pulled > 10 ? "Pull to refresh" : "";
    }, { passive: true });
    window.addEventListener("touchend", () => {
      if (startY === null) return;
      const go = pulled > THRESHOLD;
      startY = null;
      if (go) {
        bar.textContent = "Refreshing…";
        loadItems().finally(() => { bar.style.height = "0px"; bar.textContent = ""; });
      } else {
        bar.style.height = "0px";
        bar.textContent = "";
      }
    });
  })();

  // ------------------------------------------------------------ Start
  (async function start() {
    if (!state.password) return show("login");
    show("main");
    loadFromCache();
    try {
      await loadLocations();
      await loadItems();
    } catch (e) {
      if (state.password) toast(e.message, true);
    }
  })();
})();
