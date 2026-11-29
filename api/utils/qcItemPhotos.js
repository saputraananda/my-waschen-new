/**
 * Foto Item ⇄ QC Frontliner = satu galeri per item (cara TAUTKAN, file tidak disalin).
 *
 * - Form QC Frontliner terisi otomatis dengan Foto Item nota; foto yang dipertahankan ikut
 *   dikirim ke Waschen Mobile sebagai bukti QC (tr_item_progress_photo).
 * - Foto baru QC Frontliner disimpan Waschen Mobile seperti biasa; galeri Foto Item cukup
 *   mencatat ALAMAT foto itu di server Mobile (tr_transaction_detail_photo.photo_url = URL absolut
 *   {WASCHEN_MOBILE_PUBLIC_URL}/uploads/assets/produksi/frontliner/...). Satu file, tidak dobel.
 * - Foto Item yang dibuang di form QC ikut dihapus dari galeri setelah QC tersimpan. Foto yang
 *   ditautkan ke Mobile hanya dihapus catatannya — file bukti QC di Mobile tetap ada.
 */
import fs from 'fs';
import path from 'path';
import { myWaschenPool } from '../db/pool.js';
import { loadItemPhotos, insertItemPhotos, MAX_ITEM_PHOTOS } from './itemPhotos.js';
import { resolveUploadUrlToAbsPath, safeUnlinkUploadUrl } from '../middleware/upload.js';

const query = (sql, params) => myWaschenPool.query(sql, params);

const EXT_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const isAbsoluteUrl = (u) => /^https?:\/\//i.test(String(u || ''));

/** Alamat publik Waschen Mobile (dibuka browser). Fallback alamat API Mobile. */
export function mobilePublicBase() {
  return String(process.env.WASCHEN_MOBILE_PUBLIC_URL || process.env.WASCHEN_MOBILE_API_URL || 'http://127.0.0.1:9001')
    .replace(/\/+$/, '');
}

/** Path foto produksi di Mobile (/uploads/assets/produksi/...) → URL absolut untuk Foto Item. */
export function mobilePhotoUrl(photoPath) {
  const p = String(photoPath || '').trim();
  if (!p) return null;
  if (isAbsoluteUrl(p)) return p;
  return `${mobilePublicBase()}${p.startsWith('/') ? '' : '/'}${p}`;
}

/** Daftar id dari body (JSON array / "1,2,3"). */
export function parseIdList(raw) {
  if (raw == null || raw === '') return [];
  let list = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      list = raw.split(',');
    }
  }
  return (Array.isArray(list) ? list : [list]).map((v) => String(v).trim()).filter(Boolean);
}

/** Item + galeri Foto Item-nya. null bila item tidak ada. */
export async function getItemGallery(detailId) {
  const [[detail]] = await query(
    `SELECT d.id, d.transaction_id, d.photo_url, t.outlet_id
     FROM tr_transaction_detail d
     JOIN tr_transaction t ON t.id = d.transaction_id
     WHERE d.id = ? LIMIT 1`,
    [detailId]
  );
  if (!detail) return null;
  const byDetail = await loadItemPhotos(query, [detail]);
  return { detail, photos: byDetail[detail.id] || [] };
}

/**
 * File Foto Item yang dipertahankan di form QC → buffer untuk diteruskan ke Waschen Mobile.
 * Foto di disk POS dibaca langsung; foto yang ditautkan ke Mobile diunduh lewat HTTP.
 */
export async function readGalleryFiles(gallery, keepIds) {
  const keep = new Set(keepIds.map(String));
  const files = [];
  for (const p of gallery.photos) {
    if (!keep.has(String(p.id))) continue;
    try {
      if (isAbsoluteUrl(p.photo_url)) {
        const res = await fetch(p.photo_url, { signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const name = path.posix.basename(new URL(p.photo_url).pathname) || 'foto-item.jpg';
        const type = String(res.headers.get('content-type') || '').split(';')[0];
        files.push({
          buffer: Buffer.from(await res.arrayBuffer()),
          originalname: name,
          mimetype: /^image\//.test(type) ? type : (EXT_MIME[path.extname(name).toLowerCase()] || 'image/jpeg')
        });
        continue;
      }
      const abs = resolveUploadUrlToAbsPath(p.photo_url);
      if (!abs) continue;
      files.push({
        buffer: await fs.promises.readFile(abs),
        originalname: path.basename(abs),
        mimetype: EXT_MIME[path.extname(abs).toLowerCase()] || 'image/jpeg'
      });
    } catch (err) {
      console.warn('[qc-item-photo] Foto Item tidak terbaca, dilewati:', p.photo_url, err?.code || err?.message);
    }
  }
  return files;
}

/**
 * Tautkan foto baru QC Frontliner (path di server Mobile) ke galeri Foto Item (maks MAX_ITEM_PHOTOS).
 * @returns {{added:number, skipped:number}}
 */
export async function addQcLinksToGallery(gallery, photoPaths, uploadedBy) {
  const urls = (photoPaths || []).map(mobilePhotoUrl).filter(Boolean)
    .filter((u) => !gallery.photos.some((p) => p.photo_url === u));
  if (!urls.length) return { added: 0, skipped: 0 };
  const room = Math.max(0, MAX_ITEM_PHOTOS - gallery.photos.length);
  const take = urls.slice(0, room);
  const skipped = urls.length - take.length;
  if (!take.length) return { added: 0, skipped };

  const { detail } = gallery;
  const saved = await insertItemPhotos(myWaschenPool, {
    transactionId: detail.transaction_id,
    detailId: detail.id,
    urls: take,
    uploadedBy
  });
  if (!detail.photo_url) {
    await query('UPDATE tr_transaction_detail SET photo_url = ? WHERE id = ?', [take[0], detail.id]);
    detail.photo_url = take[0];
  }
  return saved ? { added: take.length, skipped } : { added: 1, skipped: skipped + take.length - 1 };
}

/** Hapus Foto Item (sama seperti hapus di Detail Transaksi; sampul pindah ke foto berikutnya). */
export async function removeGalleryPhotos(gallery, ids) {
  const wanted = new Set(ids.map(String).filter((id) => /^\d+$/.test(id)));
  const targets = gallery.photos.filter((p) => wanted.has(String(p.id)));
  if (!targets.length) return 0;

  const { detail } = gallery;
  await query('DELETE FROM tr_transaction_detail_photo WHERE id IN (?) AND transaction_detail_id = ?', [
    targets.map((p) => p.id),
    detail.id
  ]);
  if (targets.some((p) => p.photo_url === detail.photo_url)) {
    const [[next]] = await query(
      'SELECT photo_url FROM tr_transaction_detail_photo WHERE transaction_detail_id = ? ORDER BY id ASC LIMIT 1',
      [detail.id]
    );
    await query('UPDATE tr_transaction_detail SET photo_url = ? WHERE id = ?', [next?.photo_url || null, detail.id]);
    detail.photo_url = next?.photo_url || null;
  }
  for (const p of targets) {
    // Foto tautan ke Mobile = bukti QC: jangan hapus filenya
    if (isAbsoluteUrl(p.photo_url)) continue;
    const [[used]] = await query('SELECT COUNT(*) AS n FROM tr_transaction_detail_photo WHERE photo_url = ?', [p.photo_url]);
    if (!Number(used.n)) await safeUnlinkUploadUrl(p.photo_url);
  }
  return targets.length;
}
