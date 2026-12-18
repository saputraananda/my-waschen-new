import path from 'path';
import { isShiftOptionalCashier, resolveValidCashier } from '../utils/cashierGuard.js';
import { getEmployeeNames, fillFallbackNames } from '../utils/employeeName.js';
import { myWaschenPool } from '../db/pool.js';
import { emitDashboardRefresh } from '../socket.js';
import { applyDepositOnPayment } from '../utils/customerDeposit.js';
import { getWalletBalances, isWalletMethod } from '../utils/wallet.js';
import { getOutletFlags } from '../utils/dropPointOutlet.js';
import { resolvePaidAtList, backdateNote, paymentLogCreatedAt } from '../utils/backdatePayment.js';
import {
  insertPaymentLog,
  buildPaymentProofUrl,
  attachProofToPaymentLog, getProofLock,
  replaceProofFile,
  isProofUsedByLog
} from '../utils/paymentLog.js';
import { uploadPaymentReceipt, replaceUploadUrl, safeUnlinkAbsPath, safeUnlinkUploadUrl } from '../middleware/upload.js';

export const uploadPaymentProofMiddleware = uploadPaymentReceipt;

/**
 * GET /api/history/transactions/:id/payments
 */
export const getPaymentLogs = async (req, res) => {
  try {
    const { id } = req.params;
    const [orderRows] = await myWaschenPool.query(
      `SELECT t.id, t.order_no, t.grand_total, t.paid_amount, t.payment_status, t.payment_method,
              t.payment_proof_url, t.customer_id, t.cashier_employee_id,
              t.paid_at, t.settled_by_employee_id, t.settled_at,
              COALESCE(c.deposit_balance, 0) AS member_balance,
              COALESCE(c.deposit_balance, 0) AS customer_deposit_balance
       FROM tr_transaction t
       LEFT JOIN mst_customer c ON c.id = t.customer_id
       WHERE t.id = ? OR t.order_no = ?
       LIMIT 1`,
      [id, id]
    );
    if (!orderRows.length) {
      return res.status(404).json({ success: false, message: 'Nota tidak ditemukan' });
    }
    const order = orderRows[0];
    const [logs] = await myWaschenPool.query(
      `SELECT pl.*,
              COALESCE(NULLIF(TRIM(r.employee_name), ''), CONCAT('Karyawan #', pl.cashier_employee_id)) AS cashier_name
       FROM tr_payment_log pl
       LEFT JOIN mst_role r ON r.employee_id = pl.cashier_employee_id
       WHERE pl.transaction_id = ?
       ORDER BY pl.id ASC`,
      [order.id]
    );

    await fillFallbackNames(logs, 'cashier_employee_id', 'cashier_name');

    // Pelunasan gabungan: sertakan nomor batch, bukti batch, dan nota lain yang ikut dibayar
    const batchIds = [...new Set(logs.map((l) => Number(l.payment_batch_id)).filter(Boolean))];
    if (batchIds.length) {
      const [batchRows] = await myWaschenPool.query(
        `SELECT b.id, b.batch_no, b.payment_proof_url, b.customer_id, c.name AS customer_name
         FROM tr_payment_batch b
         LEFT JOIN mst_customer c ON c.id = b.customer_id
         WHERE b.id IN (?)`,
        [batchIds]
      );
      const [itemRows] = await myWaschenPool.query(
        `SELECT bi.batch_id, bi.transaction_id, bi.allocated_amount, t.order_no,
                t.customer_id, c.name AS customer_name
         FROM tr_payment_batch_item bi
         JOIN tr_transaction t ON t.id = bi.transaction_id
         LEFT JOIN mst_customer c ON c.id = t.customer_id
         WHERE bi.batch_id IN (?)
         ORDER BY bi.id ASC`,
        [batchIds]
      );
      const batchMap = new Map(batchRows.map((b) => [Number(b.id), b]));
      for (const log of logs) {
        const b = batchMap.get(Number(log.payment_batch_id));
        if (!b) continue;
        const notas = itemRows.filter((i) => Number(i.batch_id) === Number(b.id));
        log.batch_no = b.batch_no;
        log.batch_proof_url = b.payment_proof_url || null;
        log.batch_total = notas.reduce((s, i) => s + (Number(i.allocated_amount) || 0), 0);
        // Pembayar batch (pelanggan yang membayar). Joinan = ada nota milik pelanggan lain.
        log.batch_payer_id = b.customer_id || null;
        log.batch_payer_name = b.customer_name || null;
        log.batch_paid_by_other = Boolean(b.customer_id) && Number(b.customer_id) !== Number(order.customer_id);
        log.batch_notas = notas.map((i) => ({
          transaction_id: i.transaction_id,
          order_no: i.order_no,
          allocated_amount: Number(i.allocated_amount) || 0,
          customer_id: i.customer_id,
          customer_name: i.customer_name || null,
          is_self: Number(i.transaction_id) === Number(order.id)
        }));
      }
    }

    let settledByName = null;
    if (order.settled_by_employee_id) {
      const [settlerRows] = await myWaschenPool.query(
        `SELECT COALESCE(NULLIF(TRIM(employee_name), ''), CONCAT('Karyawan #', employee_id)) AS name
         FROM mst_role WHERE employee_id = ? LIMIT 1`,
        [order.settled_by_employee_id]
      );
      settledByName = settlerRows[0]?.name || (await getEmployeeNames([order.settled_by_employee_id])).get(Number(order.settled_by_employee_id)) || null;
    }

    const remaining = Math.max(0, parseFloat(order.grand_total) - parseFloat(order.paid_amount || 0));
    return res.status(200).json({
      success: true,
      data: {
        order: {
          ...order,
          settled_by_name: settledByName,
          // Saldo per kategori (Member/Deposit/Kompensasi/Partnership/KOL) untuk pilihan Potong Saldo
          wallet_balances: order.customer_id
            ? (await getWalletBalances(myWaschenPool, [order.customer_id])).get(Number(order.customer_id)) || null
            : null
        },
        logs,
        remaining,
        grandTotal: parseFloat(order.grand_total) || 0,
        paidAmount: parseFloat(order.paid_amount) || 0
      }
    });
  } catch (error) {
    console.error('Error getPaymentLogs:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil riwayat pembayaran', error: error.message });
  }
};

