import { getWalletBalances } from '../utils/wallet.js';
import { myWaschenPool } from '../db/pool.js';
import { emitDashboardRefresh } from '../socket.js';
import { normalizePhone, composeFullAddress } from '../utils/phone.js';
import { getWibYearMonth, formatWibDateLong } from '../utils/wib.js';
import { resolveValidCashier } from '../utils/cashierGuard.js';

const CUSTOMER_SELECT = `
  SELECT c.*,
         st.id AS spending_tier_id,
         st.code AS spending_tier_code,
         st.name AS tier,
         st.label AS tier_label,
         cs.id AS customer_source_id,
         cs.code AS source_code,
         cs.name AS source_name,
         cs.label AS source,
         mpkg.tier AS membership_tier,
         mpkg.name AS membership_package_name,
         mpkg.top_up_amount AS membership_top_up_amount,
         am.start_date AS membership_start_date,
         am.end_date AS membership_end_date,
         am.status AS membership_status,
         -- total_orders/total_spent/last_transaction_at = histori Smartlink + transaksi POS
         GREATEST(COALESCE(trx.trx_count, 0), COALESCE(c.total_orders, 0)) AS trx_count_live,
         GREATEST(COALESCE(trx.total_spent_live, 0), COALESCE(c.total_spent, 0)) AS total_spent_live,
         COALESCE(GREATEST(trx.last_order_date, c.last_transaction_at), trx.last_order_date, c.last_transaction_at) AS last_order_date
  FROM mst_customer c
  LEFT JOIN mst_customer_tier st ON c.spending_tier_id = st.id
  LEFT JOIN mst_customer_source cs ON c.customer_source_id = cs.id
  LEFT JOIN tr_membership am ON c.active_membership_id = am.id AND am.status = 'Active'
  LEFT JOIN mst_membership_package mpkg ON am.package_id = mpkg.id
  LEFT JOIN (
    SELECT customer_id,
           COUNT(*) AS trx_count,
           COALESCE(SUM(grand_total), 0) AS total_spent_live,
           MAX(order_date) AS last_order_date
    FROM tr_transaction
    GROUP BY customer_id
  ) trx ON trx.customer_id = c.id
`;

/** Query ringan untuk response create/update — tanpa agregasi seluruh tr_transaction */
const CUSTOMER_SELECT_LIGHT = `
  SELECT c.*,
         st.id AS spending_tier_id,
         st.code AS spending_tier_code,
         st.name AS tier,
         st.label AS tier_label,
         cs.id AS customer_source_id,
         cs.code AS source_code,
         cs.name AS source_name,
         cs.label AS source,
         mpkg.tier AS membership_tier,
         mpkg.name AS membership_package_name,
         mpkg.top_up_amount AS membership_top_up_amount,
         am.start_date AS membership_start_date,
         am.end_date AS membership_end_date,
         am.status AS membership_status,
         COALESCE(c.total_orders, 0) AS trx_count_live,
         COALESCE(c.total_spent, 0) AS total_spent_live,
         c.last_transaction_at AS last_order_date
  FROM mst_customer c
  LEFT JOIN mst_customer_tier st ON c.spending_tier_id = st.id
  LEFT JOIN mst_customer_source cs ON c.customer_source_id = cs.id
  LEFT JOIN tr_membership am ON c.active_membership_id = am.id AND am.status = 'Active'
  LEFT JOIN mst_membership_package mpkg ON am.package_id = mpkg.id
`;

/** Daftar pilih pelanggan (Order Baru) — hanya kolom yang dipakai kartu, tanpa agregasi tr_transaction */
const CUSTOMER_SELECT_PICKER = `
  SELECT c.id, c.customer_code, c.name, c.phone, c.address, c.full_address, c.block, c.house_number,
         c.notes, c.city, c.landmark, c.home_branch, c.preferred_outlet_id,
         c.total_spent, c.monthly_spending, c.spending_value_year, c.total_orders,
         c.deposit_balance, c.updated_at,
         st.id AS spending_tier_id,
         st.code AS spending_tier_code,
         st.name AS tier,
         st.label AS tier_label,
         -- membership aktif: dipakai promo member otomatis di Order Baru (Phase 20)
         mpkg.tier AS membership_tier,
         am.end_date AS membership_end_date,
         am.status AS membership_status
  FROM mst_customer c
  LEFT JOIN mst_customer_tier st ON c.spending_tier_id = st.id
  LEFT JOIN tr_membership am ON c.active_membership_id = am.id AND am.status = 'Active'
  LEFT JOIN mst_membership_package mpkg ON am.package_id = mpkg.id
`;

