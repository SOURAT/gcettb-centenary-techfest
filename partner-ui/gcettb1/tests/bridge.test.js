/* TFBridge tests against the isolated mock backend (no network, no production config).
 *   node tests/bridge.test.js
 *   BRIDGE_PATH=/tmp/mutant.js node tests/bridge.test.js      (used by tests/mutation.test.js) */
"use strict";
const path = require("path"), assert = require("assert");
const be = require("./mock-backend.js")();
const J = f => path.resolve(__dirname, "..", "assets", "js", f);
require(J("api.js")); require(J("store.js"));
require(process.env.BRIDGE_PATH ? path.resolve(process.env.BRIDGE_PATH) : J("tf-bridge.js"));

let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };
const eq = (a, b, m) => { checks++; assert.deepStrictEqual(a, b, m); };
const U = "11111111-1111-4111-8111-1111111111", id = n => U + String(n).padStart(2, "0");
const P = {
  ev: n => "events/2026/originals/" + id(n) + ".jpg",
  nt: n => "notices/" + id(n) + ".pdf",
  gallery: n => "gallery/2026/originals/" + id(n) + ".webp",
  galleryThumb: n => "gallery/2026/thumbnails/" + id(n) + ".webp",
  videoThumb: n => "videos/thumbnails/" + id(n) + ".webp"
};
const url = p => TF.storage.publicUrl(p);
const upEvent = (n, extra) => { const p = P.ev(n); be.files.set(p, true); return Object.assign({ url: url(p), storagePath: p, mimeType: "image/jpeg", fileSize: 4321, width: 1280, height: 720, kind: "event" }, extra || {}); };
const upNotice = (n, extra) => { const p = P.nt(n); be.files.set(p, true); return Object.assign({ url: url(p), storagePath: p, mimeType: "application/pdf", fileSize: 999, name: "circular.pdf", kind: "notice" }, extra || {}); };
const upGallery = (n, extra) => {
  const original = P.gallery(n), thumb = P.galleryThumb(n);
  be.files.set(original, true); be.files.set(thumb, true);
  return Object.assign({
    url: url(original), storagePath: original,
    thumbnailPath: thumb, thumbUrl: url(thumb),
    mimeType: "image/webp", fileSize: 54321,
    width: 1600, height: 900, kind: "gallery"
  }, extra || {});
};
const upVideo = (n, extra) => {
  const p = P.videoThumb(n); be.files.set(p, true);
  return Object.assign({
    url: url(p), storagePath: p, mimeType: "image/webp",
    fileSize: 12345, width: 960, height: 540, kind: "video"
  }, extra || {});
};
const evData = (n, extra) => Object.assign({ title: "Hack " + n, eventType: "Code Sprint", track: "Code Sprint", venue: "Lab", summary: "<p>s</p>", thumbnail: url(P.ev(n)), storagePath: P.ev(n), mimeType: "image/jpeg", fileSize: 4321, width: 1280, height: 720 }, extra || {});
const ntData = (n, extra) => Object.assign({ refNo: "R" + n, title: "Notice " + n, category: "General", body: "<p>b</p>", pinned: false, attachmentName: "c.pdf", attachmentUrl: url(P.nt(n)) }, extra || {});
const reject = async (p, outcome, label) => {
  try { await p; } catch (e) { eq(e.outcome, outcome, label + " -> " + outcome + " (got " + e.outcome + ": " + e.message + ")"); return e; }
  throw new Error(label + ": expected rejection " + outcome);
};
const fresh = async () => { be.db.notices.length = 0; be.db.events.length = 0; be.db.gallery_items.length = 0; be.db.videos.length = 0; be.files.clear(); be.reset(); be.profile.active = true; be.profile.must_change_password = false; be.signInStaff("aal2"); };

