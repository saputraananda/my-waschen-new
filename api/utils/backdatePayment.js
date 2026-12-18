import { myWaschenPool } from '../db/pool.js';

/**
 * Bayar Backdate: admin Super App (Master Data › Metode Pembayaran) bisa mengizinkan kasir memilih
 * tanggal pelunasan di masa lalu. Setelan disimpan di mst_payment_backdate (satu baris, id = 1).
 *
 * Yang di-backdate: tr_transaction.paid_at & settled_at DAN tr_payment_log.created_at (keputusan user
 * 2026-12-08): revenue & Daily Report mengikuti tanggal bayar, bukan tanggal input. Jamnya dijepit ke
 * dalam shift outlet di tanggal itu (bila ada) supaya masuk Daily Report shift hari tersebut.
 * Waktu input asli tetap tercatat di catatan log ("diinput ...").
 * Tunai boleh backdate: revenue DAN setoran tunai ikut tanggal bayar (keputusan user 2026-12-16;
 * sebelumnya uangnya ikut shift saat diinput). Waktu input asli tetap dicatat di catatan log.
 */
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Setelan backdate: { enabled, outletIds } — outletIds null = semua outlet, array = hanya outlet itu
 * (keputusan user 2026-12-16, diatur di Super App). Tabel belum ada = nonaktif.
 */
export const getBackdateSetting = async (db = myWaschenPool) => {
  let rows;
  try {
    [rows] = await db.query('SELECT is_active, outlet_ids FROM mst_payment_backdate WHERE id = 1 LIMIT 1');
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return { enabled: false, outletIds: null };
    // Kolom outlet_ids belum dibuat (Super App belum deploy) = berlaku semua outlet
    if (err?.code === 'ER_BAD_FIELD_ERROR') {
      [rows] = await db.query('SELECT is_active FROM mst_payment_backdate WHERE id = 1 LIMIT 1');
    } else throw err;
  }
  const enabled = Number(rows[0]?.is_active) === 1;
  let outletIds = null;
  try {
    const arr = rows[0]?.outlet_ids ? JSON.parse(rows[0].outlet_ids) : null;
    if (Array.isArray(arr)) outletIds = arr.map(Number).filter((n) => n > 0);
  } catch (_) { outletIds = null; }
  return { enabled, outletIds };
};

/** true bila backdate boleh untuk outlet ini (outletId kosong = cukup cek saklar utama). */
export const isBackdateAllowedFor = (setting, outletId) => {
  if (!setting?.enabled) return false;
  if (!setting.outletIds || !outletId) return true;
  return setting.outletIds.includes(Number(outletId));
};

/** true bila admin mengizinkan bayar backdate (untuk outlet tertentu bila diberikan). */
export const isBackdatePaymentEnabled = async (db = myWaschenPool, outletId = null) =>
  isBackdateAllowedFor(await getBackdateSetting(db), outletId);

/**
 * Validasi tanggal bayar dari client.
 * - kosong / hari ini → { sql: 'NOW()', params: [] } (perilaku lama)
 * - tanggal lampau → hanya bila diizinkan; tidak boleh sebelum tanggal nota
 * Return { error } bila ditolak.
 */
