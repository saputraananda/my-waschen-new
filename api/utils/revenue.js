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
 *   - Potong Saldo Kompensasi / Partnership / KOL bukan revenue (lihat NON_REVENUE_SQL).
 *
 * DASHBOARD POS "Dengan Deposit" (sejak 2026-12-26, sama dengan SuperApp & Mobile Sales):
 *   - Top up Membership / Deposit = revenue outlet TEMPAT TOP UP, pada jam top up (loadTopupRows).
 *   - Pembayaran nota Potong Saldo Member / Deposit tidak dihitung lagi (uangnya sudah dihitung saat
 *     top up) — lihat WALLET_PAY_SQL. Rekap shift / setoran tidak memakai aturan ini.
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
  return {
    tunai,
    nonTunai,
    total: tunai + nonTunai,
    // Uang tunai yang disetor = revenue tunai. Keputusan user 2026-12-16: tunai backdate ikut TANGGAL BAYAR juga untuk setoran (uang tunai disetor = revenue tunai rentang shift).
    cashTunai: tunai,
    backdateCashIn: 0,
    backdateCashOut: 0,
    notaCount: num(cnt?.n),
    byMethod,
    nonRevenue: nonRev.total,
    nonRevenueByMethod: nonRev.byMethod
  };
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

const toMs = (v) => {
  if (v == null) return null;
  const ms = v instanceof Date ? v.getTime() : Date.parse(String(v).replace(' ', 'T') + '+07:00');
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Uang tunai fisik (cashTunai) banyak shift sekaligus — hasil sama dengan
 * getShiftRevenue(shift).cashTunai, tapi cukup 2 query untuk semua shift (bukan 5 query per shift).
 * shifts: [{ id, outlet_id, opened_at, closed_at }]. Return Map(shift.id → cashTunai).
 */
export async function getShiftsCashTunai(shifts, conn = myWaschenPool) {
  const list = (shifts || []).filter((s) => s && s.outlet_id && s.opened_at);
  const result = new Map();
  if (!list.length) return result;
  const outletIds = [...new Set(list.map((s) => Number(s.outlet_id)))];

  // 1) Awal rentang tiap shift = closing sebelumnya di outlet yang sama (+1 detik), fallback opened_at
  const [closings] = await conn.query(
    `SELECT id, outlet_id, closed_at FROM tr_cashier_shift
     WHERE outlet_id IN (?) AND status = 'Closed' AND closed_at IS NOT NULL`,
    [outletIds]
  );
  const closedByOutlet = new Map();
  for (const c of closings) {
    const k = Number(c.outlet_id);
    if (!closedByOutlet.has(k)) closedByOutlet.set(k, []);
    closedByOutlet.get(k).push({ id: Number(c.id), at: toMs(c.closed_at) });
  }
  const FAR = Number.MAX_SAFE_INTEGER;
  const ranges = list.map((s) => {
    const opened = toMs(s.opened_at);
    let prev = null;
    for (const c of closedByOutlet.get(Number(s.outlet_id)) || []) {
      if (c.id !== Number(s.id) && c.at != null && c.at <= opened && (prev == null || c.at > prev)) prev = c.at;
    }
    return { s, from: prev != null ? prev + 1000 : opened, to: s.closed_at ? toMs(s.closed_at) : FAR };
  });
  const minFrom = Math.min(...ranges.map((r) => r.from));
  const maxTo = Math.max(...ranges.map((r) => r.to));
  const fmt = (ms) => new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const fromStr = fmt(minFrom);
  const toStr = maxTo === FAR ? '9999-12-31 23:59:59' : fmt(maxTo);

  // 2) Pembayaran revenue TUNAI semua outlet terkait di rentang gabungan (definisi = REVENUE_PAYMENTS_SQL)
  const [payRows] = await conn.query(
    `SELECT t.outlet_id, rp.amount, rp.paid_at
     FROM (${REVENUE_PAYMENTS_SQL}) rp
     JOIN tr_transaction t ON t.id = rp.transaction_id
     WHERE t.outlet_id IN (?) AND t.is_delete_requested = 0 AND ${TUNAI_SQL('rp.method')}`,
    [...revenuePaymentParams(fromStr, toStr), outletIds]
  );

  const pays = payRows.map((p) => ({ o: Number(p.outlet_id), a: num(p.amount), at: toMs(p.paid_at) }));

  for (const { s, from, to } of ranges) {
    const o = Number(s.outlet_id);
    const inR = (ms) => ms != null && ms >= from && ms <= to;
    let tunai = 0;
    for (const p of pays) if (p.o === o && inR(p.at)) tunai += p.a;
    result.set(Number(s.id), tunai);
  }
  return result;
}

/* ── Top up uang masuk (Dashboard POS "Dengan Deposit") ──────────────────────
 * SALINAN aturan SuperApp controllers/MyWaschen/utils/topupRevenue.js — ubah bersamaan.
 *   tr_customer_deposit type 'Topup', wallet Member / Deposit, amount > 0, diakui pada created_at,
 *   outlet = d.outlet_id (outlet tempat top up). Bonus saldo ("Bonus Rp …" di notes) dikurangi,
 *   paket / catatan KOL tidak dihitung. */
export const WALLET_PAY_SQL = (col) => `(LOWER(COALESCE(${col}, '')) REGEXP 'potong saldo (member|deposit)')`;

const BONUS_RE = /Bonus\s*Rp\s*([\d.]+)/i;
export const topupBonusOf = (notes) => {
  const m = BONUS_RE.exec(String(notes || ''));
  return m ? Number(m[1].replace(/\./g, '')) || 0 : 0;
};

/** [{ id, customer_id, customer_name, customer_phone, amount, method, wallet, package_name, paid_at, day, cashier_employee_id }] */
export async function loadTopupRows({ from, to, outletId = null }, conn = myWaschenPool) {
  const [rows] = await conn.query(
    `SELECT d.id, d.customer_id, d.amount, d.payment_method AS method, COALESCE(d.wallet, 'Member') AS wallet,
            d.notes, d.created_at AS paid_at, DATE_FORMAT(d.created_at, '%Y-%m-%d') AS day,
            d.cashier_employee_id, c.name AS customer_name, c.phone AS customer_phone, p.name AS package_name
     FROM tr_customer_deposit d
     LEFT JOIN tr_membership m ON m.id = d.membership_id
     LEFT JOIN mst_membership_package p ON p.id = m.package_id
     LEFT JOIN mst_customer c ON c.id = d.customer_id
     WHERE d.type = 'Topup'
       AND COALESCE(d.wallet, 'Member') IN ('Member', 'Deposit')
       AND d.amount > 0
       AND d.created_at >= ? AND d.created_at <= ?
       AND COALESCE(p.tier, '') <> 'KOL'
       ${outletId ? 'AND d.outlet_id = ?' : ''}
     ORDER BY d.created_at DESC, d.id DESC`,
    outletId ? [from, to, outletId] : [from, to]
  );
  return rows
    .filter((r) => !/\bKOL\b/.test(String(r.notes || '')))
    .map((r) => ({ ...r, amount: Math.max(0, num(r.amount) - topupBonusOf(r.notes)) }))
    .filter((r) => r.amount > 0);
}
