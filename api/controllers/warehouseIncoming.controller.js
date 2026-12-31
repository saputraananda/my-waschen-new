// ════════════════════════════════════════════════════════════════════════════
// Barang Masuk outlet (Warehouse Management System — AloraSuperApp/agent/WarehouseWaschen.md)
//   Sumber   : distribusi Warehouse Alora (tr_outlet_incoming.source = 'transfer')
//              petty cash Disetujui ber-item (tr_petty_cash_item, bisa banyak item) — baris tr_outlet_incoming
//              (source 'petty_cash', satu per item) baru dibuat saat outlet Approve / Tolak. Kunci: "pc-<id petty>-<id item>".
//   Approve  : stok outlet + qty diterima; distribusi: stok Warehouse − qty dikirim, selisih dicatat
//   Tolak    : stok tidak berubah
// Tabel dibuat oleh SuperApp saat start; bila belum ada → daftar kosong.
// ════════════════════════════════════════════════════════════════════════════

import { myWaschenPool, mainPool } from '../db/pool.js';
import { applyWhMovement, mainTable } from '../utils/warehouseStock.js';
import { addOutletStock } from '../utils/outletStock.js';
import { broadcastStockChanged } from '../utils/stockRealtime.js';
import { formatWibSqlDateTime } from '../utils/wib.js';
import { buildUploadPublicUrl, safeUnlinkAbsPath, WAREHOUSE_INCOMING_SUBDIR } from '../middleware/upload.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clean = (v, max = 500) => {
  const s = String(v ?? '').replace(/<[^>]*>/g, '').trim();
  return s ? s.slice(0, max) : null;
};
const isMissingTable = (err) => err?.code === 'ER_NO_SUCH_TABLE';
const STATUSES = ['Dikirim', 'Diterima', 'Ditolak', 'Dibatalkan'];

/** Nama karyawan: mst_employee (DB utama, termasuk akun Manajemen), cadangan mst_role. */
async function employeeNames(ids = []) {
  const uniq = [...new Set(ids.filter(Boolean).map(Number))];
  if (!uniq.length) return new Map();
  try {
    const [rows] = await mainPool.query(
      'SELECT employee_id, full_name FROM mst_employee WHERE employee_id IN (?)', [uniq]
    );
    if (rows.length) return new Map(rows.map((r) => [Number(r.employee_id), r.full_name]));
  } catch (err) {
    console.warn('warehouseIncoming employeeNames:', err.message);
  }
  const [rows] = await myWaschenPool.query(
    `SELECT employee_id, MAX(employee_name) AS employee_name FROM mst_role
     WHERE employee_id IN (?) AND employee_name IS NOT NULL AND TRIM(employee_name) != ''
     GROUP BY employee_id`,
    [uniq]
  );
  return new Map(rows.map((r) => [Number(r.employee_id), r.employee_name]));
}

/**
 * GET /api/inventory/incoming?outlet_id=&status=Dikirim
 * → data + pending (jumlah Dikirim untuk badge tab)
 */