/**
 * POST /api/history/transactions/:id/payment-proof
 */
export const uploadPaymentProof = async (req, res) => {
  try {
    const { id } = req.params;
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'File bukti pembayaran wajib diupload' });
    }

    const proofUrl = buildPaymentProofUrl(path.basename(req.file.filename || req.file.path));
    const [orderRows] = await myWaschenPool.query(
      'SELECT id, outlet_id, payment_status, payment_proof_url FROM tr_transaction WHERE id = ? OR order_no = ? LIMIT 1',
      [id, id]
    );
    if (!orderRows.length) {
      await safeUnlinkAbsPath(req.file.path);
      return res.status(404).json({ success: false, message: 'Nota tidak ditemukan' });
    }

    const order = orderRows[0];
    const beforePayment = req.query?.stage === 'before_payment';

    // stage=before_payment = bukti untuk pembayaran berikutnya: hanya simpan file, PATCH pembayaran yang
    // mencatatnya di nota & log baru. Nota yang sudah lunas tidak menerima bukti pembayaran baru.
    if (beforePayment) {
      if (order.payment_status === 'Lunas') {
        await safeUnlinkAbsPath(req.file.path);
        return res.status(409).json({ success: false, message: 'Nota sudah lunas, bukti pembayaran tidak bisa ditambah / ditimpa' });
      }
      return res.status(200).json({
        success: true,
        message: 'Bukti pembayaran tersimpan',
        data: { paymentProofUrl: proofUrl }
      });
    }

    // Nota yang sudah dibayar dan sudah punya bukti: bukti TIDAK BOLEH ditimpa oleh apa pun
    const lockMessage = await getProofLock(myWaschenPool, order);
    if (lockMessage) {
      await safeUnlinkAbsPath(req.file.path);
      return res.status(409).json({ success: false, message: lockMessage, code: 'PROOF_LOCKED' });
    }

    await myWaschenPool.query(
      'UPDATE tr_transaction SET payment_proof_url = ?, updated_at = NOW() WHERE id = ?',
      [proofUrl, order.id]
    );

    // Bukti per pembayaran: unggahan sesudah bayar (TTD tunai / bukti nota baru / menyusul) mengisi
    // pembayaran yang belum punya bukti.
    {
      await attachProofToPaymentLog(myWaschenPool, {
        transactionId: order.id,
        paymentStatus: order.payment_status,
        oldUrl: order.payment_proof_url,
        newUrl: proofUrl
      });
    }

    // Pelunasan gabungan: bukti yang menyusul di satu nota ikut mengisi nota lain di batch yang sama
    // (hanya yang masih kosong — bukti yang sudah ada tidak ditimpa).
    const [batchLogs] = await myWaschenPool.query(
      `SELECT DISTINCT payment_batch_id FROM tr_payment_log
       WHERE transaction_id = ? AND payment_batch_id IS NOT NULL AND payment_proof_url = ?`,
      [order.id, proofUrl]
    );
    for (const { payment_batch_id: batchId } of batchLogs) {
      await myWaschenPool.query(
        `UPDATE tr_payment_batch SET payment_proof_url = ?
         WHERE id = ? AND (payment_proof_url IS NULL OR payment_proof_url = '')`,
        [proofUrl, batchId]
      );
      const [siblings] = await myWaschenPool.query(
        `SELECT DISTINCT pl.transaction_id, t.outlet_id FROM tr_payment_log pl
         JOIN tr_transaction t ON t.id = pl.transaction_id
         WHERE pl.payment_batch_id = ? AND pl.transaction_id <> ?
           AND pl.log_type IN ('DP', 'Lunas', 'Pelunasan') AND pl.amount > 0
           AND (pl.payment_proof_url IS NULL OR pl.payment_proof_url = '')`,
        [batchId, order.id]
      );
      if (!siblings.length) continue;
      const ids = siblings.map((r) => r.transaction_id);
      await myWaschenPool.query(
        `UPDATE tr_payment_log SET payment_proof_url = ?
         WHERE payment_batch_id = ? AND transaction_id IN (?)
           AND log_type IN ('DP', 'Lunas', 'Pelunasan') AND amount > 0
           AND (payment_proof_url IS NULL OR payment_proof_url = '')`,
        [proofUrl, batchId, ids]
      );
      await myWaschenPool.query(
        `UPDATE tr_transaction SET payment_proof_url = ?, updated_at = NOW()
         WHERE id IN (?) AND (payment_proof_url IS NULL OR payment_proof_url = '')`,
        [proofUrl, ids]
      );
      for (const s of siblings) {
        emitDashboardRefresh('transaction:updated', { outletId: s.outlet_id, transactionId: s.transaction_id });
      }
    }

    emitDashboardRefresh('transaction:updated', { outletId: order.outlet_id, transactionId: order.id });

    return res.status(200).json({
      success: true,
      message: 'Bukti pembayaran berhasil diupload',
      data: { paymentProofUrl: proofUrl }
    });
  } catch (error) {
    console.error('Error uploadPaymentProof:', error);
    if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
    return res.status(500).json({ success: false, message: 'Gagal upload bukti pembayaran' });
  }
};

