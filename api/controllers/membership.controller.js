import { isWalletMethod, insertDepositMutation } from '../utils/wallet.js';
import { myWaschenPool } from '../db/pool.js';
import { todayWibISO, toWibDateKey, addWibDays } from '../utils/wib.js';
import { buildPaymentProofUrl } from '../utils/paymentLog.js';
import { safeUnlinkAbsPath } from '../middleware/upload.js';
import { emitDashboardRefresh } from '../socket.js';
import { getEmployeeNames } from '../utils/employeeNames.js';

/**
 * Outlet tempat paket berlaku (mst_membership_package_outlet, bisa banyak).
 * Kosong = paket umum (semua outlet). Tabel belum ada / belum diisi → pakai kolom lama outlet_id.
 */
async function attachPackageOutlets(conn, rows) {
  const ids = rows.map((r) => r.id);
  const map = new Map();
  if (ids.length) {
    try {
      const [links] = await conn.query('SELECT package_id, outlet_id FROM mst_membership_package_outlet WHERE package_id IN (?)', [ids]);
      for (const l of links) {
        if (!map.has(l.package_id)) map.set(l.package_id, []);
        map.get(l.package_id).push(Number(l.outlet_id));
      }
    } catch (err) {
      if (err?.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
  }
  return rows.map((r) => ({
    ...r,
    outlet_ids: map.get(r.id) || (r.outlet_id != null ? [Number(r.outlet_id)] : [])
  }));
}

/** Paket berlaku di outlet ini? (paket umum selalu berlaku) */
const packageAvailableAt = (pkg, outletId) => !pkg.outlet_ids.length || pkg.outlet_ids.includes(Number(outletId));

/**
 * Paket aktif untuk outlet: paket umum (tanpa outlet) berlaku di SEMUA outlet, ditambah paket yang
 * dipasang ke outlet itu. Paket khusus menggantikan paket umum dengan tier yang sama (mis. Gold Transyogi
 * menggantikan Gold umum di Transyogi) supaya tidak dobel. Paket Deposit selalu ikut tampil.
 * outlet_id pada hasil = outlet ini bila paket khusus (dipakai frontend: tanpa bonus saldo).
 */
async function listPackagesForOutlet(conn, outletId) {
  const [raw] = await conn.query(
    'SELECT * FROM mst_membership_package WHERE is_active = 1 ORDER BY top_up_amount ASC, id ASC'
  );
  const rows = (await attachPackageOutlets(conn, raw)).filter((r) => (outletId ? packageAvailableAt(r, outletId) : !r.outlet_ids.length));
  const ownTiers = new Set(
    rows.filter((r) => r.outlet_ids.length && r.tier && String(r.package_kind || 'Membership') === 'Membership')
      .map((r) => r.tier)
  );
  return rows
    .filter((r) => r.outlet_ids.length
      || String(r.package_kind || 'Membership') === 'Deposit'
      || !r.tier
      || !ownTiers.has(r.tier))
    .map((r) => ({ ...r, outlet_id: r.outlet_ids.length ? (Number(outletId) || r.outlet_ids[0]) : null }));
}

const isDepositPackage = (pkg) => String(pkg?.package_kind || 'Membership') === 'Deposit';

/**
 * GET /api/memberships/packages?outlet_id=
 */
export const getMembershipPackages = async (req, res) => {
  try {
    // Outlet yang punya paket sendiri (mst_membership_package.outlet_id) hanya menampilkan paketnya;
    // outlet lain memakai paket umum (outlet_id NULL).
    const outletId = parseInt(req.query.outlet_id, 10) || null;
    const rows = await listPackagesForOutlet(myWaschenPool, outletId);
    return res.status(200).json({
      success: true,
      data: rows
    });
  } catch (error) {
    console.error('Error fetching membership packages:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil daftar paket membership',
      error: error.message
    });
  }
};

/**
 * GET /api/memberships
 */
export const getMemberships = async (req, res) => {
  try {
    const { customer_id, outlet_id, status } = req.query;

    let sql = `
      SELECT m.*,
             c.name as customer_name,
             c.phone as customer_phone,
             st.name as spending_tier,
             p.name as package_name,
             p.tier as membership_tier,
             p.top_up_amount as package_top_up_amount
      FROM tr_membership m
      LEFT JOIN mst_customer c ON m.customer_id = c.id
      LEFT JOIN mst_customer_tier st ON c.spending_tier_id = st.id
      LEFT JOIN mst_membership_package p ON m.package_id = p.id
      WHERE 1=1
    `;
    const params = [];

    if (customer_id) {
      sql += ' AND m.customer_id = ?';
      params.push(customer_id);
    }

    if (outlet_id && outlet_id !== 'Semua') {
      sql += ' AND m.outlet_id = ?';
      params.push(outlet_id);
    }

    if (status && status !== 'Semua') {
      sql += ' AND m.status = ?';
      params.push(status);
    }

    sql += ' ORDER BY m.id DESC';

    const [rows] = await myWaschenPool.query(sql, params);
    return res.status(200).json({
      success: true,
      data: rows
    });
  } catch (error) {
    console.error('Error fetching memberships:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil data membership pelanggan',
      error: error.message
    });
  }
};