(async () => {
  TF._retry.setSleep(async () => {});            // no real backoff waits in tests
  TFBridge.init({ sanitizeHtml: s => String(s).replace(/<script[\s\S]*?<\/script>/gi, "") });

  /* ---------------------------------------------------------------- 1. load */
  await fresh();
  be.seed("notices", "NTC-a", ntData(1, { body: "<p>hi</p><script>alert(1)</script>" }));
  be.seed("events", "EVT-a", evData(1));
  be.signOutLocal(); be.reset();
  let c = await TFBridge.load();                                   // anonymous
  ok(c.notices.length === 1 && c.events.length === 1 && c.festMeta.name === "CENTENARY TECHFEST", "public load works without a session");
  ok(!/script/.test(c.notices[0].body), "display copy is sanitised");
  ok(be.calls.every(x => x.method === "GET") && be.calls.some(x => /select=id%2Cdata%2Cupdated_at|select=id,data,updated_at/.test(decodeURIComponent(x.search))), "load is read-only and fetches updated_at together with data");
  ok(be.calls.every(x => !/Authorization/i.test(x.search)), "no credentials in URLs");

  /* ---------------------------------------------------------------- 2. auth gating (bridge AND database) */
  await reject(TFBridge.save("notices", { newId: "NTC-new", fields: { title: "t" } }), "session", "signed-out save");
  be.signInStaff("aal1");
  await reject(TFBridge.save("notices", { newId: "NTC-new", fields: { title: "t" } }), "session", "aal1 save");
  await reject(TFBridge.setPinned("NTC-a", true), "session", "aal1 pin");
  await reject(TFBridge.remove("notices", "NTC-a"), "session", "aal1 delete");
  await reject(TFBridge.saveSettings({ name: "x" }), "session", "aal1 settings");
  eq(be.writes().length, 0, "no write request was even attempted without aal2");
  // even bypassing the bridge, the database refuses aal1 (RLS remains the authority)
  await assert.rejects(() => TF.rest("POST", "notices", { body: { id: "NTC-evil", data: { title: "x" } }, prefer: "return=representation" }), e => e.status === 403); checks++;
  eq(await TF.rest("PATCH", "notices", { query: "id=eq.NTC-a", body: { data: { title: "hax" } }, prefer: "return=representation" }), [], "aal1 PATCH touches 0 rows");
  ok(be.row("notices", "NTC-a").data.title === "Notice 1", "aal1 write did not change the row");
  be.profile.must_change_password = true; be.signInStaff("aal2");
  eq(await TF.rest("PATCH", "notices", { query: "id=eq.NTC-a", body: { data: { title: "hax" } }, prefer: "return=representation" }), [], "temp-password account cannot write even at aal2");
  be.profile.must_change_password = false; be.signInStaff("aal2");

  /* ---------------------------------------------------------------- 3. create + token + conditional edit */
  await fresh(); be.seed("notices", "NTC-a", ntData(1)); await TFBridge.load(); be.reset();
  let r = await TFBridge.save("notices", { newId: "NTC-b", fields: { title: "Brand new", pinned: false, body: "<p>x</p>" } });
  eq(r.item.id, "NTC-b", "created"); eq(be.row("notices", "NTC-b").data.attachmentUrl, "", "new notice has empty attachment defaults");
  eq(TFBridge.list("notices")[0].id, "NTC-b", "new item listed first");
  be.reset();
  const tokenBefore = be.row("notices", "NTC-b").updated_at;
  r = await TFBridge.save("notices", { id: "NTC-b", fields: { title: "Renamed" } });
  const patch = be.calls.find(x => x.method === "PATCH");
  ok(patch.search.includes("id=eq.NTC-b"), "PATCH targets exactly one id");
  ok(patch.search.includes("updated_at=eq." + encodeURIComponent(tokenBefore)), "PATCH carries the previously read updated_at, percent-encoded");
  ok(/%2B00%3A00/.test(patch.search), "the '+' of the timezone is encoded as %2B (an unencoded '+' would become a space)");
  ok(be.row("notices", "NTC-b").updated_at !== tokenBefore, "trigger bumped updated_at");
  r = await TFBridge.save("notices", { id: "NTC-b", fields: { title: "Renamed twice" } });   // uses the NEW token from the first save
  eq(be.row("notices", "NTC-b").data.title, "Renamed twice", "second edit succeeds with the refreshed token");
  ok(be.writes().every(x => x.method === "POST" ? true : /(^|&|\?)id=eq\./.test(x.search)), "every PATCH/DELETE is scoped to one id (never a mass update)");

  /* ---------------------------------------------------------------- 4. conflict: zero rows detected, reason diagnosed */
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  be.touchExternally("events", "EVT-a", { title: "Someone else" });
  const fresh1 = upEvent(2);
  let e = await reject(TFBridge.save("events", { id: "EVT-a", fields: { title: "Mine" }, media: { mode: "replace", upload: fresh1 } }), "conflict", "stale edit");
  eq(be.row("events", "EVT-a").data.title, "Someone else", "other maintainer's change survives (no lost update)");
  eq(be.row("events", "EVT-a").data.thumbnail, url(P.ev(1)), "existing media untouched after conflict");
  ok(!be.storageDeleted.includes(P.ev(1)), "existing media NOT deleted after conflict");
  ok(be.storageDeleted.includes(P.ev(2)) && e.uploadsDiscarded, "fresh upload discarded: the failure is definite");
  c = await TFBridge.load();                                                 // reload picks up the new token
  r = await TFBridge.save("events", { id: "EVT-a", fields: { title: "Mine, after reload" } });
  eq(be.row("events", "EVT-a").data.title, "Mine, after reload", "re-applying after reload succeeds");

  /* ---------------------------------------------------------------- 5. not_found and denied */
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  be.db.events.length = 0;                                                    // deleted by someone else
  await reject(TFBridge.save("events", { id: "EVT-a", fields: { title: "x" } }), "not_found", "edit of a removed item");
  eq(be.db.events.length, 0, "an edit never resurrects a removed record");
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  be.profile.active = false;                                                  // deactivated mid-session: RLS 0 rows, token unchanged
  e = await reject(TFBridge.save("events", { id: "EVT-a", fields: { title: "x" }, media: { mode: "replace", upload: upEvent(3) } }), "denied", "deactivated maintainer");
  ok(!e.uploadsDiscarded && !be.storageDeleted.includes(P.ev(3)) && be.files.has(P.ev(3)), "denied staff cannot delete from Storage either (RLS): the bridge reports nothing was discarded rather than claiming success");
  ok(!be.storageDeleted.includes(P.ev(1)), "published media kept when denied");
  be.profile.active = true;

  /* ---------------------------------------------------------------- 6. keep / replace / remove (events) */
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  r = await TFBridge.save("events", { id: "EVT-a", fields: { title: "Only the title", thumbnail: "", storagePath: "" } });   // hostile/accidental media fields are ignored
  let d = be.row("events", "EVT-a").data;
  ok(d.title === "Only the title" && d.thumbnail === url(P.ev(1)) && d.storagePath === P.ev(1) && d.width === 1280, "keep: edit without media preserves ALL media fields");
  eq(be.storageDeleted.length, 0, "keep: nothing deleted from Storage");
  eq(r.cleanup.removed, [], "keep: no cleanup attempted");
  r = await TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "replace", upload: upEvent(2) } });
  d = be.row("events", "EVT-a").data;
  ok(d.thumbnail === url(P.ev(2)) && d.storagePath === P.ev(2), "replace: row points at the new file");
  eq(be.storageDeleted, [P.ev(1)], "replace: old file deleted exactly once, after the row was saved");
  ok(be.files.has(P.ev(2)) && !be.files.has(P.ev(1)), "replace: new file kept, old file gone");
  r = await TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "remove" } });
  d = be.row("events", "EVT-a").data;
  ok(d.thumbnail === "" && !("storagePath" in d) && !("mimeType" in d) && !("fileSize" in d) && !("width" in d) && !("height" in d), "remove: thumbnail cleared like the legacy console");
  ok(be.storageDeleted.includes(P.ev(2)), "remove: the removed file is deleted after the save");
  ok(d.title === "Only the title" && d.eventType === "Code Sprint", "remove: other fields untouched");
  // creating with an upload stores the legacy field set
  r = await TFBridge.save("events", { newId: "EVT-new", fields: { title: "N", eventType: "Workshop", track: "Workshop", venue: "V", summary: "<p>s</p>" }, media: { mode: "replace", upload: upEvent(5) } });
  d = be.row("events", "EVT-new").data;
  ok(d.thumbnail === url(P.ev(5)) && d.storagePath === P.ev(5) && d.mimeType === "image/jpeg" && d.fileSize === 4321 && d.width === 1280 && d.height === 720, "create with image stores thumbnail + storagePath + mimeType + fileSize + width + height");

  /* ---------------------------------------------------------------- 7. notices attachment keep / replace / remove + pinning */
  await fresh(); be.seed("notices", "NTC-a", ntData(1)); await TFBridge.load(); be.reset();
  r = await TFBridge.save("notices", { id: "NTC-a", fields: { title: "Edited", attachmentUrl: "", attachmentName: "" } });
  d = be.row("notices", "NTC-a").data;
  ok(d.attachmentUrl === url(P.nt(1)) && d.attachmentName === "c.pdf" && d.title === "Edited", "notice keep preserves the attachment");
  eq(be.storageDeleted.length, 0, "notice keep deletes nothing");
  r = await TFBridge.save("notices", { id: "NTC-a", fields: {}, media: { mode: "replace", upload: upNotice(2), name: "new.pdf" } });
  d = be.row("notices", "NTC-a").data;
  ok(d.attachmentUrl === url(P.nt(2)) && d.attachmentName === "new.pdf", "notice replace points at the new attachment");

  await reject(
    TFBridge.save("notices", {
      id: "NTC-a", fields: {},
      media: { mode: "replace", upload: upNotice(20, { name: "" }) }
    }),
    "invalid", "reject empty upload filename"
  );
  be.files.delete(P.nt(20));

  await reject(
    TFBridge.save("notices", {
      id: "NTC-a", fields: {},
      media: { mode: "replace", upload: upNotice(21, { name: 123 }) }
    }),
    "invalid", "reject non-string upload filename"
  );
  be.files.delete(P.nt(21));

  await reject(
    TFBridge.save("notices", {
      id: "NTC-a", fields: {},
      media: { mode: "replace", upload: upNotice(22, { name: "bad\\nname.pdf" }) }
    }),
    "invalid", "reject control character in upload filename"
  );
  be.files.delete(P.nt(22));

  await reject(
    TFBridge.save("notices", {
      id: "NTC-a", fields: {},
      media: { mode: "replace", upload: upNotice(23), name: "../unsafe.pdf" }
    }),
    "invalid", "reject path separator in filename override"
  );
  be.files.delete(P.nt(23));

  await reject(
    TFBridge.save("notices", {
      id: "NTC-a", fields: {},
      media: { mode: "replace", upload: upNotice(24), name: "x".repeat(256) }
    }),
    "invalid", "reject overlong filename override"
  );

  await reject(
    TFBridge.save("notices", {
      id: "NTC-a", fields: {},
      media: { mode: "replace", upload: upNotice(26), name: "   " }
    }),
    "invalid", "reject blank filename override"
  );
  be.files.delete(P.nt(26));
  be.files.delete(P.nt(24));

  const deletedBeforeValidReplace = be.storageDeleted.slice();
  r = await TFBridge.save("notices", {
    id: "NTC-a", fields: {},
    media: { mode: "replace", upload: upNotice(25), name: "  Résumé 2026.pdf  " }
  });
  d = be.row("notices", "NTC-a").data;
  ok(d.attachmentName === "Résumé 2026.pdf", "valid Unicode filename is trimmed and preserved");
  eq(be.storageDeleted, deletedBeforeValidReplace.concat([P.nt(2)]), "notice replace removes only the old attachment");
  r = await TFBridge.save("notices", { id: "NTC-a", fields: {}, media: { mode: "remove" } });
  d = be.row("notices", "NTC-a").data;
  ok(d.attachmentUrl === "" && d.attachmentName === "" && be.storageDeleted.includes(P.nt(25)), "notice remove clears the attachment and deletes the file");

  await fresh(); be.seed("notices", "NTC-a", ntData(1, { pinned: true, body: "<p>x</p><script>alert(1)</script>" })); be.seed("notices", "NTC-b", ntData(2)); await TFBridge.load(); be.reset();
  r = await TFBridge.setPinned("NTC-b", true);
  ok(be.row("notices", "NTC-b").data.pinned === true && be.row("notices", "NTC-a").data.pinned === false, "pin moves the pin; exactly one notice pinned");
  ok(be.row("notices", "NTC-a").data.body.includes("<script>"), "pin/unpin never rewrites body (raw stored data is preserved, not the sanitised copy)");
  r = await TFBridge.setPinned("NTC-b", false);
  ok(!be.db.notices.some(n => n.data.pinned), "unpin works");
  // saving a notice with pinned=true unpins the rest, AFTER the target is saved
  be.reset();
  await TFBridge.save("notices", { id: "NTC-a", fields: { pinned: true } });
  const order = be.writes().map(x => x.method + " " + (/id=eq\.([^&]+)/.exec(x.search) || [])[1]);
  eq(order, ["PATCH NTC-a"], "pinning when nothing else is pinned writes only the target");
  await TFBridge.save("notices", { id: "NTC-b", fields: { pinned: true } });
  ok(be.row("notices", "NTC-b").data.pinned && !be.row("notices", "NTC-a").data.pinned, "pinned-save unpins the previous one");
  // partial failure: the second write (unpin) fails -> partial; the target is saved; NO media cleanup
  await fresh(); be.seed("notices", "NTC-a", ntData(1, { pinned: true })); be.seed("notices", "NTC-b", ntData(2)); await TFBridge.load(); be.reset();
  be.inject({ match: (m, p, s) => m === "PATCH" && s.includes("id=eq.NTC-a"), mode: "network-before" });
  e = await reject(TFBridge.save("notices", { id: "NTC-b", fields: { pinned: true }, media: { mode: "replace", upload: upNotice(7), name: "n.pdf" } }), "partial", "unpin failed");
  eq(be.storageDeleted.length, 0, "partial success: no media removed at all (old attachment kept, new one kept)");
  ok(be.row("notices", "NTC-b").data.attachmentUrl === url(P.nt(7)), "the target row was saved with the new attachment");
  ok(be.files.has(P.nt(2)) && be.files.has(P.nt(7)), "both files still exist");

  /* ---------------------------------------------------------------- 8. deduplicated references */
  await fresh(); be.seed("events", "EVT-a", evData(1)); be.seed("events", "EVT-b", evData(1, { title: "Shares EVT-a's image" })); await TFBridge.load(); be.reset();
  r = await TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "remove" } });
  eq(be.storageDeleted.length, 0, "an image still referenced by another event is NOT deleted");
  eq(r.cleanup.kept, [P.ev(1)], "reported as kept");
  r = await TFBridge.remove("events", "EVT-b");
  eq(be.storageDeleted, [P.ev(1)], "once the last reference goes, the file is deleted");
  // referenced from a table the partner UI does not manage (gallery) also protects the file
  await fresh(); be.seed("events", "EVT-a", evData(1)); be.seed("gallery_items", "GAL-a", { title: "g", image: url(P.ev(1)) }); await TFBridge.load(); be.reset();
  await TFBridge.remove("events", "EVT-a");
  eq(be.storageDeleted.length, 0, "a gallery row referencing the same object protects it");
  // deduped upload descriptor is never discarded on a definite failure
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset(); be.touchExternally("events", "EVT-a", { x: 1 });
  e = await reject(TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "replace", upload: upEvent(4, { deduped: true }) } }), "conflict", "deduped upload + conflict");
  ok(!be.storageDeleted.includes(P.ev(4)) && !e.uploadsDiscarded, "a deduplicated upload (shared with another save) is never discarded");
  // a fresh upload that another row already references is not discarded either
  await fresh(); be.seed("events", "EVT-a", evData(1)); be.seed("events", "EVT-z", evData(6)); await TFBridge.load(); be.reset(); be.touchExternally("events", "EVT-a", { x: 1 });
  e = await reject(TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "replace", upload: Object.assign(upEvent(6), {}) } }), "conflict", "upload already referenced");
  ok(!be.storageDeleted.includes(P.ev(6)), "an upload that a published row references is kept");

  /* ---------------------------------------------------------------- 9. ambiguous outcomes: never discard, never clean up */
  const ambiguous = async (label, injection, expectReconciled) => {
    await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
    be.inject(injection);
    const up = upEvent(8);
    const err = await reject(TFBridge.save("events", { id: "EVT-a", fields: { title: "Intended" }, media: { mode: "replace", upload: up } }), "ambiguous", label);
    eq(be.storageDeleted.length, 0, label + ": NOTHING deleted from Storage (neither old media nor the fresh upload)");
    ok(be.files.has(P.ev(1)) && be.files.has(P.ev(8)), label + ": old and new files both still exist");
    ok(!err.uploadsDiscarded && !err.definite, label + ": flagged ambiguous, uploads not discarded");
    if (expectReconciled) eq(err.reconciled, expectReconciled, label + ": reconciliation result");
    return err;
  };
  await ambiguous("response lost after apply", { match: m => m === "PATCH", mode: "network-after" }, "matches_intended");
  ok(be.row("events", "EVT-a").data.thumbnail === url(P.ev(8)), "(the write really was applied; the row needs the new file)");
  await ambiguous("network dropped before apply", { match: m => m === "PATCH", mode: "network-before" }, "differs");
  await ambiguous("503 after apply", { match: m => m === "PATCH", mode: "status-after:503" }, "matches_intended");
  await ambiguous("504 gateway timeout", { match: m => m === "PATCH", mode: "status-after:504" });
  // ambiguous create
  await fresh(); be.reset(); be.inject({ match: m => m === "POST" && true, mode: "network-after" });
  e = await reject(TFBridge.save("events", { newId: "EVT-amb", fields: { title: "t", eventType: "Workshop", venue: "v", summary: "<p>s</p>" }, media: { mode: "replace", upload: upEvent(9) } }), "ambiguous", "ambiguous create");
  ok(be.files.has(P.ev(9)) && be.storageDeleted.length === 0, "ambiguous create keeps the upload (the row may reference it)");
  eq(e.reconciled, "matches_intended", "ambiguous create reconciled");
  // ambiguous delete: media kept
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  be.inject({ match: m => m === "DELETE", mode: "network-after" });
  await reject(TFBridge.remove("events", "EVT-a"), "ambiguous", "ambiguous delete");
  eq(be.storageDeleted.length, 0, "ambiguous delete removes no media");

  /* ---------------------------------------------------------------- 10. cleanup fails closed */
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  be.inject({ match: (m, p, s) => m === "GET" && /or=/.test(s), mode: "network-before", times: 1000 });   // persistent outage (GETs are retried by api.js)
  r = await TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "remove" } });
  eq(be.storageDeleted.length, 0, "reference check unavailable -> file kept");
  ok(!("storagePath" in be.row("events", "EVT-a").data), "(the save itself still succeeded)");
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  be.inject({ match: (m, p, s) => m === "GET" && /or=/.test(s), mode: "status-after:400", times: 4 });
  await TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "remove" } });
  eq(be.storageDeleted.length, 0, "reference check rejected by the server -> file kept");
  await fresh(); be.seed("events", "EVT-a", evData(1)); await TFBridge.load(); be.reset();
  be.inject({ match: (m, p) => m === "DELETE" && p.startsWith("/storage/"), mode: "network-before" });
  r = await TFBridge.save("events", { id: "EVT-a", fields: {}, media: { mode: "remove" } });
  ok(r.cleanup.failed.length === 1 && !("thumbnail" in be.row("events", "EVT-a").data && be.row("events", "EVT-a").data.thumbnail), "Storage delete failure does not fail or undo a successful save");
  ok((await TFBridge._isReferenced("notices/../../x.pdf").then(() => false, () => true)), "unsafe path characters are refused (fail closed)");
  ok(await TFBridge._isReferenced(P.ev(77)) === false, "an unreferenced path is reported unreferenced");

  /* ---------------------------------------------------------------- 11. delete (conditional) */
  await fresh(); be.seed("notices", "NTC-a", ntData(1)); be.seed("notices", "NTC-b", ntData(2)); await TFBridge.load(); be.reset();
  be.touchExternally("notices", "NTC-a", { title: "Edited meanwhile" });
  await reject(TFBridge.remove("notices", "NTC-a"), "conflict", "delete of a record edited by someone else");
  ok(!!be.row("notices", "NTC-a"), "the edited record was NOT deleted");
  eq(be.storageDeleted.length, 0, "no media removed");
  const del0 = be.calls.find(x => x.method === "DELETE");
  ok(/updated_at=eq\./.test(del0.search) && /id=eq\.NTC-a/.test(del0.search), "DELETE is conditional on updated_at and scoped to one id");
  await TFBridge.load(); be.reset();
  r = await TFBridge.remove("notices", "NTC-a");
  ok(!be.row("notices", "NTC-a") && !!be.row("notices", "NTC-b"), "only the targeted record was deleted");
  eq(be.storageDeleted, [P.nt(1)], "its attachment was removed after the row");
  ok(!TFBridge.has("notices", "NTC-a"), "removed from the bridge's view");
  await reject(TFBridge.remove("notices", "NTC-nope"), "not_found", "unknown id");

  /* ---------------------------------------------------------------- 12. settings */
  await fresh(); await TFBridge.load(); be.reset();
  r = await TFBridge.saveSettings({ name: "TECHFEST 2027" });
  eq(be.db.site_settings[0].data.name, "TECHFEST 2027", "settings saved");
  ok(be.db.site_settings[0].data.tagline === "T", "settings merge keeps untouched fields");
  ok(/updated_at=eq\./.test(be.calls.find(x => x.method === "PATCH").search), "settings PATCH is conditional");
  be.db.site_settings[0].updated_at = be.fmt(1796539999999999n);   // someone else changed it
  await reject(TFBridge.saveSettings({ name: "Lost update?" }), "conflict", "stale settings");
  eq(be.db.site_settings[0].data.name, "TECHFEST 2027", "stale settings write did not overwrite");

  /* ---------------------------------------------------------------- 13. guards, duplicate ids, serialisation */
  await fresh(); be.seed("notices", "NTC-a", ntData(1)); await TFBridge.load(); be.reset();
  await reject(TFBridge.save("notices", { newId: "NTC-x", fields: { title: "t", body: "data:image/png;base64,AAAA" } }), "invalid", "inline file data");
  await reject(TFBridge.save("notices", { newId: "NTC-x", fields: { title: "t" }, media: { mode: "bogus" } }), "invalid", "bad media mode");
  await reject(TFBridge.save("notices", { newId: "NTC-x", fields: { title: "t" }, media: { mode: "replace" } }), "invalid", "replace without upload");
  await reject(TFBridge.save("gallery", { newId: "G-bad-kind", fields: { title: "t" }, media: { mode: "replace", upload: upGallery(12, { kind: "event" }) } }), "invalid", "gallery rejects wrong upload kind");
  await reject(TFBridge.save("gallery", { newId: "G-bad-url", fields: { title: "t" }, media: { mode: "replace", upload: upGallery(13, { url: "https://invalid.example/image.webp" }) } }), "invalid", "gallery rejects URL/path mismatch");
  await reject(TFBridge.save("gallery", { newId: "G-bad-mime", fields: { title: "t" }, media: { mode: "replace", upload: upGallery(14, { mimeType: "image/jpeg" }) } }), "invalid", "gallery rejects MIME/extension mismatch");
  await reject(TFBridge.save("gallery", { newId: "G-bad-size", fields: { title: "t" }, media: { mode: "replace", upload: upGallery(15, { fileSize: 5242881 }) } }), "invalid", "gallery rejects oversized upload");
  await reject(TFBridge.save("gallery", { newId: "G-bad-dim", fields: { title: "t" }, media: { mode: "replace", upload: upGallery(16, { width: 0 }) } }), "invalid", "gallery rejects invalid dimensions");
  await reject(TFBridge.save("gallery", { newId: "G-no-thumb", fields: { title: "t" }, media: { mode: "replace", upload: upGallery(17, { thumbnailPath: "", thumbUrl: "" }) } }), "invalid", "gallery requires a valid thumbnail descriptor");
  await reject(TFBridge.save("videos", { newId: "V-bad-path", fields: { title: "t" }, media: { mode: "replace", upload: upVideo(18, { storagePath: "gallery/2026/originals/not-a-uuid.webp" }) } }), "invalid", "video rejects a path outside its thumbnail folder");
  await reject(TFBridge.save("videos", { newId: "V-js-url", fields: { title: "t", url: "javascript:alert(1)" } }), "invalid", "video rejects javascript URL");
  await reject(TFBridge.save("videos", { newId: "V-data-url", fields: { title: "t", url: "data:text/html,test" } }), "invalid", "video rejects data URL");
  await reject(TFBridge.save("videos", { newId: "V-relative-url", fields: { title: "t", url: "//evil.example/video" } }), "invalid", "video rejects protocol-relative URL");
  await reject(TFBridge.save("videos", { newId: "V-credential-url", fields: { title: "t", url: "https://user:pass@example.com/video" } }), "invalid", "video rejects credential-bearing URL");
  await reject(TFBridge.save("videos", { newId: "V-malformed-url", fields: { title: "t", url: "https://[invalid" } }), "invalid", "video rejects malformed URL");
  await reject(TFBridge.save("notices", { fields: { title: "t" } }), "invalid", "no id");
  await reject(TFBridge.save("unknown", { newId: "X-1", fields: {} }), "invalid", "unknown collection");
  eq(be.writes().filter(x => x.path.startsWith("/rest/v1/")).length, 0, "invalid requests never reach the database");

  await TFBridge.save("gallery", { newId: "G-1", fields: { title: "Gallery item" } });
  ok(!!be.row("gallery_items", "G-1"), "gallery collection accepts a new record");

  await TFBridge.save("videos", { newId: "V-1", fields: { title: "Video item" } });
  ok(!!be.row("videos", "V-1"), "videos collection accepts a new record");
  await TFBridge.save("videos", { newId: "V-url-https", fields: { title: "HTTPS video", url: "https://www.youtube.com/watch?v=abcdefghijk" } });
  eq(be.row("videos", "V-url-https").data.url, "https://www.youtube.com/watch?v=abcdefghijk", "valid HTTPS video URL persists unchanged");
  await TFBridge.save("videos", { newId: "V-url-http", fields: { title: "HTTP video", url: "http://example.com/video" } });
  eq(be.row("videos", "V-url-http").data.url, "http://example.com/video", "valid HTTP video URL persists unchanged");

  await reject(TFBridge.save("notices", { newId: "NTC-a", fields: { title: "dup" }, media: { mode: "replace", upload: upNotice(11), name: "z.pdf" } }), "exists", "duplicate id");
  ok(be.storageDeleted.includes(P.nt(11)) && be.row("notices", "NTC-a").data.title === "Notice 1", "duplicate id: existing record intact, fresh upload discarded");
  // concurrent calls on one bridge are serialised, never interleaved
  be.reset();
  const [a1, a2] = await Promise.all([TFBridge.setPinned("NTC-a", true), TFBridge.save("notices", { id: "NTC-a", fields: { title: "After pin" } })]);
  ok(be.row("notices", "NTC-a").data.pinned === true && be.row("notices", "NTC-a").data.title === "After pin", "two overlapping operations both applied in order (second used the refreshed token)");

  /* ---------------------------------------------------------------- 14. gallery/video media persistence */
  await fresh();

  const galleryUpload = upGallery(20);
  await TFBridge.save("gallery", {
    newId: "G-MEDIA-1",
    fields: { title: "Gallery media test", category: "Campus" },
    media: { mode: "replace", upload: galleryUpload }
  });

  const galleryRow = be.row("gallery_items", "G-MEDIA-1");
  ok(!!galleryRow, "gallery media record created");
  eq(galleryRow.data.image, galleryUpload.url, "gallery original URL persisted");
  eq(galleryRow.data.storagePath, galleryUpload.storagePath, "gallery original path persisted");
  eq(galleryRow.data.thumbnailPath, galleryUpload.thumbnailPath, "gallery thumbnail path persisted");
  eq(galleryRow.data.thumbUrl, galleryUpload.thumbUrl, "gallery thumbnail URL persisted");
  eq(galleryRow.data.mimeType, "image/webp", "gallery MIME metadata persisted");
  eq(galleryRow.data.fileSize, 54321, "gallery file size persisted");
  eq(galleryRow.data.width, 1600, "gallery width persisted");
  eq(galleryRow.data.height, 900, "gallery height persisted");

  const videoUpload = upVideo(21);
  await TFBridge.save("videos", {
    newId: "V-MEDIA-1",
    fields: { title: "Video media test", provider: "youtube", videoId: "abcdefghijk" },
    media: { mode: "replace", upload: videoUpload }
  });

  const videoRow = be.row("videos", "V-MEDIA-1");
  ok(!!videoRow, "video media record created");
  eq(videoRow.data.thumbnail, videoUpload.url, "video thumbnail URL persisted");
  eq(videoRow.data.thumbnailPath, videoUpload.storagePath, "video thumbnail path persisted");
  eq(videoRow.data.provider, "youtube", "video provider persisted");
  eq(videoRow.data.videoId, "abcdefghijk", "video ID persisted");
  ok(!("storagePath" in videoRow.data), "video does not store an unnecessary storagePath");

  console.log("BRIDGE TESTS PASSED (" + checks + " checks)");
})().catch(e => { console.error("BRIDGE TEST FAILED:", e && e.stack || e); process.exit(1); });
