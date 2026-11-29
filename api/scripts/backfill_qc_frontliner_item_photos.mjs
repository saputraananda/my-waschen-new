/**
 * Backfill: foto QC Frontliner LAMA dicatat ke galeri Foto Item nota (tr_transaction_detail_photo)
 * dengan cara TAUTKAN — file tidak disalin, Foto Item menyimpan alamat foto di server Waschen Mobile:
 *   {mobile-url}/uploads/assets/produksi/frontliner/<nama file>
 *
 * Aturan sama dengan fitur baru: maks 10 foto per item, foto pertama jadi sampul bila item belum
 * punya sampul, foto yang sudah tercatat dilewati (aman dijalankan ulang). Foto QC yang sudah punya
 * salinan otomatis versi lama (qc_frontliner_*, ±5 menit dari waktu QC) juga dilewati supaya tidak dobel.
 * Hanya foto yang bisa dibuka di server Mobile (dicek lewat HTTP) yang dicatat.
 * Setiap run (bukan --dry) menulis log + SQL pembatalan ke my-waschen-new/backup_prod/.
 *
 * Pakai (dari folder my-waschen-new):
 *   node api/scripts/backfill_qc_frontliner_item_photos.mjs <nama_db> --mobile-url=<alamat publik Waschen Mobile> [--dry]
 *   contoh dev : ... myWaschen --mobile-url=http://127.0.0.1:9001 --dry
 *   contoh prod: ... myWaschen_prod --mobile-url=https://app.mywaschen.com --dry
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';

const DB = process.argv[2];
const DRY = process.argv.includes('--dry');
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=');
const MOBILE_URL = arg('mobile-url').replace(/\/+$/, '');
const MAX_ITEM_PHOTOS = 10;

if (!DB || !MOBILE_URL) {
  console.error('Pakai: node api/scripts/backfill_qc_frontliner_item_photos.mjs <nama_db> --mobile-url=<alamat publik Waschen Mobile> [--dry]');
  process.exit(1);
}

const E = process.env;
const c = await mysql.createConnection({
  host: E.DB_HOST_MY_WASCHEN, user: E.DB_USER_MY_WASCHEN, password: E.DB_PASS_MY_WASCHEN,
  port: E.DB_PORT_MY_WASCHEN, database: DB, dateStrings: true
});

/** Foto bisa dibuka di server Mobile? (HEAD, fallback GET). */
async function reachable(url) {
  try {
    let res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
    if (res.status === 405) res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    return res.ok && /^image\//i.test(String(res.headers.get('content-type') || ''));
  } catch {
    return false;
  }
}

/** Jalankan fn untuk tiap elemen, maksimal `n` sekaligus. */
async function pool(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); }
  }));
  return out;
}

const toMs = (v) => new Date(String(v).replace(' ', 'T')).getTime();

