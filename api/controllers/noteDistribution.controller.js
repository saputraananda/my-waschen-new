import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import { notaSearchPatterns } from '../utils/notaSearch.js';
import { mainPool, myWaschenPool } from '../db/pool.js';
import { emitDashboardRefresh } from '../socket.js';
import { consumeServiceBom, reverseServiceBomUsage } from '../utils/inventoryStock.js';
import { getBaseUploadDir, buildUploadPublicUrl } from '../middleware/upload.js';
import { refreshHeaderWorkPercentage } from '../utils/workStatus.js';
import { cleanPin, findEmployeeIdByPin } from '../utils/employeePin.js';

/** Persentase pengerjaan nota dihitung ulang setelah status item berubah. */
const recalcWorkPercent = (conn, transactionId) => refreshHeaderWorkPercentage(conn, transactionId);

/**
 * Distribusi Nota (dua arah, 2026-12-24) — menggantikan Distribusi Drop Point.
 *
 * - SEMUA outlet boleh membagi item notanya ke outlet aktif lain. Outlet pemegang item =
 *   d.production_outlet_id, atau outlet nota (t.outlet_id) bila NULL.
 * - Kirim: production_outlet_id langsung diisi tujuan (item langsung muncul di antrean outlet
 *   tujuan) + baris tr_item_distribution status 'Dikirim'. Pengirim boleh membatalkan selama
 *   belum diterima; setelah diterima terkunci untuk pengirim.
 * - Terima (wajib) di outlet tujuan, disertai QC Penerimaan:
 *     · item belum QC Frontliner (Antrean) → QC Penerimaan = QC Frontliner (dikirim ke Waschen
 *       Mobile lewat /api/qc/submit oleh layar, lalu dicatat di sini dengan progress_id);
 *     · sudah QC Frontliner, belum dicuci → QC Penerimaan dicatat di tabel ini (kg, plastik, foto);
 *     · sudah dicuci / tahap berikutnya → langsung diterima ('dilewati').
 *   Temuan → item di-hold (d.is_on_hold = 1, tanpa baris hold tr_item_progress; Waschen Mobile
 *   menolak QC selama hold) sampai outlet pengirim memilih Lanjutkan / Tarik kembali.
 * - Penerima boleh meneruskan ke outlet lain; setiap perpindahan tercatat (riwayat).
 * - Selesai packing di outlet pengerja (Ambil di Outlet, outlet ≠ outlet nota) → item "siap kembali"
 *   (READY_RETURN_SQL, tanpa baris baru). Baru tercatat Dikirim (purpose 'kembali') saat frontliner /
 *   kurir membawanya: POST /return dengan PIN pembawa. Outlet nota Terima + QC Akhir. Customer boleh
 *   juga mengambil langsung di outlet pengerja (frontliner menyelesaikan nota di halaman detail).
 * - Outlet pengerja lupa "Siap Diambil": outlet nota tetap bisa Terima + QC Akhir langsung (item tampil
 *   di Terima sebagai "Belum diserahkan"). Baris 'kembali' dibuat saat Terima itu, carried_by NULL
 *   = diambil langsung outlet nota (Siap Diambil biasa selalu ada PIN pembawa).
 *   Item yang BELUM selesai packing di outlet pengerja ikut muncul saat outlet nota mencari / scan
 *   notanya; saat Terima, tahap yang belum dikerjakan dicatat 'skipped' (Dilewati, seperti QC lompat
 *   tahap di Waschen Mobile) lalu item jadi Siap Diambil / Siap Diantar dan QC Akhir berjalan biasa.
 *
 * Stok BOM: log Usage pindah dari outlet lama ke outlet baru tepat per item (sama seperti dulu).
 */

const CLOSED_STATUSES = ['Selesai', 'Dibatalkan', 'Sedang Diantar'];
const MAX_PHOTOS = 10;
const RECEIVE_SUBDIR = 'assets/distribution-receive';

/** SQL: progres produksi selain QC awal (frontliner) — item sudah dicuci / diproses lanjut. */
const STARTED_PROGRESS_SQL = `(SELECT COUNT(*) FROM tr_item_progress p
  WHERE p.transaction_detail_id = d.id AND p.stage <> 'frontliner' AND p.status <> 'cancelled')`;
/** SQL: QC Frontliner sudah tercatat. */
const FRONTLINER_DONE_SQL = `(SELECT COUNT(*) FROM tr_item_progress p
  WHERE p.transaction_detail_id = d.id AND p.stage = 'frontliner' AND p.status IN ('done','hold'))`;
/**
 * SQL: outlet pemegang item sekarang. Kiriman 'kembali' (setelah QC Packing) tidak mengubah
 * production_outlet_id (tetap outlet pengerja) → pemegangnya outlet tujuan kiriman itu (outlet nota).
 * Butuh join `ld` = baris distribusi terbaru item.
 */
const HOLDER_SQL = `(CASE WHEN ld.purpose = 'kembali' AND ld.status IN ('Dikirim','Diterima') THEN ld.to_outlet_id
  ELSE COALESCE(d.production_outlet_id, t.outlet_id) END)`;
const holderOf = (it) => (it.last_purpose === 'kembali' && ['Dikirim', 'Diterima'].includes(it.last_status)
  ? Number(it.last_to)
  : Number(it.production_outlet_id ?? it.outlet_id));
/** SQL: id baris distribusi terbaru item. */
const LATEST_DIST_SQL = '(SELECT MAX(x.id) FROM tr_item_distribution x WHERE x.transaction_detail_id = d.id)';
/**
 * SQL: item selesai packing di outlet pengerja, menunggu dibawa kembali ke outlet nota.
 * Delivery (Siap Diantar) ikut sebagai pilihan: kurir boleh langsung antar ke customer (item keluar
 * dari daftar saat Sedang Diantar) atau bawa dulu ke outlet nota.
 * Data lama (baris 'otomatis' hasil migrasi) yang packing-nya selesai SEBELUM migrasi dianggap
 * sudah beres, tidak ikut. Packing sesudah migrasi tetap ikut.
 * Butuh join `ld`, `t`, `d`. Parameter: outlet pemegang (1×).
 */
const READY_RETURN_SQL = `(${HOLDER_SQL} = ? AND ${HOLDER_SQL} <> t.outlet_id
  AND d.item_work_status IN ('Siap Diambil', 'Siap Diantar')
  AND COALESCE(ld.status, '') <> 'Dikirim' AND COALESCE(d.is_on_hold, 0) = 0
  AND NOT (ld.receive_mode = 'otomatis' AND EXISTS (SELECT 1 FROM tr_item_progress pk
    WHERE pk.transaction_detail_id = d.id AND pk.stage = 'packing' AND pk.status IN ('done','skipped')
      AND pk.created_at < ld.created_at)))`;

/** READY_RETURN_SQL dengan pemegang = outlet pengerja item (dipakai outlet nota untuk ambil langsung). */
const PULL_READY_SQL = READY_RETURN_SQL.replace('?', 'd.production_outlet_id');
if (PULL_READY_SQL.includes('?')) throw new Error('PULL_READY_SQL: parameter tak terduga');
/** Item nota outlet ini yang selesai packing di outlet lain tapi belum diserahkan ("Siap Diambil"). Param: outlet nota. */
const PULL_WHERE_SQL = `t.outlet_id = ? AND d.is_production = 1 AND COALESCE(t.is_delete_requested, 0) = 0
  AND d.production_outlet_id IS NOT NULL AND d.production_outlet_id <> t.outlet_id
  AND d.item_work_status IN ('Siap Diambil', 'Siap Diantar') AND ${PULL_READY_SQL}`;