/** Prioritas kasir di Order Baru: VIP, Gold, Reguler, One-Time. Tanpa tier dianggap Reguler. */
const TIER_RANK_SQL = `CASE COALESCE(st.name, 'Reguler')
  WHEN 'VIP' THEN 1 WHEN 'Gold' THEN 2 WHEN 'Reguler' THEN 3 WHEN 'One-Time' THEN 4 WHEN 'OneTime' THEN 4
  ELSE 99 END`;

const resolveSpendingTierId = async (tierId, tierName) => {
  if (tierId) {
    const [rows] = await myWaschenPool.query(
      'SELECT id FROM mst_customer_tier WHERE id = ? AND is_active = 1 LIMIT 1',
      [tierId]
    );
    if (rows.length) return rows[0].id;
  }
  if (tierName) {
    const [rows] = await myWaschenPool.query(
      `SELECT id FROM mst_customer_tier
       WHERE is_active = 1 AND (name = ? OR code = ? OR label = ?)
       LIMIT 1`,
      [tierName, String(tierName).toUpperCase().replace(/-/g, '_'), tierName]
    );
    if (rows.length) return rows[0].id;
  }
  const [defaultTier] = await myWaschenPool.query(
    "SELECT id FROM mst_customer_tier WHERE code = 'ONE_TIME' LIMIT 1"
  );
  return defaultTier[0]?.id || 4;
};

/**
 * Format kode pelanggan: CUS{outlet_code}{YYMM}{sequence 4 digit}
 * Contoh: CUSCG26080001, CUSRH26080002
 */
const resolveOutletCode = async (outletId = 2) => {
  let outletCode = 'CG';
  try {
    const [outlets] = await myWaschenPool.query(
      'SELECT outlet_code, name FROM mst_outlet WHERE id = ? LIMIT 1',
      [outletId]
    );
    if (outlets.length > 0) {
      if (outlets[0].outlet_code) {
        outletCode = outlets[0].outlet_code;
      } else if (outlets[0].name) {
        const name = outlets[0].name.trim();
        const words = name.split(/\s+/);
        outletCode = words.length > 1
          ? words.map((w) => w[0].toUpperCase()).join('')
          : words[0].slice(0, 3).toUpperCase();
      }
    }
  } catch (e) {
    console.error('Error fetching outlet_code for customer_code:', e.message);
  }
  return outletCode;
};

const resolveOutletIdForCustomer = async (preferredOutletId, homeBranch) => {
  if (preferredOutletId) {
    return parseInt(preferredOutletId, 10);
  }
  if (homeBranch) {
    const [rows] = await myWaschenPool.query(
      'SELECT id FROM mst_outlet WHERE full_name = ? OR name = ? LIMIT 1',
      [homeBranch, homeBranch]
    );
    if (rows.length) return rows[0].id;
  }
  return 2;
};

/**
 * Cari pelanggan lain dengan nomor HP yang sama (satu nomor = satu pelanggan, berlaku di semua outlet).
 */
const findPhoneConflict = async (cleanPhone, excludeId = null) => {
  const params = [cleanPhone];
  let sql = `SELECT c.id, c.customer_code, c.name, c.phone, c.full_address, c.address,
                    COALESCE(o.full_name, o.name, c.home_branch) AS outlet_name
             FROM mst_customer c
             LEFT JOIN mst_outlet o ON o.id = c.preferred_outlet_id
             WHERE c.phone = ?`;
  if (excludeId) {
    sql += ' AND c.id != ?';
    params.push(excludeId);
  }
  const [rows] = await myWaschenPool.query(`${sql} ORDER BY c.is_active DESC, c.id ASC LIMIT 1`, params);
  return rows[0] || null;
};

const phoneConflictResponse = (res, cleanPhone, existing) => res.status(409).json({
  success: false,
  code: 'PHONE_DUPLICATE',
  message: `Nomor ${cleanPhone} sudah terdaftar atas nama ${existing.name}${existing.outlet_name ? ` (${existing.outlet_name})` : ''}`,
  existing: {
    id: existing.id,
    customer_code: existing.customer_code,
    name: existing.name,
    phone: existing.phone,
    full_address: existing.full_address || existing.address || null,
    outlet_name: existing.outlet_name || null
  }
});

