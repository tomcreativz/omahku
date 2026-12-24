// Lapisan data Omahku untuk Supabase.
//
// Rancangan: SATU tabel "records" (kolom: kind, data jsonb). Setiap catatan (agenda, tugas, dll.) adalah
// satu baris. Hak akses ditegakkan database lewat RLS: hanya anggota rumah yang bisa membaca/mengubah.
// Skema dan aturannya ada di supabase/schema.sql.
import { CONFIG } from "./config.js";
import { idbGet, idbSet, idbDel, isTemporaryError, isPausedError } from "./offline.js";

export const TABLES = ["agenda", "tasks", "stock_items", "shopping_items", "menus", "maintenance", "goals", "contacts", "health_records", "health_profiles", "health_metrics", "assets", "asset_services", "sos_numbers", "clothes", "clothes_targets", "documents", "member_profiles", "app_settings"];

export const configured = !/GANTI-DENGAN/.test(CONFIG.SUPABASE_URL + CONFIG.SUPABASE_KEY);

// Dibaca SEBELUM klien dibuat: supabase-js menghapus isi #... dari alamat setelah memprosesnya.
export const authLink = { recovery: /type=recovery/.test(location.hash), error: /error_code=|error=access_denied/.test(location.hash) };

const client = configured
  ? window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_KEY, { auth: { storageKey: "omahku-auth", flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  : null;
const auth = client?.auth;

const newId = () => crypto.randomUUID();
const MAX_JSON = 60000; // batas wajar satu catatan (database menolak di atas 200.000)

// Kode galat dari database / Auth → pesan yang bisa dimengerti. Kodenya tetap ada di .type.
const ERROR_TEXT = {
  household_full: "Rumah tangga ini sudah penuh.",
  already_member: "Email itu sudah menjadi anggota rumah ini.",
  email_invalid: "Alamat email tidak valid.",
  owner_only: "Hanya pembuat rumah yang bisa melakukan ini.",
  invite_invalid: "Tautan undangan tidak valid atau sudah kedaluwarsa. Minta pasangan mengirim ulang.",
  invite_email_mismatch: "Undangan ini untuk email lain. Keluar, masuk dengan email yang diundang, lalu buka lagi tautannya.",
  same_password: "Password baru harus berbeda dari yang lama.",
  weak_password: "Password terlalu lemah. Pakai minimal 8 karakter yang tidak umum.",
};
// Supabase mengembalikan { error } alih-alih melempar. Ubah jadi Error: .code = status HTTP, .type = kode galat.
function toError(error, status = error?.status) {
  const known = ERROR_TEXT[error?.message] ? error.message : ERROR_TEXT[error?.code] ? error.code : null;
  const message = ERROR_TEXT[known] || error?.message || `Permintaan gagal (${status})`;
  const offline = !status && /fetch|network|load failed|abort|timeout/i.test(message);
  const e = offline ? new TypeError(message) : new Error(message);
  if (status) e.code = status;
  e.type = known || error?.code;
  return e;
}
async function q(builder) {
  const { data, error, status } = await builder;
  if (error) throw toError(error, status);
  return data;
}
async function currentSession() {
  const { data, error } = await auth.getSession();
  if (error) throw toError(error);
  return data.session;
}

export const state = {
  user: null,        // { id, email, name, hasPassword }
  household: null,   // { id, name, max_members }
  households: [],    // semua rumah (Team) yang diikuti akun ini
  members: [],       // anggota yang sudah bergabung
  pending: [],       // undangan yang belum diterima
  data: Object.fromEntries(TABLES.map((t) => [t, []])),
  loaded: false,
};

const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (what) => listeners.forEach((fn) => fn(what));

export const meMember = () => state.members.find((m) => m.user_id === state.user?.id);
export const memberName = (v) => {
  if (!v) return "";
  if (v === "both") return "Berdua";
  return state.members.find((m) => m.user_id === v)?.display_name || "";
};
export const isOwner = () => !!meMember() && meMember().role === "owner";
export const ownerMember = () => state.members.find((m) => m.role === "owner") || null;
export const ROLE_PRESETS = ["Suami", "Istri", "Ayah", "Ibu", "Anak"];
const defaultRoleName = (m) => (m.role === "owner" ? "Suami" : "Istri"); // pembuat rumah = anggota pertama

// Nama anggota: pakai data akun; bila kosong, pakai profil yang disimpan anggota itu sendiri.
const emailName = (e) => String(e || "").split("@")[0];
// Gabungkan semua catatan profil milik satu anggota (jaga-jaga bila ada lebih dari satu): nilai terakhir yang terisi menang.
function profileOf(userId) {
  const out = { name: "", email: "", alias: "", role_name: "" };
  for (const p of state.data.member_profiles || []) {
    if (p.user_id !== userId) continue;
    for (const k of Object.keys(out)) if (p[k]) out[k] = p[k];
  }
  return out;
}
function refreshNames() {
  for (const m of [...state.members, ...state.pending]) {
    const p = profileOf(m.user_id);
    const alias = m.user_id === state.user?.id ? "" : p.alias; // nama panggilan dari anggota lain; diri sendiri memakai namanya sendiri
    m.display_name = alias || m.api_name || p.name || emailName(m.api_email) || emailName(p.email) || "Anggota";
    m.email = m.api_email || p.email || "";
    m.name_known = !!(alias || m.api_name || p.name || m.api_email || p.email);
    m.role_name = p.role_name || defaultRoleName(m);
  }
}

// URL aplikasi ini (untuk tautan undangan dan reset password).
// Alamat ini harus didaftarkan di Supabase → Authentication → URL Configuration.
export const appUrl = () => location.origin + location.pathname.replace(/index\.html$/, "");
export const inviteLink = (code) => appUrl() + "?invite=" + encodeURIComponent(code);

// ============================================================
// Akun
// ============================================================
const toUser = (u) => (u ? { id: u.id, email: u.email, name: u.user_metadata?.name || "", hasPassword: true, prefs: { householdId: u.user_metadata?.householdId } } : null);

export async function fetchUser() {
  // Tanpa internet: langsung gagal agar salinan data di perangkat dipakai (tidak menunggu percobaan ulang token).
  if (!navigator.onLine) throw new TypeError("Failed to fetch");
  return toUser((await currentSession())?.user);
}
export async function signIn(email, password) {
  const { error } = await auth.signInWithPassword({ email, password });
  if (error) throw toError(error);
}
export async function signUp(email, password, name) {
  const { data, error } = await auth.signUp({ email, password, options: { data: { name: name || "" } } });
  if (error) throw toError(error);
  if (!data.session) { const e = new Error("confirm_email"); e.type = "confirm_email"; throw e; }
}
// Gagal keluar harus ketahuan: bila sesi masih ada, pemanggil tidak boleh menghapus PIN dan data lokal.
export async function signOut() {
  const { error } = await auth.signOut({ scope: "local" });
  if (error && (await currentSession())) throw toError(error);
}
export async function sendRecovery(email) {
  const { error } = await auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
  if (error) throw toError(error);
}
export async function completeRecovery(password) {
  const { error } = await auth.updateUser({ password });
  if (error) throw toError(error);
}
export async function setPassword(password, oldPassword) {
  if (!oldPassword) throw new Error("Isi password saat ini.");
  try { await signIn(state.user.email, oldPassword); }
  catch (e) { if (e.type === "invalid_credentials") throw new Error("Password saat ini salah."); throw e; }
  await completeRecovery(password);
}
async function updateMe(data) {
  const { error } = await auth.updateUser({ data });
  if (error) throw toError(error);
}
export async function renameMe(name) {
  await updateMe({ name });
  if (state.user) state.user.name = name;
  if (!state.household) return;
  await q(client.rpc("set_my_name", { p_name: name }));
  const me = meMember(); if (me) { me.api_name = name; me.display_name = name; }
  syncMyProfile().catch(() => { /* akan dicoba lagi saat masuk berikutnya */ });
}

// ============================================================
// Rumah tangga
// ============================================================
export async function loadHousehold() {
  const rows = await q(client.from("members").select("household_id, user_id, households(id, name, max_members, created_at)"));
  const mine = rows.filter((r) => r.user_id === state.user?.id).map((r) => ({ ...r.households, total: rows.filter((x) => x.household_id === r.household_id).length }));
  state.households = mine.map((t) => ({ id: t.id, name: t.name }));
  if (!mine.length) { state.household = null; state.members = []; state.pending = []; return false; }
  // Akun bisa tergabung di lebih dari satu rumah: pakai pilihan tersimpan; bila belum ada, pilih yang anggotanya terbanyak.
  let t = mine.find((x) => x.id === state.user?.prefs?.householdId);
  if (!t) {
    t = [...mine].sort((a, b) => b.total - a.total || String(b.created_at).localeCompare(String(a.created_at)))[0];
    if (mine.length > 1) await rememberHousehold(t.id).catch(() => { /* dicoba lagi saat dibuka berikutnya */ });
  }
  state.household = { id: t.id, name: t.name, max_members: t.max_members };
  await loadMembers();
  return true;
}

// Pilihan rumah disimpan di akun, jadi sama di semua perangkat.
export async function rememberHousehold(id) {
  if (!state.user || state.user.prefs?.householdId === id) return;
  await updateMe({ householdId: id });
  state.user.prefs = { householdId: id };
}
export async function switchHousehold(id) {
  if (!navigator.onLine) throw new Error("Pindah rumah membutuhkan internet.");
  if (outbox.length) await flushOutbox();
  if (outbox.length) throw new Error("Masih ada perubahan yang belum terkirim. Coba lagi sebentar.");
  await rememberHousehold(id);
  clearTimeout(saveTimer); state.loaded = false;
  try { await idbDel("snapshot"); } catch { /* abaikan */ }
  location.reload();
}

export async function loadMembers() {
  const hid = state.household.id;
  const rows = await q(client.from("members").select("*").eq("household_id", hid).order("created_at"));
  state.members = rows.map((m) => ({
    membership_id: m.user_id, user_id: m.user_id, api_name: m.display_name || "", api_email: m.email || "", email: m.email || "",
    display_name: m.display_name || emailName(m.email) || "Anggota", role: m.role, confirm: true,
  }));
  // Undangan hanya terlihat oleh pembuat rumah (ditegakkan database).
  const invites = await q(client.from("invites").select("*").eq("household_id", hid).order("created_at"));
  state.pending = invites.map((i) => ({
    membership_id: i.id, user_id: "inv_" + i.id, api_name: i.name || "", api_email: i.email, email: i.email,
    display_name: i.name || emailName(i.email), role: "member", confirm: false, code: i.code, expired: new Date(i.expires_at) < new Date(),
  }));
  refreshNames();
  emit("members");
}

export async function createHousehold(houseName, nickname) {
  if (nickname && nickname !== state.user?.name) await renameMe(nickname);
  const id = await q(client.rpc("create_household", { p_name: houseName, p_nickname: nickname || state.user?.name || "" }));
  await rememberHousehold(id);
  await loadHousehold();
}
export async function renameHousehold(name) {
  const rows = await q(client.from("households").update({ name }).eq("id", state.household.id).select());
  if (!rows.length) throw new Error("Hanya pembuat rumah yang dapat mengubah nama rumah.");
  state.household.name = name;
}
export async function inviteMember(email, name) {
  const code = await q(client.rpc("invite_member", { p_household: state.household.id, p_email: email, p_name: name || "" }));
  await loadMembers();
  return inviteLink(code);
}
export async function acceptInvite(code) {
  const id = await q(client.rpc("accept_invite", { p_code: code }));
  await rememberHousehold(id);
}
export async function cancelInvite(inviteId) {
  await q(client.from("invites").delete().eq("id", inviteId));
  await loadMembers();
}

// ============================================================
// Data (baris di tabel "records")
// ============================================================
const decode = (r) => ({ ...(r.data || {}), id: r.id, created_at: r.created_at, household_id: r.household_id });
const encode = (obj) => {
  const { id, created_at, household_id, ...rest } = obj;
  const json = JSON.stringify(rest, (k, v) => (v === undefined ? null : v));
  if (json.length > MAX_JSON) throw new Error("Catatan terlalu panjang. Persingkat teks atau pecah menjadi beberapa catatan.");
  return json;
};
const sortRows = (t) => state.data[t].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
// Akun yang ikut beberapa rumah bisa membaca semuanya. Ambil milik rumah aktif saja.
const belongs = (r) => r.household_id === state.household?.id;

function upsert(kind, row) {
  if (!state.data[kind] || !belongs(row)) return;
  const list = state.data[kind];
  const i = list.findIndex((x) => x.id === row.id);
  const dec = decode(row);
  for (const o of outbox) if (o.op === "update" && o.id === dec.id) Object.assign(dec, o.patch || o.values); // perubahan sendiri yang belum terkirim tetap tampil
  if (i >= 0) list[i] = dec; else list.push(dec);
  sortRows(kind); if (kind === "member_profiles") refreshNames(); emit(kind);
}
function remove(kind, id) {
  if (!state.data[kind]) return;
  state.data[kind] = state.data[kind].filter((x) => x.id !== id); if (kind === "member_profiles") refreshNames(); emit(kind);
}

// ------------------------------------------------------------
// Offline: antrean perubahan (outbox) + salinan data di perangkat (snapshot)
// ------------------------------------------------------------
// Saat tidak ada internet, perubahan tetap tampil di layar dan masuk antrean, lalu dikirim berurutan
// begitu koneksi kembali. Baris yang dibuat offline memakai id sementara berawalan "tmp_".
let outbox = [];          // [{ op: "insert"|"update"|"delete", table, id, values? }]
let outboxUid = null;     // pemilik antrean (agar tidak tercampur antar akun)
let inflight = null;      // operasi yang sedang dikirim (tidak boleh digabung/diubah)
let flushing = null;
const isTmp = (id) => String(id).startsWith("tmp_");
const idMap = new Map(); // id sementara -> id asli, untuk jendela yang masih memegang id lama
const resolveId = (id) => idMap.get(id) || id;
// Ganti semua rujukan ke id sementara di dalam isi catatan (mis. asset_id, cooked_log[].id).
function swapRefs(v, from, to) {
  if (v === from) return to;
  if (Array.isArray(v)) return v.map((x) => swapRefs(x, from, to));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swapRefs(x, from, to)]));
  return v;
}
const resolveRefs = (v) => [...idMap].reduce((out, [from, to]) => swapRefs(out, from, to), v);