/** Item nota outlet ini yang masih dikerjakan outlet lain (belum packing). Param: outlet nota. */
const PULL_SKIP_WHERE_SQL = `t.outlet_id = ? AND d.is_production = 1 AND COALESCE(t.is_delete_requested, 0) = 0
  AND d.production_outlet_id IS NOT NULL AND d.production_outlet_id <> t.outlet_id
  AND d.item_work_status IN ('Antrean', 'Pencucian', 'Penyetrikaan', 'Pengemasan')
  AND COALESCE(d.is_on_hold, 0) = 0 AND COALESCE(d.is_cleanox, 0) = 0
  AND COALESCE(ld.status, '') <> 'Dikirim' AND ${HOLDER_SQL} <> t.outlet_id`;

/** Alur tahap produksi (sama dengan QC lompat tahap Waschen Mobile). */
const SKIP_FLOW = [
  { stage: 'frontliner', status: 'Antrean' },
  { stage: 'washing', status: 'Pencucian' },
  { stage: 'ironing', status: 'Penyetrikaan' },
  { stage: 'packing', status: 'Pengemasan' }
];
const SKIP_STAGE_LABEL = { frontliner: 'Frontliner', washing: 'Tim Cuci', ironing: 'Tim Setrika', packing: 'Tim Packing' };
/** Tahap dari posisi sekarang s/d packing; item tanpa setrika tidak pernah lewat Tim Setrika. */
const stagesToSkip = (it) => {
  const ci = SKIP_FLOW.findIndex((f) => f.status === it.item_work_status);
  if (ci < 0) return [];
  return SKIP_FLOW.slice(ci).map((f) => f.stage)
    .filter((st) => !(st === 'ironing' && Number(it.requires_ironing) === 0));
};

const toNum = (v) => (v == null || v === '' ? null : Number(v));
const parseJson = (raw, fallback) => {
  if (raw == null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return fallback; }
};

/* ───────────────────────── akses & identitas ───────────────────────── */

/**
 * Manajemen (company_id = 1): outlet dipilih di layar (query/body outletId).
 * Staf: outlet aktif di header POS (X-Active-Outlet-Id). Berlaku untuk semua outlet.
 */
export async function requireDistributionAccess(req, res, next) {
  try {
    const [rows] = await mainPool.query(
      `SELECT e.company_id, e.employee_id, e.full_name
       FROM users u
       LEFT JOIN mst_employee e ON LOWER(TRIM(e.email)) = LOWER(TRIM(u.email))
       WHERE u.id = ? LIMIT 1`,
      [req.auth?.userId]
    );
    const emp = rows[0] || {};
    const employeeId = Number(req.auth?.employeeId) || Number(emp.employee_id) || null;
    let name = String(emp.full_name || '').trim();
    if (employeeId) {
      const [role] = await myWaschenPool.query(
        'SELECT employee_name FROM mst_role WHERE employee_id = ? LIMIT 1', [employeeId]
      );
      name = String(role[0]?.employee_name || name || '').trim();
    }
    const isManagement = Number(emp.company_id) === 1;
    const outletId = isManagement
      ? Number(req.query.outletId) || null
      : Number(req.headers['x-active-outlet-id']) || null;
    req.dist = { isManagement, outletId, employeeId, employeeName: name || null };
    if (!isManagement && !outletId) {
      return res.status(403).json({ success: false, message: 'Pilih outlet di header POS terlebih dahulu.' });
    }
    if (outletId) {
      const [o] = await myWaschenPool.query('SELECT id, name FROM mst_outlet WHERE id = ? LIMIT 1', [outletId]);
      if (!o.length) return res.status(400).json({ success: false, message: 'Outlet tidak ditemukan.' });
      req.dist.outletName = o[0].name;
    }
    return next();
  } catch (error) {
    console.error('requireDistributionAccess:', error);
    return res.status(500).json({ success: false, message: 'Gagal memeriksa akses Distribusi Nota' });
  }
}

const needOutlet = (req, res) => {
  if (req.dist?.outletId) return false;
  res.status(400).json({ success: false, message: 'Pilih outlet terlebih dahulu.' });
  return true;
};

const refresh = (...ids) => {
  [...new Set(ids.map(Number).filter(Boolean))].forEach((outletId) =>
    emitDashboardRefresh('transaction:updated', { outletId }));
};

/** Pindahkan log BOM item dari outlet lama ke outlet baru (lineQty = qty item). */
/**
 * PIN wajib (Kirim / Terima / Serahkan): pemilik PIN = karyawan yang tercatat.
 * Gagal → respons sudah dikirim, kembalikan null. 403 (bukan 401): 401 = sesi habis (auto logout).
 */
async function pinActor(req, res, label) {
  const pin = cleanPin(req.body?.pin);
  if (pin.length !== 4) {
    res.status(400).json({ success: false, message: `Masukkan PIN 4 digit ${label}.` });
    return null;
  }
  const id = await findEmployeeIdByPin(pin);
  if (!id) {
    res.status(403).json({ success: false, message: 'PIN tidak dikenal.' });
    return null;
  }
  const [emp] = await mainPool.query('SELECT full_name FROM mst_employee WHERE employee_id = ? LIMIT 1', [id]);
  return { id, name: emp[0]?.full_name || `Karyawan #${id}` };
}

async function moveBom(conn, it, fromOutlet, toOutlet, employeeId) {
  if (Number(fromOutlet) === Number(toOutlet)) return;
  await reverseServiceBomUsage(conn, {
    outletId: fromOutlet, transactionId: it.transaction_id, detailId: it.id, serviceId: it.service_id, lineQty: it.qty
  });
  await consumeServiceBom(conn, {
    outletId: toOutlet, serviceId: it.service_id, lineQty: it.qty, employeeId,
    transactionId: it.transaction_id, orderNo: it.order_no, detailId: it.id
  });
}

/** production_outlet_id untuk outlet pemegang (NULL = outlet nota sendiri). */
const prodOutletFor = (holderOutletId, notaOutletId) =>
  Number(holderOutletId) === Number(notaOutletId) ? null : Number(holderOutletId);

/* ───────────────────────── daftar ───────────────────────── */