export const listOutletIncoming = async (req, res) => {
  const outletId = parseInt(req.query.outlet_id, 10);
  if (!outletId) return res.status(400).json({ success: false, message: 'Pilih outlet dulu' });
  const status = STATUSES.includes(req.query.status) ? req.query.status : 'Dikirim';
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT oi.id, oi.item_id, oi.source, oi.source_id, oi.qty_expected, oi.qty_received, oi.unit_price, oi.status,
              oi.received_by, oi.received_at, oi.photo_url, oi.notes, oi.cancel_reason, oi.created_at,
              t.transfer_no, t.notes AS transfer_notes,
              p.description AS petty_description, p.cashier_employee_id,
              i.name AS item_name, COALESCE(u.symbol, u.name) AS unit
       FROM tr_outlet_incoming oi
       LEFT JOIN ${mainTable('tr_wh_transfer')} t ON oi.source = 'transfer' AND t.id = oi.source_id
       LEFT JOIN tr_petty_cash p ON oi.source = 'petty_cash' AND p.id = oi.source_id
       JOIN mst_inventory_item i ON i.id = oi.item_id
       LEFT JOIN mst_unit u ON u.id = i.unit_id
       WHERE oi.outlet_id = ? AND oi.status = ?
       ORDER BY ${status === 'Dikirim' ? 'oi.created_at ASC' : 'COALESCE(oi.received_at, oi.created_at) DESC'}, oi.id
       LIMIT 200`,
      [outletId, status]
    );
    const petty = await pendingPetty(outletId);
    const data = rows.map((r) => ({ ...r, key: String(r.id) }));
    if (status === 'Dikirim') data.push(...petty);
    const [[cnt]] = await myWaschenPool.query(
      `SELECT COUNT(*) AS n FROM tr_outlet_incoming WHERE outlet_id = ? AND status = 'Dikirim'`,
      [outletId]
    );
    const names = await employeeNames(data.flatMap((r) => [r.received_by, r.cashier_employee_id]));
    return res.json({
      success: true,
      pending: (Number(cnt.n) || 0) + petty.length,
      data: data.map((r) => ({
        ...r,
        qty_expected: r2(r.qty_expected),
        qty_received: r.qty_received == null ? null : r2(r.qty_received),
        received_by_name: names.get(Number(r.received_by)) || null,
        cashier_name: names.get(Number(r.cashier_employee_id)) || null
      }))
    });
  } catch (err) {
    if (isMissingTable(err)) return res.json({ success: true, pending: 0, data: [] });
    console.error('listOutletIncoming:', err);
    return res.status(500).json({ success: false, message: 'Gagal memuat barang masuk' });
  }
};

/**
 * Petty cash Disetujui ber-item yang belum di-Approve / Tolak outlet → baris virtual "Dikirim", SATU PER ITEM.
 * Item dari tr_petty_cash_item (multi item, dibuat SuperApp; data lama tr_petty_cash.item_id sudah disalin ke sana).
 * Kunci: "pc-<id petty>-<id item>". Sudah diproses = ada tr_outlet_incoming (petty_cash, id petty, item yang sama).
 */
async function pendingPetty(outletId) {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT p.id AS source_id, pi.item_id, pi.qty AS qty_expected, pi.unit_price, p.description AS petty_description,
              p.cashier_employee_id, p.receipt_photo_url, COALESCE(p.approved_at, p.transaction_date) AS created_at,
              i.name AS item_name, COALESCE(u.symbol, u.name) AS unit
       FROM tr_petty_cash_item pi
       JOIN tr_petty_cash p ON p.id = pi.petty_cash_id
       JOIN mst_inventory_item i ON i.id = pi.item_id
       LEFT JOIN mst_unit u ON u.id = i.unit_id
       WHERE p.outlet_id = ? AND p.type = 'Keluar' AND p.status = 'Disetujui'
         AND NOT EXISTS (SELECT 1 FROM tr_outlet_incoming oi
                         WHERE oi.source = 'petty_cash' AND oi.source_id = p.id AND oi.item_id = pi.item_id)
       ORDER BY p.id ASC, pi.id ASC
       LIMIT 200`,
      [outletId]
    );
    return rows.map((r) => ({ ...r, id: null, key: `pc-${r.source_id}-${r.item_id}`, source: 'petty_cash', status: 'Dikirim' }));
  } catch (err) {
    if (err?.code === 'ER_BAD_FIELD_ERROR' || isMissingTable(err)) return [];
    throw err;
  }
}