// Tulis HANYA kolom yang diubah (digabung di database), agar perubahan anggota lain pada kolom lain tidak tertimpa.
// Diantre per baris supaya dua tulisan cepat dari perangkat ini tidak saling mendahului.
const rowQueue = new Map();
function writePatch(rowId, patch) {
  const run = async () => {
    const found = await q(client.rpc("patch_record", { p_id: rowId, p_patch: JSON.parse(encode(patch)) }));
    if (!found) { const e = new Error("Catatan tidak ditemukan."); e.code = 404; throw e; }
  };
  const next = (rowQueue.get(rowId) || Promise.resolve()).catch(() => {}).then(run);
  rowQueue.set(rowId, next);
  return next;
}
// rowId ditentukan sejak awal: bila server sudah menyimpan tetapi balasannya hilang, percobaan ulang tidak membuat baris ganda.
async function createOnce(rowId, table, values, ownerOnly, householdId = state.household.id) {
  const data = JSON.parse(encode(values));
  const res = await client.from("records").insert({ id: rowId, household_id: householdId, kind: table, data, owner_only: !!ownerOnly }).select().single();
  if (!res.error) return res.data;
  if (res.error.code !== "23505") throw toError(res.error, res.status);
  await writePatch(rowId, data);
  return q(client.from("records").select().eq("id", rowId).single());
}
// Boleh dicoba lagi nanti? 401 = sesi habis atau belum masuk: antrean harus disimpan sampai login lagi.
const shouldRetry = (e) => isTemporaryError(e) || e?.code === 401;
async function needSession() {
  const s = await currentSession();
  if (!s || (outboxUid && s.user.id !== outboxUid)) { const e = new Error("Sesi berakhir. Silakan masuk lagi."); e.code = 401; throw e; }
}
export const pendingCount = () => outbox.length;
const shouldQueue = () => !navigator.onLine || outbox.length > 0; // antrean tidak kosong: jaga urutan

