import { walletFromMethod, getWalletBalances, insertDepositMutation } from './wallet.js';

/**
 * Mutasi saldo deposit pelanggan saat pembayaran transaksi.
 * Nominal bayar dikunci = grand_total (Phase 13): tidak ada lagi kembalian,
 * deposit, atau refund kelebihan bayar di sini. Kelebihan bayar diajukan
 * lewat aksi Refund di Riwayat (tr_transaction_refund).
 * - Saldo Member: potong grand_total (Payment_Debit)
 * - Metode lain: tercatat persis grand_total
 */
export async function applyDepositOnPayment(connection, {
  customerId,
  orderNo,
  grandTotal,
  paymentMethod,
  outletId,
  cashierEmployeeId
}) {
  const total = parseFloat(grandTotal) || 0;
  if (total <= 0) {
    return { paidAmount: 0, depositDelta: 0, balanceAfter: null };
  }

  const [pmRows] = await connection.query(
    `SELECT id, requires_member_balance FROM mst_payment_method
     WHERE is_active = 1 AND (name = ? OR label = ? OR code = ?)
     LIMIT 1`,
    [paymentMethod || '', paymentMethod || '', String(paymentMethod || '').toUpperCase()]
  );

  // Potong saldo per kategori (Member / Deposit / Kompensasi / Partnership / KOL)
  const wallet = walletFromMethod(paymentMethod) || (pmRows[0]?.requires_member_balance === 1 ? 'Member' : null);
  const isMemberBalance = wallet !== null;

  if (!isMemberBalance) {
    return { paidAmount: total, depositDelta: 0, balanceAfter: null, isMemberBalance: false };
  }

  const [custRows] = await connection.query(
    'SELECT id, deposit_balance FROM mst_customer WHERE id = ? LIMIT 1 FOR UPDATE',
    [customerId]
  );
  if (!custRows.length) {
    throw new Error('Pelanggan tidak ditemukan');
  }

  const balanceBefore = parseFloat(custRows[0].deposit_balance) || 0;
  const walletBal = (await getWalletBalances(connection, [customerId])).get(Number(customerId))?.[wallet] ?? 0;
  if (walletBal < total) {
    throw new Error(
      `Saldo ${wallet} tidak cukup (tersedia Rp ${walletBal.toLocaleString('id-ID')})`
    );
  }

  const balanceAfter = balanceBefore - total;

  await connection.query(
    'UPDATE mst_customer SET deposit_balance = ?, updated_at = NOW() WHERE id = ?',
    [balanceAfter, customerId]
  );

  // enum type: Topup | Payment_Debit | Refund | Bonus
  await insertDepositMutation(connection, {
    customer_id: customerId,
    outlet_id: outletId || null,
    cashier_employee_id: cashierEmployeeId || null,
    type: 'Payment_Debit',
    amount: total,
    balance_before: balanceBefore,
    balance_after: balanceAfter,
    payment_method: paymentMethod || `Potong Saldo ${wallet}`,
    notes: `Pembayaran nota ${orderNo}`
  }, wallet);

  return {
    paidAmount: total,
    depositDelta: -total,
    balanceAfter,
    isMemberBalance: true,
    wallet
  };
}