/**
 * GET /api/memberships/mutations?customer_id=
 * Riwayat mutasi saldo kartu (tr_customer_deposit) + bukti bayar top-up.
 */
export const getMembershipMutations = async (req, res) => {
  try {
    const customerId = parseInt(req.query.customer_id, 10);
    if (!customerId) {
      return res.status(400).json({ success: false, message: 'customer_id wajib diisi' });
    }

    const [rows] = await myWaschenPool.query(
      `SELECT id, type, amount, balance_before, balance_after, payment_method,
              payment_proof_url, membership_id, notes, created_at
       FROM tr_customer_deposit
       WHERE customer_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 200`,
      [customerId]
    );

    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    console.error('Error fetching membership mutations:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil riwayat mutasi saldo',
      error: error.message
    });
  }
};

/**
 * POST /api/memberships
 * Aktivasi / Top-Up Paket Membership Pelanggan
 * Rules:
 * 1. Menambah saldo deposit sebesar nominal pas paket (500K untuk Gold, 1M untuk Diamond) + bonus.
 * 2. Highest Tier Retention: Jika pelanggan sedang berada di Tier DIAMOND dan melakukan top-up paket GOLD (500K),
 *    saldo deposit bertambah +500K, masa aktif diperpanjang, namun tier pelanggan TETAP DIAMOND (retensi tier tertinggi).
 * 3. Mengupdate masa aktif (validity_days) dari tanggal kadaluarsa sebelumnya atau hari ini.
 * 4. Kelebihan bayar (paidAmount > top_up_amount):
 *    - change  → kembalian tunai (tidak masuk saldo)
 *    - deposit → kelebihan ditambahkan ke saldo deposit
 *    - refund  → kelebihan dicatat menunggu refund (tidak masuk saldo)
 * 5. Semua metode bayar (termasuk tunai) wajib melampirkan bukti bayar (multipart field `proof`),
 *    URL-nya disimpan di baris mutasi tr_customer_deposit.
 */
