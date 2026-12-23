import path from 'path';
import { myWaschenPool } from '../db/pool.js';
import { emitDashboardRefresh } from '../socket.js';
import { isHqApprover } from '../utils/cashierGuard.js';
import { buildUploadPublicUrl, PETTY_CASH_EVIDENCE_SUBDIR, safeUnlinkAbsPath, safeUnlinkUploadUrl } from '../middleware/upload.js';
import { getEmployeeNames } from '../utils/employeeNames.js';
import { getDrawerSummary, findShiftIdForDate, PETTY_BALANCE_ROW_SQL } from '../utils/pettyDrawer.js';

/** Tambah nama pengaju (cashier_name) & peninjau (reviewer_name) ke tiap baris. */
async function attachPettyNames(rows) {
  const ids = rows.flatMap((r) => [r.cashier_employee_id, r.approved_by_employee_id]).filter(Boolean);
  const names = ids.length ? await getEmployeeNames(ids) : {};
  return rows.map((r) => ({
    ...r,
    cashier_name: names[Number(r.cashier_employee_id)] || null,
    reviewer_name: names[Number(r.approved_by_employee_id)] || null
  }));
}

const APPROVED_STATUS = 'Disetujui';
const PENDING_STATUS = 'Pengajuan';
const REJECTED_STATUS = 'Ditolak';

/** 1 = pakai saldo petty cash; 0 = Central Cash (approval saja). */
function parseIsPettyCash(value, fallback = 1) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === false || value === 'false' || value === '0' || value === 0) return 0;
  return 1;
}

/** Tanggal hari ini (WIB) dalam format YYYY-MM-DD. */
function todayWib() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

/**
 * Tanggal transaksi pilihan kasir (YYYY-MM-DD). Kosong / hari ini → null (pakai NOW()).
 * Return { date } atau { error }.
 */
function parseTransactionDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return { date: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) {
    return { error: 'Format tanggal transaksi tidak valid' };
  }
  const today = todayWib();
  if (raw > today) return { error: 'Tanggal transaksi tidak boleh melebihi hari ini' };
  return { date: raw === today ? null : raw };
}

/**
 * Sumber Dana (keputusan user 2026-11-30):
 * - Kas Masuk  = "uang dari mana?" (Petty Cash / Central Cash dari Tim Management) → SELALU menambah kas laci.
 * - Kas Keluar = "pakai uang siapa?" → hanya Petty Cash yang mengurangi kas laci; Central Cash tidak.
 */
export { PETTY_BALANCE_ROW_SQL };

function usesPettyCashBalance(row) {
  return row?.type === 'Masuk' || parseIsPettyCash(row?.is_petty_cash, 1) === 1;
}

/**
 * Petty cash / kas laci memakai initial_petty_cash dari shift aktif.
 */
const getOpenShiftPettyFloat = async (outletId) => {
  let sql = `
    SELECT id, initial_petty_cash, outlet_id
    FROM tr_cashier_shift
    WHERE status = 'Open'
  `;
  const params = [];

  if (outletId && outletId !== 'Semua') {
    sql += ' AND outlet_id = ?';
    params.push(outletId);
  }

  sql += ' ORDER BY id DESC LIMIT 1';

  const [shiftRows] = await myWaschenPool.query(sql, params);
  if (!shiftRows.length) {
    return { shiftId: null, initialPettyCash: 0 };
  }

  return {
    shiftId: shiftRows[0].id,
    initialPettyCash: parseFloat(shiftRows[0].initial_petty_cash || 0)
  };
};

// getDrawerSummary: lihat utils/pettyDrawer.js (rentang tanggal shift, saldo boleh minus)

/** Saldo efektif disetujui (snapshot balance_before / balance_after). */
async function getApprovedBalance(outletId, connection = myWaschenPool) {
  return (await getDrawerSummary(outletId, connection)).approvedBalance;
}

/** Angka dari input kasir: "1,5" / "1.5" / 3 → number (NaN bila tidak valid). */
function parseQty(v) {
  if (v === undefined || v === null || v === '') return NaN;
  return Number(String(v).trim().replace(',', '.'));
}