/** GET /outlets — outlet tujuan: semua outlet aktif selain outlet ini. */
export const getTargetOutlets = async (req, res) => {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT id, name, full_name FROM mst_outlet
       WHERE COALESCE(is_active, 0) = 1 AND id <> ?
       ORDER BY name ASC`,
      [req.dist.outletId || 0]
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error('getTargetOutlets:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat daftar outlet' });
  }
};

/** GET /counts — badge tab: menunggu diterima di outlet ini & menunggu konfirmasi outlet ini. */
export const getCounts = async (req, res) => {
  try {
    if (needOutlet(req, res)) return;
    const [[r]] = await myWaschenPool.query(
      `SELECT
         (SELECT COUNT(*) FROM tr_item_distribution WHERE to_outlet_id = ? AND status = 'Dikirim') AS incoming,
         (SELECT COUNT(*) FROM tr_transaction_detail d
            JOIN tr_transaction t ON t.id = d.transaction_id
            LEFT JOIN tr_item_distribution ld ON ld.id = ${LATEST_DIST_SQL}
          WHERE ${PULL_WHERE_SQL}) AS pull,
         (SELECT COUNT(*) FROM tr_item_distribution WHERE from_outlet_id = ? AND hold_status = 'menunggu') AS confirm,
         (SELECT COUNT(*) FROM tr_transaction_detail d
            JOIN tr_transaction t ON t.id = d.transaction_id
            ${LATEST_DIST_JOIN}
          WHERE d.is_production = 1 AND COALESCE(t.is_delete_requested, 0) = 0
            AND d.production_outlet_id = ? AND d.item_work_status IN ('Siap Diambil', 'Siap Diantar') AND ${READY_RETURN_SQL}) AS ready_return`,
      [req.dist.outletId, req.dist.outletId, req.dist.outletId, req.dist.outletId, req.dist.outletId]
    );
    return res.json({ success: true, data: {
      incoming: (Number(r.incoming) || 0) + (Number(r.pull) || 0), confirm: Number(r.confirm) || 0, ready_return: Number(r.ready_return) || 0
    } });
  } catch (error) {
    console.error('getCounts:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat jumlah' });
  }
};

/**
 * SQL: kandidat item untuk outlet X (semua lewat indeks): nota outlet X, dikerjakan di X, atau pernah
 * dikirim dari/ke X. Pemegang item selalu salah satu dari ini, jadi daftar tidak perlu memindai semua
 * item terbuka semua outlet. Parameter: X (4×).
 */
const CANDIDATE_SQL = `(
  SELECT d1.id FROM tr_transaction t1 JOIN tr_transaction_detail d1 ON d1.transaction_id = t1.id
   WHERE t1.outlet_id = ? AND d1.is_production = 1 AND d1.item_work_status NOT IN ('Dibatalkan','Selesai')
  UNION
  SELECT d2.id FROM tr_transaction_detail d2
   WHERE d2.production_outlet_id = ? AND d2.is_production = 1 AND d2.item_work_status NOT IN ('Dibatalkan','Selesai')
  UNION
  SELECT x.transaction_detail_id FROM tr_item_distribution x WHERE x.to_outlet_id = ?
  UNION
  SELECT x.transaction_detail_id FROM tr_item_distribution x WHERE x.from_outlet_id = ?
)`;
/** SQL: baris distribusi terbaru per item, sekali hitung (pengganti subquery per baris). */
const LATEST_DIST_JOIN = `LEFT JOIN (SELECT transaction_detail_id, MAX(id) AS id FROM tr_item_distribution
  GROUP BY transaction_detail_id) lx ON lx.transaction_detail_id = d.id
  LEFT JOIN tr_item_distribution ld ON ld.id = lx.id`;

const DIST_COLS_SQL = `
  ld.id AS dist_id, ld.status AS dist_status, ld.from_outlet_id, fo.name AS from_outlet_name,
  ld.to_outlet_id, tto.name AS to_outlet_name, ld.sent_at, ld.sent_by_name,
  ld.received_at, ld.received_by_name, ld.receive_mode, ld.hold_status, ld.purpose, ld.carried_by_name`;

/**
 * GET /items?filter=unassigned|assigned|all&search=
 * Item produksi yang dipegang outlet ini, nota outlet ini, atau yang dikirim outlet ini dan belum selesai.
 */
export const getItems = async (req, res) => {
  try {
    if (needOutlet(req, res)) return;
    const X = req.dist.outletId;
    const filter = ['unassigned', 'assigned', 'all', 'ready'].includes(req.query.filter) ? req.query.filter : 'unassigned';
    const search = String(req.query.search || '').trim().slice(0, 40);

    let where = `d.is_production = 1 AND d.item_work_status NOT IN ('Dibatalkan','Selesai')
      AND COALESCE(t.is_delete_requested, 0) = 0`;
    const params = [];
    if (filter === 'unassigned') {
      // Item siap kembali ke outlet nota tidak di sini, tampil di tab Siap Kembali
      where += ` AND ${HOLDER_SQL} = ? AND COALESCE(ld.status, '') <> 'Dikirim' AND NOT ${READY_RETURN_SQL}`;
      params.push(X, X);
    } else if (filter === 'ready') {
      where += ` AND ${READY_RETURN_SQL}`;
      params.push(X);
    } else if (filter === 'assigned') {
      where += ` AND ld.from_outlet_id = ? AND (ld.status IN ('Dikirim','Diterima'))`;
      params.push(X);
    } else {
      where += ` AND (${HOLDER_SQL} = ? OR t.outlet_id = ? OR ld.from_outlet_id = ?)`;
      params.push(X, X, X);
    }
    if (search) {
      where += ' AND (t.order_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)';
      const sp = notaSearchPatterns(search);
      params.push(sp.nota, sp.text, sp.phone);
    }

    // Tahap 1: cari id item saja (join ringan) supaya tidak menghitung kolom lengkap untuk ribuan item
    const [idRows] = await myWaschenPool.query(
      `SELECT d.id
       FROM ${CANDIDATE_SQL} cand
       JOIN tr_transaction_detail d ON d.id = cand.id
       JOIN tr_transaction t ON t.id = d.transaction_id
       ${search ? 'LEFT JOIN mst_customer c ON c.id = t.customer_id' : ''}
       ${LATEST_DIST_JOIN}
       WHERE ${where}
       ORDER BY t.order_date DESC, d.id ASC
       LIMIT 500`,
      [X, X, X, X, ...params]
    );
    const ids = idRows.map((r) => r.id);
    if (!ids.length) return res.json({ success: true, data: [] });

    // Tahap 2: detail lengkap hanya untuk item terpilih
    const [rows] = await myWaschenPool.query(
      `SELECT d.id, d.transaction_id, t.order_no, t.order_date, t.payment_status, t.outlet_id AS nota_outlet_id,
              nto.name AS nota_outlet_name,
              c.name AS customer_name, c.phone AS customer_phone,
              COALESCE(NULLIF(TRIM(c.full_address), ''), NULLIF(TRIM(c.address), '')) AS customer_address,
              d.service_name, d.qty, d.unit, d.item_work_status, d.is_on_hold, d.fulfillment_type,
              d.production_outlet_id, ${HOLDER_SQL} AS holder_outlet_id, ho.name AS holder_outlet_name,
              ${READY_RETURN_SQL} AS ready_return_flag,
              ${DIST_COLS_SQL}
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       LEFT JOIN mst_outlet nto ON nto.id = t.outlet_id
       LEFT JOIN tr_item_distribution ld ON ld.id = ${LATEST_DIST_SQL}
       LEFT JOIN mst_outlet ho ON ho.id = ${HOLDER_SQL}
       LEFT JOIN mst_customer c ON c.id = t.customer_id
       LEFT JOIN mst_outlet fo ON fo.id = ld.from_outlet_id
       LEFT JOIN mst_outlet tto ON tto.id = ld.to_outlet_id
       WHERE d.id IN (?)
       ORDER BY t.order_date DESC, d.id ASC`,
      [X, ids]
    );

    const data = rows.map((r) => {
      const pending = r.dist_status === 'Dikirim';
      const waitingConfirm = r.hold_status === 'menunggu';
      const holderIsMe = Number(r.holder_outlet_id) === Number(X);
      const readyReturn = Number(r.ready_return_flag) === 1;
      // Item siap kembali dibawa lewat bagian "Siap kembali" (PIN pembawa), bukan kirim biasa
      const canSend = holderIsMe && !readyReturn && !pending && Number(r.is_on_hold) !== 1
        && !CLOSED_STATUSES.includes(r.item_work_status);
      return {
        ...r,
        ready_return_flag: undefined,
        ready_return: readyReturn,
        pending,
        waiting_confirm: waitingConfirm,
        can_send: canSend,
        // Kiriman otomatis (kembali) & perbaikan tidak dibatalkan manual
        can_cancel: pending && r.purpose === 'produksi' && Number(r.from_outlet_id) === Number(X),
        locked: !canSend
      };
    });
    return res.json({ success: true, data });
  } catch (error) {
    console.error('getItems:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat item', error: error.message });
  }
};

const RECEIVE_ROW_SQL = `
  SELECT ds.*, fo.name AS from_outlet_name, tto.name AS to_outlet_name,
         d.service_name, d.qty, d.unit, d.item_work_status, d.is_on_hold, d.has_finding, d.finding_note,
         d.requires_ironing, d.is_cleanox, d.fulfillment_type, d.brand, d.color, d.condition_notes,
         d.production_outlet_id, d.service_id,
         t.order_no, t.order_date, t.outlet_id AS nota_outlet_id, nto.name AS nota_outlet_name,
         c.name AS customer_name, c.phone AS customer_phone,
         COALESCE(NULLIF(TRIM(c.full_address), ''), NULLIF(TRIM(c.address), '')) AS customer_address,
         cat.code AS category_code,
         ${STARTED_PROGRESS_SQL} AS progress_started,
         ${FRONTLINER_DONE_SQL} AS frontliner_done
  FROM tr_item_distribution ds
  JOIN tr_transaction_detail d ON d.id = ds.transaction_detail_id
  JOIN tr_transaction t ON t.id = d.transaction_id
  LEFT JOIN mst_outlet nto ON nto.id = t.outlet_id
  LEFT JOIN mst_outlet fo ON fo.id = ds.from_outlet_id
  LEFT JOIN mst_outlet tto ON tto.id = ds.to_outlet_id
  LEFT JOIN mst_customer c ON c.id = t.customer_id
  LEFT JOIN mst_service s ON s.id = d.service_id
  LEFT JOIN mst_service_category cat ON cat.id = s.category_id`;

const isKiloanRow = (r) => r.category_code === 'KILOAN' || String(r.unit || '').toLowerCase() === 'kg';

/** Jenis QC Penerimaan yang berlaku untuk item saat ini. */
const receiveKind = (r) => {
  if (r.purpose === 'kembali') return 'akhir';
  if (Number(r.progress_started) > 0 || !['Antrean', 'Pencucian'].includes(r.item_work_status)) return 'dilewati';
  if (r.item_work_status === 'Antrean' && Number(r.frontliner_done) === 0) return 'frontliner';
  return 'qc';
};

const mapDistRow = (r) => ({
  ...r,
  kiloan: isKiloanRow(r),
  receive_kind: r.status === 'Dikirim' ? receiveKind(r) : r.receive_mode,
  bags: parseJson(r.bags_json, []),
  kg_items: parseJson(r.kg_items_json, []),
  photos: parseJson(r.photos_json, []),
  bags_json: undefined,
  kg_items_json: undefined,
  photos_json: undefined
});

/**
 * Baris "Belum diserahkan": bentuk sama dengan baris kiriman (RECEIVE_ROW_SQL) supaya layar Terima
 * memakai alur QC Akhir yang sama. id = 'pull-<detailId>', pull = 1.
 */
const PULL_ROW_SQL = `
  SELECT CONCAT('pull-', d.id) AS id, d.id AS transaction_detail_id, d.transaction_id,
         d.production_outlet_id AS from_outlet_id, t.outlet_id AS to_outlet_id,
         'Dikirim' AS status, 'kembali' AS purpose, d.item_work_status AS item_status_at_send,
         NULL AS sent_by, NULL AS sent_by_name, COALESCE(d.item_completed_at, ld.received_at, t.order_date) AS sent_at,
         NULL AS carried_by, NULL AS carried_by_name, NULL AS received_at, NULL AS receive_mode,
         NULL AS bags_json, NULL AS kg_items_json, NULL AS photos_json, NULL AS hold_status, 1 AS pull,
         fo.name AS from_outlet_name, nto.name AS to_outlet_name,
         d.service_name, d.qty, d.unit, d.item_work_status, d.is_on_hold, d.has_finding, d.finding_note,
         d.requires_ironing, d.is_cleanox, d.fulfillment_type, d.brand, d.color, d.condition_notes,
         d.production_outlet_id, d.service_id,
         t.order_no, t.order_date, t.outlet_id AS nota_outlet_id, nto.name AS nota_outlet_name,
         c.name AS customer_name, c.phone AS customer_phone,
         COALESCE(NULLIF(TRIM(c.full_address), ''), NULLIF(TRIM(c.address), '')) AS customer_address,
         cat.code AS category_code, 1 AS progress_started, 1 AS frontliner_done
  FROM tr_transaction_detail d
  JOIN tr_transaction t ON t.id = d.transaction_id
  LEFT JOIN tr_item_distribution ld ON ld.id = ${LATEST_DIST_SQL}
  LEFT JOIN mst_outlet nto ON nto.id = t.outlet_id
  LEFT JOIN mst_outlet fo ON fo.id = d.production_outlet_id
  LEFT JOIN mst_customer c ON c.id = t.customer_id
  LEFT JOIN mst_service s ON s.id = d.service_id
  LEFT JOIN mst_service_category cat ON cat.id = s.category_id`;

/** GET /incoming?view=pending|history — item yang dikirim ke outlet ini. */
export const getIncoming = async (req, res) => {
  try {
    if (needOutlet(req, res)) return;
    const view = req.query.view === 'history' ? 'history' : 'pending';
    const search = String(req.query.search || '').trim().slice(0, 40);
    const params = [req.dist.outletId];
    let where = view === 'pending'
      ? `ds.to_outlet_id = ? AND ds.status = 'Dikirim'`
      : `ds.to_outlet_id = ? AND ds.status <> 'Dikirim' AND ds.receive_mode <> 'otomatis'`;
    if (search) {
      where += ' AND (t.order_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)';
      const sp = notaSearchPatterns(search);
      params.push(sp.nota, sp.text, sp.phone);
    }
    const [rows] = await myWaschenPool.query(
      `${RECEIVE_ROW_SQL}
       WHERE ${where}
       ORDER BY ${view === 'pending' ? 'ds.sent_at ASC' : 'COALESCE(ds.received_at, ds.cancelled_at, ds.updated_at) DESC'}, ds.id ASC
       LIMIT ${view === 'pending' ? 500 : 200}`,
      params
    );
    let data = rows.map(mapDistRow);
    if (view === 'pending') {
      // Outlet pengerja belum "Siap Diambil" → outlet nota tetap bisa Terima + QC Akhir
      const pullParams = [req.dist.outletId];
      let pullWhere = PULL_WHERE_SQL;
      if (search) {
        pullWhere += ' AND (t.order_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)';
        const sp = notaSearchPatterns(search);
        pullParams.push(sp.nota, sp.text, sp.phone);
      }
      const [pulls] = await myWaschenPool.query(
        `${PULL_ROW_SQL} WHERE ${pullWhere} ORDER BY sent_at ASC, d.id ASC LIMIT 500`, pullParams
      );
      data = data.concat(pulls.map((p) => ({ ...mapDistRow(p), pull: true })));
      // Cari / scan nota: item yang masih dikerjakan outlet lain ikut muncul (Terima = lewati tahap)
      if (search) {
        const sp = notaSearchPatterns(search);
        const [skips] = await myWaschenPool.query(
          `${PULL_ROW_SQL}
           WHERE ${PULL_SKIP_WHERE_SQL} AND (t.order_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)
           ORDER BY t.order_date ASC, d.id ASC LIMIT 200`,
          [req.dist.outletId, sp.nota, sp.text, sp.phone]
        );
        data = data.concat(skips.map((p) => ({
          ...mapDistRow(p), pull: true, skip_stages: stagesToSkip(p).map((st) => SKIP_STAGE_LABEL[st])
        })));
      }
    }
    return res.json({ success: true, data });
  } catch (error) {
    console.error('getIncoming:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat item masuk', error: error.message });
  }
};

/** GET /confirmations — temuan QC Penerimaan yang menunggu keputusan outlet ini (pengirim). */
export const getConfirmations = async (req, res) => {
  try {
    if (needOutlet(req, res)) return;
    const [rows] = await myWaschenPool.query(
      `${RECEIVE_ROW_SQL}
       WHERE ds.from_outlet_id = ? AND ds.hold_status = 'menunggu'
       ORDER BY ds.received_at ASC`,
      [req.dist.outletId]
    );
    return res.json({ success: true, data: rows.map(mapDistRow) });
  } catch (error) {
    console.error('getConfirmations:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat konfirmasi', error: error.message });
  }
};

/** GET /history/:detailId — riwayat perpindahan satu item. */
export const getItemHistory = async (req, res) => {
  try {
    const detailId = Number(req.params.detailId);
    if (!detailId) return res.status(422).json({ success: false, message: 'Item tidak valid' });
    const [rows] = await myWaschenPool.query(
      `${RECEIVE_ROW_SQL} WHERE ds.transaction_detail_id = ? ORDER BY ds.id ASC`,
      [detailId]
    );
    return res.json({ success: true, data: rows.map(mapDistRow) });
  } catch (error) {
    console.error('getItemHistory:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat riwayat' });
  }
};

/* ───────────────────────── kirim / batal ───────────────────────── */

/** POST /send — body { itemIds: number[], toOutletId } */
export const sendItems = async (req, res) => {
  if (needOutlet(req, res)) return;
  const X = Number(req.dist.outletId);
  const itemIds = [...new Set((req.body.itemIds || []).map((n) => parseInt(n, 10)).filter(Boolean))];
  const toOutletId = parseInt(req.body.toOutletId, 10);
  const actor = await pinActor(req, res, 'karyawan yang mengirim');
  if (!actor) return;
  const employeeId = actor.id;
  const employeeName = actor.name;
  if (!itemIds.length || !toOutletId) {
    return res.status(400).json({ success: false, message: 'Pilih item dan outlet tujuan.' });
  }
  if (itemIds.length > 300) return res.status(400).json({ success: false, message: 'Maksimal 300 item per proses.' });
  if (toOutletId === X) return res.status(400).json({ success: false, message: 'Outlet tujuan sama dengan outlet ini.' });

  const conn = await myWaschenPool.getConnection();
  try {
    const [o] = await conn.query('SELECT id, name, is_active FROM mst_outlet WHERE id = ? LIMIT 1', [toOutletId]);
    if (!o.length) return res.status(400).json({ success: false, message: 'Outlet tujuan tidak valid.' });
    if (Number(o[0].is_active) !== 1) {
      return res.status(400).json({ success: false, message: `Outlet ${o[0].name} sedang tidak aktif.` });
    }

    await conn.beginTransaction();
    const [items] = await conn.query(
      `SELECT d.id, d.transaction_id, d.service_id, d.qty, d.item_work_status, d.is_on_hold,
              d.production_outlet_id, t.order_no, t.outlet_id,
              ld.status AS last_status, ld.purpose AS last_purpose, ld.to_outlet_id AS last_to,
              ${READY_RETURN_SQL} AS ready_return
       FROM tr_transaction_detail d
       LEFT JOIN tr_item_distribution ld ON ld.id = ${LATEST_DIST_SQL}
       JOIN tr_transaction t ON t.id = d.transaction_id
       WHERE d.id IN (?) AND d.is_production = 1 AND COALESCE(t.is_delete_requested, 0) = 0
       FOR UPDATE`,
      [X, itemIds]
    );
    if (items.length !== itemIds.length) {
      await conn.rollback();
      return res.status(400).json({ success: false, message: 'Ada item yang tidak ditemukan / bukan item produksi.' });
    }
    const notMine = items.filter((it) => holderOf(it) !== X);
    if (notMine.length) {
      await conn.rollback();
      return res.status(409).json({ success: false, message: `${notMine.length} item tidak sedang dipegang outlet ini.` });
    }
    const ready = items.filter((it) => Number(it.ready_return) === 1);
    if (ready.length) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: `${ready.length} item sudah selesai packing. Serahkan lewat tab Siap Kembali (PIN frontliner).`,
        lockedIds: ready.map((it) => it.id)
      });
    }
    const blocked = items.filter((it) => it.last_status === 'Dikirim' || Number(it.is_on_hold) === 1
      || CLOSED_STATUSES.includes(it.item_work_status));
    if (blocked.length) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: `${blocked.length} item masih menunggu diterima, sedang di-hold, atau sudah selesai.`,
        lockedIds: blocked.map((it) => it.id)
      });
    }

    for (const it of items) {
      const newProd = prodOutletFor(toOutletId, it.outlet_id);
      await conn.query(
        `UPDATE tr_transaction_detail
         SET production_outlet_id = ?, production_assigned_by = ?, production_assigned_at = ${newProd == null ? 'NULL' : 'NOW()'}
         WHERE id = ?`,
        [newProd, newProd == null ? null : employeeId, it.id]
      );
      await conn.query(
        `INSERT INTO tr_item_distribution
           (transaction_detail_id, transaction_id, from_outlet_id, to_outlet_id, status, item_status_at_send, sent_by, sent_by_name)
         VALUES (?, ?, ?, ?, 'Dikirim', ?, ?, ?)`,
        [it.id, it.transaction_id, X, toOutletId, it.item_work_status, employeeId, employeeName]
      );
      // Log BOM pindah dari outlet pengerja sekarang (bukan pemegang: barang yang sudah balik ke
      // outlet nota tetap tercatat dikerjakan outlet pengerja)
      await moveBom(conn, it, it.production_outlet_id ?? it.outlet_id, toOutletId, employeeId);
    }
    await conn.commit();
    refresh(X, toOutletId, ...items.map((it) => it.outlet_id));
    return res.json({ success: true, message: `${items.length} item dikirim ke ${o[0].name}. Menunggu diterima.`, moved: items.length });
  } catch (error) {
    await conn.rollback().catch(() => {});
    console.error('sendItems:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengirim item', error: error.message });
  } finally {
    conn.release();
  }
};

/**
 * POST /return — body { itemIds: number[], pin } — bawa item selesai packing kembali ke outlet nota.
 * PIN = frontliner outlet pengerja yang menyerahkan barang. production_outlet_id & BOM tetap di outlet pengerja.
 */
export const returnItems = async (req, res) => {
  if (needOutlet(req, res)) return;
  const X = Number(req.dist.outletId);
  const itemIds = [...new Set((req.body.itemIds || []).map((n) => parseInt(n, 10)).filter(Boolean))];
  if (!itemIds.length) return res.status(400).json({ success: false, message: 'Pilih item yang dibawa.' });
  if (itemIds.length > 300) return res.status(400).json({ success: false, message: 'Maksimal 300 item per proses.' });
  const actor = await pinActor(req, res, 'frontliner yang menyerahkan barang');
  if (!actor) return;
  const carrierId = actor.id;
  const carrierName = actor.name;

  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    const [items] = await conn.query(
      `SELECT d.id, d.transaction_id, d.item_work_status, t.order_no, t.outlet_id, nto.name AS nota_outlet_name,
              ${READY_RETURN_SQL} AS ready
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       LEFT JOIN mst_outlet nto ON nto.id = t.outlet_id
       LEFT JOIN tr_item_distribution ld ON ld.id = ${LATEST_DIST_SQL}
       WHERE d.id IN (?) AND d.is_production = 1 AND COALESCE(t.is_delete_requested, 0) = 0
       FOR UPDATE`,
      [X, itemIds]
    );
    const notReady = items.filter((it) => Number(it.ready) !== 1);
    if (items.length !== itemIds.length || notReady.length) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: `${(itemIds.length - items.length) + notReady.length} item tidak lagi siap dibawa (sudah dibawa, diserahkan, atau berubah status).`
      });
    }
    for (const it of items) {
      await conn.query(
        `INSERT INTO tr_item_distribution
           (transaction_detail_id, transaction_id, from_outlet_id, to_outlet_id, status, purpose, item_status_at_send,
            sent_by, sent_by_name, carried_by, carried_by_name)
         VALUES (?, ?, ?, ?, 'Dikirim', 'kembali', ?, ?, ?, ?, ?)`,
        [it.id, it.transaction_id, X, it.outlet_id, it.item_work_status,
          req.dist.employeeId, req.dist.employeeName, carrierId, carrierName]
      );
    }
    await conn.commit();
    refresh(X, ...items.map((it) => it.outlet_id));
    const dest = [...new Set(items.map((it) => it.nota_outlet_name))].join(', ');
    return res.json({ success: true, message: `${items.length} item dibawa ${carrierName} ke ${dest}. Menunggu diterima.`, moved: items.length });
  } catch (error) {
    await conn.rollback().catch(() => {});
    console.error('returnItems:', error);
    return res.status(500).json({ success: false, message: 'Gagal mencatat item dibawa', error: error.message });
  } finally {
    conn.release();
  }
};

/** POST /cancel — body { distIds: number[] } (pengirim, selama belum diterima) */
export const cancelSend = async (req, res) => {
  if (needOutlet(req, res)) return;
  const X = Number(req.dist.outletId);
  const ids = [...new Set((req.body.distIds || []).map((n) => parseInt(n, 10)).filter(Boolean))];
  if (!ids.length) return res.status(400).json({ success: false, message: 'Pilih kiriman yang dibatalkan.' });
  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT ds.id AS dist_id, ds.from_outlet_id, ds.to_outlet_id, ds.status, ds.purpose,
              d.id, d.transaction_id, d.service_id, d.qty, d.production_outlet_id, t.order_no, t.outlet_id,
              ${LATEST_DIST_SQL} AS latest_id
       FROM tr_item_distribution ds
       JOIN tr_transaction_detail d ON d.id = ds.transaction_detail_id
       JOIN tr_transaction t ON t.id = d.transaction_id
       WHERE ds.id IN (?) FOR UPDATE`,
      [ids]
    );
    const bad = rows.filter((r) => r.status !== 'Dikirim' || r.purpose !== 'produksi'
      || Number(r.from_outlet_id) !== X || Number(r.latest_id) !== Number(r.dist_id));
    if (rows.length !== ids.length || bad.length) {
      await conn.rollback();
      return res.status(409).json({ success: false, message: 'Kiriman sudah diterima / bukan dari outlet ini, tidak bisa dibatalkan.' });
    }
    for (const r of rows) {
      const back = prodOutletFor(X, r.outlet_id);
      await conn.query(
        `UPDATE tr_transaction_detail SET production_outlet_id = ?,
           production_assigned_by = ${back == null ? 'NULL' : 'production_assigned_by'},
           production_assigned_at = ${back == null ? 'NULL' : 'production_assigned_at'}
         WHERE id = ?`,
        [back, r.id]
      );
      await conn.query(
        `UPDATE tr_item_distribution SET status = 'Dibatalkan', cancelled_by = ?, cancelled_by_name = ?, cancelled_at = NOW()
         WHERE id = ?`,
        [req.dist.employeeId, req.dist.employeeName, r.dist_id]
      );
      await moveBom(conn, r, r.to_outlet_id, X, req.dist.employeeId);
    }
    await conn.commit();
    refresh(X, ...rows.map((r) => r.to_outlet_id), ...rows.map((r) => r.outlet_id));
    return res.json({ success: true, message: `${rows.length} kiriman dibatalkan, item kembali ke outlet ini.` });
  } catch (error) {
    await conn.rollback().catch(() => {});
    console.error('cancelSend:', error);
    return res.status(500).json({ success: false, message: 'Gagal membatalkan kiriman', error: error.message });
  } finally {
    conn.release();
  }
};

