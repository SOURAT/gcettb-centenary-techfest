/* TFBridge: partner-UI integration layer for notices, events and site settings.
 *
 * Sits on the EXISTING primitives only: TF.rest / TF.storage / TF.auth (api.js) and TFStore (store.js).
 * It adds no endpoints, no database fields and no new privileges; every write is still a PostgREST request made
 * with the signed-in user's own JWT, so RLS (active staff + aal2 + password changed) remains the authority.
 *
 * WHY A BRIDGE: TFStore.save() is last-writer-wins and decides "deleted" by absence from an array. That is wrong for
 * a multi-maintainer site, so the partner UI uses explicit, per-row, conditional writes instead:
 *
 *   - Every read carries the row's trigger-maintained `updated_at` (private.touch() sets it on each UPDATE).
 *   - Every PATCH / DELETE adds `updated_at=eq.<token read earlier>` and asks for `return=representation`.
 *     Zero rows back == "nothing was changed". A follow-up read then says WHY: row gone (not_found), row changed by
 *     someone else (conflict) or token still current (denied: RLS / aal / inactive staff).
 *   - Failures are classified as DEFINITE (the database refused; nothing applied) or AMBIGUOUS (network error,
 *     timeout, 5xx: the write may or may not have been applied).
 *   - Media is only ever deleted (a) after a DEFINITELY successful write, (b) for paths no other row references
 *     (checked live, fail-closed), and (c) never after an ambiguous or partially successful operation.
 *
 * Outcomes carried on BridgeError.outcome:
 *   conflict | not_found | denied | session | rejected | exists | invalid   -> definite, nothing applied
 *   ambiguous                                                               -> unknown, never clean up media
 *   partial                                                                 -> target saved, a follow-up (unpin) failed
 */