export const resolvePaidAt = async (connection, { paidDate, transactionIds = [], paymentMethod = '' }) => {
  const raw = String(paidDate || '').trim();
  if (!raw) return { sql: 'NOW()', params: [], backdated: false };
  if (!YMD.test(raw)) return { error: 'Format tanggal bayar tidak valid (YYYY-MM-DD)' };

  const [[{ today }]] = await connection.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
  if (raw > today) return { error: 'Tanggal bayar tidak boleh di masa depan' };
  if (raw === today) return { sql: 'NOW()', params: [], backdated: false };

  const setting = await getBackdateSetting(connection);
  if (!setting.enabled) {
    return { error: 'Bayar backdate sedang tidak diizinkan admin. Muat ulang halaman lalu coba lagi.' };
  }

  if (transactionIds.length) {
    const marks = transactionIds.map(() => '?').join(',');
    const [rows] = await connection.query(
      `SELECT t.order_no, t.outlet_id, o.name AS outlet_name, DATE_FORMAT(t.order_date, '%Y-%m-%d') AS order_day
       FROM tr_transaction t LEFT JOIN mst_outlet o ON o.id = t.outlet_id
       WHERE t.id IN (${marks})`,
      transactionIds
    );
    // Hanya outlet yang diizinkan admin (dilihat dari outlet pemilik nota)
    const blocked = rows.find((r) => !isBackdateAllowedFor(setting, r.outlet_id));
    if (blocked) {
      return { error: `Bayar backdate tidak diizinkan untuk outlet ${blocked.outlet_name || `#${blocked.outlet_id}`} (nota ${blocked.order_no}). Pakai tanggal hari ini.` };
    }
    const tooEarly = rows.find((r) => r.order_day && raw < r.order_day);
    if (tooEarly) {
      return { error: `Tanggal bayar tidak boleh sebelum tanggal nota ${tooEarly.order_no} (${tooEarly.order_day})` };
    }
  }

  // Jam = jam input, dijepit ke dalam shift outlet pada tanggal itu supaya masuk Daily Report hari tsb
  const [[{ now }]] = await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS now");
  let paidAt = `${raw} ${now.slice(11)}`;
  if (transactionIds.length) {
    const [[o]] = await connection.query('SELECT outlet_id FROM tr_transaction WHERE id = ? LIMIT 1', [transactionIds[0]]);
    if (o?.outlet_id) {
      const [[shift]] = await connection.query(
        `SELECT DATE_FORMAT(opened_at, '%Y-%m-%d %H:%i:%s') AS opened,
                DATE_FORMAT(closed_at, '%Y-%m-%d %H:%i:%s') AS closed
         FROM tr_cashier_shift
         WHERE outlet_id = ? AND opened_at >= ? AND opened_at < DATE_ADD(?, INTERVAL 1 DAY)
         ORDER BY opened_at DESC LIMIT 1`,
        [o.outlet_id, raw, raw]
      );
      if (shift?.opened && paidAt < shift.opened) paidAt = shift.opened;
      if (shift?.closed && paidAt > shift.closed) paidAt = shift.closed;
    }
  }
  return { sql: '?', params: [paidAt], backdated: true, date: raw, paidAt, inputAt: now };
};

/** Catatan audit di log pembayaran untuk pelunasan backdate (waktu input asli tetap tercatat). */
export const backdateNote = (paid) =>
  (paid?.backdated ? ` [Backdate: dibayar ${paid.date}, diinput ${paid.inputAt || '-'}]` : '');

/** created_at log pembayaran: tanggal bayar backdate, atau null (= NOW() bawaan tabel). */
export const paymentLogCreatedAt = (paid) => (paid?.backdated ? paid.paidAt : null);

/**
 * Split payment dengan tanggal bayar per metode (keputusan user 2026-12-18): tiap metode boleh punya
 * paidDate sendiri (mis. QRIS dibayar kemarin, Tunai hari ini). `items` = [{ paidDate }] sejajar dengan
 * daftar metode; paidDate kosong = pakai `fallbackDate` (tanggal metode utama / lama).
 * Return { error } atau { list: [paid per metode], latest } — latest = pembayaran paling akhir, dipakai
 * untuk paid_at / settled_at nota (hari ini bila ada metode yang tidak di-backdate).
 */
export const resolvePaidAtList = async (connection, items, { fallbackDate, transactionIds = [], paymentMethod = '' } = {}) => {
  const cache = new Map();
  const list = [];
  for (const it of items) {
    const date = String(it?.paidDate || fallbackDate || '').trim();
    if (!cache.has(date)) {
      const paid = await resolvePaidAt(connection, { paidDate: date, transactionIds, paymentMethod });
      if (paid.error) return { error: paid.error };
      cache.set(date, paid);
    }
    list.push(cache.get(date));
  }
  const latest = list.find((p) => !p.backdated)
    || list.reduce((best, p) => (!best || p.paidAt > best.paidAt ? p : best), null)
    || { sql: 'NOW()', params: [], backdated: false };
  return { list, latest };
};