/* ───────────────────────── terima + QC Penerimaan ───────────────────────── */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024, files: MAX_PHOTOS },
  fileFilter: (req, file, cb) => {
    if (!/^image\/(jpeg|jpg|png|webp)$/.test(file.mimetype || '')) {
      cb(new Error('Foto harus berupa jpeg, png, atau webp'));
      return;
    }
    cb(null, true);
  }
});

export const uploadReceivePhotos = (req, res, next) => {
  upload.array('photos', MAX_PHOTOS)(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, message: err.message || 'Gagal mengunggah foto' });
    return next();
  });
};

async function saveReceivePhotos(files) {
  const month = new Date().toISOString().slice(0, 7);
  const rel = path.posix.join(RECEIVE_SUBDIR, month);
  const dir = path.join(getBaseUploadDir(), rel);
  await fs.promises.mkdir(dir, { recursive: true });
  const urls = [];
  for (const f of files) {
    const ext = f.mimetype === 'image/png' ? '.png' : f.mimetype === 'image/webp' ? '.webp' : '.jpg';
    const name = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}${ext}`;
    await fs.promises.writeFile(path.join(dir, name), f.buffer);
    urls.push(buildUploadPublicUrl(path.posix.join(rel, name)));
  }
  return urls;
}

/**
 * POST /receive (multipart) — outlet tujuan menerima satu kiriman.
 * body: distId, kg_received?, bags?, kg_items?, qc_status? (aman|temuan), notes?, progress_id?, photos[]
 * progress_id terisi = QC Penerimaan digabung QC Frontliner (sudah disimpan lewat /api/qc/submit).
 */
export const receiveItem = async (req, res) => {
  if (needOutlet(req, res)) return;
  const X = Number(req.dist.outletId);
  let distId = parseInt(req.body.distId, 10);
  // detailId tanpa distId = ambil langsung item yang belum diserahkan outlet pengerja
  const pullDetailId = distId ? null : parseInt(req.body.detailId, 10) || null;
  if (!distId && !pullDetailId) return res.status(422).json({ success: false, message: 'Kiriman tidak valid' });
  // Penerima = pemilik PIN (bukan sekadar akun yang login)
  const actor = await pinActor(req, res, 'karyawan yang menerima');
  if (!actor) return;
  req.dist.employeeId = actor.id;
  req.dist.employeeName = actor.name;

  const qcStatus = ['aman', 'temuan'].includes(req.body.qc_status) ? req.body.qc_status : null;
  const notes = String(req.body.notes || '').trim().slice(0, 1000) || null;
  const kgReceived = toNum(req.body.kg_received);
  const bags = parseJson(req.body.bags, []);
  const kgItems = parseJson(req.body.kg_items, []);
  const progressId = parseInt(req.body.progress_id, 10) || null;
  // QC Akhir (kiriman kembali) temuan: outlet nota sendiri memutuskan — 'packing' = kembalikan ke packing outlet pengerja
  const decision = req.body.decision === 'packing' ? 'packing' : 'lanjut';
  const files = req.files || [];

  if (kgReceived != null && (!Number.isFinite(kgReceived) || kgReceived < 0 || kgReceived > 9999)) {
    return res.status(422).json({ success: false, message: 'Berat diterima tidak valid' });
  }
  if (!Array.isArray(bags) || !Array.isArray(kgItems) || bags.length > 50 || kgItems.length > 500) {
    return res.status(422).json({ success: false, message: 'Rincian plastik tidak valid' });
  }
  if (qcStatus === 'temuan' && !notes) {
    return res.status(422).json({ success: false, message: 'Catatan temuan wajib diisi.' });
  }

  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    if (pullDetailId) {
      const [ready] = await conn.query(
        `SELECT d.id, d.transaction_id, d.production_outlet_id, d.item_work_status, d.requires_ironing,
                d.fulfillment_type, t.outlet_id
         FROM tr_transaction_detail d
         JOIN tr_transaction t ON t.id = d.transaction_id
         LEFT JOIN tr_item_distribution ld ON ld.id = ${LATEST_DIST_SQL}
         WHERE d.id = ? AND ((${PULL_WHERE_SQL}) OR (${PULL_SKIP_WHERE_SQL}))
         FOR UPDATE`,
        [pullDetailId, X, X]
      );
      if (!ready.length) {
        await conn.rollback();
        return res.status(409).json({
          success: false,
          message: 'Item tidak lagi menunggu diambil (sudah diserahkan / diterima / berubah status). Muat ulang daftar.'
        });
      }
      const it = ready[0];
      const skipped = stagesToSkip(it);
      if (skipped.length) {
        // Belum selesai di outlet pengerja → tahap tersisa dicatat Dilewati (tidak dihitung KPI)
        for (const st of skipped) {
          await conn.query(
            `INSERT INTO tr_item_progress
               (transaction_id, transaction_detail_id, stage, employee_id, employee_name, role_used,
                outlet_id, qc_status, qc_decision, notes, status, work_time_flag)
             VALUES (?, ?, ?, ?, ?, NULL, ?, 'aman', 'lanjut', ?, 'skipped', 'normal')`,
            [it.transaction_id, it.id, st, req.dist.employeeId, req.dist.employeeName,
              st === 'frontliner' ? it.outlet_id : it.production_outlet_id,
              `Dilewati — diterima langsung outlet nota ${req.dist.outletName || ''} (QC Akhir)`.trim()]
          );
        }
        const doneStatus = it.fulfillment_type === 'Delivery_Kurir' ? 'Siap Diantar' : 'Siap Diambil';
        await conn.query(
          `UPDATE tr_transaction_detail SET item_work_status = ?, item_completed_at = NOW() WHERE id = ?`,
          [doneStatus, it.id]
        );
        await conn.query(
          'INSERT INTO tr_transaction_status_log (transaction_id, transaction_detail_id, status, employee_id, notes) VALUES (?, ?, ?, ?, ?)',
          [it.transaction_id, it.id, doneStatus, req.dist.employeeId,
            `[Distribusi] diterima langsung outlet nota dari ${it.item_work_status} — melewati ${skipped.map((st) => SKIP_STAGE_LABEL[st]).join(', ')}`.slice(0, 500)]
        );
        await recalcWorkPercent(conn, it.transaction_id);
      }
      // carried_by NULL = diambil langsung outlet nota (outlet pengerja belum Siap Diambil)
      const [ins] = await conn.query(
        `INSERT INTO tr_item_distribution
           (transaction_detail_id, transaction_id, from_outlet_id, to_outlet_id, status, purpose, item_status_at_send,
            sent_by, sent_by_name)
         VALUES (?, ?, ?, ?, 'Dikirim', 'kembali', ?, ?, ?)`,
        [it.id, it.transaction_id, it.production_outlet_id, X, it.item_work_status, req.dist.employeeId, req.dist.employeeName]
      );
      distId = ins.insertId;
    }
    const [rows] = await conn.query(`${RECEIVE_ROW_SQL} WHERE ds.id = ? FOR UPDATE`, [distId]);
    const r = rows[0];
    if (!r) {
      await conn.rollback();
      return res.status(404).json({ success: false, message: 'Kiriman tidak ditemukan' });
    }
    if (r.status !== 'Dikirim') {
      await conn.rollback();
      return res.status(409).json({ success: false, message: `Kiriman sudah ${r.status.toLowerCase()}.` });
    }
    if (Number(r.to_outlet_id) !== X) {
      await conn.rollback();
      return res.status(403).json({ success: false, message: 'Kiriman ini bukan untuk outlet ini.' });
    }
    if (qcStatus === 'temuan' && !files.length && !progressId) {
      await conn.rollback();
      return res.status(422).json({ success: false, message: 'Foto temuan wajib diisi.' });
    }

    // Foto tanda terima wajib (kecuali item sudah diproses = langsung diterima, atau QC Frontliner
    // gabungan yang fotonya tersimpan di Waschen Mobile)
    if (!files.length && !progressId && receiveKind(r) !== 'dilewati') {
      await conn.rollback();
      return res.status(422).json({ success: false, message: 'Ambil minimal 1 foto barang sebagai tanda terima.' });
    }
    const hasQcData = Boolean(qcStatus === 'temuan' || kgReceived != null || bags.length || kgItems.length || files.length || notes);
    const finalQc = r.purpose === 'kembali';
    let mode;
    if (progressId) mode = 'frontliner';
    else if (hasQcData) mode = finalQc ? 'akhir' : 'qc';
    else mode = receiveKind(r) === 'dilewati' ? 'dilewati' : 'tanpa_qc';

    const photoUrls = files.length ? await saveReceivePhotos(files) : [];
    const temuan = qcStatus === 'temuan';
    // QC Akhir: tidak menunggu outlet lain — outlet nota langsung memutuskan
    const holdWait = temuan && !finalQc;
    const backToPacking = temuan && finalQc && decision === 'packing';
    await conn.query(
      `UPDATE tr_item_distribution SET
         status = 'Diterima', received_by = ?, received_by_name = ?, received_at = NOW(), receive_mode = ?,
         kg_received = ?, bags_json = ?, kg_items_json = ?, qc_status = ?, qc_notes = ?, photos_json = ?,
         progress_id = ?, hold_status = ?
       WHERE id = ?`,
      [
        req.dist.employeeId, req.dist.employeeName, mode,
        kgReceived, bags.length ? JSON.stringify(bags) : null, kgItems.length ? JSON.stringify(kgItems) : null,
        mode === 'tanpa_qc' || mode === 'dilewati' ? null : (qcStatus || 'aman'), notes,
        photoUrls.length ? JSON.stringify(photoUrls) : null, progressId, holdWait ? 'menunggu' : null, distId
      ]
    );
    if (holdWait) {
      await conn.query(
        `UPDATE tr_transaction_detail SET is_on_hold = 1, has_finding = 1, finding_note = ? WHERE id = ?`,
        [`QC Penerimaan ${req.dist.outletName || ''}: ${notes}`.slice(0, 500), r.transaction_detail_id]
      );
    } else if (temuan && finalQc) {
      await conn.query(
        `UPDATE tr_transaction_detail SET has_finding = 1, finding_note = ? WHERE id = ?`,
        [`QC Akhir ${req.dist.outletName || ''}: ${notes}`.slice(0, 500), r.transaction_detail_id]
      );
    }
    if (backToPacking) {
      // Kembali ke packing outlet pengerja (production_outlet_id tetap outlet pengerja)
      await conn.query(
        `UPDATE tr_transaction_detail SET item_work_status = 'Pengemasan', item_completed_at = NULL WHERE id = ?`,
        [r.transaction_detail_id]
      );
      await conn.query(
        `INSERT INTO tr_item_distribution
           (transaction_detail_id, transaction_id, from_outlet_id, to_outlet_id, status, purpose, item_status_at_send, sent_by, sent_by_name)
         VALUES (?, ?, ?, ?, 'Dikirim', 'perbaikan', 'Pengemasan', ?, ?)`,
        [r.transaction_detail_id, r.transaction_id, X, r.from_outlet_id, req.dist.employeeId, req.dist.employeeName]
      );
      await conn.query(
        'INSERT INTO tr_transaction_status_log (transaction_id, transaction_detail_id, status, employee_id, notes) VALUES (?, ?, ?, ?, ?)',
        [r.transaction_id, r.transaction_detail_id, 'Pengemasan', req.dist.employeeId,
          `[QC Akhir] temuan — dikembalikan ke packing ${r.from_outlet_name || ''}: ${notes}`.slice(0, 500)]
      );
      await recalcWorkPercent(conn, r.transaction_id);
    }
    await conn.commit();
    refresh(X, r.from_outlet_id, r.nota_outlet_id);
    return res.json({
      success: true,
      message: backToPacking
        ? `Dikembalikan ke packing ${r.from_outlet_name || 'outlet pengerja'}.`
        : holdWait
          ? `Diterima dengan temuan. Item di-hold sampai ${r.from_outlet_name || 'outlet pengirim'} konfirmasi.`
          : finalQc ? 'Item diterima, siap diserahkan ke customer.' : 'Item diterima.'
    });
  } catch (error) {
    await conn.rollback().catch(() => {});
    console.error('receiveItem:', error);
    return res.status(500).json({ success: false, message: 'Gagal menerima item', error: error.message });
  } finally {
    conn.release();
  }
};

/* ───────────────────────── konfirmasi temuan (pengirim) ───────────────────────── */

/** POST /confirm — body { distId, action: 'lanjut'|'tarik', note? } */
export const confirmFinding = async (req, res) => {
  if (needOutlet(req, res)) return;
  const X = Number(req.dist.outletId);
  const distId = parseInt(req.body.distId, 10);
  const action = req.body.action;
  const note = String(req.body.note || '').trim().slice(0, 1000) || null;
  if (!distId || !['lanjut', 'tarik'].includes(action)) {
    return res.status(422).json({ success: false, message: 'Keputusan tidak valid' });
  }
  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT ds.*, d.id, d.transaction_id, d.service_id, d.qty, d.production_outlet_id, t.order_no, t.outlet_id,
              ${LATEST_DIST_SQL} AS latest_id
       FROM tr_item_distribution ds
       JOIN tr_transaction_detail d ON d.id = ds.transaction_detail_id
       JOIN tr_transaction t ON t.id = d.transaction_id
       WHERE ds.id = ? FOR UPDATE`,
      [distId]
    );
    const r = rows[0];
    if (!r || r.hold_status !== 'menunggu') {
      await conn.rollback();
      return res.status(409).json({ success: false, message: 'Temuan ini sudah dikonfirmasi.' });
    }
    if (Number(r.from_outlet_id) !== X) {
      await conn.rollback();
      return res.status(403).json({ success: false, message: 'Hanya outlet pengirim yang bisa mengonfirmasi.' });
    }
    if (action === 'tarik' && Number(r.latest_id) !== Number(distId)) {
      await conn.rollback();
      return res.status(409).json({ success: false, message: 'Item sudah dipindah lagi, tidak bisa ditarik.' });
    }

    if (action === 'lanjut') {
      await conn.query('UPDATE tr_transaction_detail SET is_on_hold = 0 WHERE id = ?', [r.transaction_detail_id]);
      await conn.query(
        `UPDATE tr_item_distribution SET hold_status = 'lanjut', hold_resolved_by = ?, hold_resolved_by_name = ?,
           hold_resolved_at = NOW(), hold_note = ? WHERE id = ?`,
        [req.dist.employeeId, req.dist.employeeName, note, distId]
      );
    } else {
      const back = prodOutletFor(X, r.outlet_id);
      await conn.query(
        `UPDATE tr_transaction_detail SET is_on_hold = 0, production_outlet_id = ?,
           production_assigned_by = ${back == null ? 'NULL' : '?'}, production_assigned_at = ${back == null ? 'NULL' : 'NOW()'}
         WHERE id = ?`,
        back == null ? [back, r.transaction_detail_id] : [back, req.dist.employeeId, r.transaction_detail_id]
      );
      await conn.query(
        `UPDATE tr_item_distribution SET status = 'Ditarik', hold_status = 'ditarik', hold_resolved_by = ?,
           hold_resolved_by_name = ?, hold_resolved_at = NOW(), hold_note = ? WHERE id = ?`,
        [req.dist.employeeId, req.dist.employeeName, note, distId]
      );
      await moveBom(conn, r, r.to_outlet_id, X, req.dist.employeeId);
    }
    await conn.commit();
    refresh(X, r.to_outlet_id, r.outlet_id);
    return res.json({
      success: true,
      message: action === 'lanjut' ? 'Dilanjutkan. Hold dilepas, item dikerjakan outlet tujuan.' : 'Item ditarik kembali ke outlet ini.'
    });
  } catch (error) {
    await conn.rollback().catch(() => {});
    console.error('confirmFinding:', error);
    return res.status(500).json({ success: false, message: 'Gagal menyimpan konfirmasi', error: error.message });
  } finally {
    conn.release();
  }
};