/** Kunci satu item petty cash untuk Approve / Tolak dari outlet. */
async function lockPetty(conn, pettyId, itemId, outletId) {
  const [[p]] = await conn.query(`SELECT * FROM tr_petty_cash WHERE id = ? FOR UPDATE`, [pettyId]);
  if (!p || p.type !== 'Keluar') return { error: [404, 'Petty cash tidak ditemukan'] };
  if (outletId && Number(p.outlet_id) !== Number(outletId)) return { error: [400, 'Petty cash ini milik outlet lain'] };
  if (p.status !== 'Disetujui') return { error: [409, 'Petty cash belum / tidak disetujui'] };
  const wantItem = itemId || Number(p.item_id) || null; // kunci lama "pc-<id>" = item tunggal
  const [[line]] = await conn.query(
    `SELECT pi.item_id, pi.qty, pi.unit_price, i.name AS item_name
     FROM tr_petty_cash_item pi JOIN mst_inventory_item i ON i.id = pi.item_id
     WHERE pi.petty_cash_id = ? AND pi.item_id = ? LIMIT 1`,
    [pettyId, wantItem]
  );
  if (!line) return { error: [404, 'Item petty cash tidak ditemukan'] };
  const [[done]] = await conn.query(
    `SELECT status FROM tr_outlet_incoming WHERE source = 'petty_cash' AND source_id = ? AND item_id = ? LIMIT 1`,
    [pettyId, line.item_id]
  );
  if (done) return { error: [409, `Barang petty cash ini sudah ${String(done.status).toLowerCase()}`] };
  return { petty: { ...p, item_id: line.item_id, qty: line.qty, unit_price: line.unit_price, item_name: line.item_name } };
}

/** "pc-<petty>-<item>" (atau kunci lama "pc-<petty>") → { pettyId, itemId } */
const pettyKeyOf = (key) => {
  const m = /^pc-(\d+)(?:-(\d+))?$/.exec(String(key || ''));
  return m ? { pettyId: Number(m[1]), itemId: m[2] ? Number(m[2]) : null } : null;
};

/** Ambil & kunci baris kiriman; validasi outlet + status Dikirim. */
async function lockIncoming(conn, id, outletId) {
  const [[row]] = await conn.query(
    `SELECT oi.*, t.transfer_no, ti.item_id AS wh_item_id, o.full_name AS outlet_name
     FROM tr_outlet_incoming oi
     LEFT JOIN ${mainTable('tr_wh_transfer')} t ON oi.source = 'transfer' AND t.id = oi.source_id
     LEFT JOIN ${mainTable('tr_wh_transfer_item')} ti ON oi.source = 'transfer' AND ti.id = oi.wh_transfer_item_id
     LEFT JOIN mst_outlet o ON o.id = oi.outlet_id
     WHERE oi.id = ? FOR UPDATE`,
    [id]
  );
  if (!row) return { error: [404, 'Kiriman tidak ditemukan'] };
  if (outletId && Number(row.outlet_id) !== Number(outletId)) {
    return { error: [400, 'Kiriman ini untuk outlet lain'] };
  }
  if (row.status !== 'Dikirim') {
    return { error: [409, row.status === 'Dibatalkan' ? 'Kiriman sudah dibatalkan Warehouse' : `Kiriman sudah ${row.status.toLowerCase()}`] };
  }
  if (row.source === 'transfer' && !row.wh_item_id) return { error: [409, 'Baris distribusi Gudang Sentral tidak ditemukan'] };
  return { row };
}

/** Samakan status baris distribusi Gudang Sentral dengan hasil penerimaan outlet. */
async function syncTransferItem(conn, row, { status, qtyReceived, employeeId, at, photoUrl = null, notes = null }) {
  if (!row.wh_transfer_item_id) return;
  await conn.query(
    `UPDATE ${mainTable('tr_wh_transfer_item')}
     SET status = ?, qty_received = ?, received_by = ?, received_at = ?, photo_url = ?, notes = ?
     WHERE id = ?`,
    [status, qtyReceived, employeeId, at, photoUrl, notes, row.wh_transfer_item_id]
  );
}

/**
 * POST /api/inventory/incoming/:id/receive  (multipart: photo, qty_received, notes, outlet_id)
 */
