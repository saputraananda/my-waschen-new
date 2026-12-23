import { myWaschenPool, mainPool } from '../db/pool.js';
import { getWibYearMonth } from '../utils/wib.js';
import { getBackdateSetting, isBackdateAllowedFor } from '../utils/backdatePayment.js';

const activeOrder = 'ORDER BY id ASC';

const PHASE4_PAYMENT_METHODS = [
  { id: 1, code: 'TUNAI', name: 'Tunai', label: 'Tunai', requires_member_balance: 0 },
  { id: 2, code: 'TRANSFER_BANK', name: 'Transfer Bank', label: 'Transfer Bank', requires_member_balance: 0 },
  { id: 3, code: 'EDC_BCA_DEBIT', name: 'EDC BCA - Debit Card', label: 'EDC BCA (Debit Card / QRIS)', requires_member_balance: 0 },
  { id: 4, code: 'EDC_BCA_VISA', name: 'EDC BCA - Visa Card', label: 'EDC BCA (Visa Card)', requires_member_balance: 0 },
  { id: 5, code: 'EDC_BCA_MASTER', name: 'EDC BCA - Master Card', label: 'EDC BCA (Master Card)', requires_member_balance: 0 },
  { id: 6, code: 'EDC_BCA_CREDIT', name: 'EDC BCA - Credit Card', label: 'EDC BCA (Credit Card)', requires_member_balance: 0 },
  { id: 7, code: 'EDC_BSI_DEBIT', name: 'EDC BSI - Debit Card', label: 'EDC BSI (Debit Card / QRIS)', requires_member_balance: 0 },
  { id: 8, code: 'EDC_BSI_VISA', name: 'EDC BSI - Visa Card', label: 'EDC BSI (Visa Card)', requires_member_balance: 0 },
  { id: 9, code: 'EDC_BSI_MASTER', name: 'EDC BSI - Master Card', label: 'EDC BSI (Master Card)', requires_member_balance: 0 },
  { id: 10, code: 'EDC_BSI_CREDIT', name: 'EDC BSI - Credit Card', label: 'EDC BSI (Credit Card)', requires_member_balance: 0 },
  { id: 11, code: 'EDC_BRI_DEBIT', name: 'EDC BRI - Debit Card', label: 'EDC BRI (Debit Card / QRIS)', requires_member_balance: 0 },
  { id: 12, code: 'EDC_BRI_VISA', name: 'EDC BRI - Visa Card', label: 'EDC BRI (Visa Card)', requires_member_balance: 0 },
  { id: 13, code: 'EDC_BRI_MASTER', name: 'EDC BRI - Master Card', label: 'EDC BRI (Master Card)', requires_member_balance: 0 },
  { id: 14, code: 'EDC_BRI_CREDIT', name: 'EDC BRI - Credit Card', label: 'EDC BRI (Credit Card)', requires_member_balance: 0 },
  { id: 15, code: 'QRIS_STATIS_BCA', name: 'QRIS Statis BCA', label: 'QRIS Statis BCA', requires_member_balance: 0 },
  { id: 16, code: 'QRIS_STATIS_BSI', name: 'QRIS Statis BSI', label: 'QRIS Statis BSI', requires_member_balance: 0 },
  { id: 17, code: 'SALDO_MEMBER', name: 'Potong Saldo Member', label: 'Potong Saldo Member', requires_member_balance: 1 }
];