/**
 * Harga petty cash. Uang Keluar dengan harga satuan: total = round(qty × harga satuan).
 * Uang Masuk / klien lama (hanya amount): qty 1, harga satuan = nominal.
 */
export function resolvePettyPricing({ type, amount, qty, unitPrice }) {
  const hasUnit = unitPrice !== undefined && unitPrice !== null && String(unitPrice) !== '';
  if (type === 'Keluar' && hasUnit) {
    const q = parseQty(qty ?? 1);
    const u = parseFloat(unitPrice);
    if (!Number.isFinite(q) || q <= 0) return { error: 'Qty harus lebih dari 0' };
    if (!Number.isFinite(u) || u <= 0) return { error: 'Harga satuan harus diisi dengan benar' };
    const qty2 = Math.round(q * 100) / 100;
    return { qty: qty2, unitPrice: u, amount: Math.round(qty2 * u) };
  }
  const a = parseFloat(amount);
  return { qty: 1, unitPrice: Number.isFinite(a) ? a : null, amount: a };
}

/**
 * GET /api/petty-cash
 */
export const getPettyCashLogs = async (req, res) => {
  try {
    const { outlet_id, type, status, start_date, end_date } = req.query;
    const isDateKey = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    const hasPeriod = isDateKey(start_date) || isDateKey(end_date);

    let sql = 'SELECT * FROM tr_petty_cash WHERE 1=1';
    const params = [];

    if (outlet_id && outlet_id !== 'Semua') {
      sql += ' AND outlet_id = ?';
      params.push(outlet_id);
    }

    if (type && type !== 'Semua') {
      sql += ' AND type = ?';
      params.push(type);
    }

    if (status && status !== 'Semua') {
      sql += ' AND status = ?';
      params.push(status);
    }

    // Filter periode (tanggal WIB, inklusif) — dipakai filter Cutoff / Range halaman Petty Cash
    if (isDateKey(start_date)) {
      sql += ' AND transaction_date >= ?';
      params.push(`${start_date} 00:00:00`);
    }
    if (isDateKey(end_date)) {
      sql += ' AND transaction_date < DATE_ADD(?, INTERVAL 1 DAY)';
      params.push(`${end_date} 00:00:00`);
    }

    // Urut sesuai tanggal transaksi (bukan urutan input), terbaru di atas
    sql += ` ORDER BY transaction_date DESC, id DESC LIMIT ${hasPeriod ? 2000 : 100}`;

    const [rows] = await myWaschenPool.query(sql, params);

    const outletForBalance = outlet_id && outlet_id !== 'Semua' ? outlet_id : rows[0]?.outlet_id;
    const drawer = await getDrawerSummary(outletForBalance);
    const { initialPettyCash } = drawer;
    const currentBalance = drawer.drawerBalance;

    // Kartu "Menunggu Persetujuan" = semua pengajuan outlet (tidak ikut filter periode)
    let pendingCount = rows.filter((r) => r.status === PENDING_STATUS).length;
    if (hasPeriod && outletForBalance) {
      const [[pc]] = await myWaschenPool.query(
        'SELECT COUNT(*) AS n FROM tr_petty_cash WHERE outlet_id = ? AND status = ?',
        [outletForBalance, PENDING_STATUS]
      );
      pendingCount = Number(pc?.n) || 0;
    }

    return res.status(200).json({
      success: true,
      data: await attachPettyNames(rows),
      initialFloat: initialPettyCash,
      initialPettyCash,
      currentBalance,
      pendingCount,
      // Ringkasan laci shift yang sedang buka (dipakai kartu Petty Cash, Dashboard, dan Closing)
      meta: {
        shiftId: drawer.shiftId,
        approvedIn: drawer.approvedIn,
        pendingIn: drawer.pendingIn,
        cashIn: drawer.approvedIn + drawer.pendingIn,
        approvedOut: drawer.approvedOut,
        pendingOut: drawer.pendingOut,
        cashOut: drawer.approvedOut + drawer.pendingOut,
        drawerBalance: drawer.drawerBalance
      }
    });
  } catch (error) {
    console.error('Error fetching petty cash logs:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil buku kas kecil',
      error: error.message
    });
  }
};

