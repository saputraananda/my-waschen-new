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
  cashierEmployeeId
}) => {
  await connection.query(
    `INSERT INTO tr_payment_log
     (transaction_id, log_type, amount, payment_method, payment_proof_url, notes, cashier_employee_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      transactionId,
      logType,
      parseFloat(amount) || 0,
      paymentMethod || null,
      paymentProofUrl || null,
      notes || null,
      cashierEmployeeId || null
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

/** Ganti bukti di nota: hapus file lama hanya bila tidak dipakai log pembayaran mana pun. */
export async function replaceProofFile(db, oldUrl, newUrl) {
  if (!oldUrl || !newUrl || String(oldUrl) === String(newUrl)) return false;
  if (await isProofUsedByLog(db, oldUrl)) return false;
  const { replaceUploadUrl } = await import('../middleware/upload.js');
  return replaceUploadUrl(oldUrl, newUrl);
}

/**
 * Bukti yang diunggah SESUDAH pembayaran tercatat (TTD tunai, bukti nota baru) → pasang ke pembayaran
 * aktif terakhir bila belum punya bukti. Nota Lunas yang buktinya diganti → log ikut diganti.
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
     ORDER BY id DESC LIMIT 1`,
    [transactionId]
  );
  if (missing.length) {
    await db.query('UPDATE tr_payment_log SET payment_proof_url = ? WHERE id = ?', [newUrl, missing[0].id]);
    return;
  }
  const [rows] = await db.query(
    `SELECT id, payment_proof_url FROM tr_payment_log
     WHERE transaction_id = ? AND log_type IN ('DP', 'Lunas', 'Pelunasan') AND amount > 0
     ORDER BY id DESC LIMIT 1`,
    [transactionId]
  );
  const log = rows[0];
  if (!log) return;
  const replaceSame = paymentStatus === 'Lunas' && oldUrl && log.payment_proof_url === oldUrl;
  if (!log.payment_proof_url || replaceSame) {
    await db.query('UPDATE tr_payment_log SET payment_proof_url = ? WHERE id = ?', [newUrl, log.id]);
  }
}