export const createMembership = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  let committed = false;
  try {
    const {
      customerId,
      packageId,
      outletId,
      paymentMethod,
      cashierEmployeeId,
      paidAmount: paidAmountRaw,
      overpaymentAction: overpaymentActionRaw
    } = req.body;

    if (!customerId || !packageId) {
      return res.status(400).json({
        success: false,
        message: 'Customer ID dan Package ID wajib diisi'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Bukti pembayaran wajib dilampirkan untuk setiap pembayaran membership.'
      });
    }
    const paymentProofUrl = req.file
      ? buildPaymentProofUrl(req.file.filename || req.file.path)
      : null;

    await connection.beginTransaction();

    // 1. Ambil detail paket membership yang dipilih
    const [pkgRows] = await connection.query(
      'SELECT * FROM mst_membership_package WHERE id = ? AND is_active = 1',
      [packageId]
    );

    if (pkgRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Paket membership tidak ditemukan' });
    }

    const [requestedPkg] = await attachPackageOutlets(connection, pkgRows);
    // Paket Deposit (Kompensasi/Partnership) tidak lewat aktivasi: diajukan & disetujui admin Alsa
    if (isDepositPackage(requestedPkg)) {
      await connection.rollback();
      return res.status(400).json({ success: false, message: 'Paket deposit diajukan lewat menu Ajukan Deposit (perlu persetujuan admin).' });
    }
    // Paket khusus outlet hanya bisa dibeli di outlet itu.
    if (!packageAvailableAt(requestedPkg, outletId)) {
      await connection.rollback();
      return res.status(400).json({ success: false, message: 'Paket membership ini tidak tersedia di outlet ini.' });
    }
    const topUpAmount = parseFloat(requestedPkg.top_up_amount) || 0;
    const validityDays = requestedPkg.validity_days || 180;

    // Bonus Saldo Deposit:
    // Paket Gold (500K) -> Bonus Rp 25.000 (Total saldo bertambah +525.000)
    // Paket Diamond (1M) -> Bonus Rp 50.000 (Total saldo bertambah +1.050.000)
    // Paket khusus outlet (mis. Transyogi) & paket KOL tanpa bonus saldo.
    let bonusAmount = 0;
    if (requestedPkg.outlet_ids.length || String(requestedPkg.tier) === 'KOL') {
      bonusAmount = 0;
    } else if (String(requestedPkg.tier).toLowerCase().includes('diamond') || topUpAmount >= 1000000) {
      bonusAmount = 50000;
    } else if (String(requestedPkg.tier).toLowerCase().includes('gold') || topUpAmount >= 500000) {
      bonusAmount = 25000;
    }

    const paidAmount = paidAmountRaw !== undefined && paidAmountRaw !== null && paidAmountRaw !== ''
      ? Math.round(parseFloat(paidAmountRaw) || 0)
      : topUpAmount;
    const overpaymentAction = String(overpaymentActionRaw || 'change').toLowerCase();

    if (isWalletMethod(paymentMethod)) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: 'Aktivasi/top-up membership tidak bisa memakai Potong Saldo Member.'
      });
    }

    if (paidAmount < topUpAmount) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: `Nominal bayar kurang. Minimal Rp ${topUpAmount.toLocaleString('id-ID')} (harga paket).`
      });
    }

    const excess = Math.max(0, Math.round((paidAmount - topUpAmount) * 100) / 100);
    let changeAmount = 0;
    let excessToDeposit = 0;
    let refundAmount = 0;

    if (excess > 0) {
      if (overpaymentAction === 'deposit') {
        excessToDeposit = excess;
      } else if (overpaymentAction === 'refund') {
        refundAmount = excess;
      } else {
        changeAmount = excess;
      }
    }

    const totalCredit = topUpAmount + bonusAmount + excessToDeposit;

    // 2. Ambil detail pelanggan & status membership aktif saat ini
    const [custRows] = await connection.query(
      `SELECT c.id, c.name, c.deposit_balance, c.active_membership_id,
              m.id as active_m_id, m.end_date as active_end_date, m.package_id as active_pkg_id,
              mpkg.tier as active_tier
       FROM mst_customer c
       LEFT JOIN tr_membership m ON c.active_membership_id = m.id AND m.status = 'Active' AND m.end_date >= CURDATE()
       LEFT JOIN mst_membership_package mpkg ON m.package_id = mpkg.id
       WHERE c.id = ? LIMIT 1`,
      [customerId]
    );

    if (!custRows.length) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Pelanggan tidak ditemukan' });
    }

    const customer = custRows[0];
    const balanceBefore = parseFloat(customer.deposit_balance) || 0;
    const balanceAfter = balanceBefore + totalCredit;

    const excessNote = excessToDeposit > 0
      ? ` + Kelebihan bayar Rp ${excessToDeposit.toLocaleString('id-ID')} (simpan ke saldo)`
      : changeAmount > 0
        ? ` | Kembalian tunai Rp ${changeAmount.toLocaleString('id-ID')}`
        : refundAmount > 0
          ? ` | Kelebihan Rp ${refundAmount.toLocaleString('id-ID')} menunggu refund`
          : '';
    const depositNotes = `Top Up Paket ${requestedPkg.name} (Bayar Rp ${paidAmount.toLocaleString('id-ID')} → Setoran paket Rp ${topUpAmount.toLocaleString('id-ID')} + Bonus Rp ${bonusAmount.toLocaleString('id-ID')}${excessNote})`;

    // Hierarchy Tier: Diamond > Platinum > Gold > KOL
    const TIER_RANK = { 'KOL': 1, 'Gold': 2, 'Platinum': 3, 'Diamond': 4 };
    const currentTier = customer.active_tier || null;
    const currentRank = currentTier ? (TIER_RANK[currentTier] || 1) : 0;
    const requestedRank = TIER_RANK[requestedPkg.tier] || 1;

    let finalPackageId = requestedPkg.id;
    let finalTier = requestedPkg.tier;

    // Highest Tier Retention Rule:
    // Jika pelanggan sudah memiliki Tier lebih tinggi (misal Diamond) lalu top up paket lebih rendah (Gold),
    // maka paket yang di-assign tetap mempertahankan paket/tier tertinggi (Diamond).
    if (customer.active_m_id && currentRank > requestedRank) {
      finalPackageId = customer.active_pkg_id;
      finalTier = currentTier;
    }

    // Hitung tanggal akhir (end_date) — kalender WIB
    const todayKey = todayWibISO();
    let startDate = todayKey;
    let endDate;

    const activeEndKey = toWibDateKey(customer.active_end_date);
    if (activeEndKey && activeEndKey > todayKey) {
      // Perpanjang dari tanggal kadaluarsa aktif saat ini
      endDate = addWibDays(activeEndKey, validityDays);
    } else {
      endDate = addWibDays(todayKey, validityDays);
    }

    // Nonaktifkan record membership lama jika ada
    if (customer.active_membership_id) {
      await connection.query(
        "UPDATE tr_membership SET status = 'Cancelled', updated_at = NOW() WHERE id = ?",
        [customer.active_membership_id]
      );
    }

    // Buat record membership baru yang aktif
    const [result] = await connection.query(
      `INSERT INTO tr_membership
       (customer_id, package_id, outlet_id, start_date, end_date, top_up_amount, status)
       VALUES (?, ?, ?, ?, ?, ?, 'Active')`,
      [
        customerId,
        finalPackageId,
        outletId || 2,
        startDate,
        endDate,
        topUpAmount
      ]
    );

    const membershipId = result.insertId;

    // Update active_membership_id & saldo deposit pelanggan di mst_customer
    await connection.query(
      `UPDATE mst_customer
       SET active_membership_id = ?,
           deposit_balance = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [membershipId, balanceAfter, customerId]
    );

    // Catat mutasi deposit
    await connection.query(
      `INSERT INTO tr_customer_deposit
       (customer_id, outlet_id, cashier_employee_id, type, amount, balance_before, balance_after, payment_method, payment_proof_url, membership_id, notes)
       VALUES (?, ?, ?, 'Topup', ?, ?, ?, ?, ?, ?, ?)`,
      [
        customerId,
        outletId || null,
        cashierEmployeeId || null,
        totalCredit,
        balanceBefore,
        balanceAfter,
        paymentMethod || 'Tunai',
        paymentProofUrl,
        membershipId,
        depositNotes
      ]
    );

    await connection.commit();
    committed = true;

    const extrasMsg = excessToDeposit > 0
      ? ` Kelebihan Rp ${excessToDeposit.toLocaleString('id-ID')} disimpan ke saldo.`
      : changeAmount > 0
        ? ` Kembalian tunai Rp ${changeAmount.toLocaleString('id-ID')}.`
        : refundAmount > 0
          ? ` Kelebihan Rp ${refundAmount.toLocaleString('id-ID')} menunggu refund.`
          : '';

    return res.status(201).json({
      success: true,
      message: `Top-up paket ${requestedPkg.name} berhasil! Setoran Rp ${topUpAmount.toLocaleString('id-ID')} + Bonus Saldo Rp ${bonusAmount.toLocaleString('id-ID')}. Total saldo bertambah +Rp ${totalCredit.toLocaleString('id-ID')}.${extrasMsg} Status Membership: ${finalTier.toUpperCase()}`,
      data: {
        membershipId,
        membershipTier: finalTier,
        topUpAmount,
        bonusAmount,
        paidAmount,
        excess,
        excessToDeposit,
        changeAmount,
        refundAmount,
        totalCredit,
        balanceAfter,
        startDate,
        endDate,
        paymentProofUrl
      }
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error creating membership:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengaktifkan paket membership',
      error: error.message
    });
  } finally {
    connection.release();
    // Transaksi batal → hapus file bukti yang sudah terunggah
    if (!committed && req.file?.path) await safeUnlinkAbsPath(req.file.path);
  }
};

/* ─────────────── Deposit Kompensasi / Partnership (perlu ACC admin Alsa) ─────────────── */

const parseRefs = (value) => {
  let list = value;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list
    .map((r) => ({ id: Number(r?.id) || null, order_no: String(r?.order_no || r?.orderNo || '').trim().slice(0, 40) }))
    .filter((r) => r.order_no && !seen.has(r.order_no) && seen.add(r.order_no))
    .slice(0, 20);
};

/**
 * Tanggal pengajuan / deposit yang dipilih kasir (YYYY-MM-DD, WIB).
 * Kosong / hari ini → null (pakai NOW()). Tanggal lain → tanggal itu + jam sekarang. Tidak boleh ke depan.
 * @returns {{ error?: string, sql: string, params: any[] }}
 */
function resolveEntryDate(value) {
  const v = String(value || '').trim();
  if (!v || v === todayWibISO()) return { sql: 'NOW()', params: [], date: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(`${v}T00:00:00+07:00`).getTime())) {
    return { error: 'Format tanggal tidak valid' };
  }
  if (v > todayWibISO()) return { error: 'Tanggal tidak boleh melebihi hari ini' };
  return { sql: 'TIMESTAMP(?, CURTIME())', params: [v], date: v };
}

/**
 * POST /api/memberships/deposit-requests
 * Body: { customerId, packageId, outletId, amount, reason, refTransactions?: [{id, order_no}] }
 * Saldo BELUM bertambah — menunggu persetujuan admin di Alora SuperApp.
 */
export const createDepositRequest = async (req, res) => {
  try {
    const { customerId, packageId, outletId, amount, reason } = req.body || {};
    const amt = Math.round(Number(amount) || 0);
    const why = String(reason || '').trim();
    if (!customerId || !packageId) return res.status(400).json({ success: false, message: 'Customer dan paket deposit wajib dipilih' });
    if (amt <= 0) return res.status(400).json({ success: false, message: 'Nominal deposit harus lebih dari 0' });
    if (!why) return res.status(400).json({ success: false, message: 'Alasan wajib diisi' });

    const [pkgRows] = await myWaschenPool.query('SELECT * FROM mst_membership_package WHERE id = ? AND is_active = 1 LIMIT 1', [packageId]);
    const [pkg] = await attachPackageOutlets(myWaschenPool, pkgRows);
    if (!pkg || !isDepositPackage(pkg)) return res.status(400).json({ success: false, message: 'Paket deposit tidak ditemukan' });
    if (Number(pkg.is_paid_deposit) === 1) {
      return res.status(400).json({ success: false, message: 'Deposit berbayar tidak perlu pengajuan — isi metode & bukti bayar, saldo langsung masuk.' });
    }
    if (!packageAvailableAt(pkg, outletId)) {
      return res.status(400).json({ success: false, message: 'Paket deposit ini tidak tersedia di outlet ini.' });
    }
    const [[cust]] = await myWaschenPool.query('SELECT id FROM mst_customer WHERE id = ? LIMIT 1', [customerId]);
    if (!cust) return res.status(404).json({ success: false, message: 'Pelanggan tidak ditemukan' });

    const refs = parseRefs(req.body?.refTransactions);
    const employeeId = Number(req.auth?.employeeId) || null;
    const when = resolveEntryDate(req.body?.requestDate);
    if (when.error) return res.status(400).json({ success: false, message: when.error });
    const [result] = await myWaschenPool.query(
      `INSERT INTO tr_deposit_request
         (customer_id, outlet_id, package_id, category, amount, reason, ref_transactions, status, source, requested_by_employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Pengajuan', 'POS', ?, ${when.sql})`,
      [customerId, Number(outletId) || null, pkg.id, pkg.name, amt, why.slice(0, 2000), refs.length ? JSON.stringify(refs) : null, employeeId, ...when.params]
    );
    emitDashboardRefresh('deposit-request:updated', { outletId: Number(outletId) || null, id: result.insertId });
    return res.status(201).json({
      success: true,
      message: `Pengajuan deposit ${pkg.name} Rp ${amt.toLocaleString('id-ID')} terkirim — menunggu persetujuan admin`,
      data: { id: result.insertId }
    });
  } catch (error) {
    console.error('Error createDepositRequest:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengajukan deposit' });
  }
};

