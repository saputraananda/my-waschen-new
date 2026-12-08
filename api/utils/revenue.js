import { myWaschenPool } from '../db/pool.js';

/**
 * DEFINISI REVENUE (seragam POS & SuperApp, keputusan user 2026-11-24):
 *   Revenue = uang yang MASUK dari pembayaran nota, diakui pada jam pembayaran.
 *   - Sumber: tr_payment_log log_type DP / Lunas / Pelunasan (DP ikut dihitung saat dibayar).
 *   - Nota outstanding (belum ada pembayaran) BUKAN revenue.
 *   - Revenue Tunai  = metode Tunai/Cash; Revenue Non Tunai = metode lain (termasuk Potong Saldo Member).
 *   - Revenue Total  = Tunai + Non Tunai.
 *   - Nota lama tanpa log pembayaran (migrasi Smartlink) dihitung sebagai satu pembayaran
 *     pada tr_transaction.paid_at sebesar paid_amount (fallback grand_total).
 *   - Top-up saldo member bukan revenue.
 *   - Potong Saldo Kompensasi / Partnership / KOL bukan revenue (lihat NON_REVENUE_SQL).
 */

export const REVENUE_LOG_TYPES = "('DP','Lunas','Pelunasan')";

/** True bila metode bayar termasuk tunai. */
export const isTunaiMethod = (method) => /tunai|cash/i.test(String(method || ''));

/** Ekspresi SQL: 1 bila kolom metode termasuk tunai. */
export const TUNAI_SQL = (col) => `(LOWER(COALESCE(${col}, '')) REGEXP 'tunai|cash')`;

/**
 * BUKAN REVENUE (keputusan user 2026-12-03): pembayaran "Potong Saldo Kompensasi / Partnership / KOL"
 * (saldo gratis) tidak dihitung revenue, tetapi tetap tanggung jawab shift yang menerimanya
 * (nota tetap masuk daftar nota shift & dicatat terpisah sebagai "bukan revenue").
 * Potong Saldo Member & Potong Saldo Deposit tetap revenue Non Tunai.
 */
export const NON_REVENUE_METHOD_RE = /potong\s*saldo\s*(kompensasi|partnership|kol)\b/i;
export const isNonRevenueMethod = (method) => NON_REVENUE_METHOD_RE.test(String(method || ''));
/** Ekspresi SQL: 1 bila kolom metode = Potong Saldo Kompensasi/Partnership/KOL. */
export const NON_REVENUE_SQL = (col) => `(LOWER(COALESCE(${col}, '')) REGEXP 'potong saldo (kompensasi|partnership|kol)')`;

/**
 * Subquery baris pembayaran revenue dalam rentang waktu [from, to] (DATETIME WIB):
 * kolom transaction_id, amount, method, paid_at. Pakai dengan params = revenuePaymentParams(from, to).
 */
export const REVENUE_PAYMENTS_SQL = `
  SELECT pl.transaction_id, pl.amount, pl.payment_method AS method, pl.created_at AS paid_at
  FROM tr_payment_log pl
  WHERE pl.log_type IN ${REVENUE_LOG_TYPES} AND pl.amount > 0
    AND pl.created_at >= ? AND pl.created_at <= ?
    AND NOT ${NON_REVENUE_SQL('pl.payment_method')}
  UNION ALL
  SELECT t0.id, COALESCE(NULLIF(t0.paid_amount, 0), t0.grand_total), t0.payment_method, t0.paid_at
  FROM tr_transaction t0
  WHERE t0.payment_status <> 'Outstanding' AND t0.paid_at IS NOT NULL
    AND t0.paid_at >= ? AND t0.paid_at <= ?
    AND NOT ${NON_REVENUE_SQL('t0.payment_method')}
    AND NOT EXISTS (
      SELECT 1 FROM tr_payment_log p0
      WHERE p0.transaction_id = t0.id AND p0.log_type IN ${REVENUE_LOG_TYPES} AND p0.amount > 0
    )`;

export const revenuePaymentParams = (from, to) => [from, to, from, to];

/**
 * Sama persis dengan REVENUE_PAYMENTS_SQL (filter & params sama), ditambah kolom rincian untuk
 * daftar pembayaran (modal Dashboard): log_id, log_type, cashier_employee_id, is_legacy.
 * Ubah keduanya bersamaan.
 */