const generateCustomerCode = async (outletId = 2) => {
  const { year, month } = getWibYearMonth();
  const yy = String(year).slice(-2);
  const mm = String(month).padStart(2, '0');
  const yymm = `${yy}${mm}`;
  const outletCode = await resolveOutletCode(outletId);
  const prefix = `CUS${outletCode}${yymm}`;

  const [rows] = await myWaschenPool.query(
    'SELECT customer_code FROM mst_customer WHERE customer_code LIKE ? ORDER BY id DESC LIMIT 1',
    [`${prefix}%`]
  );

  let seq = 1;
  if (rows.length > 0 && rows[0].customer_code) {
    const lastSeqStr = rows[0].customer_code.slice(prefix.length);
    const lastSeq = parseInt(lastSeqStr, 10) || 0;
    seq = lastSeq + 1;
  }

  return `${prefix}${String(seq).padStart(4, '0')}`;
};

const resolveSourceId = async (sourceId, sourceName) => {
  if (sourceId) {
    const [rows] = await myWaschenPool.query(
      'SELECT id FROM mst_customer_source WHERE id = ? AND is_active = 1 LIMIT 1',
      [sourceId]
    );
    if (rows.length) return rows[0].id;
  }
  if (sourceName) {
    const [rows] = await myWaschenPool.query(
      `SELECT id FROM mst_customer_source
       WHERE is_active = 1 AND (name = ? OR label = ? OR code = ?)
       LIMIT 1`,
      [sourceName, sourceName, String(sourceName).toUpperCase()]
    );
    if (rows.length) return rows[0].id;
  }
  return null;
};

/**
 * GET /api/customers
 */
/**
 * Ringkasan deposit per pelanggan (untuk filter "Deposit" di Daftar Member POS):
 * total deposit masuk, kategori deposit terakhir (Kompensasi/Partnership/Deposit), tanggal terakhir.
 */
async function attachDepositSummary(rows) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return;
  const [sum] = await myWaschenPool.query(
    `SELECT d.customer_id,
            COALESCE(SUM(CASE WHEN d.type <> 'Payment_Debit' THEN d.amount ELSE 0 END), 0) AS total_in,
            MAX(CASE WHEN d.type <> 'Payment_Debit' THEN d.created_at END) AS last_at,
            SUBSTRING_INDEX(GROUP_CONCAT(
              CASE WHEN d.type = 'Bonus' AND d.payment_method IS NOT NULL THEN d.payment_method
                   WHEN d.type = 'Topup' AND d.notes LIKE 'Deposit%(non member)%' THEN 'Deposit' END
              ORDER BY d.id DESC SEPARATOR '||'), '||', 1) AS category
     FROM tr_customer_deposit d
     WHERE d.customer_id IN (?)
     GROUP BY d.customer_id`,
    [ids]
  );
  const map = new Map(sum.map((x) => [Number(x.customer_id), x]));
  for (const r of rows) {
    const x = map.get(Number(r.id));
    r.deposit_total_in = Number(x?.total_in) || 0;
    r.deposit_last_at = x?.last_at || null;
    r.deposit_category = x?.category || 'Saldo lama';
  }
}

/** GET /api/customers/:id/wallets — saldo per kategori (Member/Deposit/Kompensasi/Partnership/KOL). */
export const getCustomerWallets = async (req, res) => {
  try {
    const id = Number(req.params.id) || 0;
    const map = await getWalletBalances(myWaschenPool, [id]);
    return res.status(200).json({ success: true, data: map.get(id) || null });
  } catch (error) {
    console.error('Error getCustomerWallets:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil saldo pelanggan' });
  }
};