/**
 * DELETE /api/history/transactions/:id/payment-proof
 * Kosongkan URL di nota dan hapus file di server.
 */
export const deletePaymentProof = async (req, res) => {
  try {
    const { id } = req.params;
    const [orderRows] = await myWaschenPool.query(
      'SELECT id, outlet_id, payment_proof_url FROM tr_transaction WHERE id = ? OR order_no = ? LIMIT 1',
      [id, id]
    );
    if (!orderRows.length) {
      return res.status(404).json({ success: false, message: 'Nota tidak ditemukan' });
    }

    const order = orderRows[0];

    // Hapus bukti SATU pembayaran (galeri bukti per pembayaran di Detail Transaksi)
    const logId = Number(req.query?.logId) || null;
    if (logId) {
      const [logRows] = await myWaschenPool.query(
        'SELECT id, payment_proof_url FROM tr_payment_log WHERE id = ? AND transaction_id = ? LIMIT 1',
        [logId, order.id]
      );
      const url = logRows[0]?.payment_proof_url;
      if (!url) return res.status(404).json({ success: false, message: 'Bukti pembayaran tidak ditemukan' });
      await myWaschenPool.query('UPDATE tr_payment_log SET payment_proof_url = NULL WHERE id = ?', [logId]);
      if (order.payment_proof_url === url) {
        // Bukti di nota = bukti terakhir yang masih ada
        const [[latest]] = await myWaschenPool.query(
          `SELECT payment_proof_url FROM tr_payment_log
           WHERE transaction_id = ? AND payment_proof_url IS NOT NULL AND payment_proof_url <> ''
           ORDER BY id DESC LIMIT 1`,
          [order.id]
        );
        await myWaschenPool.query(
          'UPDATE tr_transaction SET payment_proof_url = ?, updated_at = NOW() WHERE id = ?',
          [latest?.payment_proof_url || null, order.id]
        );
      }
      if (!(await isProofUsedByLog(myWaschenPool, url))) await safeUnlinkUploadUrl(url);
      emitDashboardRefresh('transaction:updated', { outletId: order.outlet_id, transactionId: order.id });
      return res.status(200).json({ success: true, message: 'Bukti pembayaran dihapus' });
    }

    await myWaschenPool.query(
      'UPDATE tr_transaction SET payment_proof_url = NULL, updated_at = NOW() WHERE id = ?',
      [order.id]
    );
    if (order.payment_proof_url) {
      // Bukti dihapus → lepas juga dari log pembayaran nota ini
      await myWaschenPool.query(
        'UPDATE tr_payment_log SET payment_proof_url = NULL WHERE transaction_id = ? AND payment_proof_url = ?',
        [order.id, order.payment_proof_url]
      );
      if (!(await isProofUsedByLog(myWaschenPool, order.payment_proof_url))) await safeUnlinkUploadUrl(order.payment_proof_url);
    }

    emitDashboardRefresh('transaction:updated', { outletId: order.outlet_id, transactionId: order.id });
    return res.status(200).json({ success: true, message: 'Bukti pembayaran dihapus' });
  } catch (error) {
    console.error('Error deletePaymentProof:', error);
    return res.status(500).json({ success: false, message: 'Gagal menghapus bukti pembayaran' });
  }
};

