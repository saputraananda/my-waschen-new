/**
 * POST /api/internal/qc-item-photos — dipanggil server Waschen Mobile setelah QC Frontliner
 * dari aplikasi Mobile tersimpan: foto baru DITAUTKAN ke galeri Foto Item (body JSON
 * photo_paths = path foto di server Mobile, file tidak disalin), Foto Item yang dibuang di form
 * QC ikut dihapus (lihat utils/qcItemPhotos.js).
 *
 * Auth: header X-Realtime-Secret = WASCHEN_MOBILE_REALTIME_SECRET (secret yang sama dipakai
 * POS saat meneruskan QC ke Mobile).
 */
import crypto from 'crypto';
import express from 'express';
import { emitDashboardRefresh } from '../socket.js';
import { parseIdList, getItemGallery, addQcLinksToGallery, removeGalleryPhotos } from '../utils/qcItemPhotos.js';

const router = express.Router();

function secretOk(headerValue) {
  const expected = process.env.WASCHEN_MOBILE_REALTIME_SECRET || '';
  const got = String(headerValue || '');
  if (expected.length < 16 || expected.length !== got.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(got));
}

router.post('/', (req, res, next) => {
  if (!secretOk(req.headers['x-realtime-secret'])) {
    return res.status(401).json({ success: false, message: 'Tidak diizinkan' });
  }
  return next();
}, async (req, res) => {
  try {
    const detailId = Number(req.body?.transaction_detail_id);
    if (!detailId) return res.status(422).json({ success: false, message: 'Item tidak valid' });
    const gallery = await getItemGallery(detailId);
    if (!gallery) return res.status(404).json({ success: false, message: 'Item tidak ditemukan' });

    const removeIds = parseIdList(req.body?.removed_item_photo_ids);
    const removed = await removeGalleryPhotos(gallery, removeIds);
    if (removed) gallery.photos = gallery.photos.filter((p) => !removeIds.includes(String(p.id)));
    // Hanya path foto produksi Mobile yang boleh ditautkan
    const paths = (Array.isArray(req.body?.photo_paths) ? req.body.photo_paths : [])
      .map((p) => String(p || ''))
      .filter((p) => /^\/uploads\/assets\/produksi\/[a-z]+\/[A-Za-z0-9._-]+$/.test(p));
    const sync = await addQcLinksToGallery(gallery, paths, Number(req.body?.uploaded_by) || null);

    if (sync.added || removed) {
      emitDashboardRefresh('transaction:updated', {
        outletId: gallery.detail.outlet_id,
        transactionId: gallery.detail.transaction_id
      });
    }
    return res.json({ success: true, data: { added: sync.added, skipped: sync.skipped, removed } });
  } catch (error) {
    console.error('qcItemPhotoInternal:', error);
    return res.status(500).json({ success: false, message: 'Gagal memperbarui Foto Item' });
  }
});

export default router;