async function persistOutbox() {
  try { await idbSet("outbox", { uid: outboxUid, ops: outbox }); } catch { /* penyimpanan perangkat diblokir/penuh */ }
  emit("outbox");
}
export async function loadOutbox() {
  if (outbox.length && outboxUid === (state.user?.id || null)) return;
  try {
    const o = await idbGet("outbox");
    outbox = o && o.uid === state.user?.id && Array.isArray(o.ops) ? o.ops : [];
    outboxUid = state.user?.id || null;
  } catch { outbox = []; }
}
function enqueue(op) {
  outboxUid = state.user?.id || null;
  if (op.op === "update") {
    const prev = outbox.find((o) => o !== inflight && o.id === op.id && (o.op === "insert" || o.op === "update"));
    if (prev) { // gabungkan: kolom yang diubah belakangan menang
      if (prev.op === "insert") prev.values = { ...prev.values, ...op.patch };
      else prev.patch = { ...(prev.patch || prev.values), ...op.patch };
      return persistOutbox();
    }
  } else if (op.op === "delete") {
    const hadInsert = outbox.some((o) => o !== inflight && o.id === op.id && o.op === "insert");
    outbox = outbox.filter((o) => o === inflight || o.id !== op.id);
    if (hadInsert) return persistOutbox(); // dibuat & dihapus saat offline: tak perlu dikirim sama sekali
  }
  outbox.push(op);
  return persistOutbox();
}
const kick = () => { if (navigator.onLine) flushOutbox().catch(() => {}); };