/**
 * POST /api/petty-cash/upload-evidence
 */
export const uploadPettyCashEvidenceFile = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'File bukti wajib diupload' });
    }
    const filename = req.file.filename || path.basename(req.file.path);
    const relativePath = `${PETTY_CASH_EVIDENCE_SUBDIR}/${filename}`;
    const publicUrl = buildUploadPublicUrl(relativePath);
    return res.status(200).json({
      success: true,
      message: 'Bukti pengajuan berhasil diupload',
      url: publicUrl,
      filename
    });
  } catch (error) {
    console.error('uploadPettyCashEvidenceFile:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal upload bukti pengajuan',
      error: error.message
    });
  }
};

/**
 * POST /api/petty-cash
 * Buat pengajuan — saldo belum berubah sampai disetujui
 */
/**
 * Item turunan kategori petty cash (mst_petty_cash_category_item, dibuat SuperApp).
 * Kategori dicari dari id; cadangan dari label/nama (client lama).
 * @returns {{ itemId: number|null, error?: string }}
 */
async function resolvePettyItem(categoryId, categoryLabel, itemId) {
  try {
    let catId = Number(categoryId) || null;
    if (!catId && categoryLabel) {
      const [[c]] = await myWaschenPool.query(
        'SELECT id FROM mst_petty_cash_category WHERE label = ? OR name = ? ORDER BY is_active DESC LIMIT 1',
        [categoryLabel, categoryLabel]
      );
      catId = c?.id || null;
    }
    if (!catId) return { itemId: null };
    const [items] = await myWaschenPool.query(
      `SELECT ci.item_id FROM mst_petty_cash_category_item ci
       JOIN mst_inventory_item i ON i.id = ci.item_id AND i.is_active = 1
       WHERE ci.category_id = ? AND ci.is_active = 1`,
      [catId]
    );
    if (!items.length) return { itemId: null };
    const wanted = Number(itemId) || null;
    // Item tidak wajib dari POS: dipilih admin SuperApp saat ACC
    if (!wanted) return { itemId: null };
    if (!items.some((r) => Number(r.item_id) === wanted)) return { itemId: null, error: 'Item tidak termasuk kategori ini' };
    return { itemId: wanted };
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return { itemId: null };
    throw err;
  }
}