export const getCustomers = async (req, res) => {
  try {
    const { search, tier, tier_id, outlet_id, has_membership, home_branch, lite, deposit_only } = req.query;
    const depositOnly = deposit_only === '1' || deposit_only === 'true';
    let sql = `${CUSTOMER_SELECT} WHERE c.is_active = 1`;
    const params = [];

    if (search && search.trim()) {
      const s = `%${search.trim()}%`;
      if (lite === '1') {
        // Pemilih pelanggan Order Baru juga mencari berdasarkan alamat
        sql += ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.customer_code LIKE ? OR c.address LIKE ? OR c.full_address LIKE ?)';
        params.push(s, s, s, s, s);
      } else {
        sql += ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.customer_code LIKE ? OR c.email LIKE ?)';
        params.push(s, s, s, s);
      }
    }

    if (tier_id) {
      sql += ' AND c.spending_tier_id = ?';
      params.push(tier_id);
    } else if (tier && tier !== 'Semua') {
      sql += ' AND (st.name = ? OR st.code = ?)';
      params.push(tier, String(tier).toUpperCase().replace(/-/g, '_'));
    }

    if (has_membership === '1' || has_membership === 'true') {
      sql += ' AND c.active_membership_id IS NOT NULL';
    }
    // Pelanggan deposit: punya saldo/mutasi deposit tapi tidak pernah punya membership
    if (depositOnly) {
      sql += ` AND NOT EXISTS (SELECT 1 FROM tr_membership mx WHERE mx.customer_id = c.id)
               AND (COALESCE(c.deposit_balance, 0) <> 0 OR EXISTS (SELECT 1 FROM tr_customer_deposit d0 WHERE d0.customer_id = c.id))`;
    }

    // Cabang asal pelanggan; "Waschen Laundry X" dicocokkan ke "X". Pelanggan tanpa cabang tetap ikut.
    const branchKey = String(home_branch || '').trim().replace(/^waschen laundry\s+/i, '').replace(/^outlet\s+/i, '');
    // Order Baru: begitu kasir mengetik, cari di SEMUA cabang (customer cabang lain jangan sampai dibuat dobel).
    // Filter cabang hanya menyaring saat kolom cari kosong; saat mencari, cabang itu cuma diurutkan di atas.
    const searchAllBranches = lite === '1' && Boolean(search && search.trim());
    let branchFirst = '';
    if (branchKey && branchKey.toLowerCase() !== 'semua') {
      const pattern = `%${branchKey.replace(/[\\%_]/g, '\\$&')}%`;
      if (searchAllBranches) {
        branchFirst = `(c.home_branch LIKE ${myWaschenPool.escape(pattern)}) DESC, `;
      } else {
        sql += " AND (c.home_branch IS NULL OR c.home_branch = '' OR c.home_branch LIKE ?)";
        params.push(pattern);
      }
    }

    if (outlet_id) {
      sql += ' AND c.preferred_outlet_id = ?';
      params.push(outlet_id);
    }

    const pageNum = parseInt(req.query.page, 10);
    const sortColumns = {
      total_spent: 'c.total_spent',
      total_orders: 'c.total_orders',
      created_at: 'c.created_at',
      last_transaction_at: 'c.last_transaction_at'
    };
    const sortExpr = sortColumns[req.query.sort] || 'c.id';
    const sortDir = String(req.query.dir || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const orderBy = req.query.sort === 'picker'
      ? `ORDER BY ${branchFirst}${TIER_RANK_SQL}, c.total_spent DESC, c.id DESC`
      : `ORDER BY ${sortExpr} ${sortDir}, c.id DESC`;
    if (!pageNum) {
      const listSql = lite === '1'
        ? `${CUSTOMER_SELECT_PICKER} ${sql.slice(CUSTOMER_SELECT.length)}`
        : sql;
      const [rows] = await myWaschenPool.query(`${listSql} ${orderBy}`, params);
      if (depositOnly) await attachDepositSummary(rows);
      return res.status(200).json({ success: true, data: rows });
    }

    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const offset = (pageNum - 1) * pageSize;
    const where = sql.slice(CUSTOMER_SELECT.length);
    const [rows] = await myWaschenPool.query(
      `${lite === '1' ? CUSTOMER_SELECT_PICKER : CUSTOMER_SELECT_LIGHT} ${where} ${orderBy} LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );
    const [[stats]] = await myWaschenPool.query(
      `SELECT COUNT(*) AS total,
              SUM(st.code = 'VIP') AS vip,
              SUM(st.code = 'GOLD') AS gold,
              SUM(st.code = 'REGULER') AS reguler,
              SUM(st.code = 'ONE_TIME') AS one_time
       FROM mst_customer c
       LEFT JOIN mst_customer_tier st ON c.spending_tier_id = st.id
       ${where}`,
      params
    );
    const total = Number(stats?.total) || 0;
    return res.status(200).json({
      success: true,
      data: rows,
      meta: {
        total,
        page: pageNum,
        limit: pageSize,
        pages: Math.max(1, Math.ceil(total / pageSize)),
        vip: Number(stats?.vip) || 0,
        gold: Number(stats?.gold) || 0,
        reguler: Number(stats?.reguler) || 0,
        oneTime: Number(stats?.one_time) || 0
      }
    });
  } catch (error) {
    console.error('Error fetching customers:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil data pelanggan',
      error: error.message
    });
  }
};

const CHURN_STATUSES = ['Active', 'Warning', 'Churn', 'Dormant', 'Lost'];

/** Lost = belum pernah transaksi, atau transaksi terakhir lebih dari 90 hari. */
const CHURN_STATUS_SQL = `
  CASE
    WHEN COALESCE(c.total_orders, 0) = 0 OR c.last_transaction_at IS NULL THEN 'Lost'
    WHEN DATEDIFF(CURDATE(), DATE(c.last_transaction_at)) <= 20 THEN 'Active'
    WHEN DATEDIFF(CURDATE(), DATE(c.last_transaction_at)) <= 45 THEN 'Warning'
    WHEN DATEDIFF(CURDATE(), DATE(c.last_transaction_at)) <= 60 THEN 'Churn'
    WHEN DATEDIFF(CURDATE(), DATE(c.last_transaction_at)) <= 90 THEN 'Dormant'
    ELSE 'Lost'
  END
`;

/**
 * GET /api/customers/churn?status=&q=&page=&limit=
 * Klasifikasi dari kolom mst_customer (last_transaction_at / total_orders), bukan scan tr_transaction.
 */
export const getCustomerChurn = async (req, res) => {
  try {
    const status = CHURN_STATUSES.includes(req.query.status) ? req.query.status : '';
    const q = String(req.query.q || '').trim().slice(0, 80);
    const outletId = parseInt(req.query.outlet_id, 10);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(48, Math.max(1, parseInt(req.query.limit, 10) || 24));
    const offset = (page - 1) * limit;

    const where = ['c.is_active = 1'];
    const params = [];
    if (outletId > 0) {
      where.push('c.preferred_outlet_id = ?');
      params.push(outletId);
    }
    if (status) {
      where.push(`${CHURN_STATUS_SQL} = ?`);
      params.push(status);
    }
    if (q) {
      where.push('(c.name LIKE ? OR c.phone LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like);
    }
    const whereSql = where.join(' AND ');

    const [rows] = await myWaschenPool.query(
      `SELECT c.id, c.customer_code, c.name, c.phone, st.name AS tier,
              COALESCE(c.total_orders, 0) AS trx_count,
              CASE
                WHEN COALESCE(c.total_orders, 0) = 0 THEN NULL
                ELSE c.last_transaction_at
              END AS last_order_date,
              CASE
                WHEN COALESCE(c.total_orders, 0) = 0 OR c.last_transaction_at IS NULL THEN NULL
                ELSE DATEDIFF(CURDATE(), DATE(c.last_transaction_at))
              END AS days_since_last,
              ${CHURN_STATUS_SQL} AS churn_status
       FROM mst_customer c
       LEFT JOIN mst_customer_tier st ON st.id = c.spending_tier_id
       WHERE ${whereSql}
       ORDER BY (COALESCE(c.total_orders, 0) = 0 OR c.last_transaction_at IS NULL) DESC,
                c.last_transaction_at ASC,
                c.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const [[pageStats]] = await myWaschenPool.query(
      `SELECT COUNT(*) AS total FROM mst_customer c WHERE ${whereSql}`,
      params
    );
    const countWhere = ['c.is_active = 1'];
    const countParams = [];
    if (outletId > 0) {
      countWhere.push('c.preferred_outlet_id = ?');
      countParams.push(outletId);
    }
    const [[counts]] = await myWaschenPool.query(
      `SELECT COUNT(*) AS semua,
              SUM(churn_status = 'Active') AS active,
              SUM(churn_status = 'Warning') AS warning,
              SUM(churn_status = 'Churn') AS churn,
              SUM(churn_status = 'Dormant') AS dormant,
              SUM(churn_status = 'Lost') AS lost
       FROM (
         SELECT ${CHURN_STATUS_SQL} AS churn_status
         FROM mst_customer c
         WHERE ${countWhere.join(' AND ')}
       ) s`,
      countParams
    );

    const total = Number(pageStats?.total) || 0;
    return res.status(200).json({
      success: true,
      data: rows,
      meta: {
        total,
        page,
        limit,
        pages: Math.max(1, Math.ceil(total / limit)),
        counts: {
          Semua: Number(counts?.semua) || 0,
          Active: Number(counts?.active) || 0,
          Warning: Number(counts?.warning) || 0,
          Churn: Number(counts?.churn) || 0,
          Dormant: Number(counts?.dormant) || 0,
          Lost: Number(counts?.lost) || 0
        }
      }
    });
  } catch (error) {
    console.error('Error fetching customer churn:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil analisis churn' });
  }
};