function adoptServerId(op, row) {
  const tmp = op.id, real = row.id;
  idMap.set(tmp, real);
  for (const x of outbox) { // operasi susulan kini menunjuk baris asli, termasuk rujukan di dalam isinya
    if (x === op) continue;
    if (x.id === tmp) x.id = real;
    if (x.values) x.values = swapRefs(x.values, tmp, real);
    if (x.patch) x.patch = swapRefs(x.patch, tmp, real);
  }
  const list = state.data[op.table] || [];
  if (list.some((r) => r.id === real)) state.data[op.table] = list.filter((r) => r.id !== tmp); // echo realtime sudah masuk
  else { const loc = list.find((r) => r.id === tmp); if (loc) { loc.id = real; loc.created_at = row.created_at; } }
  for (const t of TABLES) for (const r of state.data[t]) if (JSON.stringify(r).includes(tmp)) { Object.assign(r, swapRefs(r, tmp, real)); emit(t); }
  sortRows(op.table); emit(op.table);
}

// Kirim antrean berurutan. Berhenti bila ada gangguan sementara (sisa antrean tetap tersimpan).
export function flushOutbox() {
  if (flushing) return flushing;
  // Antrean kosong: langsung selesai. Tanpa ini blok async tuntas sebelum "flushing" terisi, lalu tersangkut selamanya.
  if (!outbox.length) return Promise.resolve({ sent: 0, failed: 0, blocked: null });
  flushing = (async () => {
    let sent = 0, failed = 0, blocked = null;
    try {
      while (outbox.length) {
        const o = outbox[0];
        inflight = o;
        try {
          await needSession();
          if (o.op === "insert") {
            o.rowId ||= newId(); // antrean buatan versi lama belum punya rowId
            const team = o.teamId || state.household.id;
            const row = await createOnce(o.rowId, o.table, o.values, o.ownerOnly, team);
            adoptServerId(o, row);
          } else if (o.op === "update") {
            await writePatch(o.id, o.patch || o.values);
          } else {
            await q(client.from("records").delete().eq("id", o.id));
          }
          sent++;
        } catch (e) {
          if (await shouldRetry(e)) { blocked = e; break; }
          console.warn("Perubahan offline tidak bisa dikirim", o, e); failed++; // mis. baris sudah dihapus pasangan
        } finally { inflight = null; }
        const i = outbox.indexOf(o); if (i >= 0) outbox.splice(i, 1);
        await persistOutbox();
      }
    } finally {
      flushing = null; inflight = null;
      if (sent || failed) document.dispatchEvent(new CustomEvent("rt:sync", { detail: { sent, failed } }));
    }
    return { sent, failed, blocked };
  })();
  return flushing;
}

