import { myWaschenPool } from '../db/pool.js';

/**
 * Saldo laci petty cash per shift.
 *
 * Kas Masuk selalu menambah laci; Kas Keluar hanya Petty Cash (Central Cash tidak mengurangi laci).
 * Keluar dihitung sejak Pengajuan (uang sudah keluar); Ditolak tidak dihitung.
 *
 * Mutasi sebuah shift ditentukan dari TANGGAL TRANSAKSI (rentang shift), bukan shift_id:
 * pengeluaran yang diinput belakangan dengan tanggal mundur milik shift tanggal itu, sehingga
 * tidak memotong laci shift yang sedang buka (dulu terpotong dua kali).
 *
 * Saldo boleh minus (minus = laci berutang, dibawa ke shift berikutnya seperti di sheet manual).
 */
export const PETTY_BALANCE_ROW_SQL = "(type = 'Masuk' OR COALESCE(is_petty_cash, 1) = 1)";
const APPROVED_STATUS = 'Disetujui';
const PENDING_STATUS = 'Pengajuan';

const num = (v) => parseFloat(v) || 0;

/** Jumlah mutasi petty cash outlet di rentang [from, to) — to null = sampai sekarang. */
async function sumPettyWindow(connection, outletId, from, to) {
  const params = [APPROVED_STATUS, APPROVED_STATUS, PENDING_STATUS, outletId, from];
  let range = 'transaction_date >= ?';
  if (to) {
    range += ' AND transaction_date < ?';
    params.push(to);
  }
  const [[row]] = await connection.query(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'Masuk'  AND status = ? THEN amount ELSE 0 END), 0) AS approved_in,
       COALESCE(SUM(CASE WHEN type = 'Keluar' AND status = ? THEN amount ELSE 0 END), 0) AS approved_out,
       COALESCE(SUM(CASE WHEN type = 'Keluar' AND status = ? THEN amount ELSE 0 END), 0) AS pending_out
     FROM tr_petty_cash
     WHERE outlet_id = ? AND ${PETTY_BALANCE_ROW_SQL} AND ${range}`,
    params
  );
  return {
    approvedIn: num(row?.approved_in),
    approvedOut: num(row?.approved_out),
    pendingOut: num(row?.pending_out)
  };
}

/**
 * Modal petty cash efektif shift. Closing lama memaksa saldo minus menjadi 0, sehingga shift
 * berikutnya mulai dari 0 padahal laci minus. Bila modal shift = hasil carry closing sebelumnya
 * (previous == initial), closing sebelumnya tersimpan 0, dan hitungan sistem shift sebelumnya
 * ternyata minus → pakai angka minus itu.
 */
async function getEffectiveOpening(connection, shift) {
  const initial = num(shift.initial_petty_cash);
  const carried = num(shift.previous_petty_cash) === initial;
  if (!carried || initial !== 0) return initial;

  const [[prev]] = await connection.query(
    `SELECT id, opened_at, initial_petty_cash, actual_petty_cash
     FROM tr_cashier_shift
     WHERE outlet_id = ? AND status = 'Closed' AND opened_at < ?
     ORDER BY opened_at DESC, id DESC LIMIT 1`,
    [shift.outlet_id, shift.opened_at]
  );
  if (!prev || num(prev.actual_petty_cash) !== 0) return initial;

  const m = await sumPettyWindow(connection, shift.outlet_id, prev.opened_at, shift.opened_at);
  const prevEnding = num(prev.initial_petty_cash) + m.approvedIn - m.approvedOut - m.pendingOut;
  return prevEnding < 0 ? prevEnding : initial;
}

/**
 * Ringkasan laci untuk shift tertentu (opsi `shift`) atau shift yang sedang buka di outlet.
 * Opsi `until`: batas akhir rentang (mis. jam auto-close).
 * Outlet tanpa shift terbuka: mutasi tanpa shift_id (perilaku lama).
 */
export async function getDrawerSummary(outletId, connection = myWaschenPool, { shift: forcedShift = null, until = null } = {}) {
  const oid = parseInt(outletId, 10);
  const empty = { shiftId: null, initialPettyCash: 0, approvedIn: 0, approvedOut: 0, pendingOut: 0, approvedBalance: 0, drawerBalance: 0 };
  if (!oid) return empty;

  let shift = forcedShift;
  if (!shift) {
    const [rows] = await connection.query(
      `SELECT id, outlet_id, opened_at, initial_petty_cash, previous_petty_cash
       FROM tr_cashier_shift WHERE outlet_id = ? AND status = 'Open'
       ORDER BY id DESC LIMIT 1`,
      [oid]
    );
    shift = rows[0] || null;
  }

  let initialPettyCash = 0;
  let m;
  if (shift) {
    initialPettyCash = await getEffectiveOpening(connection, { ...shift, outlet_id: shift.outlet_id || oid });
    m = await sumPettyWindow(connection, oid, shift.opened_at, until);
  } else {
    const [[row]] = await connection.query(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'Masuk'  AND status = ? THEN amount ELSE 0 END), 0) AS approved_in,
         COALESCE(SUM(CASE WHEN type = 'Keluar' AND status = ? THEN amount ELSE 0 END), 0) AS approved_out,
         COALESCE(SUM(CASE WHEN type = 'Keluar' AND status = ? THEN amount ELSE 0 END), 0) AS pending_out
       FROM tr_petty_cash
       WHERE outlet_id = ? AND ${PETTY_BALANCE_ROW_SQL} AND shift_id IS NULL`,
      [APPROVED_STATUS, APPROVED_STATUS, PENDING_STATUS, oid]
    );
    m = { approvedIn: num(row?.approved_in), approvedOut: num(row?.approved_out), pendingOut: num(row?.pending_out) };
  }

  const approvedBalance = initialPettyCash + m.approvedIn - m.approvedOut;
  return {
    shiftId: shift?.id || null,
    initialPettyCash,
    approvedIn: m.approvedIn,
    approvedOut: m.approvedOut,
    pendingOut: m.pendingOut,
    approvedBalance,
    drawerBalance: approvedBalance - m.pendingOut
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