/**
 * GET /api/customers/:id
 */
export const getCustomerById = async (req, res) => {
  try {
    const { id } = req.params;
    const [custRows] = await myWaschenPool.query(
      `${CUSTOMER_SELECT} WHERE c.id = ? OR c.customer_code = ? LIMIT 1`,
      [id, id]
    );

    if (custRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Pelanggan tidak ditemukan' });
    }

    const customer = custRows[0];
    const [orders] = await myWaschenPool.query(
      `SELECT t.id, t.order_no, t.order_category, t.total_weight_kg, t.total_pcs,
              t.grand_total, t.payment_status, t.work_status, t.order_date, t.outlet_id,
              COALESCE(t.is_delete_requested, 0) AS is_delete_requested,
              COALESCE(o.full_name, o.name, 'Outlet Waschen') AS outlet_name,
              GROUP_CONCAT(
                DISTINCT NULLIF(TRIM(d.service_name), '')
                ORDER BY d.id ASC
                SEPARATOR ', '
              ) AS item_names
       FROM tr_transaction t
       LEFT JOIN tr_transaction_detail d ON d.transaction_id = t.id
       LEFT JOIN mst_outlet o ON o.id = t.outlet_id
       WHERE t.customer_id = ?
       GROUP BY t.id
       ORDER BY t.order_date DESC, t.id DESC
       LIMIT 20`,
      [customer.id]
    );

    customer.history = orders.map((o) => {
      const qtyLabel = parseFloat(o.total_weight_kg) > 0
        ? `${parseFloat(o.total_weight_kg)} Kg`
        : `${parseFloat(o.total_pcs) || 0} Pcs`;
      const itemsLabel = o.item_names
        ? o.item_names
        : `${o.order_category || 'Laundry'} (${qtyLabel})`;
      return {
        orderId: o.order_no,
        dbId: o.id,
        amount: parseFloat(o.grand_total) || 0,
        date: formatWibDateLong(o.order_date) || '-',
        items: itemsLabel,
        category: o.order_category,
        paymentStatus: o.payment_status,
        workStatus: o.work_status,
        // Nota pengajuan hapus: tetap tampil di riwayat, tapi tidak ikut pelunasan gabungan
        isDeleteRequested: Number(o.is_delete_requested) === 1,
        outletId: o.outlet_id,
        branch: o.outlet_name || 'Outlet Waschen'
      };
    });

    return res.status(200).json({ success: true, data: customer });
  } catch (error) {
    console.error('Error fetching customer detail:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil detail pelanggan',
      error: error.message
    });
  }
};