let saveTimer = 0;
async function saveSnapshot() {
  if (!state.user || !state.household || !state.loaded) return;
  try { await idbSet("snapshot", { v: 1, savedAt: Date.now(), user: state.user, household: state.household, members: state.members, pending: state.pending, data: state.data }); }
  catch { /* penyimpanan perangkat diblokir/penuh: aplikasi tetap jalan, hanya tanpa mode offline */ }
}
function applyOutbox() { // pasang kembali perubahan yang belum terkirim di atas salinan data
  for (const o of outbox) {
    const list = state.data[o.table]; if (!list || (o.teamId && o.teamId !== state.household?.id)) continue;
    const i = list.findIndex((r) => r.id === o.id);
    if (o.op === "delete") { if (i >= 0) list.splice(i, 1); continue; }
    if (o.op === "update" && i < 0) continue;
    const row = { ...(i >= 0 ? list[i] : {}), ...(o.patch || o.values), id: o.id, created_at: i >= 0 ? list[i].created_at : new Date().toISOString(), household_id: state.household?.id };
    if (i >= 0) list[i] = row; else list.push(row);
  }
  TABLES.forEach(sortRows);
}
// Dipakai saat server tak terjangkau: isi state dari salinan terakhir di perangkat.
export async function restoreOffline() {
  let snap;
  try { snap = await idbGet("snapshot"); } catch { return false; }
  if (!snap || !snap.user || !snap.household) return false;
  if (state.user && state.user.id !== snap.user.id) return false;
  state.user = snap.user; state.household = snap.household;
  state.members = snap.members || []; state.pending = snap.pending || [];
  state.data = Object.fromEntries(TABLES.map((t) => [t, snap.data?.[t] || []]));
  await loadOutbox();
  applyOutbox();
  state.loaded = true;
  return true;
}
export async function clearOffline() { // dipanggil saat keluar akun
  clearTimeout(saveTimer); outbox = []; outboxUid = null;
  try { await idbDel("snapshot"); await idbDel("outbox"); } catch { /* abaikan */ }
}

