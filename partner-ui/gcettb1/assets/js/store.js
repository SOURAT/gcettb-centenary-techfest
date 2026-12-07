/* Content store: loads published content (anonymous, read-only) and saves changes (staff only).
 *
 *  - notices / events (small lists): the UI keeps working on plain arrays; save() diffs them against the last
 *    server snapshot and writes only what changed (unchanged behaviour).
 *  - gallery / videos (paginated lists): NEVER diffed. Rows are read with a keyset pager (createPager) and changed
 *    with explicit insertItem / updateItem / deleteItem. A diff-based save would treat every row that is not on
 *    the loaded page as deleted, so these two collections are excluded from save() on purpose.
 *  - Files are uploaded by TFMedia (direct File -> Storage). Inline data: URLs are refused here (fail closed). */
(function () {
  "use strict";
  var TF = window.TF, C = window.TF_CONFIG;

  var COLS = [
    { key: "notices", table: "notices", media: ["attachmentUrl"], html: ["body"] },
    { key: "events", table: "events", media: ["thumbnail"], html: ["summary"] },
    { key: "gallery", table: "gallery_items", media: ["image", "thumbUrl"], html: ["caption"], paged: true },
    { key: "videos", table: "videos", media: ["thumbnail"], html: ["description"], paged: true }
  ];
  var PATH_FIELDS = ["storagePath", "thumbnailPath"];
  var PAGE_SIZE = 12;

  var sanitizeHtml = function (s) { return s; };
  var snap = {}, settingsSnap = "";
  var pagedSnap = { gallery: new Map(), videos: new Map() };   // id -> { data } for orphan cleanup on update/delete
  var chain = Promise.resolve();
  var categoryColumn = true;   // false once we learn the database predates migration 008

  function init(opts) { if (opts && opts.sanitizeHtml) sanitizeHtml = opts.sanitizeHtml; }
  function colFor(key) {
    for (var i = 0; i < COLS.length; i++) if (COLS[i].key === key) return COLS[i];
    throw new Error("Unknown collection: " + key);
  }

  function canon(v) {
    if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
    if (v && typeof v === "object") {
      return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + canon(v[k]); }).join(",") + "}";
    }
    return JSON.stringify(v === undefined ? null : v);
  }
  function split(item) {
    var data = {}, id = item.id;
    Object.keys(item).forEach(function (k) { if (k !== "id") data[k] = item[k]; });
    return { id: id, data: data };
  }
  function enc(s) { return encodeURIComponent(s); }
  function mediaUrls(col, data) {
    var out = [];
    col.media.forEach(function (f) { if (typeof data[f] === "string" && data[f]) out.push(data[f]); });
    return out;
  }
  /* Every Storage path an item points at (via public URL fields and explicit path fields). */
  function mediaPaths(col, data) {
    var out = [];
    mediaUrls(col, data).forEach(function (u) { var p = TF.storage.pathFromUrl(u); if (p) out.push(p); });
    PATH_FIELDS.forEach(function (f) { if (typeof data[f] === "string" && data[f]) out.push(data[f]); });
    return out.filter(function (p, i) { return out.indexOf(p) === i; });
  }
  function shape(col, row) {
    var item = Object.assign({ id: row.id }, row.data || {});
    col.html.forEach(function (f) { if (typeof item[f] === "string") item[f] = sanitizeHtml(item[f]); });
    return item;
  }
  /* Files must reach Storage through TFMedia; an inline data: URL here is a bug or an attack. */
  function assertNoInline(col, item) {
    col.media.forEach(function (f) {
      var v = item[f];
      if (typeof v === "string" && v.indexOf("data:") === 0) {
        throw new TF.ApiError("Inline file data is not supported. Upload the file first.", 400, "inline_blob");
      }
    });
  }
  function mustAffect(rows, what) {
    if (!Array.isArray(rows) || rows.length !== 1) {
      throw new TF.ApiError("Not permitted or item not found (" + what + ")", 403, "no_rows");
    }
  }
  async function removeFiles(paths) {
    if (!paths.length) return;
    try { await TF.storage.remove(paths); } catch (e) { /* best effort; unreferenced objects are listed by the orphan audit */ }
  }

  /* ---------------------------------------------------------------- load (small lists + settings) */
  async function load() {
    var small = COLS.filter(function (c) { return !c.paged; });
    var results = await Promise.all(small.map(function (c) {
      return TF.rest("GET", c.table, { query: "select=id,data&order=created_at.desc", auth: false });
    }).concat([TF.rest("GET", "site_settings", { query: "select=data", auth: false })]));
    var out = {};
    small.forEach(function (c, i) {
      snap[c.key] = new Map();
      out[c.key] = (results[i] || []).map(function (row) {
        var item = shape(c, row);
        var s = split(item);
        snap[c.key].set(item.id, { str: canon(s.data), data: s.data });
        return item;
      });
    });
    var st = results[small.length];
    out.festMeta = st && st[0] ? st[0].data : null;
    settingsSnap = canon(out.festMeta || {});
    return out;
  }

  /* ---------------------------------------------------------------- keyset pager */
  /* Order is (created_at desc, id desc). A page asks for size+1 rows: the extra row says "there is more" without a
   * COUNT. The cursor is the last kept row; the next page is
   *   created_at < ts  OR  (created_at = ts AND id < id)
   * which is stable under concurrent inserts/deletes and under created_at ties (offset paging is neither). */
  function categoryFilter(cat) {
    return (categoryColumn ? "category=eq." : "data->>category=eq.") + enc(cat);
  }
  function buildPageQuery(size, category, cursor) {
    var q = "select=id,data,created_at,updated_at&order=created_at.desc,id.desc&limit=" + (size + 1);
    if (category) q += "&" + categoryFilter(category);
    if (cursor) {
      var ts = enc(cursor.created_at), id = enc(cursor.id);
      q += "&or=(created_at.lt." + ts + ",and(created_at.eq." + ts + ",id.lt." + id + "))";
    }
    return q;
  }

  /* createPager("gallery", { category: "Techfest" | "All", pageSize }) ->
   *   { items, hasMore, loading, error, loaded, loadMore(), reset(), cancel() }
   * loadMore() never rejects: failures are reported on pager.error so the UI can offer a retry; calling it again
   * retries. Concurrent calls share one request; reset()/cancel() make any in-flight response irrelevant. */
  function createPager(key, opts) {
    opts = opts || {};
    var col = colFor(key);
    if (!col.paged) throw new Error(key + " is not a paged collection");
    var size = opts.pageSize || PAGE_SIZE;
    var category = opts.category && opts.category !== "All" ? opts.category : null;
    var cursor = null, running = null, ctl = null, gen = 0, seen = new Set();
    var p = { items: [], hasMore: true, loading: false, error: null, loaded: false, category: category || "All" };

    async function fetchRows(signal) {
      try {
        return await TF.rest("GET", col.table, { query: buildPageQuery(size, category, cursor), auth: false, signal: signal });
      } catch (e) {
        // Database without migration 008 has no `category` column: remember, and use the (slower) JSON filter.
        if (category && categoryColumn && e.status === 400 && (e.code === "42703" || /category/i.test(e.message || ""))) {
          categoryColumn = false;
          return TF.rest("GET", col.table, { query: buildPageQuery(size, category, cursor), auth: false, signal: signal });
        }
        throw e;
      }
    }

    p.loadMore = function () {
      if (running) return running;
      if (p.loaded && !p.hasMore) return Promise.resolve(p);
      var myGen = gen;
      ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      p.loading = true; p.error = null;
      running = (async function () {
        try {
          var rows = await fetchRows(ctl ? ctl.signal : undefined);
          if (myGen !== gen) return p;
          rows = Array.isArray(rows) ? rows : [];
          var more = rows.length > size;
          rows = rows.slice(0, size);
          if (typeof opts.onRows === "function") {
            try { opts.onRows(rows.slice()); }
            catch (e) {
              p.error = new Error("Page registration failed: " + (e && e.message || e));
              return p;
            }
          }
          rows.forEach(function (row) {
            if (seen.has(row.id)) return;
            seen.add(row.id);
            var item = shape(col, row);
            p.items.push(item);
            pagedSnap[key].set(item.id, { data: split(item).data });
          });
          if (rows.length) cursor = { created_at: rows[rows.length - 1].created_at, id: rows[rows.length - 1].id };
          p.hasMore = more; p.loaded = true;
        } catch (e) {
          if (myGen !== gen || (e && e.code === "aborted")) return p;
          p.error = e;
        } finally {
          if (myGen === gen) { p.loading = false; running = null; }
        }
        return p;
      })();
      return running;
    };
    p.cancel = function () { gen++; if (ctl) { try { ctl.abort(); } catch (e) {} } running = null; p.loading = false; };
    p.reset = function () {
      p.cancel();
      cursor = null; seen = new Set();
      p.items.length = 0;                       // keep the same array object so holders of p.items stay valid
      p.hasMore = true; p.loaded = false; p.error = null;
    };
    return p;
  }

  /* ---------------------------------------------------------------- explicit writes for paged lists */
  async function insertItem(key, item) {
    var col = colFor(key); assertNoInline(col, item);
    var s = split(item);
    var res = await TF.rest("POST", col.table, { body: { id: s.id, data: s.data }, prefer: "return=representation" });
    mustAffect(res, "insert");
    pagedSnap[key].set(item.id, { data: s.data });
    return item;
  }
  async function updateItem(key, item) {
    var col = colFor(key); assertNoInline(col, item);
    var s = split(item), prev = pagedSnap[key].get(item.id);
    var res = await TF.rest("PATCH", col.table, { query: "id=eq." + enc(item.id), body: { data: s.data }, prefer: "return=representation" });
    mustAffect(res, "update");
    pagedSnap[key].set(item.id, { data: s.data });
    if (prev) {
      var keep = mediaPaths(col, s.data);
      await removeFiles(mediaPaths(col, prev.data).filter(function (p) { return keep.indexOf(p) < 0; }));
    }
    return item;
  }
  async function deleteItem(key, id) {
    var col = colFor(key), prev = pagedSnap[key].get(id);
    var res = await TF.rest("DELETE", col.table, { query: "id=eq." + enc(id), prefer: "return=representation" });
    mustAffect(res, "delete");
    pagedSnap[key].delete(id);
    if (prev) await removeFiles(mediaPaths(col, prev.data));
  }

  /* ---------------------------------------------------------------- save (notices, events, settings) */
  async function doSave(current) {
    var orphanUrls = [];
    var small = COLS.filter(function (c) { return !c.paged; });
    for (var ci = 0; ci < small.length; ci++) {
      var col = small[ci], items = current[col.key] || [], map = snap[col.key] || (snap[col.key] = new Map());
      var present = new Set(items.map(function (x) { return x.id; }));

      var gone = [];
      map.forEach(function (_v, id) { if (!present.has(id)) gone.push(id); });
      for (var g = 0; g < gone.length; g++) {
        var old = map.get(gone[g]);
        var delRes = await TF.rest("DELETE", col.table, { query: "id=eq." + enc(gone[g]), prefer: "return=representation" });
        mustAffect(delRes, "delete");
        mediaUrls(col, old.data).forEach(function (u) { orphanUrls.push(u); });
        map.delete(gone[g]);
      }

      for (var k = 0; k < items.length; k++) {
        var item = items[k];
        assertNoInline(col, item);
        var s = split(item), str = canon(s.data), prev = map.get(item.id);
        if (prev && prev.str === str) continue;
        var res;
        if (prev) {
          res = await TF.rest("PATCH", col.table, { query: "id=eq." + enc(item.id), body: { data: s.data }, prefer: "return=representation" });
          mediaUrls(col, prev.data).forEach(function (u) { orphanUrls.push(u); });
        } else {
          res = await TF.rest("POST", col.table, { body: { id: s.id, data: s.data }, prefer: "return=representation" });
        }
        mustAffect(res, prev ? "update" : "insert");
        map.set(item.id, { str: str, data: s.data });
      }
    }

    var meta = canon(current.festMeta || {});
    if (meta !== settingsSnap) {
      var r = await TF.rest("PATCH", "site_settings", { query: "id=eq.true", body: { data: current.festMeta }, prefer: "return=representation" });
      mustAffect(r, "settings");
      settingsSnap = meta;
    }

    // Best-effort cleanup of files no longer referenced by any saved item.
    var referenced = new Set();
    small.forEach(function (c) { (current[c.key] || []).forEach(function (it) { mediaUrls(c, it).forEach(function (u) { referenced.add(u); }); }); });
    var del = [];
    orphanUrls.forEach(function (u) {
      var p = TF.storage.pathFromUrl(u);
      if (p && !referenced.has(u) && del.indexOf(p) < 0) del.push(p);
    });
    await removeFiles(del);
  }

  /* Serialised so two quick edits never interleave. */
  function save(current) {
    var p = chain.then(function () { return doSave(current); });
    chain = p.catch(function () {});
    return p;
  }

  window.TFStore = {
    init: init, load: load, save: save,
    createPager: createPager, insertItem: insertItem, updateItem: updateItem, deleteItem: deleteItem,
    PAGE_SIZE: PAGE_SIZE,
    _canon: canon, _buildPageQuery: buildPageQuery,
    _usesCategoryColumn: function () { return categoryColumn; }
  };
})();
