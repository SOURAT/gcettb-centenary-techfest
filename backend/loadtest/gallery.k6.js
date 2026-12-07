// k6 run -e SUPABASE_URL=https://<ref>.supabase.co -e SUPABASE_KEY=<publishable key> backend/loadtest/gallery.k6.js
// Read-only: walks the public gallery with keyset pagination. Never writes. NOT YET RUN.
import http from "k6/http"; import { check } from "k6";
export const options = { stages: [{ duration: "30s", target: 20 }, { duration: "1m", target: 50 }, { duration: "20s", target: 0 }],
  thresholds: { http_req_failed: ["rate<0.01"], http_req_duration: ["p(95)<800"] } };
const H = { apikey: __ENV.SUPABASE_KEY, Authorization: "Bearer " + __ENV.SUPABASE_KEY };
export default function () {
  let cursor = "";
  for (let i = 0; i < 3; i++) {
    const r = http.get(`${__ENV.SUPABASE_URL}/rest/v1/gallery_items?select=id,data,created_at&order=created_at.desc,id.desc&limit=25${cursor}`, { headers: H });
    check(r, { "200": x => x.status === 200 });
    const rows = r.json(); if (!rows || rows.length < 25) break;
    const l = rows[rows.length - 1];
    cursor = `&or=(created_at.lt.${encodeURIComponent(l.created_at)},and(created_at.eq.${encodeURIComponent(l.created_at)},id.lt.${l.id}))`;
  }
}