export async function loadAll() {
  if (outbox.length) {
    const res = await flushOutbox();
    if (outbox.length) throw res.blocked || new Error("Failed to fetch"); // belum pulih: pertahankan data lokal
  }
  const fresh = Object.fromEntries(TABLES.map((t) => [t, []]));
  let cursor = null;
  for (;;) {
    let query = client.from("records").select("id, household_id, kind, data, created_at").eq("household_id", state.household.id).order("id").limit(500);
    if (cursor) query = query.gt("id", cursor);
    const rows = await q(query);
    for (const r of rows) if (fresh[r.kind]) fresh[r.kind].push(decode(r));
    if (rows.length < 500) break;
    cursor = rows[rows.length - 1].id;
  }
  for (const t of TABLES) fresh[t].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  state.data = fresh; state.loaded = true;
  if (outbox.length) applyOutbox(); // perubahan yang dibuat selagi memuat tetap tampil
  refreshNames();
  TABLES.forEach(emit);
}
export const loadTable = loadAll; // satu tabel fisik: muat ulang semuanya

function localInsert(table, values, opts = {}) {
  const id = "tmp_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  state.data[table].push({ ...values, id, created_at: new Date().toISOString(), household_id: state.household?.id });
  sortRows(table); if (table === "member_profiles") refreshNames(); emit(table);
  return enqueue({ op: "insert", table, id, rowId: opts.rowId || newId(), teamId: state.household?.id, values: { ...values }, ...(opts.ownerOnly ? { ownerOnly: true } : {}) });
}

