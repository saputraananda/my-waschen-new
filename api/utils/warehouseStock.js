// Mutasi stok Warehouse Alora (my_waschen.tr_wh_stock + tr_wh_log).
// Sama dengan AloraSuperApp backend/controllers/Warehouse/utils/whStock.js — tabel dibuat SuperApp saat start.
import { formatWibSqlDateTime } from './wib.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * movement: OUT (kurangi qty) | SELISIH_KIRIM (catatan saja, stok tetap).
 * Wajib dipanggil di dalam transaksi `conn`.
 */
export async function applyWhMovement(conn, {
  warehouseId, itemId, movement, qty, unitPrice = null,
  referenceType = null, referenceId = null, employeeId = null, notes = null
}) {
  await conn.query(
    `INSERT IGNORE INTO tr_wh_stock (warehouse_id, item_id, qty_current) VALUES (?, ?, 0)`,
    [warehouseId, itemId]
  );
  const [[row]] = await conn.query(
    `SELECT id, qty_current FROM tr_wh_stock WHERE warehouse_id = ? AND item_id = ? FOR UPDATE`,
    [warehouseId, itemId]
  );
  const before = r2(row.qty_current);
  const amount = r2(qty);
  const after = movement === 'OUT' ? r2(before - amount) : before;
  if (after !== before) {
    await conn.query(`UPDATE tr_wh_stock SET qty_current = ? WHERE id = ?`, [after, row.id]);
  }
  const [log] = await conn.query(
    `INSERT INTO tr_wh_log
       (warehouse_id, item_id, movement, qty, qty_before, qty_after, unit_price,
        reference_type, reference_id, employee_id, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [warehouseId, itemId, movement, amount, before, after, unitPrice,
      referenceType, referenceId, employeeId, notes, formatWibSqlDateTime()]
  );
  return { qtyBefore: before, qtyAfter: after, logId: log.insertId };
}