/** GET /api/memberships/deposit-requests?outlet_id=&customer_id= — pengajuan terbaru (maks 100). */
export const getDepositRequests = async (req, res) => {
  try {
    const where = ['1=1'];
    const params = [];
    const outletId = parseInt(req.query.outlet_id, 10);
    const customerId = parseInt(req.query.customer_id, 10);
    if (outletId) { where.push('r.outlet_id = ?'); params.push(outletId); }
    if (customerId) { where.push('r.customer_id = ?'); params.push(customerId); }
    // Filter tanggal pengajuan (YYYY-MM-DD)
    const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    if (isDate(req.query.start_date)) { where.push('DATE(r.created_at) >= ?'); params.push(req.query.start_date); }
    if (isDate(req.query.end_date)) { where.push('DATE(r.created_at) <= ?'); params.push(req.query.end_date); }
    const [rows] = await myWaschenPool.query(
      `SELECT r.id, r.customer_id, c.name AS customer_name, c.phone AS customer_phone, r.outlet_id, r.package_id, r.category, r.amount,
              r.reason, r.ref_transactions, r.status, r.source, r.requested_by_employee_id, r.requested_by_name,
              r.reviewed_by_name, r.reviewed_at, r.rejected_reason, r.created_at
       FROM tr_deposit_request r
       LEFT JOIN mst_customer c ON c.id = r.customer_id
       WHERE ${where.join(' AND ')}
       ORDER BY r.id DESC LIMIT 500`,
      params
    );
    // Pengaju dari POS hanya tersimpan employee_id → nama diambil dari data karyawan
    const names = await getEmployeeNames(rows.map((r) => r.requested_by_employee_id));
    return res.json({
      success: true,
      data: rows.map((r) => ({
        ...r,
        requested_by_name: r.requested_by_name || names[r.requested_by_employee_id] || (r.requested_by_employee_id ? `Karyawan #${r.requested_by_employee_id}` : null),
        ref_transactions: parseRefs(r.ref_transactions)
      }))
    });
  } catch (error) {
    console.error('Error getDepositRequests:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat pengajuan deposit' });
  }
};