try {
  const [photos] = await c.query(
    `SELECT f.id AS qc_photo_id, f.photo_path, p.transaction_detail_id AS detail_id,
            d.transaction_id, d.photo_url AS cover_url, f.created_at
     FROM tr_item_progress_photo f
     JOIN tr_item_progress p ON p.id = f.progress_id
     JOIN tr_transaction_detail d ON d.id = p.transaction_detail_id
     WHERE p.stage = 'frontliner'
     ORDER BY p.transaction_detail_id ASC, f.id ASC`
  );
  console.log(`${DRY ? '[DRY] ' : ''}DB ${DB} · Mobile ${MOBILE_URL} · foto QC Frontliner: ${photos.length}`);
  if (!photos.length) process.exit(0);

  const detailIds = [...new Set(photos.map((r) => r.detail_id))];
  const [existing] = await c.query(
    'SELECT transaction_detail_id, photo_url, created_at FROM tr_transaction_detail_photo WHERE transaction_detail_id IN (?)',
    [detailIds]
  );
  const gallery = new Map();
  const autoCopies = new Map(); // salinan otomatis versi lama (qc_frontliner_*)
  for (const r of existing) {
    if (!gallery.has(r.transaction_detail_id)) gallery.set(r.transaction_detail_id, new Set());
    gallery.get(r.transaction_detail_id).add(r.photo_url);
    if (/qc_frontliner_/.test(String(r.photo_url))) {
      if (!autoCopies.has(r.transaction_detail_id)) autoCopies.set(r.transaction_detail_id, []);
      autoCopies.get(r.transaction_detail_id).push(toMs(r.created_at));
    }
  }
  const hasAutoCopy = (r) => (autoCopies.get(r.detail_id) || []).some((t) => Math.abs(t - toMs(r.created_at)) <= 5 * 60 * 1000);

  const candidates = photos
    .filter((r) => /^\/uploads\/assets\/produksi\/frontliner\/[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/i.test(String(r.photo_path || '')))
    .map((r) => ({ ...r, url: `${MOBILE_URL}${r.photo_path}` }));
  // Sudah tertaut (URL sama / path sama dengan alamat Mobile lain)
  const linked = (r) => [...(gallery.get(r.detail_id) || [])].some((u) => u === r.url || String(u).endsWith(r.photo_path));
  const alreadyLinked = candidates.filter(linked);
  const autoCopied = candidates.filter((r) => !linked(r) && hasAutoCopy(r));
  const todo = candidates.filter((r) => !linked(r) && !hasAutoCopy(r));

  const ok = await pool(todo, 8, (r) => reachable(r.url));
  const missing = todo.filter((_, i) => !ok[i]);
  const ready = todo.filter((_, i) => ok[i]);

  const inserts = [];
  const skippedFull = [];
  const count = new Map(detailIds.map((id) => [id, gallery.get(id)?.size || 0]));
  for (const r of ready) {
    if (count.get(r.detail_id) >= MAX_ITEM_PHOTOS) { skippedFull.push(r); continue; }
    count.set(r.detail_id, count.get(r.detail_id) + 1);
    inserts.push(r);
  }
  const coverByDetail = new Map();
  for (const r of inserts) if (!r.cover_url && !coverByDetail.has(r.detail_id)) coverByDetail.set(r.detail_id, r.url);

  console.log(`- sudah tertaut sebelumnya   : ${alreadyLinked.length}`);
  console.log(`- sudah disalin versi lama   : ${autoCopied.length}  (dilewati)`);
  console.log(`- foto tidak bisa dibuka     : ${missing.length}${missing.length ? '  (file tidak ada di server Mobile / alamat salah)' : ''}`);
  console.log(`- dilewati (item sudah 10)   : ${skippedFull.length}`);
  console.log(`- akan ditautkan             : ${inserts.length} foto untuk ${new Set(inserts.map((r) => r.detail_id)).size} item`);
  console.log(`- sampul baru (item kosong)  : ${coverByDetail.size}`);
  if (missing.length) console.log('  contoh:', missing.slice(0, 3).map((r) => r.url).join('  '));

  if (DRY || !inserts.length) {
    console.log(DRY ? '[DRY] Tidak ada yang diubah.' : 'Tidak ada yang perlu ditautkan.');
    process.exit(0);
  }

  await c.beginTransaction();
  const insertedIds = [];
  for (const r of inserts) {
    const [res] = await c.query(
      `INSERT INTO tr_transaction_detail_photo (transaction_id, transaction_detail_id, photo_url, uploaded_by, created_at)
       VALUES (?, ?, ?, NULL, ?)`,
      [r.transaction_id, r.detail_id, r.url, r.created_at]
    );
    insertedIds.push(res.insertId);
  }
  const covers = [];
  for (const [detailId, url] of coverByDetail) {
    const [res] = await c.query('UPDATE tr_transaction_detail SET photo_url = ? WHERE id = ? AND photo_url IS NULL', [url, detailId]);
    if (res.affectedRows) covers.push({ detailId, url });
  }
  await c.commit();

  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  const dir = path.resolve('backup_prod');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${DB}_backfill_qc_item_photo_${ts}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ db: DB, mobileUrl: MOBILE_URL, insertedIds, covers, inserts }, null, 1));
  const rollback = [
    `-- Batalkan backfill tautan foto QC Frontliner -> Foto Item (${DB}, ${ts}). File di Mobile tidak tersentuh.`,
    `DELETE FROM tr_transaction_detail_photo WHERE id IN (${insertedIds.join(',')});`,
    ...covers.map((cv) => `UPDATE tr_transaction_detail SET photo_url = NULL WHERE id = ${Number(cv.detailId)} AND photo_url = ${mysql.escape(cv.url)};`)
  ].join('\n');
  fs.writeFileSync(`${base}_rollback.sql`, `${rollback}\n`);
  console.log(`Selesai: ${insertedIds.length} foto ditautkan, ${covers.length} sampul diisi.`);
  console.log(`Log      : ${base}.json`);
  console.log(`Rollback : ${base}_rollback.sql`);
} catch (err) {
  try { await c.rollback(); } catch { /* abaikan */ }
  console.error('GAGAL:', err.message);
  process.exitCode = 1;
} finally {
  await c.end();
}
