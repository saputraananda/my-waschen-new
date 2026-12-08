import path from 'path';
import { buildUploadPublicUrl, PAYMENT_RECEIPT_SUBDIR } from '../middleware/upload.js';

/**
 * Helper log & resolve status pembayaran transaksi
 */
export const insertPaymentLog = async (connection, {
  transactionId,
  logType,
  amount,
  paymentMethod,
  paymentProofUrl,
  notes,
  cashierEmployeeId,
  createdAt = null
}) => {
  await connection.query(
    `INSERT INTO tr_payment_log
     (transaction_id, log_type, amount, payment_method, payment_proof_url, notes, cashier_employee_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, NOW()))`,
    [
      transactionId,
      logType,
      parseFloat(amount) || 0,
      paymentMethod || null,
      paymentProofUrl || null,
      notes || null,
      cashierEmployeeId || null,
      createdAt || null
    ]
  );
};

export const resolvePaymentStatus = (paidAmount, grandTotal) => {
  const paid = parseFloat(paidAmount) || 0;
  const total = parseFloat(grandTotal) || 0;
  if (paid <= 0) return 'Outstanding';
  if (paid >= total) return 'Lunas';
  return 'DP';
};

/**
 * URL publik bukti bayar mengikuti UPLOAD_BASE_DIR (+ assets/payment_receipt)
 */
export const buildPaymentProofUrl = (filename) => {
  if (!filename) return null;
  const name = path.basename(filename);
  return buildUploadPublicUrl(`${PAYMENT_RECEIPT_SUBDIR}/${name}`);
};

/**
 * Bukti bayar per pembayaran (DP, cicilan, pelunasan).
 * tr_transaction.payment_proof_url hanya menyimpan bukti TERAKHIR; bukti tiap pembayaran ada di
 * tr_payment_log.payment_proof_url. File bukti lama TIDAK boleh dihapus selama masih dipakai log.
 */
export async function isProofUsedByLog(db, url) {
  if (!url) return false;
  const [rows] = await db.query('SELECT id FROM tr_payment_log WHERE payment_proof_url = ? LIMIT 1', [url]);
  return rows.length > 0;
}

/**
 * Dulu: hapus file bukti lama saat diganti. Sekarang file bukti TIDAK PERNAH dihapus otomatis
 * (bukti pembayaran tidak boleh hilang/tertimpa); hanya tombol hapus bukti yang menghapus file.
 */
export async function replaceProofFile() {
  return false;
}

export const PROOF_LOCKED_MESSAGE = 'Bukti pembayaran nota ini sudah ada dan tidak bisa ditimpa. Bila buktinya salah, hapus dulu bukti tersebut.';

/**
 * Kunci bukti: nota yang sudah dibayar dan sudah punya bukti tidak boleh menerima unggahan bukti baru.
 * Unggahan hanya boleh mengisi pembayaran yang BELUM punya bukti (bukti menyusul / TTD tunai / nota baru).
 * Mengembalikan pesan penolakan, atau null bila boleh.
 */
export async function getProofLock(db, order) {
  const has = (u) => !!(u && String(u).trim());
  const [logs] = await db.query(
    `SELECT payment_proof_url FROM tr_payment_log
     WHERE transaction_id = ? AND log_type IN ('DP', 'Lunas', 'Pelunasan') AND amount > 0`,
    [order.id]
  );
  if (!logs.length) {
    // Nota lama tanpa log pembayaran: terkunci bila sudah dibayar dan punya bukti
    return has(order.payment_proof_url) && ['Lunas', 'DP'].includes(order.payment_status) ? PROOF_LOCKED_MESSAGE : null;
  }
  if (logs.every((l) => has(l.payment_proof_url))) return PROOF_LOCKED_MESSAGE;
  // Bukti lama tersimpan di nota (belum terpasang ke log) juga dilindungi
  if (has(order.payment_proof_url) && !logs.some((l) => l.payment_proof_url === order.payment_proof_url)) {
    return PROOF_LOCKED_MESSAGE;
  }
  return null;
}

/**
 * Bukti yang diunggah SESUDAH pembayaran tercatat (TTD tunai, bukti nota baru) → pasang ke pembayaran
 * aktif terakhir bila belum punya bukti. Bukti yang sudah ada tidak pernah ditimpa.
 * Unggahan sebelum PATCH pembayaran berikutnya (nota DP/Outstanding) tidak menyentuh log lama;
 * PATCH pembayaran sendiri yang menyimpan bukti di log barunya.
 */
export async function attachProofToPaymentLog(db, { transactionId, paymentStatus, oldUrl, newUrl }) {
  if (!transactionId || !newUrl) return;
  // Bukti menyusul (mis. outlet event): isi dulu pembayaran aktif terbaru yang BELUM punya bukti
  const [missing] = await db.query(
    `SELECT id FROM tr_payment_log
     WHERE transaction_id = ? AND log_type IN ('DP', 'Lunas', 'Pelunasan') AND amount > 0
       AND (payment_proof_url IS NULL OR payment_proof_url = '')
       AND COALESCE(payment_method, '') NOT LIKE 'Potong Saldo%'
     ORDER BY id DESC LIMIT 1`,
    [transactionId]
  );
  if (missing.length) {
    await db.query('UPDATE tr_payment_log SET payment_proof_url = ? WHERE id = ?', [newUrl, missing[0].id]);
    return;
  }
  // Semua pembayaran sudah punya bukti → unggahan ini bukti TAMBAHAN (hanya di nota).
  // Bukti pembayaran yang sudah ada TIDAK pernah ditimpa; untuk mengganti, hapus dulu buktinya.
}