async function queryActive(table) {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT * FROM ${table} WHERE is_active = 1 ${activeOrder}`
    );
    if (table === 'mst_payment_method' && rows.length < 5) {
      return PHASE4_PAYMENT_METHODS;
    }
    return rows;
  } catch (error) {
    if (table === 'mst_payment_method') {
      return PHASE4_PAYMENT_METHODS;
    }
    const [rows] = await myWaschenPool.query(
      `SELECT * FROM ${table} WHERE is_active = 1 ORDER BY id ASC`
    );
    return rows;
  }
}

/**
 * GET /api/masters
 * Semua master option aktif sekaligus
 */
/**
 * Promo aktif untuk outlet (umum + khusus outlet), lengkap dengan service_ids
 * (mst_promo_service; kosong = semua layanan). is_auto = promo member otomatis.
 */
async function queryPromosForOutlet(outletId) {
  const [rows] = await myWaschenPool.query(
    `SELECT * FROM mst_promo WHERE is_active = 1 AND (outlet_id IS NULL OR outlet_id = ?) ORDER BY sort_order ASC, id ASC`,
    [Number(outletId) || 0]
  );
  if (!rows.length) return rows;
  const [svc] = await myWaschenPool.query(
    'SELECT promo_id, service_id FROM mst_promo_service WHERE promo_id IN (?)',
    [rows.map((r) => r.id)]
  );
  return rows.map((r) => ({
    ...r,
    service_ids: svc.filter((x) => x.promo_id === r.id).map((x) => Number(x.service_id))
  }));
}

export const getAllMasters = async (req, res) => {
  try {
    const outletId = parseInt(req.query.outlet_id, 10) || null;
    const [paymentMethods, customerSources, pettyCashCategories, promos, customerTiers, workStatuses, outlets, laundryMethods, materials] =
      await Promise.all([
        queryActive('mst_payment_method'),
        queryActive('mst_customer_source'),
        myWaschenPool.query('SELECT * FROM mst_petty_cash_category WHERE is_active = 1 ORDER BY id ASC').then(([rows]) => rows),
        queryPromosForOutlet(outletId),
        queryActive('mst_customer_tier'),
        myWaschenPool.query('SELECT * FROM mst_work_status WHERE is_active = 1 ORDER BY percentage ASC, id ASC').then(([rows]) => rows),
        myWaschenPool.query('SELECT id, name, full_name, address FROM mst_outlet ORDER BY name ASC').then(([rows]) => rows),
        queryActive('mst_method_laundry'),
        myWaschenPool.query('SELECT id, code, name FROM mst_material WHERE is_active = 1 ORDER BY name ASC').then(([rows]) => rows)
      ]);

    return res.status(200).json({
      success: true,
      data: {
        paymentMethods,
        customerSources,
        pettyCashCategories,
        promos,
        customerTiers,
        workStatuses,
        outlets,
        laundryMethods,
        materials
      }
    });
  } catch (error) {
    console.error('Error fetching masters:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil data master',
      error: error.message
    });
  }
};

/**
 * GET /api/masters/outlets
 * Daftar outlet dari mst_outlet
 */
export const getOutlets = async (req, res) => {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT id, name, full_name, address,
              COALESCE(is_drop_point, 0) AS is_drop_point,
              COALESCE(is_event, 0) AS is_event,
              COALESCE(is_active, 0) AS is_active,
              COALESCE(requires_shift, 1) AS requires_shift
         FROM mst_outlet ORDER BY name ASC`
    );
    return res.status(200).json({
      success: true,
      data: rows
    });
  } catch (error) {
    console.error('Error fetching outlets from mst_outlet:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil data outlet'
    });
  }
};

/**
 * GET /api/masters/target
 * Target omset dari mst_target_waschen
 */
