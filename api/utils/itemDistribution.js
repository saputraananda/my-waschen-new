import { myWaschenPool } from '../db/pool.js';

/**
 * Item yang belum boleh diserahkan ke customer karena kiriman Distribusi Nota terakhirnya belum
 * diterima (mis. kembali dari outlet pengerja setelah QC Packing) atau masih di-hold menunggu
 * konfirmasi. → [{ id, service_name, to_outlet_name, status, hold_status }]
 * Tabel tr_item_distribution belum ada (migrasi belum jalan) → [] supaya alur lama tetap jalan.
 */
export async function findUndeliveredItems(detailIds, conn = myWaschenPool, actingOutletId = null) {
  const ids = [...new Set((detailIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const acting = Number(actingOutletId) || null;
  try {
    // Pemegang barang: kiriman 'kembali' yang sampai/di jalan → outlet tujuannya; selain itu outlet pengerja.
    // actingOutletId diisi: item terdistribusi yang barangnya masih dipegang outlet lain juga ditolak
    // (mis. sebagian item belum dibawa kembali dari outlet pengerja).
    const [rows] = await conn.query(
      `SELECT d.id, d.transaction_id, d.service_name, d.item_work_status, d.requires_ironing, d.production_outlet_id,
              t.outlet_id AS nota_outlet_id, ds.id AS dist_id, ds.purpose, ds.to_outlet_id, ${HOLDER} AS holder_outlet_id,
              ds.status, ds.hold_status, o.name AS to_outlet_name, ho.name AS holder_outlet_name,
              CASE WHEN ds.status = 'Dikirim' OR ds.hold_status = 'menunggu' THEN 0 ELSE 1 END AS elsewhere
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       JOIN tr_item_distribution ds ON ds.id = (SELECT MAX(x.id) FROM tr_item_distribution x WHERE x.transaction_detail_id = d.id)
       LEFT JOIN mst_outlet o ON o.id = ds.to_outlet_id
       LEFT JOIN mst_outlet ho ON ho.id = ${HOLDER}
       WHERE d.id IN (?) AND (ds.status = 'Dikirim' OR ds.hold_status = 'menunggu'
         ${acting ? `OR (d.production_outlet_id IS NOT NULL AND ${HOLDER} <> ?)` : ''})`,
      acting ? [ids, acting] : [ids]
    );
    return rows;
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return [];
    throw err;
  }
}

const HOLDER = `(CASE WHEN ds.purpose = 'kembali' AND ds.status IN ('Dikirim','Diterima') THEN ds.to_outlet_id
  ELSE COALESCE(d.production_outlet_id, t.outlet_id) END)`;

/** Outlet aktif POS dari body / header (untuk cek pemegang barang). */
export const actingOutletOf = (req) =>
  Number(req.body?.activeOutletId) || Number(req.headers?.['x-active-outlet-id']) || null;

/** Pesan penolakan serah terima untuk daftar item dari findUndeliveredItems. */
export function undeliveredMessage(rows) {
  const r = rows.find((x) => !Number(x.elsewhere)) || rows[0];
  const more = rows.length > 1 ? ` (+${rows.length - 1} item lain)` : '';
  if (Number(r.elsewhere)) {
    return `${r.service_name}${more} masih di ${r.holder_outlet_name || 'outlet lain'}. Bawa dulu lewat Distribusi Nota (tab Siap Kembali), atau selesaikan dari outlet tersebut.`;
  }
  if (r.status === 'Dikirim') {
    return `${r.service_name}${more} belum diterima di ${r.to_outlet_name || 'outlet tujuan'}. Terima dulu di menu Distribusi Nota.`;
  }
  return `${r.service_name}${more} masih di-hold menunggu konfirmasi Distribusi Nota.`;
}

/** Tahap produksi s/d packing (sama dengan QC lompat tahap). */
const SKIP_FLOW = [
  { stage: 'frontliner', status: 'Antrean' },
  { stage: 'washing', status: 'Pencucian' },
  { stage: 'ironing', status: 'Penyetrikaan' },
  { stage: 'packing', status: 'Pengemasan' }
];

/**
 * Outlet nota menyelesaikan nota (serah terima customer) padahal barang masih tercatat di outlet
 * pengerja (lupa "Siap Diambil" / belum Terima). Barang nyatanya sudah di outlet nota → dicatat
 * otomatis: kiriman kembali yang menuju outlet ini → Diterima; item yang masih di outlet pengerja →
 * baris 'kembali' Diterima (carried_by NULL = diambil langsung, tanpa QC) + tahap tersisa s/d packing
 * 'skipped' (Dilewati). Item hold menunggu konfirmasi / sedang dikirim ke outlet lain tetap diblokir.
 * Mengembalikan baris yang masih memblokir.
 */
export async function pullForCompletion(conn, rows, actingOutletId, employeeId) {
  const acting = Number(actingOutletId) || null;
  if (!acting || !rows.length) return rows;
  let actorName = null;
  if (employeeId) {
    const [e] = await myWaschenPool.query('SELECT employee_name FROM mst_role WHERE employee_id = ? LIMIT 1', [employeeId]);
    actorName = e[0]?.employee_name || null;
  }
  const blocking = [];
  for (const r of rows) {
    const atNotaOutlet = Number(r.nota_outlet_id) === acting;
    const incomingHere = r.status === 'Dikirim' && r.purpose === 'kembali' && Number(r.to_outlet_id) === acting;
    const heldElsewhere = Number(r.elsewhere) === 1 && r.hold_status !== 'menunggu';
    if (!atNotaOutlet || r.hold_status === 'menunggu' || !(incomingHere || heldElsewhere)) {
      blocking.push(r);
      continue;
    }
    if (incomingHere) {
      await conn.query(
        `UPDATE tr_item_distribution SET status = 'Diterima', received_by = ?, received_by_name = ?, received_at = NOW(),
           receive_mode = 'dilewati', qc_notes = 'Diterima otomatis saat nota diselesaikan'
         WHERE id = ? AND status = 'Dikirim'`,
        [employeeId, actorName, r.dist_id]
      );
      continue;
    }
    const ci = SKIP_FLOW.findIndex((f) => f.status === r.item_work_status);
    const skipped = ci < 0 ? [] : SKIP_FLOW.slice(ci).map((f) => f.stage)
      .filter((st) => !(st === 'ironing' && Number(r.requires_ironing) === 0));
    for (const st of skipped) {
      await conn.query(
        `INSERT INTO tr_item_progress
           (transaction_id, transaction_detail_id, stage, employee_id, employee_name, role_used,
            outlet_id, qc_status, qc_decision, notes, status, work_time_flag)
         VALUES (?, ?, ?, ?, ?, NULL, ?, 'aman', 'lanjut', 'Dilewati — nota diselesaikan outlet nota', 'skipped', 'normal')`,
        [r.transaction_id, r.id, st, employeeId, actorName, st === 'frontliner' ? r.nota_outlet_id : r.holder_outlet_id]
      );
    }
    await conn.query(
      `INSERT INTO tr_item_distribution
         (transaction_detail_id, transaction_id, from_outlet_id, to_outlet_id, status, purpose, item_status_at_send,
          sent_by, sent_by_name, received_by, received_by_name, received_at, receive_mode, qc_notes)
       VALUES (?, ?, ?, ?, 'Diterima', 'kembali', ?, ?, ?, ?, ?, NOW(), 'dilewati', 'Diambil langsung saat nota diselesaikan outlet nota')`,
      [r.id, r.transaction_id, r.holder_outlet_id, acting, r.item_work_status, employeeId, actorName, employeeId, actorName]
    );
  }
  return blocking;
}