/**
 * POST /api/customers
 */
export const createCustomer = async (req, res) => {
  try {
    const {
      name,
      phone,
      gender,
      greeting,
      email,
      birthDate,
      occupation,
      address,
      block,
      houseNumber,
      fullAddress,
      district,
      subDistrict,
      city,
      postalCode,
      landmark,
      notes,
      generalNotes,
      homeBranch,
      preferredOutletId,
      spendingTierId,
      customerTierId,
      tierId,
      tier,
      customerSourceId,
      sourceId,
      source,
      depositBalance
    } = req.body;

    if (!name || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Nama dan Nomor Telepon pelanggan wajib diisi'
      });
    }

    // Sapaan disarankan dari form, tapi tidak memblokir API bila kosong (data lama / integrasi)

    const cleanPhone = normalizePhone(phone);
    if (!cleanPhone || cleanPhone.length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Nomor telepon tidak valid'
      });
    }

    const dup = await findPhoneConflict(cleanPhone);
    if (dup) return phoneConflictResponse(res, cleanPhone, dup);

    const resolvedTierId = await resolveSpendingTierId(
      spendingTierId || customerTierId || tierId,
      tier
    );
    const resolvedSourceId = await resolveSourceId(customerSourceId || sourceId, source);
    const composedAddress = fullAddress?.trim()
      || composeFullAddress({ address, block, houseNumber, district, subDistrict, city, postalCode })
      || null;

    const resolvedOutletId = await resolveOutletIdForCustomer(preferredOutletId, homeBranch);
    const customerCode = await generateCustomerCode(resolvedOutletId);

    const [result] = await myWaschenPool.query(
      `INSERT INTO mst_customer
       (customer_code, name, phone, gender, greeting, email, birth_date, occupation,
        address, block, house_number, full_address, district, sub_district, city, postal_code,
        landmark, home_branch, preferred_outlet_id, spending_tier_id, customer_source_id,
        notes, general_notes, deposit_balance)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        customerCode,
        name.trim(),
        cleanPhone,
        gender || null,
        greeting || null,
        email || null,
        birthDate || null,
        occupation || null,
        address || null,
        block || null,
        houseNumber || null,
        composedAddress,
        district || null,
        subDistrict || null,
        city || null,
        postalCode || null,
        landmark || null,
        homeBranch || null,
        resolvedOutletId || null,
        resolvedTierId,
        resolvedSourceId,
        notes || null,
        generalNotes || null,
        parseFloat(depositBalance) || 0
      ]
    );

    const [newCustomer] = await myWaschenPool.query(
      `${CUSTOMER_SELECT_LIGHT} WHERE c.id = ? LIMIT 1`,
      [result.insertId]
    );

    try {
      emitDashboardRefresh('customer:updated', {
        outletId: resolvedOutletId || newCustomer[0]?.preferred_outlet_id,
        customerId: result.insertId
      });
    } catch (emitErr) {
      console.error('emitDashboardRefresh customer:updated failed:', emitErr.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Pelanggan baru berhasil didaftarkan',
      data: newCustomer[0]
    });
  } catch (error) {
    console.error('Error creating customer:', error);
    return res.status(500).json({
      success: false,
      message: error.code === 'ER_CON_COUNT_ERROR'
        ? 'Server database sibuk (too many connections). Coba lagi sebentar.'
        : (error.message || 'Gagal menambahkan pelanggan baru'),
      error: error.message
    });
  }
};

/**
 * PUT /api/customers/:id
 */
export const updateCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      phone,
      gender,
      greeting,
      email,
      birthDate,
      occupation,
      address,
      block,
      houseNumber,
      fullAddress,
      district,
      subDistrict,
      city,
      postalCode,
      landmark,
      notes,
      generalNotes,
      homeBranch,
      preferredOutletId,
      spendingTierId,
      customerTierId,
      tierId,
      tier,
      customerSourceId,
      sourceId,
      source
    } = req.body;

    const cleanPhone = phone ? normalizePhone(phone) : null;
    if (phone && (!cleanPhone || cleanPhone.length < 10)) {
      return res.status(400).json({ success: false, message: 'Nomor telepon tidak valid' });
    }
    if (cleanPhone) {
      const dup = await findPhoneConflict(cleanPhone, id);
      if (dup) return phoneConflictResponse(res, cleanPhone, dup);
    }

    const resolvedTierId = (spendingTierId || customerTierId || tierId || tier)
      ? await resolveSpendingTierId(spendingTierId || customerTierId || tierId, tier)
      : null;
    const resolvedSourceId = (customerSourceId || sourceId || source)
      ? await resolveSourceId(customerSourceId || sourceId, source)
      : null;
    const composedAddress = fullAddress !== undefined
      ? (fullAddress?.trim() || composeFullAddress({ address, block, houseNumber, district, subDistrict, city, postalCode }) || null)
      : undefined;

    await myWaschenPool.query(
      `UPDATE mst_customer
       SET name = COALESCE(?, name),
           phone = COALESCE(?, phone),
           gender = COALESCE(?, gender),
           greeting = COALESCE(?, greeting),
           email = COALESCE(?, email),
           birth_date = COALESCE(?, birth_date),
           occupation = COALESCE(?, occupation),
           address = COALESCE(?, address),
           block = COALESCE(?, block),
           house_number = COALESCE(?, house_number),
           full_address = COALESCE(?, full_address),
           district = COALESCE(?, district),
           sub_district = COALESCE(?, sub_district),
           city = COALESCE(?, city),
           postal_code = COALESCE(?, postal_code),
           landmark = COALESCE(?, landmark),
           home_branch = COALESCE(?, home_branch),
           preferred_outlet_id = COALESCE(?, preferred_outlet_id),
           spending_tier_id = COALESCE(?, spending_tier_id),
           customer_source_id = COALESCE(?, customer_source_id),
           notes = COALESCE(?, notes),
           general_notes = COALESCE(?, general_notes),
           updated_at = NOW()
       WHERE id = ?`,
      [
        name || null,
        cleanPhone,
        gender || null,
        greeting || null,
        email || null,
        birthDate || null,
        occupation || null,
        address !== undefined ? address : null,
        block !== undefined ? block : null,
        houseNumber !== undefined ? houseNumber : null,
        composedAddress !== undefined ? composedAddress : null,
        district !== undefined ? district : null,
        subDistrict !== undefined ? subDistrict : null,
        city || null,
        postalCode || null,
        landmark !== undefined ? landmark : null,
        homeBranch || null,
        preferredOutletId || null,
        resolvedTierId,
        resolvedSourceId,
        notes !== undefined ? notes : null,
        generalNotes !== undefined ? generalNotes : null,
        id
      ]
    );

    const [updated] = await myWaschenPool.query(`${CUSTOMER_SELECT_LIGHT} WHERE c.id = ? LIMIT 1`, [id]);

    try {
      emitDashboardRefresh('customer:updated', {
        outletId: updated[0]?.preferred_outlet_id,
        customerId: Number(id)
      });
    } catch (emitErr) {
      console.error('emitDashboardRefresh customer:updated failed:', emitErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Data pelanggan berhasil diperbarui',
      data: updated[0]
    });
  } catch (error) {
    console.error('Error updating customer:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal memperbarui data pelanggan',
      error: error.message
    });
  }
};

/**
 * POST /api/customers/:id/deposit
 */
export const topupDeposit = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  try {
    const { id } = req.params;
    const { amount, paymentMethod, notes, cashierEmployeeId, outletId } = req.body;

    const numAmount = parseFloat(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Nominal top-up harus berupa angka positif'
      });
    }

    const resolvedCashierId = await resolveValidCashier(connection, req, cashierEmployeeId);
    if (!resolvedCashierId) {
      return res.status(400).json({ success: false, message: 'Kasir tidak valid' });
    }

    await connection.beginTransaction();

    // Kunci baris pelanggan: top-up/pembayaran bersamaan tidak saling menimpa saldo.
    const [custRows] = await connection.query(
      'SELECT id, deposit_balance FROM mst_customer WHERE id = ? LIMIT 1 FOR UPDATE',
      [id]
    );
    if (custRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Pelanggan tidak ditemukan' });
    }

    const balanceBefore = parseFloat(custRows[0].deposit_balance || 0);
    const balanceAfter = balanceBefore + numAmount;

    await connection.query(
      'UPDATE mst_customer SET deposit_balance = ?, updated_at = NOW() WHERE id = ?',
      [balanceAfter, id]
    );

    await connection.query(
      `INSERT INTO tr_customer_deposit
       (customer_id, outlet_id, cashier_employee_id, type, amount, balance_before, balance_after, payment_method, notes)
       VALUES (?, ?, ?, 'Topup', ?, ?, ?, ?, ?)`,
      [id, outletId || null, resolvedCashierId, numAmount, balanceBefore, balanceAfter, paymentMethod || 'Tunai', notes || 'Top-up saldo deposit kasir']
    );

    await connection.commit();

    emitDashboardRefresh('customer:updated', {
      outletId: outletId || null,
      customerId: Number(id)
    });

    return res.status(200).json({
      success: true,
      message: `Berhasil top-up deposit Rp ${numAmount.toLocaleString('id-ID')}`,
      data: { customerId: id, balanceBefore, balanceAfter }
    });
  } catch (error) {
    try { await connection.rollback(); } catch { /* koneksi sudah tertutup */ }
    console.error('Error top-up deposit:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal melakukan top-up deposit',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

/**
 * Layanan favorit pelanggan: layanan produksi yang paling sering dipakai di nota pelanggan ini
 * (dihitung per nota, nota dibatalkan tidak dihitung). Biaya tambahan (non-produksi) tidak ikut.
 */
export const getCustomerFavoriteServices = async (req, res) => {
  try {
    const { id } = req.params;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 3, 1), 10);
    // Cari id dulu (pakai index PK / kode), supaya query riwayat lewat idx_order_customer
    const [[cust]] = await myWaschenPool.query(
      /^\d+$/.test(String(id))
        ? 'SELECT id FROM mst_customer WHERE id = ? LIMIT 1'
        : 'SELECT id FROM mst_customer WHERE customer_code = ? LIMIT 1',
      [id]
    );
    if (!cust) return res.json({ success: true, data: [] });
    const [rows] = await myWaschenPool.query(
      `SELECT d.service_id, COUNT(DISTINCT d.transaction_id) AS order_count, MAX(t.order_date) AS last_used
       FROM tr_transaction t
       JOIN tr_transaction_detail d ON d.transaction_id = t.id
       WHERE t.customer_id = ?
         AND d.service_id IS NOT NULL
         AND COALESCE(d.is_production, 1) = 1
         AND COALESCE(t.work_status, '') <> 'Dibatalkan'
       GROUP BY d.service_id
       ORDER BY order_count DESC, last_used DESC
       LIMIT ?`,
      [cust.id, limit]
    );
    res.json({
      success: true,
      data: rows.map((r) => ({ service_id: Number(r.service_id), order_count: Number(r.order_count) })),
    });
  } catch (error) {
    console.error('Error getCustomerFavoriteServices:', error);
    res.status(500).json({ success: false, message: 'Gagal memuat layanan favorit pelanggan' });
  }
};