export const getTargetRevenue = async (req, res) => {
  try {
    const { outlet, outlet_id, tahun, bulan } = req.query;
    const { year: wibYear, month: wibMonth } = getWibYearMonth();
    const currentYear = tahun ? parseInt(tahun) : wibYear;
    const currentMonth = bulan ? parseInt(bulan) : wibMonth;

    let targetNominal = 0;
    let targetOutletId = outlet_id || (outlet && !isNaN(outlet) ? parseInt(outlet) : null);

    if (!targetOutletId && outlet) {
      const [outletRows] = await myWaschenPool.query(
        `SELECT id FROM mst_outlet WHERE name LIKE ? OR full_name LIKE ? LIMIT 1`,
        [`%${outlet.trim()}%`, `%${outlet.trim()}%`]
      );
      targetOutletId = outletRows[0]?.id || null;
    }

    // Target bulan ini; kalau belum diisi, ikut target terakhir sebelumnya (sama dengan Alora SuperApp).
    // Tidak ada angka karangan: belum pernah diisi sama sekali = 0 (belum diatur).
    let isAuto = false;
    if (targetOutletId) {
      const [rows] = await myWaschenPool.query(
        `SELECT nominal, tahun, bulan
         FROM mst_target_waschen
         WHERE outlet_id = ?
           AND (tahun < ? OR (tahun = ? AND bulan <= ?))
         ORDER BY tahun DESC, bulan DESC
         LIMIT 1`,
        [targetOutletId, currentYear, currentYear, currentMonth]
      );
      if (rows.length > 0) {
        targetNominal = Number(rows[0].nominal) || 0;
        isAuto = !(Number(rows[0].tahun) === currentYear && Number(rows[0].bulan) === currentMonth);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        outlet: outlet || targetOutletId,
        tahun: currentYear,
        bulan: currentMonth,
        targetNominal,
        isAuto
      }
    });
  } catch (error) {
    console.error('Error fetching target revenue:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil data target revenue',
      error: error.message
    });
  }
};

export const getPaymentMethods = async (req, res) => {
  try {
    const data = await queryActive('mst_payment_method');
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error fetching payment methods:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil metode pembayaran', error: error.message });
  }
};

/** GET /api/masters/payment-settings?outlet_id= — setelan pembayaran POS dari Super App */
export const getPaymentSettings = async (req, res) => {
  try {
    // outlet_id = outlet aktif kasir; tanpa outlet_id cukup saklar utama
    const setting = await getBackdateSetting();
    const outletId = parseInt(req.query.outlet_id, 10) || null;
    const allowBackdatePayment = isBackdateAllowedFor(setting, outletId);
    return res.status(200).json({
      success: true,
      data: { allowBackdatePayment, backdateOutletIds: setting.enabled ? setting.outletIds : [] }
    });
  } catch (error) {
    console.error('Error fetching payment settings:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil setelan pembayaran', error: error.message });
  }
};

export const getCustomerSources = async (req, res) => {
  try {
    const data = await queryActive('mst_customer_source');
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error fetching customer sources:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil sumber pelanggan', error: error.message });
  }
};