export async function insertRow(table, values, opts = {}) {
  values = resolveRefs(values);
  encode(values); // validasi ukuran lebih dulu
  const queued = shouldQueue(), rowId = newId();
  if (!queued) {
    try { upsert(table, await createOnce(rowId, table, values, opts.ownerOnly)); return; }
    catch (e) { if (!isTemporaryError(e)) throw e; }
  }
  await localInsert(table, values, { ...opts, rowId });
  if (queued) kick();
}
export async function insertMany(table, rows) {
  rows = rows.map(resolveRefs);
  rows.forEach(encode);
  const queued = shouldQueue();
  if (!queued) {
    const ids = rows.map(newId);
    const res = await Promise.allSettled(rows.map((v, i) => createOnce(ids[i], table, v)));
    let hard = null;
    for (let i = 0; i < res.length; i++) {
      if (res[i].status === "fulfilled") upsert(table, res[i].value);
      else if (isTemporaryError(res[i].reason)) await localInsert(table, rows[i], { rowId: ids[i] });
      else hard = hard || res[i].reason;
    }
    if (hard) throw hard;
    return;
  }
  for (const v of rows) await localInsert(table, v);
  kick();
}
export async function updateRow(table, id, patch) {
  id = resolveId(id); patch = resolveRefs(patch);
  const list = state.data[table];
  const i = list.findIndex((r) => r.id === id);
  if (i < 0) throw new Error("Catatan tidak ditemukan.");
  if (!Object.keys(patch).length) return; // tidak ada yang berubah
  const before = list[i], next = { ...before, ...patch };
  encode(next);                           // validasi ukuran sebelum optimistis
  list[i] = next; if (table === "member_profiles") refreshNames(); emit(table);            // UI terasa instan
  const queued = shouldQueue() || isTmp(id);
  if (!queued) {
    try { await writePatch(id, patch); return; }
    catch (e) {
      if (!isTemporaryError(e)) {
        const j = state.data[table].findIndex((r) => r.id === id);
        if (j >= 0) state.data[table][j] = before;
        emit(table); throw e;
      }
    }
  }
  await enqueue({ op: "update", table, id, patch: { ...patch } });
  if (queued) kick();
}
export async function deleteRow(table, id) {
  id = resolveId(id);
  const queued = shouldQueue() || isTmp(id);
  if (!queued) {
    try { await q(client.from("records").delete().eq("id", id)); remove(table, id); return; }
    catch (e) { if (!isTemporaryError(e)) throw e; }
  }
  remove(table, id);
  await enqueue({ op: "delete", table, id });
  if (queued) kick();
}
export async function deleteMany(table, ids) {
  await Promise.all(ids.map((id) => deleteRow(table, id)));
}

// Ubah satu field profil anggota (nilai kosong = hapus). Bila ada baris ganda, hanya baris pertama yang menyimpan nilainya.
async function setProfileField(userId, field, value) {
  const clean = String(value || "").trim().slice(0, 40);
  const mine = (state.data.member_profiles || []).filter((p) => p.user_id === userId);
  if (!mine.length) { if (clean) await insertRow("member_profiles", { user_id: userId, name: "", email: "", alias: "", role_name: "", [field]: clean }); return; }
  for (let i = 0; i < mine.length; i++) {
    const want = i === 0 ? clean : "";
    if ((mine[i][field] || "") !== want) await updateRow("member_profiles", mine[i].id, { [field]: want });
  }
}
// Nama panggilan untuk anggota lain (tampil di kedua perangkat).
export const setMemberAlias = (userId, alias) => setProfileField(userId, "alias", alias);
// Nama peran (Suami, Istri, Ayah, …). Pembuat rumah boleh mengubah siapa pun; anggota hanya perannya sendiri.
export function setMemberRole(userId, roleName) {
  if (!isOwner() && userId !== state.user?.id) throw new Error("Hanya pembuat rumah yang dapat mengubah peran anggota lain.");
  return setProfileField(userId, "role_name", roleName);
}

// ------------------------------------------------------------
// Key AI keluarga: satu key untuk seluruh keluarga. Dibaca semua anggota, hanya pemilik rumah yang bisa mengubahnya.
// Baris ditandai owner_only (database hanya mengizinkan pemilik mengubahnya); field "by" mencegah baris buatan anggota lain dipakai.
// ------------------------------------------------------------
function familyAIRow() {
  const owner = ownerMember();
  const rows = (state.data.app_settings || []).filter((r) => owner && r.by === owner.user_id);
  return rows[rows.length - 1] || null;
}
export function familyAI() {
  const r = familyAIRow();
  return { key: r?.ai_key || "", model: r?.ai_model || "" };
}
export async function saveFamilyAI({ key, model }) {
  if (!isOwner()) throw new Error("Hanya pembuat rumah yang dapat mengubah key AI keluarga.");
  const values = { by: ownerMember().user_id, ai_key: String(key || "").trim(), ai_model: String(model || "").trim() };
  const cur = familyAIRow();
  if (cur) await updateRow("app_settings", cur.id, values);
  else await insertRow("app_settings", values, { ownerOnly: true });
}

// Simpan nama & email saya ke data keluarga agar anggota lain bisa menampilkannya.
let syncingProfile = false;
export async function syncMyProfile() {
  if (syncingProfile || !state.user || !state.household || !state.loaded || !meMember()) return;
  syncingProfile = true;
  try {
    const email = state.user.email || "";
    const name = state.user.name || emailName(email) || "Anggota";
    const cur = state.data.member_profiles.find((p) => p.user_id === state.user.id);
    if (!cur) await insertRow("member_profiles", { user_id: state.user.id, name, email });
    else if (cur.name !== name || cur.email !== email) await updateRow("member_profiles", cur.id, { name, email });
  } finally { syncingProfile = false; }
}