export const REVENUE_PAYMENT_DETAIL_SQL = `
  SELECT pl.id AS log_id, pl.transaction_id, pl.amount, pl.payment_method AS method, pl.created_at AS paid_at,
         pl.log_type, pl.cashier_employee_id, 0 AS is_legacy
  FROM tr_payment_log pl
  WHERE pl.log_type IN ${REVENUE_LOG_TYPES} AND pl.amount > 0
    AND pl.created_at >= ? AND pl.created_at <= ?
    AND NOT ${NON_REVENUE_SQL('pl.payment_method')}
  UNION ALL
  SELECT NULL, t0.id, COALESCE(NULLIF(t0.paid_amount, 0), t0.grand_total), t0.payment_method, t0.paid_at,
         'Lunas', t0.cashier_employee_id, 1
  FROM tr_transaction t0
  WHERE t0.payment_status <> 'Outstanding' AND t0.paid_at IS NOT NULL
    AND t0.paid_at >= ? AND t0.paid_at <= ?
    AND NOT ${NON_REVENUE_SQL('t0.payment_method')}
    AND NOT EXISTS (
      SELECT 1 FROM tr_payment_log p0
      WHERE p0.transaction_id = t0.id AND p0.log_type IN ${REVENUE_LOG_TYPES} AND p0.amount > 0
    )`;

const num = (v) => Number(v) || 0;

/**
 * Tandai nota "Compliment": dibayar (sebagian/seluruhnya) dengan Potong Saldo Kompensasi/Partnership/KOL
 * → tidak masuk revenue. Mengisi r.is_compliment = 0/1.
 */
export async function attachComplimentFlag(db, rows, idKey = 'id') {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean);
  for (const r of list) r.is_compliment = isNonRevenueMethod(r.payment_method) ? 1 : 0;
  const ids = [...new Set(list.map((r) => Number(r[idKey])).filter((n) => n > 0))];
  if (!ids.length) return rows;
  const [hits] = await db.query(
    `SELECT DISTINCT transaction_id FROM tr_payment_log
     WHERE transaction_id IN (?) AND log_type IN ${REVENUE_LOG_TYPES} AND amount > 0
       AND ${NON_REVENUE_SQL('payment_method')}`,
    [ids]
  );
  const set = new Set(hits.map((h) => Number(h.transaction_id)));
  for (const r of list) if (set.has(Number(r[idKey]))) r.is_compliment = 1;
  return rows;
}

/**
 * Revenue satu outlet dalam rentang waktu: { tunai, nonTunai, total, notaCount, byMethod }.
 * `to` null = sampai sekarang.
 */
export async function getRevenueSplit({ outletId, from, to = null }, conn = myWaschenPool) {
  const until = to || '9999-12-31 23:59:59';
  const [rows] = await conn.query(
    `SELECT rp.method, COUNT(DISTINCT rp.transaction_id) AS nota_count, SUM(rp.amount) AS amount
     FROM (${REVENUE_PAYMENTS_SQL}) rp
     JOIN tr_transaction t ON t.id = rp.transaction_id
     WHERE t.outlet_id = ? AND t.is_delete_requested = 0
     GROUP BY rp.method`,
    [...revenuePaymentParams(from, until), outletId]
  );
  const [[cnt]] = await conn.query(
    `SELECT COUNT(DISTINCT rp.transaction_id) AS n
     FROM (${REVENUE_PAYMENTS_SQL}) rp
     JOIN tr_transaction t ON t.id = rp.transaction_id
     WHERE t.outlet_id = ? AND t.is_delete_requested = 0`,
    [...revenuePaymentParams(from, until), outletId]
  );
  let tunai = 0;
  let nonTunai = 0;
  const byMethod = {};
  for (const r of rows) {
    const amount = num(r.amount);
    const method = String(r.method || 'Lainnya').trim() || 'Lainnya';
    byMethod[method] = (byMethod[method] || 0) + amount;
    if (isTunaiMethod(method)) tunai += amount;
    else nonTunai += amount;
  }
  const nonRev = await getNonRevenueSplit({ outletId, from, to: until }, conn);
  const adj = await getBackdateCashAdjust({ outletId, from, to: until }, conn);
  return {
    tunai,
    nonTunai,
    total: tunai + nonTunai,
    // Uang tunai fisik yang diterima (laci / setoran) di rentang ini — beda dari revenue tunai hanya
    // bila ada pelunasan tunai backdate (revenue ke tanggal bayar, uang ke shift saat diinput).
    cashTunai: tunai + adj.cashIn - adj.cashOut,
    backdateCashIn: adj.cashIn,
    backdateCashOut: adj.cashOut,
    notaCount: num(cnt?.n),
    byMethod,
    nonRevenue: nonRev.total,
    nonRevenueByMethod: nonRev.byMethod
  };
}

/**
 * Waktu uang benar-benar diterima/diinput. Pelunasan backdate: created_at = tanggal bayar (revenue),
 * waktu input asli ada di catatan "[Backdate: dibayar YYYY-MM-DD, diinput YYYY-MM-DD HH:MM(:SS)]".
 */