export const getPettyCashCategories = async (req, res) => {
  try {
    const [data] = await myWaschenPool.query(
      'SELECT * FROM mst_petty_cash_category WHERE is_active = 1 ORDER BY id ASC'
    );
    // Item turunan per kategori (Warehouse Management System) — kosong bila tabel belum ada
    let items = [];
    try {
      [items] = await myWaschenPool.query(
        `SELECT ci.category_id, i.id, i.name, COALESCE(u.symbol, u.name) AS unit
         FROM mst_petty_cash_category_item ci
         JOIN mst_inventory_item i ON i.id = ci.item_id AND i.is_active = 1
         LEFT JOIN mst_unit u ON u.id = i.unit_id
         WHERE ci.is_active = 1
         ORDER BY i.name ASC`
      );
    } catch (err) {
      if (err?.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
    const byCat = new Map();
    for (const it of items) {
      const k = Number(it.category_id);
      if (!byCat.has(k)) byCat.set(k, []);
      byCat.get(k).push({ id: it.id, name: it.name, unit: it.unit });
    }
    data.forEach((c) => { c.items = byCat.get(Number(c.id)) || []; });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error fetching petty cash categories:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil kategori petty cash', error: error.message });
  }
};

export const getPromos = async (req, res) => {
  try {
    const data = await queryPromosForOutlet(parseInt(req.query.outlet_id, 10) || null);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error fetching promos:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil data promo', error: error.message });
  }
};

export const getCustomerTiers = async (req, res) => {
  try {
    const data = await queryActive('mst_customer_tier');
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error fetching customer tiers:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil tier pelanggan', error: error.message });
  }
};

export const getWorkStatuses = async (req, res) => {
  try {
    const { filter_tabs } = req.query;
    let sql = 'SELECT * FROM mst_work_status WHERE is_active = 1';
    if (filter_tabs === '1' || filter_tabs === 'true') {
      sql += ' AND is_filter_tab = 1';
    }
    sql += ' ORDER BY percentage ASC, id ASC';
    const [data] = await myWaschenPool.query(sql);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error fetching work statuses:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil status pengerjaan', error: error.message });
  }
};

export const getLaundryMethods = async (req, res) => {
  try {
    const data = await queryActive('mst_method_laundry');
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error fetching laundry methods:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil metode laundry', error: error.message });
  }
};

export const getMaterials = async (req, res) => {
  try {
    const [rows] = await myWaschenPool.query('SELECT id, code, name FROM mst_material WHERE is_active = 1 ORDER BY name ASC');
    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    console.error('Error fetching materials:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil data bahan/material', error: error.message });
  }
};

function normalizeTime(v) {
  if (v == null) return null;
  if (typeof v === 'string') {
    const m = v.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    return `${String(m[1]).padStart(2, '0')}:${m[2]}:${m[3] || '00'}`;
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return `${String(v.getHours()).padStart(2, '0')}:${String(v.getMinutes()).padStart(2, '0')}:${String(v.getSeconds()).padStart(2, '0')}`;
  }
  return null;
}

/** GET /api/masters/time-config — jam absensi/grooming/shift dari master Alsa */
export const getTimeConfig = async (_req, res) => {
  try {
    const [[att]] = await myWaschenPool.query(
      `SELECT * FROM mst_time_attendance WHERE is_active = 1 ORDER BY id ASC LIMIT 1`
    );
    const [[groom]] = await myWaschenPool.query(
      `SELECT * FROM mst_time_grooming WHERE is_active = 1 ORDER BY id ASC LIMIT 1`
    );
    const [shifts] = await myWaschenPool.query(
      `SELECT * FROM mst_time_shift WHERE is_active = 1 ORDER BY sort_order ASC, shift_number ASC`
    );

    return res.status(200).json({
      success: true,
      data: {
        attendance: att
          ? {
              ...att,
              open_time: normalizeTime(att.open_time),
              close_time: normalizeTime(att.close_time),
              lock_start_time: normalizeTime(att.lock_start_time),
              lock_end_time: normalizeTime(att.lock_end_time),
              work_date_cutoff_time: normalizeTime(att.work_date_cutoff_time)
            }
          : null,
        grooming: groom
          ? {
              ...groom,
              window1_start: normalizeTime(groom.window1_start),
              window1_end: normalizeTime(groom.window1_end),
              window2_start: normalizeTime(groom.window2_start),
              window2_end: normalizeTime(groom.window2_end),
              lock_after_time: normalizeTime(groom.lock_after_time)
            }
          : null,
        shifts: (shifts || []).map((s) => ({
          ...s,
          open_time: normalizeTime(s.open_time),
          close_time: normalizeTime(s.close_time),
          shift_number: Number(s.shift_number),
          remind_open: Number(s.remind_open) ? 1 : 0,
          remind_close: Number(s.remind_close) ? 1 : 0,
          enforce_open: Number(s.enforce_open) ? 1 : 0,
          enforce_close: Number(s.enforce_close) ? 1 : 0
        }))
      }
    });
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') {
      return res.status(200).json({
        success: true,
        data: {
          attendance: null,
          grooming: null,
          shifts: [
            { shift_number: 1, code: 'pagi', name: 'Shift Pagi', open_time: '08:00:00', close_time: '17:00:00', remind_open: 1, remind_close: 1, enforce_open: 0, enforce_close: 0 },
            { shift_number: 2, code: 'siang', name: 'Shift Siang', open_time: '10:30:00', close_time: '20:00:00', remind_open: 1, remind_close: 1, enforce_open: 0, enforce_close: 0 }
          ]
        }
      });
    }
    console.error('getTimeConfig:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil master jam', error: error.message });
  }
};