export const addPettyCashEntry = async (req, res) => {
  try {
    const {
      outletId,
      cashierEmployeeId,
      shiftId,
      type,
      category,
      amount,
      qty,
      unitPrice,
      description,
      receiptPhotoUrl,
      isPettyCash,
      transactionDate,
      categoryId,
      itemId
    } = req.body;

    let evidenceUrl = receiptPhotoUrl || null;
    if (req.file) {
      const filename = req.file.filename || path.basename(req.file.path);
      evidenceUrl = buildUploadPublicUrl(`${PETTY_CASH_EVIDENCE_SUBDIR}/${filename}`);
    }

    // Uang Keluar: harga satuan × qty (qty boleh koma, mis. 1,5 liter) → total = amount.
    // Uang Masuk: nominal saja (qty 1).
    const pricing = resolvePettyPricing({ type, amount, qty, unitPrice });
    const numAmount = pricing.amount;
    if (pricing.error) {
      if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
      return res.status(400).json({ success: false, message: pricing.error });
    }
    if (!type || !description || isNaN(numAmount) || numAmount <= 0) {
      if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
      return res.status(400).json({
        success: false,
        message: 'Tipe (Masuk/Keluar), Keterangan, dan Nominal wajib diisi dengan benar'
      });
    }

    const { date: pickedDate, error: dateError } = parseTransactionDate(transactionDate);
    if (dateError) {
      if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
      return res.status(400).json({ success: false, message: dateError });
    }

    // Item turunan kategori (Warehouse Management System): wajib bila kategori Uang Keluar punya item.
    // Barangnya masuk ke Barang Masuk outlet setelah petty cash Disetujui.
    const itemCheck = type === 'Keluar' ? await resolvePettyItem(categoryId, category, itemId) : { itemId: null };
    if (itemCheck.error) {
      if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
      return res.status(400).json({ success: false, message: itemCheck.error });
    }
    const pettyItemId = itemCheck.itemId;

    const resolvedOutletId = outletId || 2;
    const { shiftId: openShiftId, initialPettyCash } = await getOpenShiftPettyFloat(resolvedOutletId);
    // shiftId dari client tidak dipercaya (bisa basi setelah ganti outlet); pakai shift terbuka outlet ini.
    // Outlet tanpa shift (requires_shift = 0) / belum ada shift terbuka: null.
    let resolvedShiftId = openShiftId || null;
    // Tanggal mundur → tempel ke shift tanggal itu, bukan shift yang sedang buka
    if (pickedDate) {
      const [[tsRow]] = await myWaschenPool.query('SELECT TIMESTAMP(?, CURTIME()) AS ts', [pickedDate]);
      resolvedShiftId = (await findShiftIdForDate(resolvedOutletId, tsRow.ts)) || null;
    }

    const balanceSnapshot = await getApprovedBalance(resolvedOutletId);
    const isPetty = parseIsPettyCash(isPettyCash, 1);

    // Kolom item_id hanya disebut bila ada item (aman sebelum kolom dibuat SuperApp)
    const itemCol = pettyItemId ? ', item_id' : '';
    const itemVal = pettyItemId ? ', ?' : '';
    const [result] = await myWaschenPool.query(
      `INSERT INTO tr_petty_cash 
       (outlet_id, shift_id, cashier_employee_id, type, category, is_petty_cash, amount, qty, unit_price, balance_before, balance_after, description, receipt_photo_url, status, transaction_date${itemCol})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NOW(), TIMESTAMP(?, CURTIME()))${itemVal})`,
      [
        resolvedOutletId,
        resolvedShiftId,
        // Pengaju = karyawan yang login (token sesi), bukan isian client
        Number(req.auth?.employeeId) || Number(cashierEmployeeId) || null,
        type,
        category || 'Biaya Operasional',
        isPetty,
        numAmount,
        pricing.qty,
        pricing.unitPrice,
        balanceSnapshot,
        balanceSnapshot,
        description.trim(),
        evidenceUrl,
        PENDING_STATUS,
        pickedDate,
        pickedDate,
        ...(pettyItemId ? [pettyItemId] : [])
      ]
    );

    const [newRow] = await myWaschenPool.query('SELECT * FROM tr_petty_cash WHERE id = ?', [result.insertId]);

    emitDashboardRefresh('petty-cash:updated', {
      outletId: resolvedOutletId,
      type,
      amount: numAmount,
      status: PENDING_STATUS
    });

    return res.status(201).json({
      success: true,
      message: `Pengajuan kas ${type.toLowerCase()} Rp ${numAmount.toLocaleString('id-ID')} menunggu persetujuan`,
      data: newRow[0],
      initialPettyCash,
      currentBalance: balanceSnapshot
    });
  } catch (error) {
    console.error('Error recording petty cash entry:', error);
    if (req.file?.path) await safeUnlinkAbsPath(req.file.path);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengajukan transaksi kas kecil',
      error: error.message
    });
  }
};

/**
 * PATCH /api/petty-cash/:id/review
 * Body: { action: 'approve' | 'reject', reviewerEmployeeId, rejectedReason? }
 */