/**
 * PATCH /api/memberships/deposit-requests/:id — ubah pengajuan yang BELUM di-ACC.
 * Body: { packageId?, amount?, reason?, refTransactions? }
 */
export const updateDepositRequest = async (req, res) => {
  try {
    const id = Number(req.params.id) || 0;
    const [[cur]] = await myWaschenPool.query('SELECT * FROM tr_deposit_request WHERE id = ? LIMIT 1', [id]);
    if (!cur) return res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan' });
    if (cur.status !== 'Pengajuan') {
      return res.status(409).json({ success: false, message: `Pengajuan sudah ${cur.status.toLowerCase()} admin — tidak bisa diubah` });
    }
    const body = req.body || {};
    const amt = body.amount !== undefined ? Math.round(Number(body.amount) || 0) : Number(cur.amount);
    const why = body.reason !== undefined ? String(body.reason || '').trim() : cur.reason;
    if (amt <= 0) return res.status(400).json({ success: false, message: 'Nominal deposit harus lebih dari 0' });
    if (!why) return res.status(400).json({ success: false, message: 'Alasan wajib diisi' });

    let pkgId = cur.package_id;
    let category = cur.category;
    if (body.packageId && Number(body.packageId) !== Number(cur.package_id)) {
      const [pkgRows] = await myWaschenPool.query('SELECT * FROM mst_membership_package WHERE id = ? AND is_active = 1 LIMIT 1', [body.packageId]);
      const [pkg] = await attachPackageOutlets(myWaschenPool, pkgRows);
      if (!pkg || !isDepositPackage(pkg) || Number(pkg.is_paid_deposit) === 1) {
        return res.status(400).json({ success: false, message: 'Paket deposit tidak valid' });
      }
      if (!packageAvailableAt(pkg, cur.outlet_id)) {
        return res.status(400).json({ success: false, message: 'Paket deposit ini tidak tersedia di outlet ini.' });
      }
      pkgId = pkg.id;
      category = pkg.name;
    }
    const refs = body.refTransactions !== undefined ? parseRefs(body.refTransactions) : parseRefs(cur.ref_transactions);
    // Ganti tanggal pengajuan: jam pengajuan aslinya dipertahankan
    let dateSql = '';
    const dateParams = [];
    if (body.requestDate) {
      const when = resolveEntryDate(body.requestDate);
      if (when.error) return res.status(400).json({ success: false, message: when.error });
      dateSql = ', created_at = TIMESTAMP(?, TIME(created_at))';
      dateParams.push(when.date || todayWibISO());
    }

    // WHERE status = 'Pengajuan' → aman bila admin ACC bersamaan
    const [r] = await myWaschenPool.query(
      `UPDATE tr_deposit_request
       SET package_id = ?, category = ?, amount = ?, reason = ?, ref_transactions = ?${dateSql}
       WHERE id = ? AND status = 'Pengajuan'`,
      [pkgId, category, amt, why.slice(0, 2000), refs.length ? JSON.stringify(refs) : null, ...dateParams, id]
    );
    if (!r.affectedRows) return res.status(409).json({ success: false, message: 'Pengajuan sudah diproses admin — tidak bisa diubah' });
    emitDashboardRefresh('deposit-request:updated', { outletId: cur.outlet_id, id });
    return res.json({ success: true, message: 'Pengajuan deposit diperbarui' });
  } catch (error) {
    console.error('Error updateDepositRequest:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengubah pengajuan deposit' });
  }
};

