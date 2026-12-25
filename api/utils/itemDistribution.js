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
      `SELECT d.id, d.service_name, ds.status, ds.hold_status, o.name AS to_outlet_name, ho.name AS holder_outlet_name,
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
