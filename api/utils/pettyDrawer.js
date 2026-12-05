import { myWaschenPool } from '../db/pool.js';

/**
 * Petty cash = buku kas sederhana per outlet (keputusan user 2026-12-04: "hanya pencatatan uang masuk
 * dan keluar, jangan ribet").
 *
 *   Saldo = Σ Kas Masuk (Pengajuan + Disetujui) − Σ Kas Keluar Petty Cash (Pengajuan + Disetujui)
 *   (2026-12-05: Kas Masuk langsung menambah laci sejak dicatat, sama seperti Kas Keluar langsung mengurangi;
 *    bila ditolak admin, saldo otomatis kembali.)
 *
 * - Dihitung dari SELURUH catatan outlet, tidak dipotong per shift; tanggal mundur hanya mengatur urutan.
 * - Kas Keluar Central Cash tidak mengurangi saldo; Ditolak tidak dihitung.
 * - Saldo awal outlet dicatat sebagai Kas Masuk biasa (mis. "Saldo awal").
 * - Angka petty di shift (initial/actual_petty_cash) hanya potret saldo buku kas saat open/close.
 */
export const PETTY_BALANCE_ROW_SQL = "(type = 'Masuk' OR COALESCE(is_petty_cash, 1) = 1)";
const APPROVED_STATUS = 'Disetujui';
const PENDING_STATUS = 'Pengajuan';

const num = (v) => parseFloat(v) || 0;

/** Saldo buku kas outlet sampai sebelum `before` (null = semua catatan). */
export async function getLedgerBalance(outletId, connection = myWaschenPool, before = null) {
  const oid = parseInt(outletId, 10);
  if (!oid) return 0;
  const params = [APPROVED_STATUS, PENDING_STATUS, APPROVED_STATUS, PENDING_STATUS, oid];
  let range = '';
  if (before) {
    range = ' AND transaction_date < ?';
    params.push(before);
  }
  const [[row]] = await connection.query(
    `SELECT COALESCE(SUM(CASE
       WHEN type = 'Masuk'  AND status IN (?, ?) THEN amount
       WHEN type = 'Keluar' AND status IN (?, ?) THEN -amount
       ELSE 0 END), 0) AS bal
     FROM tr_petty_cash
     WHERE outlet_id = ? AND ${PETTY_BALANCE_ROW_SQL}${range}`,
    params
  );
  return num(row?.bal);
}

/**
 * Ringkasan buku kas untuk shift tertentu (opsi `shift`) atau shift yang sedang buka di outlet.
 * - initialPettyCash: saldo buku kas sebelum shift dibuka
 * - approvedIn/pendingIn/approvedOut/pendingOut: mutasi bertanggal sejak shift dibuka (s.d. `until`)
 * - drawerBalance: saldo buku kas sekarang (atau s.d. `until`)
 * Tanpa shift: saldo seluruh catatan.
 */
export async function getDrawerSummary(outletId, connection = myWaschenPool, { shift: forcedShift = null, until = null } = {}) {
  const oid = parseInt(outletId, 10);
  const empty = { shiftId: null, initialPettyCash: 0, approvedIn: 0, pendingIn: 0, approvedOut: 0, pendingOut: 0, approvedBalance: 0, drawerBalance: 0 };
  if (!oid) return empty;

  let shift = forcedShift;
  if (!shift) {
    const [rows] = await connection.query(
      `SELECT id, outlet_id, opened_at FROM tr_cashier_shift
       WHERE outlet_id = ? AND status = 'Open' ORDER BY id DESC LIMIT 1`,
      [oid]
    );
    shift = rows[0] || null;
  }

  const from = shift?.opened_at || '1970-01-01 00:00:00';
  const params = [
    from, APPROVED_STATUS, from, PENDING_STATUS, from, APPROVED_STATUS, from, PENDING_STATUS,
    from, APPROVED_STATUS, PENDING_STATUS, APPROVED_STATUS, PENDING_STATUS, oid
  ];
  let range = '';
  if (until) {
    range = ' AND transaction_date < ?';
    params.push(until);
  }
  const [[row]] = await connection.query(
    `SELECT
       COALESCE(SUM(CASE WHEN transaction_date >= ? AND type = 'Masuk'  AND status = ? THEN amount ELSE 0 END), 0) AS approved_in,
       COALESCE(SUM(CASE WHEN transaction_date >= ? AND type = 'Masuk'  AND status = ? THEN amount ELSE 0 END), 0) AS pending_in,
       COALESCE(SUM(CASE WHEN transaction_date >= ? AND type = 'Keluar' AND status = ? THEN amount ELSE 0 END), 0) AS approved_out,
       COALESCE(SUM(CASE WHEN transaction_date >= ? AND type = 'Keluar' AND status = ? THEN amount ELSE 0 END), 0) AS pending_out,
       COALESCE(SUM(CASE WHEN transaction_date < ? AND (
         (type = 'Masuk' AND status IN (?, ?)) OR (type = 'Keluar' AND status IN (?, ?))
       ) THEN (CASE WHEN type = 'Masuk' THEN amount ELSE -amount END) ELSE 0 END), 0) AS opening
     FROM tr_petty_cash
     WHERE outlet_id = ? AND ${PETTY_BALANCE_ROW_SQL}${range}`,
    params
  );

  const initialPettyCash = num(row?.opening);
  const approvedIn = num(row?.approved_in);
  const approvedOut = num(row?.approved_out);
  const pendingIn = num(row?.pending_in);
  const pendingOut = num(row?.pending_out);
  const approvedBalance = initialPettyCash + approvedIn - approvedOut;
  return {
    shiftId: shift?.id || null,
    initialPettyCash,
    approvedIn,
    pendingIn,
    approvedOut,
    pendingOut,
    approvedBalance,
    drawerBalance: approvedBalance + pendingIn - pendingOut
  };
}

/**
 * Shift yang mencakup tanggal transaksi (untuk input tanggal mundur): shift terakhir outlet yang
 * dibuka sebelum/pada waktu itu. Null bila tidak ada.
 */
export async function findShiftIdForDate(outletId, at, connection = myWaschenPool) {
  const [[row]] = await connection.query(
    `SELECT id FROM tr_cashier_shift
     WHERE outlet_id = ? AND opened_at <= ?
     ORDER BY opened_at DESC, id DESC LIMIT 1`,
    [outletId, at]
  );
  return row?.id || null;
}