/** DELETE /api/memberships/deposit-requests/:id — hapus pengajuan yang BELUM di-ACC (saldo belum berubah). */
export const deleteDepositRequest = async (req, res) => {
  try {
    const id = Number(req.params.id) || 0;
    const [[cur]] = await myWaschenPool.query('SELECT id, outlet_id, status FROM tr_deposit_request WHERE id = ? LIMIT 1', [id]);
    if (!cur) return res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan' });
    const [r] = await myWaschenPool.query("DELETE FROM tr_deposit_request WHERE id = ? AND status = 'Pengajuan'", [id]);
    if (!r.affectedRows) {
      return res.status(409).json({ success: false, message: `Pengajuan sudah ${String(cur.status).toLowerCase()} admin — tidak bisa dihapus` });
    }
    emitDashboardRefresh('deposit-request:updated', { outletId: cur.outlet_id, id });
    return res.json({ success: true, message: 'Pengajuan deposit dihapus' });
  } catch (error) {
    console.error('Error deleteDepositRequest:', error);
    return res.status(500).json({ success: false, message: 'Gagal menghapus pengajuan deposit' });
  }
};

/** GET /api/memberships/nota-search?q= — cari nota referensi kompensasi (nomor, nama & alamat customer). */
export const searchNotaForDeposit = async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 3) return res.json({ success: true, data: [] });
    const like = `%${q}%`;
    const [rows] = await myWaschenPool.query(
      `SELECT t.id, t.order_no, t.order_date, t.grand_total, c.name AS customer_name,
              COALESCE(NULLIF(TRIM(c.full_address), ''), NULLIF(TRIM(c.address), '')) AS customer_address
       FROM tr_transaction t
       LEFT JOIN mst_customer c ON c.id = t.customer_id
       WHERE t.order_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ?
       ORDER BY t.id DESC
       LIMIT 15`,
      [like, like, like]
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error('Error searchNotaForDeposit:', error);
    return res.status(500).json({ success: false, message: 'Gagal mencari nota' });
  }
};