export const receiveOutletIncoming = async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const outletId = parseInt(req.body?.outlet_id, 10) || null;
  const qtyReceived = r2(String(req.body?.qty_received ?? '').replace(',', '.'));
  const notes = clean(req.body?.notes);
  const employeeId = Number(req.auth?.employeeId) || null;
  const filePath = req.file?.path;

  const fail = async (code, message) => {
    if (filePath) await safeUnlinkAbsPath(filePath);
    return res.status(code).json({ success: false, message });
  };
  if (!req.file) return fail(400, 'Foto barang wajib dilampirkan');
  if (!(qtyReceived > 0)) return fail(400, 'Qty diterima harus lebih dari 0 (pakai Tolak bila barang tidak datang)');

  const pettyKey = pettyKeyOf(req.params.id);
  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    if (pettyKey) {
      const { petty, error } = await lockPetty(conn, pettyKey.pettyId, pettyKey.itemId, outletId);
      if (error) { await conn.rollback(); return fail(...error); }
      const qtyExpected = r2(petty.qty);
      const diff = r2(qtyReceived - qtyExpected);
      if (diff && !notes) { await conn.rollback(); return fail(400, 'Qty berbeda dari petty cash — isi catatan'); }
      const at = formatWibSqlDateTime();
      const photoUrl = buildUploadPublicUrl(`${WAREHOUSE_INCOMING_SUBDIR}/${req.file.filename}`);
      const [ins] = await conn.query(
        `INSERT INTO tr_outlet_incoming
           (outlet_id, item_id, source, source_id, qty_expected, qty_received, unit_price, status,
            received_by, received_at, photo_url, notes, created_at)
         VALUES (?, ?, 'petty_cash', ?, ?, ?, ?, 'Diterima', ?, ?, ?, ?, ?)`,
        [petty.outlet_id, petty.item_id, petty.id, qtyExpected, qtyReceived, petty.unit_price, employeeId, at, photoUrl, notes, at]
      );
      const { qtyAfter } = await addOutletStock(conn, {
        outletId: petty.outlet_id, itemId: petty.item_id, qty: qtyReceived, employeeId,
        referenceType: 'petty_cash', referenceId: ins.insertId, at,
        notes: `Terima petty cash #${petty.id}${diff ? ` (dibeli ${qtyExpected})` : ''}`
      });
      await conn.commit();
      broadcastStockChanged(petty.outlet_id, { kind: 'stock' });
      return res.json({
        success: true,
        message: diff ? `Diterima ${qtyReceived} (selisih ${diff > 0 ? '+' : ''}${diff})` : `Diterima ${qtyReceived} — stok outlet bertambah`,
        data: { qtyAfter }
      });
    }
    const { row, error } = await lockIncoming(conn, id, outletId);
    if (error) { await conn.rollback(); return fail(...error); }

    const qtyExpected = r2(row.qty_expected);
    const diff = r2(qtyReceived - qtyExpected);
    if (diff && !notes) { await conn.rollback(); return fail(400, 'Qty berbeda dari kiriman — isi catatan'); }

    const at = formatWibSqlDateTime();
    const photoUrl = buildUploadPublicUrl(`${WAREHOUSE_INCOMING_SUBDIR}/${req.file.filename}`);
    const ref = row.transfer_no || `#${row.id}`;

    // 1) Stok outlet + qty diterima
    const { qtyAfter: outletAfter } = await addOutletStock(conn, {
      outletId: row.outlet_id, itemId: row.item_id, qty: qtyReceived, employeeId,
      referenceType: 'transfer', referenceId: row.id, at,
      notes: `Terima ${ref} dari Warehouse Alora${diff ? ` (dikirim ${qtyExpected})` : ''}`
    });

    // 2) Stok Warehouse − qty dikirim; selisih dicatat terpisah
    await applyWhMovement(conn, {
      warehouseId: row.warehouse_id, itemId: row.wh_item_id, movement: 'OUT', qty: qtyExpected,
      unitPrice: row.unit_price, referenceType: 'outlet_incoming', referenceId: row.id, employeeId,
      notes: `${ref} diterima ${row.outlet_name || `outlet #${row.outlet_id}`}`
    });
    if (diff) {
      await applyWhMovement(conn, {
        warehouseId: row.warehouse_id, itemId: row.wh_item_id, movement: 'SELISIH_KIRIM', qty: Math.abs(diff),
        referenceType: 'outlet_incoming', referenceId: row.id, employeeId,
        notes: `${ref} → ${row.outlet_name || `outlet #${row.outlet_id}`}: dikirim ${qtyExpected}, diterima ${qtyReceived}${notes ? ` — ${notes}` : ''}`
      });
    }

    // 3) Tandai diterima
    await conn.query(
      `UPDATE tr_outlet_incoming
       SET status = 'Diterima', qty_received = ?, received_by = ?, received_at = ?, photo_url = ?, notes = ?
       WHERE id = ?`,
      [qtyReceived, employeeId, at, photoUrl, notes, row.id]
    );
    await syncTransferItem(conn, row, { status: 'Diterima', qtyReceived, employeeId, at, photoUrl, notes });
    await conn.commit();
    broadcastStockChanged(row.outlet_id, { kind: 'stock' });
    return res.json({
      success: true,
      message: diff
        ? `Diterima ${qtyReceived} (selisih ${diff > 0 ? '+' : ''}${diff} dari kiriman)`
        : `Diterima ${qtyReceived} — stok outlet bertambah`,
      data: { qtyAfter: outletAfter }
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (filePath) await safeUnlinkAbsPath(filePath);
    console.error('receiveOutletIncoming:', err);
    return res.status(500).json({ success: false, message: 'Gagal menyimpan penerimaan' });
  } finally {
    conn.release();
  }
};