export const reviewPettyCashEntry = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  try {
    const { id } = req.params;
    const { action, rejectedReason } = req.body;
    // Penyetuju = akun HQ yang login (sama dengan tombol di UI); id diambil dari token, bukan body.
    if (!(await isHqApprover(req))) {
      return res.status(403).json({ success: false, message: 'Hanya Management yang boleh menyetujui kas kecil' });
    }
    const reviewerId = Number(req.auth?.employeeId) || null;

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ success: false, message: 'action harus approve atau reject' });
    }

    await connection.beginTransaction();

    const [rows] = await connection.query(
      'SELECT * FROM tr_petty_cash WHERE id = ? FOR UPDATE',
      [id]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan' });
    }

    const entry = rows[0];
    if (entry.status !== PENDING_STATUS) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: `Pengajuan sudah ${entry.status}, tidak bisa diubah`
      });
    }

    if (action === 'reject') {
      await connection.query(
        `UPDATE tr_petty_cash
         SET status = ?, rejected_reason = ?, approved_by_employee_id = ?, approved_at = NOW(),
             receipt_photo_url = NULL, updated_at = NOW()
         WHERE id = ?`,
        [REJECTED_STATUS, rejectedReason || 'Ditolak', reviewerId, id]
      );
      await connection.commit();

      if (entry.receipt_photo_url) {
        await safeUnlinkUploadUrl(entry.receipt_photo_url);
      }

      emitDashboardRefresh('petty-cash:updated', { outletId: entry.outlet_id, status: REJECTED_STATUS });

      const [updated] = await myWaschenPool.query('SELECT * FROM tr_petty_cash WHERE id = ?', [id]);
      return res.status(200).json({
        success: true,
        message: 'Pengajuan ditolak',
        data: updated[0]
      });
    }

    const balanceBefore = await getApprovedBalance(entry.outlet_id, connection);
    const numAmount = parseFloat(entry.amount) || 0;
    const applyToBalance = usesPettyCashBalance(entry);
    const balanceAfter = !applyToBalance
      ? balanceBefore
      : entry.type === 'Masuk'
        ? balanceBefore + numAmount
        : balanceBefore - numAmount;

    await connection.query(
      `UPDATE tr_petty_cash
       SET status = ?,
           balance_before = ?,
           balance_after = ?,
           approved_by_employee_id = ?,
           approved_at = NOW(),
           rejected_reason = NULL,
           updated_at = NOW()
       WHERE id = ?`,
      [APPROVED_STATUS, balanceBefore, balanceAfter, reviewerId, id]
    );

    await connection.commit();

    emitDashboardRefresh('petty-cash:updated', {
      outletId: entry.outlet_id,
      type: entry.type,
      amount: numAmount,
      status: APPROVED_STATUS
    });

    const [updated] = await myWaschenPool.query('SELECT * FROM tr_petty_cash WHERE id = ?', [id]);
    return res.status(200).json({
      success: true,
      message: applyToBalance
        ? `Pengajuan disetujui — kas ${entry.type.toLowerCase()} Rp ${numAmount.toLocaleString('id-ID')} sudah tercatat di saldo kas laci`
        : 'Pengajuan disetujui — Central Cash, saldo kas laci tidak berubah',
      data: updated[0],
      balanceBefore,
      balanceAfter
    });
  } catch (error) {
    await connection.rollback();
    console.error('reviewPettyCashEntry:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal memproses pengajuan',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

/**
 * GET /api/petty-cash/shift/current
 */
export const getCurrentShift = async (req, res) => {
  try {
    const { outlet_id } = req.query;

    let sql = 'SELECT * FROM tr_cashier_shift WHERE status = "Open"';
    const params = [];
    if (outlet_id && outlet_id !== 'Semua') {
      sql += ' AND outlet_id = ?';
      params.push(outlet_id);
    }
    sql += ' ORDER BY id DESC LIMIT 1';

    const [shiftRows] = await myWaschenPool.query(sql, params);

    if (shiftRows.length === 0) {
      return res.status(200).json({
        success: true,
        data: null,
        message: 'Tidak ada shift kasir yang sedang aktif'
      });
    }

    return res.status(200).json({
      success: true,
      data: shiftRows[0]
    });
  } catch (error) {
    console.error('Error fetching current shift:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil data shift aktif',
      error: error.message
    });
  }
};

// openShift dihapus dari sini — duplikat tanpa validasi.
// Gunakan POST /api/shifts/open (shift.controller.js) yang punya cek shift ganda,
// gate setoran, dan validasi saldo.