export const RECEIVED_AT_SQL = (a = 'pl') => `(CASE WHEN ${a}.notes LIKE '%[Backdate:%diinput %' THEN COALESCE(
    STR_TO_DATE(SUBSTRING(${a}.notes, LOCATE('diinput ', ${a}.notes) + 8, 19), '%Y-%m-%d %H:%i:%s'),
    STR_TO_DATE(SUBSTRING(${a}.notes, LOCATE('diinput ', ${a}.notes) + 8, 16), '%Y-%m-%d %H:%i')
  ) ELSE ${a}.created_at END)`;

/**
 * Pelunasan TUNAI backdate (keputusan user 2026-12-08): revenue ikut tanggal bayar, tetapi uangnya
 * tetap kas laci & wajib setor di shift saat diinput.
 * cashIn  = tunai backdate yang DIINPUT di rentang ini tapi revenue-nya di tanggal lain.
 * cashOut = tunai backdate yang revenue-nya di rentang ini tapi diinput di luar rentang.
 */
export async function getBackdateCashAdjust({ outletId, from, to = null }, conn = myWaschenPool) {
  const until = to || '9999-12-31 23:59:59';
  const [[row]] = await conn.query(
    `SELECT
       COALESCE(SUM(CASE WHEN x.recv BETWEEN ? AND ? AND NOT (x.created_at BETWEEN ? AND ?) THEN x.amount END), 0) AS cash_in,
       COALESCE(SUM(CASE WHEN x.created_at BETWEEN ? AND ? AND NOT (x.recv BETWEEN ? AND ?) THEN x.amount END), 0) AS cash_out
     FROM (
       SELECT pl.amount, pl.created_at, ${RECEIVED_AT_SQL('pl')} AS recv
       FROM tr_payment_log pl
       JOIN tr_transaction t ON t.id = pl.transaction_id
       WHERE pl.notes LIKE '%[Backdate:%' AND pl.log_type IN ${REVENUE_LOG_TYPES} AND pl.amount > 0
         AND ${TUNAI_SQL('pl.payment_method')}
         AND t.outlet_id = ? AND t.is_delete_requested = 0
     ) x`,
    [from, until, from, until, from, until, from, until, outletId]
  );
  return { cashIn: num(row?.cash_in), cashOut: num(row?.cash_out) };
}

/**
 * Pembayaran bukan revenue (Potong Saldo Kompensasi / Partnership / KOL) satu outlet di rentang [from, to]:
 * { total, byMethod } — tetap tanggung jawab shift yang menerimanya.
 */
export async function getNonRevenueSplit({ outletId, from, to = null }, conn = myWaschenPool) {
  const [rows] = await conn.query(
    `SELECT pl.payment_method AS method, SUM(pl.amount) AS amount
     FROM tr_payment_log pl
     JOIN tr_transaction t ON t.id = pl.transaction_id
     WHERE pl.log_type IN ${REVENUE_LOG_TYPES} AND pl.amount > 0
       AND pl.created_at >= ? AND pl.created_at <= ?
       AND ${NON_REVENUE_SQL('pl.payment_method')}
       AND t.outlet_id = ? AND t.is_delete_requested = 0
     GROUP BY pl.payment_method`,
    [from, to || '9999-12-31 23:59:59', outletId]
  );
  const byMethod = {};
  let total = 0;
  for (const r of rows) {
    const amount = num(r.amount);
    byMethod[r.method] = (byMethod[r.method] || 0) + amount;
    total += amount;
  }
  return { total, byMethod };
}

/**
 * Awal rentang pembayaran sebuah shift = tepat setelah closing shift sebelumnya di outlet itu
 * (fallback opened_at bila belum pernah ada closing). Selain Frontliner boleh menerima pembayaran
 * saat tidak ada shift terbuka; uang di sela antar-shift itu jadi tanggung jawab shift berikutnya,
 * sama seperti nota yatim (adoptOrphanTransactions). Rentang antar-shift tidak tumpang tindih
 * karena hanya satu shift boleh terbuka per outlet.
 */
export async function getShiftPaymentFrom(shift, conn = myWaschenPool) {
  if (!shift?.opened_at) return shift?.opened_at || null;
  const [[row]] = await conn.query(
    `SELECT DATE_ADD(MAX(closed_at), INTERVAL 1 SECOND) AS from_at
     FROM tr_cashier_shift
     WHERE outlet_id = ? AND id <> ? AND status = 'Closed'
       AND closed_at IS NOT NULL AND closed_at <= ?`,
    [shift.outlet_id, shift.id || 0, shift.opened_at]
  );
  return row?.from_at || shift.opened_at;
}

/** Revenue sebuah shift = pembayaran sejak closing shift sebelumnya sampai closed_at (atau sekarang). */
export async function getShiftRevenue(shift, conn = myWaschenPool) {
  const from = await getShiftPaymentFrom(shift, conn);
  return getRevenueSplit({ outletId: shift.outlet_id, from, to: shift.closed_at || null }, conn);
}