/**
 * POST /api/memberships/deposit-paid (POS) & /api/internal/memberships/deposit (Alora SuperApp)
 * Deposit BERBAYAR untuk customer non-member: customer membayar uang sungguhan → saldo LANGSUNG masuk
 * (tanpa ACC), tanpa tier / masa berlaku / bonus. Bukti bayar wajib (field `proof`).
 * Tercatat tr_customer_deposit type 'Topup' (uang masuk), membership_id NULL.
 * Body: customerId, packageId, outletId, amount, paymentMethod, notes?, cashierEmployeeId?
 */
export const createPaidDeposit = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  try {
    const { customerId, packageId, outletId, paymentMethod } = req.body || {};
    const amt = Math.round(Number(req.body?.amount) || 0);
    const note = String(req.body?.notes || '').trim().slice(0, 300);
    const fail = async (code, message) => {
      if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
      return res.status(code).json({ success: false, message });
    };
    if (!customerId || !packageId) return fail(400, 'Customer dan paket deposit wajib dipilih');
    if (amt <= 0) return fail(400, 'Nominal deposit harus lebih dari 0');
    if (!String(paymentMethod || '').trim()) return fail(400, 'Metode bayar wajib dipilih');
    if (isWalletMethod(paymentMethod)) return fail(400, 'Deposit tidak bisa dibayar dengan potong saldo.');
    if (!req.file) return fail(400, 'Bukti pembayaran wajib dilampirkan.');
    const when = resolveEntryDate(req.body?.requestDate);
    if (when.error) return fail(400, when.error);

    const [pkgRows] = await connection.query('SELECT * FROM mst_membership_package WHERE id = ? AND is_active = 1 LIMIT 1', [packageId]);
    const [pkg] = await attachPackageOutlets(connection, pkgRows);
    if (!pkg || !isDepositPackage(pkg) || Number(pkg.is_paid_deposit) !== 1) return fail(400, 'Paket deposit berbayar tidak ditemukan');
    if (!packageAvailableAt(pkg, outletId)) return fail(400, 'Paket deposit ini tidak tersedia di outlet ini.');

    const proofUrl = buildPaymentProofUrl(req.file.filename || req.file.path);
    const employeeId = Number(req.auth?.employeeId) || Number(req.body?.cashierEmployeeId) || null;

    await connection.beginTransaction();
    const [[cust]] = await connection.query('SELECT id, name, deposit_balance FROM mst_customer WHERE id = ? LIMIT 1 FOR UPDATE', [customerId]);
    if (!cust) { await connection.rollback(); return fail(404, 'Pelanggan tidak ditemukan'); }
    const before = parseFloat(cust.deposit_balance) || 0;
    const after = before + amt;
    await connection.query('UPDATE mst_customer SET deposit_balance = ?, updated_at = NOW() WHERE id = ?', [after, cust.id]);
    // Tanggal deposit dipilih kasir (default sekarang)
    let createdAt;
    if (when.date) {
      const [[t]] = await connection.query('SELECT TIMESTAMP(?, CURTIME()) AS t', [when.date]);
      createdAt = t.t;
    }
    const dep = await insertDepositMutation(connection, {
      ...(createdAt ? { created_at: createdAt } : {}),
      customer_id: cust.id,
      order_id: null,
      outlet_id: Number(outletId) || null,
      cashier_employee_id: employeeId,
      type: 'Topup',
      amount: amt,
      balance_before: before,
      balance_after: after,
      payment_method: String(paymentMethod).slice(0, 100),
      payment_proof_url: proofUrl,
      membership_id: null,
      notes: `Deposit${/^deposit$/i.test(String(pkg.name).trim()) ? '' : ` ${pkg.name}`} (non member) Rp ${amt.toLocaleString('id-ID')}${note ? ` — ${note}` : ''}`
    }, 'Deposit');
    await connection.commit();
    emitDashboardRefresh('customer:updated', { outletId: Number(outletId) || null, customerId: cust.id });
    return res.status(201).json({
      success: true,
      message: `Deposit Rp ${amt.toLocaleString('id-ID')} masuk ke saldo ${cust.name}`,
      data: { depositId: dep.insertId, balanceAfter: after }
    });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error('Error createPaidDeposit:', error);
    if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
    return res.status(500).json({ success: false, message: 'Gagal menyimpan deposit' });
  } finally {
    connection.release();
  }
};