/**
 * PATCH /api/history/transactions/:id/payment
 * Pelunasan nota DP / Outstanding. Nominal dikunci = sisa tagihan (Phase 13):
 * tidak ada kembalian, deposit, atau refund kelebihan bayar di sini.
 * `additionalAmount` dari client hanya dicek, harus sama dengan sisa tagihan.
 */
export const updateTransactionPayment = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  try {
    const { id } = req.params;
    const {
      paymentMethod,
      additionalAmount,
      paymentProofUrl,
      notes,
      cashierEmployeeId,
      paidDate,
      // true = bayar sebagian (cicil/DP susulan): nominal < sisa tagihan, status jadi DP
      partial,
      // Split payment: [{ method, amount, proofUrl }] — jumlahnya = nominal yang dibayar sekarang
      payments: rawPayments
    } = req.body;
    const isPartial = partial === true || partial === 'true' || partial === 1 || partial === '1';

    await connection.beginTransaction();

    const [orderRows] = await connection.query(
      'SELECT * FROM tr_transaction WHERE id = ? OR order_no = ? LIMIT 1 FOR UPDATE',
      [id, id]
    );
    if (!orderRows.length) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Nota tidak ditemukan' });
    }

    const order = orderRows[0];
    // Shift dicek di outlet nota; outlet tanpa shift (requires_shift = 0) boleh melunasi tanpa shift.
    // Selain Frontliner shift opsional: pembayarannya masuk ke shift outlet berikutnya yang dibuka
    // (rentang pembayaran shift dimulai dari closing shift sebelumnya, lihat getShiftPaymentFrom).
    const orderOutletFlags = await getOutletFlags(order.outlet_id, connection);
    const [openShiftRows] = await connection.query(
      `SELECT id FROM tr_cashier_shift WHERE outlet_id = ? AND status = 'Open' ORDER BY id DESC LIMIT 1`,
      [order.outlet_id]
    );
    const payActorId = (await resolveValidCashier(connection, req, cashierEmployeeId)) || Number(req.auth?.employeeId) || null;
    if (!openShiftRows.length && orderOutletFlags.requires_shift === 1
      && !(await isShiftOptionalCashier(connection, payActorId))) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        message: 'Pelunasan hanya bisa saat shift outlet sedang terbuka'
      });
    }

    const grandTotal = parseFloat(order.grand_total) || 0;
    const currentPaid = parseFloat(order.paid_amount) || 0;
    const remaining = Math.round(Math.max(0, grandTotal - currentPaid) * 100) / 100;
    if (remaining <= 0) {
      await connection.rollback();
      return res.status(400).json({ success: false, message: `Nota ${order.order_no} sudah lunas` });
    }

    const requested = additionalAmount === undefined || additionalAmount === null
      ? remaining
      : Math.round((parseFloat(additionalAmount) || 0) * 100) / 100;
    if (isPartial) {
      // Bayar sebagian: wajib > 0 dan < sisa tagihan (kelebihan bayar tetap lewat Refund)
      if (!(requested > 0) || requested >= remaining - 0.009) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: `Nominal bayar sebagian harus lebih dari Rp 0 dan kurang dari sisa tagihan Rp ${remaining.toLocaleString('id-ID')}`
        });
      }
    } else if (Math.abs(requested - remaining) > 0.009) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: `Nominal pelunasan harus sama dengan sisa tagihan Rp ${remaining.toLocaleString('id-ID')}`
      });
    }
    const payNow = isPartial ? requested : remaining;
    const newPaid = Math.round((currentPaid + payNow) * 100) / 100;
    const newRemaining = Math.round(Math.max(0, grandTotal - newPaid) * 100) / 100;

    const settlerId = cashierEmployeeId || order.cashier_employee_id || null;

    // Satu metode (lama) atau split beberapa metode; Potong Saldo tanpa bukti bayar
    const chunks = (Array.isArray(rawPayments) && rawPayments.length > 1
      ? rawPayments
      : [{ method: paymentMethod || order.payment_method || 'Tunai', amount: payNow, proofUrl: paymentProofUrl }]
    ).map((c) => ({
      method: String(c?.method || 'Tunai').trim() || 'Tunai',
      amount: Math.round((parseFloat(c?.amount) || 0) * 100) / 100,
      proofUrl: isWalletMethod(c?.method) ? null : (c?.proofUrl || null),
      // Tanggal bayar per metode (split); kosong = tanggal bayar utama
      paidDate: c?.paidDate || null
    }));
    if (chunks.length > 5 || chunks.some((c) => !(c.amount > 0))
      || Math.abs(chunks.reduce((sum, c) => sum + c.amount, 0) - payNow) > 0.5) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: `Jumlah pembayaran split harus sama dengan nominal bayar Rp ${payNow.toLocaleString('id-ID')} (maks. 5 metode)`
      });
    }
    if (chunks.length === 1) chunks[0].amount = payNow;
    const method = chunks[chunks.length - 1].method;

    // Tanggal bayar tiap metode (backdate per metode); paid = pembayaran paling akhir untuk paid_at nota
    const paidRes = await resolvePaidAtList(connection, chunks, {
      fallbackDate: paidDate,
      transactionIds: [order.id],
      paymentMethod: paymentMethod || order.payment_method || 'Tunai'
    });
    if (paidRes.error) {
      await connection.rollback();
      return res.status(400).json({ success: false, message: paidRes.error });
    }
    const paid = paidRes.latest;

    let depositResult = null;
    let paidSoFar = currentPaid;
    for (const [ci, ch] of chunks.entries()) {
      // Saldo: potong nominal metode ini dari saldo kategorinya; metode lain tidak mengubah saldo.
      const dep = await applyDepositOnPayment(connection, {
        customerId: order.customer_id,
        orderNo: order.order_no,
        grandTotal: ch.amount,
        paymentMethod: ch.method,
        outletId: order.outlet_id,
        cashierEmployeeId: settlerId
      });
      if (dep?.depositDelta) depositResult = { depositDelta: (depositResult?.depositDelta || 0) + dep.depositDelta };
      paidSoFar = Math.round((paidSoFar + ch.amount) * 100) / 100;
      const isLast = ci === chunks.length - 1;
      const splitNote = chunks.length > 1 ? ` · split ${ci + 1}/${chunks.length}` : '';
      const sisaNow = Math.max(0, Math.round((grandTotal - paidSoFar) * 100) / 100);
      await insertPaymentLog(connection, {
        transactionId: order.id,
        logType: !isLast || isPartial ? 'DP' : (currentPaid <= 0 && ci === 0 ? 'Lunas' : 'Pelunasan'),
        amount: ch.amount,
        paymentMethod: ch.method,
        paymentProofUrl: ch.proofUrl,
        notes: (notes || (!isLast || isPartial
          ? `Bayar sebagian nota ${order.order_no} (sisa Rp ${sisaNow.toLocaleString('id-ID')})`
          : `Pelunasan nota ${order.order_no}`)) + splitNote + backdateNote(paidRes.list[ci]),
        cashierEmployeeId: settlerId,
        createdAt: paymentLogCreatedAt(paidRes.list[ci])
      });
    }

    const proofUrl = [...chunks].reverse().find((c) => c.proofUrl)?.proofUrl || order.payment_proof_url;

    if (isPartial) {
      // Masih ada sisa: status DP, belum ada settled_* (diisi saat lunas)
      await connection.query(
        `UPDATE tr_transaction SET
           payment_status = 'DP',
           payment_method = ?,
           paid_amount = ?,
           change_amount = 0,
           payment_proof_url = ?,
           paid_at = ${paid.sql},
           updated_at = NOW()
         WHERE id = ?`,
        [method, newPaid, proofUrl, ...paid.params, order.id]
      );
    } else {
    await connection.query(
      `UPDATE tr_transaction SET
         payment_status = 'Lunas',
         payment_method = ?,
         paid_amount = ?,
         change_amount = 0,
         payment_proof_url = ?,
         paid_at = ${paid.sql},
         settled_by_employee_id = ?,
         settled_at = ${paid.sql},
         updated_at = NOW()
       WHERE id = ?`,
      [method, grandTotal, proofUrl, ...paid.params, settlerId, ...paid.params, order.id]
    );
    }

    await connection.commit();

    emitDashboardRefresh('transaction:paid', {
      outletId: order.outlet_id,
      orderNo: order.order_no,
      transactionId: order.id
    });

    if (depositResult?.depositDelta) {
      emitDashboardRefresh('customer:updated', {
        outletId: order.outlet_id,
        customerId: order.customer_id
      });
    }

    // Hapus file bukti lama jika diganti URL baru
    // Bukti pembayaran sebelumnya (mis. bukti DP) tetap disimpan karena dipakai log-nya
    if (proofUrl && order.payment_proof_url && proofUrl !== order.payment_proof_url) {
      await replaceProofFile(myWaschenPool, order.payment_proof_url, proofUrl);
    }

    return res.status(200).json({
      success: true,
      message: isPartial
        ? `Pembayaran sebagian nota ${order.order_no} tersimpan (sisa Rp ${newRemaining.toLocaleString('id-ID')})`
        : `Pembayaran nota ${order.order_no} diperbarui (Lunas)`,
      data: {
        transactionId: order.id,
        orderNo: order.order_no,
        paymentStatus: isPartial ? 'DP' : 'Lunas',
        paymentMethod: method,
        payments: chunks.map((c) => ({ method: c.method, amount: c.amount })),
        paidAmount: isPartial ? newPaid : grandTotal,
        changeAmount: 0,
        remaining: isPartial ? newRemaining : 0,
        paymentProofUrl: proofUrl,
        depositDelta: depositResult?.depositDelta || 0
      }
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error updateTransactionPayment:', error);
    const isClient = /tidak cukup|kurang|harus/i.test(error.message || '');
    return res.status(isClient ? 400 : 500).json({
      success: false,
      message: error.message || 'Gagal memperbarui pembayaran',
      error: error.message
    });
  } finally {
    connection.release();
  }
};