(function () {
  "use strict";
  var TF = window.TF, TFStore = window.TFStore;

  var TABLES = {
    notices: { table: "notices", html: ["body"], urlFields: ["attachmentUrl"], mediaKeys: ["attachmentUrl", "attachmentName"],
      createDefaults: { attachmentName: "", attachmentUrl: "" } },
    events: { table: "events", html: ["summary"], urlFields: ["thumbnail"],
      mediaKeys: ["thumbnail", "storagePath", "mimeType", "fileSize", "width", "height"], createDefaults: { thumbnail: "" } },
    gallery: { table: "gallery_items", html: ["caption"], urlFields: ["image", "thumbUrl"],
      mediaKeys: ["image", "thumbUrl", "storagePath", "thumbnailPath", "mimeType", "fileSize", "width", "height"],
      createDefaults: { image: "", thumbUrl: "" } },
    videos: { table: "videos", html: ["description"], urlFields: ["thumbnail"],
      mediaKeys: ["thumbnail", "thumbnailPath"], createDefaults: { thumbnail: "" } }
  };
  /* Every table that may point at a Storage object: a path is only deleted when none of them references it. */
  var REF_TABLES = ["notices", "events", "gallery_items", "videos"];
  var REF_URL_FIELDS = ["attachmentUrl", "thumbnail", "image", "thumbUrl"];
  var REF_PATH_FIELDS = ["storagePath", "thumbnailPath"];
  var ROW_SELECT = "select=id,data,updated_at";

  var sanitizeHtml = function (s) { return s; };
  var rows = {
    notices: new Map(), events: new Map(),
    gallery: new Map(), videos: new Map()
  };   // id -> { token, data }   (data is the RAW stored object)
  var order = { notices: [], events: [], gallery: [], videos: [] };
  var settings = { token: null, data: null };
  var queue = Promise.resolve();

  /* ------------------------------------------------------------------ errors */
  function BridgeError(outcome, message, cause) {
    this.name = "BridgeError"; this.outcome = outcome; this.message = message || outcome;
    this.status = cause && cause.status || 0; this.cause = cause || null;
    /* true only when the database definitely did NOT apply the change */
    this.definite = outcome !== "ambiguous" && outcome !== "partial";
    this.uploadsDiscarded = false;
  }
  BridgeError.prototype = Object.create(Error.prototype);

  function classify(e) {
    if (e instanceof BridgeError) return e;
    var st = e && e.status;
    if (st === 401) return new BridgeError("session", "Session expired. Please sign in again.", e);
    if (st === 403) return new BridgeError("denied", "Not permitted. Changes were not saved.", e);
    if (st === 409) return new BridgeError("exists", "An item with this id already exists.", e);
    if (st === 429) return new BridgeError("rejected", "Too many requests. Nothing was saved; try again shortly.", e);
    if (st >= 400 && st < 500) return new BridgeError("rejected", "The database refused the change" + (e && e.message ? " (" + e.message + ")" : "") + ".", e);
    /* network error, abort, 5xx, anything unexpected: the request may have been processed */
    return new BridgeError("ambiguous", "The connection failed, so it is not known whether the change was saved.", e);
  }

  /* ------------------------------------------------------------------ helpers */
  function enc(s) { return encodeURIComponent(s); }
  function canon(v) { return TFStore._canon(v); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function spec(key) {
    if (!TABLES[key]) throw new BridgeError("invalid", "Unknown collection: " + key);
    return TABLES[key];
  }
  function serial(fn) {
    var p = queue.then(fn);
    queue = p.catch(function () {});
    return p;
  }
  function requireStaff() {
    if (!TF.auth.hasSession() || TF.auth.claims().aal !== "aal2") {
      throw new BridgeError("session", "Sign in with two-step verification to save changes.");
    }
  }
  function assertNoInline(data) {
    Object.keys(data).forEach(function (k) {
      if (typeof data[k] === "string" && data[k].indexOf("data:") === 0) {
        throw new BridgeError("invalid", "Inline file data is not supported. Upload the file first.");
      }
    });
  }

  function assertSafeVideoUrl(value) {
    if (value == null || value === "") return;
    if (typeof value !== "string") {
      throw new BridgeError("invalid", "Video URL must be an HTTP(S) URL.");
    }

    var raw = value.trim();
    var lower = raw.toLowerCase();

    if (!raw ||
        /[\x00-\x20\x7f-\x9f]/.test(raw) ||
        raw.indexOf("\\") !== -1 ||
        (lower.indexOf("http://") !== 0 && lower.indexOf("https://") !== 0)) {
      throw new BridgeError("invalid", "Video URL must be a valid HTTP(S) URL.");
    }

    try {
      var parsed = new URL(raw);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
          !parsed.hostname || parsed.username || parsed.password) {
        throw new Error("unsafe URL");
      }
    } catch (e) {
      throw new BridgeError("invalid", "Video URL must be a valid HTTP(S) URL.");
    }
  }

  function shape(key, id, data) {
    var item = Object.assign({ id: id }, data || {});
    spec(key).html.forEach(function (f) { if (typeof item[f] === "string") item[f] = sanitizeHtml(item[f]); });
    return item;
  }

  /* Every Storage path a data object points at (public URL fields + explicit path fields). Foreign URLs are ignored. */
  function mediaPaths(key, data) {
    var out = [];
    spec(key).urlFields.forEach(function (f) {
      if (typeof data[f] === "string" && data[f]) { var p = TF.storage.pathFromUrl(data[f]); if (p) out.push(p); }
    });
    REF_PATH_FIELDS.forEach(function (f) { if (typeof data[f] === "string" && data[f]) out.push(data[f]); });
    return out.filter(function (p, i) { return out.indexOf(p) === i; });
  }

  /* ------------------------------------------------------------------ init / load */
  function init(opts) {
    if (opts && opts.sanitizeHtml) sanitizeHtml = opts.sanitizeHtml;
    TFStore.init({ sanitizeHtml: sanitizeHtml });   // pagers / shape inside TFStore use the same sanitizer
  }

  /* Public, anonymous read. One request per table returns data AND updated_at, so the token is atomic with what
   * the user sees (a separate token read could pair stale data with a fresh token and defeat the check). */
  async function load() {
    var res = await Promise.all([
      TF.rest("GET", "notices", { query: ROW_SELECT + "&order=created_at.desc,id.desc", auth: false }),
      TF.rest("GET", "events", { query: ROW_SELECT + "&order=created_at.desc,id.desc", auth: false }),
      TF.rest("GET", "site_settings", { query: "select=data,updated_at&id=eq.true", auth: false })
    ]);
    ["notices", "events"].forEach(function (key, i) {
      var m = new Map(), ids = [];
      (Array.isArray(res[i]) ? res[i] : []).forEach(function (r) {
        if (!r || typeof r.id !== "string" || !r.data || typeof r.data !== "object") return;
        m.set(r.id, { token: r.updated_at, data: r.data }); ids.push(r.id);
      });
      rows[key] = m; order[key] = ids;
    });
    var st = Array.isArray(res[2]) && res[2][0] ? res[2][0] : null;
    settings = st ? { token: st.updated_at, data: st.data } : { token: null, data: null };
    return { notices: list("notices"), events: list("events"), festMeta: settings.data ? clone(settings.data) : null };
  }

  /* Register raw rows received by the public Gallery/Video pager.
   * Keep the first snapshot: edits/deletes must use the token paired with the
   * data the editor originally opened, not a later page fetch. */
  function registerPage(key, pageRows) {
    if (key !== "gallery" && key !== "videos") {
      throw new BridgeError("invalid", "Only Gallery and Videos use paginated registration.");
    }
    spec(key);
    if (!Array.isArray(pageRows)) return 0;

    var added = 0;
    pageRows.forEach(function (r) {
      if (!r || typeof r.id !== "string" || !r.id ||
          typeof r.updated_at !== "string" || !r.updated_at ||
          !r.data || typeof r.data !== "object" || Array.isArray(r.data)) return;

      if (rows[key].has(r.id)) return;
      rows[key].set(r.id, { token: r.updated_at, data: clone(r.data) });
      if (order[key].indexOf(r.id) < 0) order[key].push(r.id);
      added++;
    });
    return added;
  }

  function list(key) {
    spec(key);
    return order[key].map(function (id) { return shape(key, id, clone(rows[key].get(id).data)); });
  }
  function has(key, id) { return rows[key] && rows[key].has(id); }

  /* ------------------------------------------------------------------ write primitives */
  /* Why did a conditional write touch zero rows? Anonymous read of the row's current token. */
  async function diagnose(table, idFilter, token) {
    var cur;
    try { cur = await TF.rest("GET", table, { query: "select=updated_at&" + idFilter, auth: false }); }
    catch (e) { return new BridgeError("rejected", "Nothing was changed (not permitted or the item changed).", e); }
    if (!Array.isArray(cur) || cur.length === 0) return new BridgeError("not_found", "This item no longer exists (it was removed by someone else).");
    if (cur[0].updated_at !== token) return new BridgeError("conflict", "This item was changed by someone else after you opened it. Your change was NOT saved.");
    return new BridgeError("denied", "Not permitted. Changes were not saved. Sign in again.");
  }

  async function patchRow(table, idFilter, token, body) {
    var rowsBack;
    try {
      rowsBack = await TF.rest("PATCH", table, {
        query: idFilter + "&updated_at=eq." + enc(token) + "&" + (table === "site_settings" ? "select=data,updated_at" : ROW_SELECT),
        body: body, prefer: "return=representation"
      });
    } catch (e) { throw classify(e); }
    if (!Array.isArray(rowsBack)) throw new BridgeError("ambiguous", "Unexpected response; it is not known whether the change was saved.");
    if (rowsBack.length === 1) return rowsBack[0];
    if (rowsBack.length === 0) throw await diagnose(table, idFilter, token);
    throw new BridgeError("ambiguous", "Unexpected response (" + rowsBack.length + " rows); reload before continuing.");
  }

  /* After an ambiguous write, find out what the database holds (informational only: it never unlocks cleanup). */
  async function reconcile(table, idFilter, expected) {
    try {
      var cur = await TF.rest("GET", table, { query: (table === "site_settings" ? "select=data,updated_at" : ROW_SELECT) + "&" + idFilter, auth: false });
      if (Array.isArray(cur) && cur[0]) return canon(cur[0].data) === canon(expected) ? "matches_intended" : "differs";
      return "absent";
    } catch (e) { return "unknown"; }
  }

  /* ------------------------------------------------------------------ media safety */
  /* Only objects in this project's own upload layout may ever be deleted (mirrors private.is_media_path / 008's
   * is_upload_path). Anything else -- traversal, foreign layouts, odd characters -- is treated as "do not touch". */
  var SAFE_PATH = /^(?:(?:gallery|events)\/20[0-9]{2}\/(?:originals|thumbnails)\/|videos\/thumbnails\/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg|png)$|^notices\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg|png|pdf|doc|docx)$|^(?:gallery|events|videos|site)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpg|png)$/;
  var SAFE_URL = /^[A-Za-z0-9._~:\/%+-]+$/;

  /* true / false, or throws if the answer cannot be established (callers treat a throw as "referenced"). */
  async function isReferenced(path) {
    if (!SAFE_PATH.test(path)) throw new Error("unsafe path");
    var url = TF.storage.publicUrl(path);
    if (!SAFE_URL.test(url)) throw new Error("unsafe url");
    var parts = [];
    REF_URL_FIELDS.forEach(function (f) { parts.push("data->>" + f + '.eq."' + url + '"'); });
    REF_PATH_FIELDS.forEach(function (f) { parts.push("data->>" + f + '.eq."' + path + '"'); });
    var q = "select=id&limit=1&or=" + enc("(" + parts.join(",") + ")");
    var hits = await Promise.all(REF_TABLES.map(function (t) { return TF.rest("GET", t, { query: q, auth: false }); }));
    return hits.some(function (h) { return !Array.isArray(h) || h.length > 0; });   // a malformed answer counts as "referenced"
  }

  /* Delete only paths that are provably unreferenced. Anything uncertain is KEPT (an orphan is harmless; a deleted
   * file that a published row still points at is not). Never throws. */
  async function cleanup(paths) {
    var result = { removed: [], kept: [], failed: [] };
    var deletable = [];
    for (var i = 0; i < paths.length; i++) {
      var ref;
      try { ref = await isReferenced(paths[i]); } catch (e) { ref = true; }
      (ref ? result.kept : deletable).push(paths[i]);
    }
    if (deletable.length) {
      try {
        /* Storage answers with the objects it really deleted; a policy-blocked delete is a silent no-op, so trust
         * the answer rather than the absence of an error. */
        var resp = await TF.storage.remove(deletable);
        if (Array.isArray(resp)) {
          var names = resp.map(function (x) { return x && x.name; });
          result.removed = deletable.filter(function (p) { return names.indexOf(p) >= 0; });
          result.failed = deletable.filter(function (p) { return names.indexOf(p) < 0; });
        } else result.removed = deletable;
      } catch (e) { result.failed = deletable; }
    }
    return result;
  }

  /* A just-uploaded file whose row was definitely not saved. Dedup'd uploads (shared with another in-flight save)
   * and anything still referenced are left alone. */
  async function discardUpload(up) {
    if (!up || up.deduped) return false;
    var paths = [];
    if (up.storagePath) paths.push(up.storagePath);
    if (up.thumbnailPath) paths.push(up.thumbnailPath);
    if (!paths.length) return false;
    var r = await cleanup(paths);
    return r.removed.length > 0;
  }

  function validateAttachmentName(value) {
    if (typeof value !== "string") {
      throw new BridgeError("invalid", "Invalid notice attachment filename.");
    }

    var name = value.trim();

    if (!name || name.length > 255 ||
        /[\/\\\x00-\x1f\x7f-\x9f]/.test(name)) {
      throw new BridgeError("invalid", "Invalid notice attachment filename.");
    }

    return name;
  }

  function validateUpload(key, up) {
    function invalid(message) {
      throw new BridgeError("invalid", "Invalid " + key + " upload: " + message);
    }

    if (!up || typeof up !== "object") invalid("missing descriptor.");

    var expectedKind = {
      notices: "notice",
      events: "event",
      gallery: "gallery",
      videos: "video"
    }[key];

    if (!expectedKind || up.kind !== expectedKind) invalid("wrong upload kind.");
    if (typeof up.storagePath !== "string" || !SAFE_PATH.test(up.storagePath)) invalid("unsafe storage path.");
    if (typeof up.url !== "string" || up.url !== TF.storage.publicUrl(up.storagePath)) invalid("URL does not match storage path.");

    var ext = up.storagePath.split(".").pop().toLowerCase();
    var mimeExt = {
      "image/jpeg": ["jpg"],
      "image/png": ["png"],
      "image/webp": ["webp"],
      "application/pdf": ["pdf"],
      "application/msword": ["doc"],
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"]
    };

    if (!mimeExt[up.mimeType] || mimeExt[up.mimeType].indexOf(ext) < 0) invalid("MIME type and file extension do not match.");
    if (key !== "notices" && up.mimeType.indexOf("image/") !== 0) invalid("an image is required.");
    if (key === "notices") {
      try {
        validateAttachmentName(up.name);
      } catch (e) {
        invalid("attachment filename is invalid.");
      }
    }

    if (!Number.isInteger(up.fileSize) || up.fileSize < 1 || up.fileSize > 5242880) invalid("file size is outside the allowed range.");

    var image = up.mimeType.indexOf("image/") === 0;
    if (image || key !== "notices") {
      if (!Number.isInteger(up.width) || up.width < 1 || up.width > 20000) invalid("invalid image width.");
      if (!Number.isInteger(up.height) || up.height < 1 || up.height > 20000) invalid("invalid image height.");
    }

    if (key === "events" && !/^events\/20[0-9]{2}\/originals\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(up.storagePath)) invalid("event original path is invalid.");

    if (key === "gallery") {
      if (!/^gallery\/20[0-9]{2}\/originals\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(up.storagePath)) invalid("gallery original path is invalid.");
      if (typeof up.thumbnailPath !== "string" || !/^gallery\/20[0-9]{2}\/thumbnails\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(up.thumbnailPath)) invalid("gallery thumbnail path is invalid.");
      if (up.thumbnailPath.slice(8, 12) !== up.storagePath.slice(8, 12)) invalid("gallery original and thumbnail years differ.");
      if (typeof up.thumbUrl !== "string" || up.thumbUrl !== TF.storage.publicUrl(up.thumbnailPath)) invalid("thumbnail URL does not match its path.");
    }

    if (key === "videos" && !/^videos\/thumbnails\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(up.storagePath)) invalid("video thumbnail path is invalid.");
  }

  /* ------------------------------------------------------------------ item writes */
  function applyMedia(key, next, media, up, attachmentName) {
    var s = spec(key);

    if (media.mode === "remove") {
      s.mediaKeys.forEach(function (k) { delete next[k]; });

      if (key === "notices") {
        next.attachmentName = "";
        next.attachmentUrl = "";
      } else if (key === "events") {
        next.thumbnail = "";
      } else if (key === "gallery") {
        next.image = "";
        next.thumbUrl = "";
      } else if (key === "videos") {
        next.thumbnail = "";
      }

    } else if (media.mode === "replace") {
      if (key === "notices") {
        next.attachmentName = attachmentName;
        next.attachmentUrl = up.url;

      } else if (key === "events") {
        next.thumbnail = up.url;
        next.storagePath = up.storagePath;
        next.mimeType = up.mimeType;
        next.fileSize = up.fileSize;
        next.width = up.width;
        next.height = up.height;

      } else if (key === "gallery") {
        next.image = up.url;
        next.thumbUrl = up.thumbUrl;
        next.storagePath = up.storagePath;
        next.thumbnailPath = up.thumbnailPath;
        next.mimeType = up.mimeType;
        next.fileSize = up.fileSize;
        next.width = up.width;
        next.height = up.height;

      } else if (key === "videos") {
        next.thumbnail = up.url;
        next.thumbnailPath = up.storagePath;
      }
    }
  }

  /* save("notices"|"events", { id?, fields, media? , pinned? })
   *   id        existing id to edit; omitted/null creates (pass newId for the id to use)
   *   fields    plain fields only; media fields are IGNORED here (media decides them), so an edit that does not
   *             mention media can never drop it
   *   media     { mode: "keep" | "replace" | "remove", upload: <TFMedia descriptor>, name } (default keep)
   * Resolves { item, cleanup }. Rejects BridgeError. A failed save discards a fresh upload only when it is certain
   * that nothing was saved. */
  function save(key, args) {
    return serial(async function () {
      var s = spec(key);
      var media = args.media || { mode: "keep" };
      var up = media.mode === "replace" ? media.upload : null;
      try {
        requireStaff();
        var attachmentName = null;
        if (media.mode === "replace") {
          validateUpload(key, up);
          if (key === "notices") {
            attachmentName = validateAttachmentName(
              Object.prototype.hasOwnProperty.call(media, "name") ? media.name : up.name
            );
          }
        }
        if (["keep", "replace", "remove"].indexOf(media.mode) < 0) throw new BridgeError("invalid", "Unknown media mode.");
        var creating = !args.id;
        var id = creating ? args.newId : args.id;
        if (!id) throw new BridgeError("invalid", "Missing item id.");
        var prevRow = creating ? null : rows[key].get(id);
        if (!creating && !prevRow) throw new BridgeError("not_found", "This item is not loaded. Reload and try again.");

        var next = creating ? Object.assign({}, s.createDefaults) : clone(prevRow.data);
        var fields = Object.assign({}, args.fields || {});
        if (key === "videos" && Object.prototype.hasOwnProperty.call(fields, "url")) {
          assertSafeVideoUrl(fields.url);
          fields.url = fields.url == null ? "" : fields.url.trim();
        }
        s.mediaKeys.forEach(function (k) { delete fields[k]; });
        Object.assign(next, fields);
        applyMedia(key, next, media, up, attachmentName);
        assertNoInline(next);

        var saved;
        if (creating) {
          var created;
          try {
            created = await TF.rest("POST", s.table, { query: ROW_SELECT, body: { id: id, data: next }, prefer: "return=representation" });
          } catch (e) {
            var ce = classify(e);
            if (ce.outcome === "ambiguous") ce.reconciled = await reconcile(s.table, "id=eq." + enc(id), next);
            throw ce;
          }
          if (!Array.isArray(created) || created.length !== 1) throw new BridgeError("ambiguous", "Unexpected response; it is not known whether the item was saved.");
          saved = created[0];
          rows[key].set(id, { token: saved.updated_at, data: saved.data });
          order[key].unshift(id);
        } else {
          try { saved = await patchRow(s.table, "id=eq." + enc(id), prevRow.token, { data: next }); }
          catch (e) {
            if (e.outcome === "ambiguous") e.reconciled = await reconcile(s.table, "id=eq." + enc(id), next);
            throw e;
          }
          rows[key].set(id, { token: saved.updated_at, data: saved.data });
        }

        /* Only one notice is pinned at a time. Unpin the others AFTER the target is safely written. */
        var failedUnpins = [];
        if (key === "notices" && next.pinned === true) failedUnpins = await unpinOthers(id);

        if (failedUnpins.length) {
          var pe = new BridgeError("partial", "Saved, but could not unpin " + failedUnpins.length + " other notice(s). Reload to review.");
          pe.item = shape(key, id, clone(rows[key].get(id).data)); pe.failedUnpins = failedUnpins;
          throw pe;     // partial => no media cleanup
        }

        var clean = { removed: [], kept: [], failed: [] };
        if (!creating && media.mode !== "keep") {
          var keep = mediaPaths(key, saved.data);
          var old = mediaPaths(key, prevRow.data).filter(function (p) { return keep.indexOf(p) < 0; });
          if (old.length) clean = await cleanup(old);
        }
        return { item: shape(key, id, clone(rows[key].get(id).data)), cleanup: clean };
      } catch (e) {
        var err = classify(e);
        /* discard the fresh upload only when it is certain no row references it */
        if (err.definite && up) { try { err.uploadsDiscarded = await discardUpload(up); } catch (e2) {} }
        throw err;
      }
    });
  }

  async function unpinOthers(exceptId) {
    var failed = [];
    var ids = order.notices.slice();
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i], r = rows.notices.get(id);
      if (id === exceptId || !r || r.data.pinned !== true) continue;
      try {
        var out = await patchRow("notices", "id=eq." + enc(id), r.token, { data: Object.assign({}, clone(r.data), { pinned: false }) });
        rows.notices.set(id, { token: out.updated_at, data: out.data });
      } catch (e) { failed.push(id); }
    }
    return failed;
  }

  /* Pin / unpin one notice (pinning unpins every other). */
  function setPinned(id, pinned) {
    return serial(async function () {
      try {
        requireStaff();
        var r = rows.notices.get(id);
        if (!r) throw new BridgeError("not_found", "This notice is not loaded. Reload and try again.");
        var out;
        try { out = await patchRow("notices", "id=eq." + enc(id), r.token, { data: Object.assign({}, clone(r.data), { pinned: !!pinned }) }); }
        catch (e) { if (e.outcome === "ambiguous") e.reconciled = await reconcile("notices", "id=eq." + enc(id), Object.assign({}, clone(r.data), { pinned: !!pinned })); throw e; }
        rows.notices.set(id, { token: out.updated_at, data: out.data });
        if (pinned) {
          var failed = await unpinOthers(id);
          if (failed.length) { var pe = new BridgeError("partial", "Pinned, but could not unpin " + failed.length + " other notice(s). Reload to review."); pe.failedUnpins = failed; throw pe; }
        }
        return { item: shape("notices", id, clone(rows.notices.get(id).data)) };
      } catch (e) { throw classify(e); }
    });
  }

  /* Delete exactly one row, only if nobody changed it since it was loaded. Its media is cleaned up afterwards
   * (reference-checked) based on the row the DATABASE reports as deleted. */
  function remove(key, id) {
    return serial(async function () {
      var s = spec(key);
      try {
        requireStaff();
        var r = rows[key].get(id);
        if (!r) throw new BridgeError("not_found", "This item is not loaded. Reload and try again.");
        var idFilter = "id=eq." + enc(id), back;
        try {
          back = await TF.rest("DELETE", s.table, { query: idFilter + "&updated_at=eq." + enc(r.token) + "&" + ROW_SELECT, prefer: "return=representation" });
        } catch (e) { throw classify(e); }
        if (!Array.isArray(back)) throw new BridgeError("ambiguous", "Unexpected response; it is not known whether the item was removed.");
        if (back.length === 0) throw await diagnose(s.table, idFilter, r.token);
        if (back.length !== 1) throw new BridgeError("ambiguous", "Unexpected response (" + back.length + " rows); reload before continuing.");
        rows[key].delete(id);
        order[key] = order[key].filter(function (x) { return x !== id; });
        var clean = await cleanup(mediaPaths(key, back[0].data || r.data));
        return { cleanup: clean };
      } catch (e) { throw classify(e); }
    });
  }

  /* Fest title / dates (site_settings: one seeded row, conditional on its updated_at). */
  function saveSettings(meta) {
    return serial(async function () {
      try {
        requireStaff();
        if (!settings.token || !settings.data) throw new BridgeError("not_found", "Settings are not loaded. Reload and try again.");
        var next = Object.assign({}, clone(settings.data), meta || {});
        assertNoInline(next);
        var out;
        try { out = await patchRow("site_settings", "id=eq.true", settings.token, { data: next }); }
        catch (e) { if (e.outcome === "ambiguous") e.reconciled = await reconcile("site_settings", "id=eq.true", next); throw e; }
        settings = { token: out.updated_at, data: out.data };
        return { festMeta: clone(settings.data) };
      } catch (e) { throw classify(e); }
    });
  }

  window.TFBridge = {
    BridgeError: BridgeError,
    init: init, load: load, list: list, has: has, registerPage: registerPage,
    save: save, setPinned: setPinned, remove: remove, saveSettings: saveSettings,
    /* test seams */
    _isReferenced: isReferenced, _cleanup: cleanup, _mediaPaths: mediaPaths
  };
})();