// ============================================================
// Realtime: perubahan dari pasangan muncul langsung
// ============================================================
let channel = null;
export function subscribe() {
  unsubscribe();
  const filter = `household_id=eq.${state.household.id}`;
  const table = { schema: "public", table: "records" };
  const onRow = (p) => { if (p.new?.id && p.new.kind) upsert(p.new.kind, p.new); };
  channel = client.channel("records-" + state.household.id)
    .on("postgres_changes", { event: "INSERT", ...table, filter }, onRow)
    .on("postgres_changes", { event: "UPDATE", ...table, filter }, onRow)
    // Peristiwa hapus tidak bisa difilter dan hanya berisi id.
    .on("postgres_changes", { event: "DELETE", ...table }, (p) => {
      const id = p.old?.id;
      for (const t of TABLES) if (state.data[t].some((r) => r.id === id)) remove(t, id);
    })
    .subscribe();
}
export function unsubscribe() { if (channel) client.removeChannel(channel); channel = null; }

// Cadangan bila koneksi realtime sempat putus: muat ulang saat tab kembali aktif
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.household && state.loaded) {
    loadAll().catch(() => {}); loadMembers().catch(() => {});
  }
});

// Simpan salinan data setiap ada perubahan (ditunda sebentar agar tidak berulang-ulang)
listeners.add(() => { clearTimeout(saveTimer); saveTimer = setTimeout(saveSnapshot, 600); });
// Coba kirim ulang perubahan yang tertunda (mis. sinyal "online" tapi koneksi buruk)
setInterval(() => { if (outbox.length && navigator.onLine && state.household) flushOutbox().catch(() => {}); }, 30000);

// ============================================================
// Impor cadangan JSON (mis. dari versi Appwrite). ID catatan dipertahankan sehingga rujukan antar catatan
// (servis → aset, dll.) tetap tersambung, dan impor ulang tidak membuat data ganda.
// ============================================================
export async function importBackup(backup, askContinue) {
  if (!isOwner()) throw new Error("Hanya pembuat rumah yang dapat mengimpor cadangan.");
  if (!navigator.onLine) throw new Error("Impor membutuhkan internet.");
  if (backup?.app !== CONFIG.APP_NAME || !backup.data) throw new Error("File ini bukan cadangan Omahku.");
  const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

  await loadMembers(); await loadAll(); // pasangan bisa saja baru bergabung
  // Akun di database baru punya ID baru: cocokkan anggota lama lewat email, lalu nama.
  const swaps = new Map(), lost = new Map();
  const profiles = backup.data.member_profiles || [];
  for (const oldId of new Set(profiles.map((p) => p.user_id).filter(Boolean))) {
    const mine = profiles.filter((p) => p.user_id === oldId);
    const found = state.members.find((m) => mine.some((p) => same(p.email, m.email)))
      || state.members.find((m) => mine.some((p) => same(p.alias || p.name, m.display_name)));
    if (found) swaps.set(oldId, found.user_id);
    else lost.set(oldId, mine[0].alias || mine[0].name || mine[0].email || "tanpa nama");
  }
  if (lost.size && !askContinue([...lost.values()])) return null;

  const rows = [];
  for (const t of TABLES) {
    if (t === "app_settings") continue; // key AI diisi ulang lewat Pengaturan
    for (const r of backup.data[t] || []) {
      if (!r?.id || (t === "member_profiles" && !swaps.has(r.user_id))) continue;
      if (isTmp(r.id)) swaps.set(r.id, newId()); // catatan yang belum sempat terkirim saat dicadangkan
      rows.push([t, r]);
    }
  }
  const records = rows.map(([t, r]) => {
    const value = [...swaps].reduce((v, [from, to]) => swapRefs(v, from, to), r);
    return { id: String(value.id), household_id: state.household.id, kind: t, data: JSON.parse(encode(value)), created_at: value.created_at || new Date().toISOString() };
  });
  for (let i = 0; i < records.length; i += 200) {
    await q(client.from("records").upsert(records.slice(i, i + 200), { onConflict: "id", ignoreDuplicates: true }));
  }
  await loadAll();
  return records.length;
}