/** POST /api/inventory/incoming/:id/reject  { reason, outlet_id } */
export const rejectOutletIncoming = async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const outletId = parseInt(req.body?.outlet_id, 10) || null;
  const reason = clean(req.body?.reason, 500);
  if (!reason) return res.status(400).json({ success: false, message: 'Alasan penolakan wajib diisi' });

  const pettyKey = pettyKeyOf(req.params.id);
  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    if (pettyKey) {
      const { petty, error } = await lockPetty(conn, pettyKey.pettyId, pettyKey.itemId, outletId);
      if (error) { await conn.rollback(); return res.status(error[0]).json({ success: false, message: error[1] }); }
      const at = formatWibSqlDateTime();
      await conn.query(
        `INSERT INTO tr_outlet_incoming
           (outlet_id, item_id, source, source_id, qty_expected, qty_received, unit_price, status,
            received_by, received_at, notes, created_at)
         VALUES (?, ?, 'petty_cash', ?, ?, 0, ?, 'Ditolak', ?, ?, ?, ?)`,
        [petty.outlet_id, petty.item_id, petty.id, r2(petty.qty), petty.unit_price,
          Number(req.auth?.employeeId) || null, at, reason, at]
      );
      await conn.commit();
      broadcastStockChanged(petty.outlet_id, { kind: 'incoming' });
      return res.json({ success: true, message: 'Barang petty cash ditolak — stok outlet tidak berubah' });
    }
    const { row, error } = await lockIncoming(conn, id, outletId);
    if (error) { await conn.rollback(); return res.status(error[0]).json({ success: false, message: error[1] }); }
    const employeeId = Number(req.auth?.employeeId) || null;
    const at = formatWibSqlDateTime();
    await conn.query(
      `UPDATE tr_outlet_incoming
       SET status = 'Ditolak', qty_received = 0, received_by = ?, received_at = ?, notes = ?
       WHERE id = ?`,
      [employeeId, at, reason, row.id]
    );
    await syncTransferItem(conn, row, { status: 'Ditolak', qtyReceived: 0, employeeId, at, notes: reason });
    await conn.commit();
    broadcastStockChanged(row.outlet_id, { kind: 'incoming' });
    return res.json({ success: true, message: 'Kiriman ditolak — stok outlet tidak berubah' });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('rejectOutletIncoming:', err);
    return res.status(500).json({ success: false, message: 'Gagal menolak kiriman' });
  } finally {
    conn.release();
  }
};
