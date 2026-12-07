/* TFMedia: validate, optimise and upload files straight to Supabase Storage.
 *
 *  - Takes native File objects (never Base64 / data URLs).
 *  - Verifies extension + declared MIME + magic bytes, so a renamed file is refused before any work is done.
 *  - Images: downscale on a canvas, encode to WebP (JPEG fallback), optional thumbnail, EXIF orientation applied.
 *  - Uploads go to server-validated UUID paths (see migrations 007/008: private.is_media_path / is_upload_path).
 *  - A small queue limits concurrent uploads; every job reports progress, can be cancelled, and cleans up any
 *    object it already stored if it fails or is cancelled (no orphans from a half-finished upload).
 *
 * Depends on window.TF (api.js) and window.TF_CONFIG. Image decoding/encoding is behind TFMedia._setEnv so the
 * logic is unit-testable without a browser. */
(function () {
  "use strict";
  var TF = window.TF, C = window.TF_CONFIG;

  var MAX_INPUT_BYTES = 25 * 1024 * 1024;   // largest file we will even try to shrink (camera originals)
  var MAX_PIXELS = 60 * 1000 * 1000;        // decode guard against decompression bombs
  var MAX_OUTPUT_BYTES = (C && C.MAX_UPLOAD_BYTES) || 5 * 1024 * 1024;   // what Storage / the DB accept
  var CONCURRENCY = 2;

  function MediaError(code, message) {
    this.name = "MediaError"; this.code = code; this.message = message || code;
  }
  MediaError.prototype = Object.create(Error.prototype);
  function cancelled() { return new MediaError("cancelled", "Upload cancelled"); }

  /* ------------------------------------------------------------------ types */
  var TYPES = {
    "image/jpeg": { ext: "jpg", exts: ["jpg", "jpeg"] },
    "image/png": { ext: "png", exts: ["png"] },
    "image/webp": { ext: "webp", exts: ["webp"] },
    "application/pdf": { ext: "pdf", exts: ["pdf"] },
    "application/msword": { ext: "doc", exts: ["doc"] },
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { ext: "docx", exts: ["docx"] }
  };
  var IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
  var NOTICE_MIMES = IMAGE_MIMES.concat(["application/pdf", "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);
  var DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  function startsWith(b, sig, at) {
    at = at || 0;
    if (b.length < at + sig.length) return false;
    for (var i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false;
    return true;
  }
  /* Magic-byte sniffing. Returns a MIME type, or "" when the bytes match nothing we allow. */
  function sniff(b) {
    if (startsWith(b, [0xFF, 0xD8, 0xFF])) return "image/jpeg";
    if (startsWith(b, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return "image/png";
    if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
    if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2D])) return "application/pdf";
    if (startsWith(b, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])) return "application/msword";
    if (startsWith(b, [0x50, 0x4B, 0x03, 0x04])) return DOCX;   // a zip container; only valid together with a .docx name
    return "";
  }
  function extOf(name) {
    var m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ""));
    return m ? m[1].toLowerCase() : "";
  }
  function isBlob(x) { return typeof Blob !== "undefined" && x instanceof Blob; }

  /* Throws MediaError, or resolves { mime, ext }. `allowed` is a list of MIME types. */
  async function validateFile(file, allowed) {
    if (!isBlob(file)) throw new MediaError("invalid_input", "Choose a file from your device.");
    if (file.size === 0) throw new MediaError("empty", "That file is empty.");
    if (file.size > MAX_INPUT_BYTES) throw new MediaError("too_large", "That file is larger than " + Math.round(MAX_INPUT_BYTES / 1048576) + " MB.");
    var head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    var mime = sniff(head);
    if (!mime || allowed.indexOf(mime) < 0) throw new MediaError("invalid_type", "This file type is not allowed.");
    var ext = extOf(file.name);
    if (TYPES[mime].exts.indexOf(ext) < 0) throw new MediaError("ext_mismatch", "The file extension does not match its contents.");
    if (file.type && file.type !== mime) throw new MediaError("type_mismatch", "The file type does not match its contents.");
    return { mime: mime, ext: TYPES[mime].ext };
  }

  /* ------------------------------------------------------------------ ids & paths */
  function uuid() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  /* Layout accepted by the database (private.is_upload_path):
   *   gallery|events/<year>/originals|thumbnails/<uuid>.<ext>   videos/thumbnails/<uuid>.<ext>   notices/<uuid>.<ext> */
  function pathsFor(kind, ext, thumbExt) {
    var id = uuid(), y = String(new Date().getUTCFullYear());
    if (kind === "gallery" || kind === "event") {
      var folder = kind === "gallery" ? "gallery" : "events";
      return { full: folder + "/" + y + "/originals/" + id + "." + ext, thumb: folder + "/" + y + "/thumbnails/" + id + "." + (thumbExt || ext) };
    }
    if (kind === "video") return { full: "videos/thumbnails/" + id + "." + ext, thumb: null };
    if (kind === "notice") return { full: "notices/" + id + "." + ext, thumb: null };
    throw new MediaError("invalid_input", "Unknown media kind.");
  }

  /* ------------------------------------------------------------------ image pipeline */
  var PRESETS = {
    gallery: { full: { max: 1600, q: 0.82 }, thumb: { max: 480, q: 0.75 } },
    event: { full: { max: 1280, q: 0.8 }, thumb: null },
    video: { full: { max: 960, q: 0.8 }, thumb: null },
    notice: { full: { max: 1600, q: 0.82 }, thumb: null }
  };

  /* Browser implementation of decode/encode. Replaced in tests via _setEnv. */
  var env = {
    decode: async function (file) {
      var bmp = null;
      if (typeof createImageBitmap === "function") {
        try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
        catch (e) { try { bmp = await createImageBitmap(file); } catch (e2) { bmp = null; } }
      }
      if (!bmp) {   // very old browsers
        bmp = await new Promise(function (resolve, reject) {
          var url = URL.createObjectURL(file), img = new Image();
          img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
          img.onerror = function () { URL.revokeObjectURL(url); reject(new MediaError("decode_failed", "This image could not be read.")); };
          img.src = url;
        });
      }
      var w = bmp.naturalWidth || bmp.width, h = bmp.naturalHeight || bmp.height;
      return {
        width: w, height: h,
        draw: function (cw, ch, opaque) {
          var cv = document.createElement("canvas"); cv.width = cw; cv.height = ch;
          var ctx = cv.getContext("2d");
          if (opaque) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cw, ch); }
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(bmp, 0, 0, cw, ch);
          return cv;
        },
        close: function () { if (bmp.close) bmp.close(); }
      };
    },
    encode: function (canvas, type, quality) {
      return new Promise(function (resolve) { canvas.toBlob(function (b) { resolve(b); }, type, quality); });
    }
  };

  function scaled(w, h, max) {
    var s = Math.min(1, max / Math.max(w, h));
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
  }

  /* One output variant, shrunk until it fits MAX_OUTPUT_BYTES. WebP first; JPEG when the browser can't encode WebP. */
  async function renderVariant(dec, spec, canFallbackSteps) {
    var steps = canFallbackSteps
      ? [{ s: 1, dq: 0 }, { s: 1, dq: 0.15 }, { s: 0.8, dq: 0.15 }, { s: 0.6, dq: 0.25 }]
      : [{ s: 1, dq: 0 }];
    for (var i = 0; i < steps.length; i++) {
      var dims = scaled(dec.width, dec.height, spec.max * steps[i].s);
      var q = Math.max(0.4, spec.q - steps[i].dq);
      var blob = await env.encode(dec.draw(dims.w, dims.h, false), "image/webp", q);
      var mime = "image/webp", ext = "webp";
      if (!blob || blob.type !== "image/webp") {   // no WebP encoder -> JPEG on a white background
        blob = await env.encode(dec.draw(dims.w, dims.h, true), "image/jpeg", q);
        mime = "image/jpeg"; ext = "jpg";
      }
      if (!blob) throw new MediaError("encode_failed", "This image could not be processed.");
      if (blob.size <= MAX_OUTPUT_BYTES) return { blob: blob, width: dims.w, height: dims.h, mime: mime, ext: ext };
    }
    throw new MediaError("too_large", "This image is still larger than " + Math.round(MAX_OUTPUT_BYTES / 1048576) + " MB after optimisation.");
  }

  async function processImage(file, kind) {
    var preset = PRESETS[kind];
    if (!preset) throw new MediaError("invalid_input", "Unknown media kind.");
    var dec;
    try { dec = await env.decode(file); }
    catch (e) { throw e instanceof MediaError ? e : new MediaError("decode_failed", "This image could not be read."); }
    try {
      if (!(dec.width > 0 && dec.height > 0)) throw new MediaError("decode_failed", "This image could not be read.");
      if (dec.width * dec.height > MAX_PIXELS) throw new MediaError("too_large", "This image has too many pixels.");
      var full = await renderVariant(dec, preset.full, true);
      var thumb = preset.thumb ? await renderVariant(dec, preset.thumb, false) : null;
      return { full: full, thumb: thumb };
    } finally { if (dec.close) dec.close(); }
  }

  async function sha256Hex(blob) {
    try {
      if (!(typeof crypto !== "undefined" && crypto.subtle && crypto.subtle.digest)) return "";
      var d = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
      return Array.prototype.map.call(d, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    } catch (e) { return ""; }
  }

  /* ------------------------------------------------------------------ queue */
  var running = 0, waiting = [];
  function acquire(signal) {
    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) return reject(cancelled());
      if (running < CONCURRENCY) { running++; return resolve(); }
      var entry = { resolve: resolve };
      waiting.push(entry);
      if (signal && signal.addEventListener) {
        signal.addEventListener("abort", function () {
          var i = waiting.indexOf(entry);
          if (i >= 0) { waiting.splice(i, 1); reject(cancelled()); }
        }, { once: true });
      }
    });
  }
  function release() {
    running--;
    var next = waiting.shift();
    if (next) { running++; next.resolve(); }
  }
  async function limited(fn, signal) {
    await acquire(signal);
    try { return await fn(); } finally { release(); }
  }

  function toMediaError(e) {
    if (e instanceof MediaError) return e;
    if (e && e.code === "aborted") return cancelled();
    if (e && (e.status === 401 || e.status === 403)) return new MediaError("not_permitted", "You are not permitted to upload. Sign in again.");
    if (e && e.status === 0) return new MediaError("network", "Network problem while uploading.");
    return new MediaError("upload_failed", (e && e.message) || "Upload failed.");
  }

  function userMessage(e) {
    var map = {
      invalid_input: "Choose a file from your device.",
      empty: "That file is empty.",
      too_large: e && e.message,
      invalid_type: "Use a JPG, PNG or WebP image.",
      ext_mismatch: "The file extension does not match its contents.",
      type_mismatch: "The file type does not match its contents.",
      decode_failed: "This image could not be read. Try another file.",
      encode_failed: "This image could not be processed. Try another file.",
      cancelled: "Upload cancelled.",
      not_permitted: "You are not permitted to upload. Sign in again.",
      network: "Network problem while uploading. Check your connection and try again.",
      upload_failed: "Upload failed. Please try again."
    };
    return (e && map[e.code]) || (e && e.message) || "Something went wrong.";
  }

  /* Run `body(signal, check)` as a cancellable job. `check()` throws if cancel() was called. */
  function job(body) {
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : { signal: undefined, abort: function () {} };
    var isCancelled = false;
    var j = {
      cancel: function () { isCancelled = true; ctl.abort(); },
      get cancelled() { return isCancelled; }
    };
    function check() { if (isCancelled) throw cancelled(); }
    j.promise = (async function () {
      try { return await body(ctl.signal, check); }
      catch (e) { throw toMediaError(e); }
    })();
    return j;
  }

  /* Upload a set of {path, blob}; resolves when all are stored. On any failure the already-stored ones are removed. */
  async function putAll(items, signal, onFraction) {
    var total = items.reduce(function (n, it) { return n + it.blob.size; }, 0) || 1;
    var loaded = items.map(function () { return 0; });
    var stored = [];
    var inner = typeof AbortController !== "undefined" ? new AbortController() : null;
    function abortInner() { if (inner) inner.abort(); }
    if (signal && signal.addEventListener) signal.addEventListener("abort", abortInner, { once: true });
    var sig = inner ? inner.signal : signal;
    try {
      await Promise.all(items.map(function (it, i) {
        return limited(async function () {
          await TF.storage.upload(it.path, it.blob, {
            signal: sig,
            onProgress: function (l) {
              loaded[i] = Math.min(l, it.blob.size);
              if (onFraction) onFraction(Math.min(1, loaded.reduce(function (a, b) { return a + b; }, 0) / total));
            }
          });
          stored.push(it.path);
          loaded[i] = it.blob.size;
          if (onFraction) onFraction(Math.min(1, loaded.reduce(function (a, b) { return a + b; }, 0) / total));
        }, sig).catch(function (e) { abortInner(); throw e; });
      }));
    } catch (e) {
      // An aborted/failed request may still have been stored server-side, so remove every path we attempted
      // (deleting a path that does not exist is harmless), not just the confirmed ones.
      await removeQuietly(items.map(function (it) { return it.path; }));
      throw e;
    }
    return stored;
  }
  async function removeQuietly(paths) {
    if (!paths || !paths.length) return;
    try { await TF.storage.remove(paths); } catch (e) { /* best effort: an unreferenced object is harmless and listed by the orphan audit */ }
  }

  var inflight = new Map();   // content hash -> promise (collapses a double-click into one upload)

  /* Optimise + upload one image. opts: { kind, onProgress(0..1), onStage(name) }
   * Returns a job: { promise, cancel() }. promise resolves with the descriptor stored on the item. */
  function uploadImage(file, opts) {
    opts = opts || {};
    var kind = opts.kind || "gallery";
    function stage(s) { if (opts.onStage) { try { opts.onStage(s); } catch (e) {} } }
    function frac(f) { if (opts.onProgress) { try { opts.onProgress(f); } catch (e) {} } }
    return job(async function (signal, check) {
      stage("validating");
      var info = await validateFile(file, IMAGE_MIMES); check();
      stage("optimising");
      var out = await processImage(file, kind); check();
      var hash = await sha256Hex(out.full.blob); check();
      var key = hash ? kind + ":" + hash : "";
      if (key && inflight.has(key)) { stage("uploading"); var shared = await inflight.get(key); frac(1); stage("done"); return Object.assign({ deduped: true }, shared); }

      var p = paths(kind, out);
      var items = [{ path: p.full, blob: out.full.blob }];
      if (out.thumb) items.push({ path: p.thumb, blob: out.thumb.blob });
      stage("uploading");
      var run = (async function () {
        await putAll(items, signal, frac); check();
        var d = {
          kind: kind,
          storagePath: p.full, url: TF.storage.publicUrl(p.full),
          mimeType: out.full.mime, fileSize: out.full.blob.size, width: out.full.width, height: out.full.height,
          sha256: hash, originalName: String(file.name || "")
        };
        if (out.thumb) {
          d.thumbnailPath = p.thumb; d.thumbUrl = TF.storage.publicUrl(p.thumb);
          d.thumbWidth = out.thumb.width; d.thumbHeight = out.thumb.height;
        }
        return d;
      })();
      if (key) { inflight.set(key, run); run.then(function () { inflight.delete(key); }, function () { inflight.delete(key); }); }
      var res = await run;
      stage("done");
      return res;
    });
  }
  function paths(kind, out) {
    var p = pathsFor(kind, out.full.ext, out.thumb ? out.thumb.ext : null);
    return p;
  }

  /* Notice attachments: images are optimised like any other; PDF/Word are stored as-is (validated, size-capped). */
  function uploadAttachment(file, opts) {
    opts = opts || {};
    function stage(s) { if (opts.onStage) { try { opts.onStage(s); } catch (e) {} } }
    function frac(f) { if (opts.onProgress) { try { opts.onProgress(f); } catch (e) {} } }
    return job(async function (signal, check) {
      stage("validating");
      var info = await validateFile(file, NOTICE_MIMES); check();
      if (IMAGE_MIMES.indexOf(info.mime) >= 0) {
        var inner = uploadImage(file, { kind: "notice", onProgress: opts.onProgress, onStage: opts.onStage });
        signal && signal.addEventListener && signal.addEventListener("abort", function () { inner.cancel(); }, { once: true });
        var d = await inner.promise; check();
        return Object.assign({ name: String(file.name || "") }, d);
      }
      if (file.size > MAX_OUTPUT_BYTES) throw new MediaError("too_large", "Attachments must be under " + Math.round(MAX_OUTPUT_BYTES / 1048576) + " MB.");
      var path = pathsFor("notice", info.ext).full;
      stage("uploading");
      var blob = file.type === info.mime ? file : new Blob([file], { type: info.mime });   // Storage needs the true Content-Type
      await putAll([{ path: path, blob: blob }], signal, frac); check();
      stage("done");
      return { kind: "notice", name: String(file.name || ""), storagePath: path, url: TF.storage.publicUrl(path), mimeType: info.mime, fileSize: file.size };
    });
  }

  /* Remove the objects a descriptor points at (used when a row could not be saved after its upload). */
  function discard(d) {
    var list = [];
    if (d && d.storagePath) list.push(d.storagePath);
    if (d && d.thumbnailPath) list.push(d.thumbnailPath);
    return removeQuietly(list);
  }

  window.TFMedia = {
    MediaError: MediaError,
    validateFile: validateFile, processImage: processImage,
    uploadImage: uploadImage, uploadAttachment: uploadAttachment, discard: discard,
    userMessage: userMessage, sha256Hex: sha256Hex, pathsFor: pathsFor,
    IMAGE_MIMES: IMAGE_MIMES, NOTICE_MIMES: NOTICE_MIMES,
    /* test seams */
    _sniff: sniff, _uuid: uuid, _setEnv: function (e) { env = Object.assign({}, env, e); },
    _queue: { stats: function () { return { running: running, waiting: waiting.length, max: CONCURRENCY }; } }
  };
})();
