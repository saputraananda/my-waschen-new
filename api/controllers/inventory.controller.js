import { myWaschenPool, mainPool } from '../db/pool.js';
import { applyStockMovement, ensureStockRow, isBomAutoEnabled, hideBomLogSql } from '../utils/inventoryStock.js';
import { setOutletStock } from '../utils/outletStock.js';
import { broadcastStockChanged } from '../utils/stockRealtime.js';

/** Nama karyawan: mst_role (akun POS), dilengkapi mst_employee DB utama (akun SuperApp / Manajemen). */
async function resolveEmployeeNames(employeeIds = []) {
  const ids = [...new Set(employeeIds.filter(Boolean).map((id) => parseInt(id, 10)).filter(Boolean))];
  const map = new Map();
  if (!ids.length) return map;
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT employee_id, employee_name FROM mst_role
       WHERE employee_id IN (?)
         AND employee_name IS NOT NULL AND TRIM(employee_name) != ''`,
      [ids]
    );
    rows.forEach((r) => map.set(Number(r.employee_id), r.employee_name));
    const rest = ids.filter((id) => !map.has(id));
    if (rest.length) {
      const [emps] = await mainPool.query('SELECT employee_id, full_name FROM mst_employee WHERE employee_id IN (?)', [rest]);
      emps.forEach((r) => map.set(Number(r.employee_id), r.full_name));
    }
  } catch (err) {
    console.warn('resolveEmployeeNames inventory:', err.message);
  }
  return map;
}

/**
 * GET /api/inventory/items
 * Katalog global item (+ optional filter search / active)
 */
export const listInventoryItems = async (req, res) => {
  try {
    const { search, active } = req.query;
    let sql = `
      SELECT i.*,
             u.symbol AS unit_symbol,
             u.name AS unit_name,
             u.code AS unit_code
      FROM mst_inventory_item i
      LEFT JOIN mst_unit u ON u.id = i.unit_id
      WHERE 1=1
    `;
    const params = [];

    if (active === '1' || active === 'true') {
      sql += ' AND i.is_active = 1';
    } else if (active === '0' || active === 'false') {
      sql += ' AND i.is_active = 0';
    }

    if (search && String(search).trim()) {
      sql += ' AND (i.name LIKE ? OR i.code LIKE ?)';
      const q = `%${String(search).trim()}%`;
      params.push(q, q);
    }

    sql += ' ORDER BY i.name ASC';
    const [rows] = await myWaschenPool.query(sql, params);

    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    console.error('listInventoryItems:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil katalog inventory',
      error: error.message
    });
  }
};

/**
 * POST /api/inventory/items
 */
export const createInventoryItem = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  try {
    const { code, name, unitId, description, isActive = true, seedOutlets = true } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Nama item wajib diisi' });
    }
    if (!unitId) {
      return res.status(400).json({ success: false, message: 'Satuan (unitId) wajib diisi' });
    }

    await connection.beginTransaction();

    const itemCode = (code && String(code).trim())
      || `INV-${Date.now().toString().slice(-6)}`;

    const [result] = await connection.query(
      `INSERT INTO mst_inventory_item (code, name, unit_id, description, is_active)
       VALUES (?, ?, ?, ?, ?)`,
      [
        itemCode,
        String(name).trim(),
        parseInt(unitId, 10),
        description || null,
        isActive ? 1 : 0
      ]
    );

    const itemId = result.insertId;

    if (seedOutlets) {
      await connection.query(
        `INSERT IGNORE INTO tr_inventory_stock (outlet_id, item_id, qty_opening, qty_current, min_stock, par_stock, is_active)
         SELECT o.id, ?, 0, 0, 0, 0, 1 FROM mst_outlet o ORDER BY o.id ASC`,
        [itemId]
      );
    }

    await connection.commit();

    const [rows] = await myWaschenPool.query(
      `SELECT i.*, u.symbol AS unit_symbol, u.name AS unit_name
       FROM mst_inventory_item i
       LEFT JOIN mst_unit u ON u.id = i.unit_id
       WHERE i.id = ?`,
      [itemId]
    );

    return res.status(201).json({
      success: true,
      message: 'Item inventory berhasil ditambahkan',
      data: rows[0]
    });
  } catch (error) {
    await connection.rollback();
    console.error('createInventoryItem:', error);
    const dup = error?.code === 'ER_DUP_ENTRY';
    return res.status(dup ? 400 : 500).json({
      success: false,
      message: dup ? 'Kode atau nama item sudah dipakai' : 'Gagal menambah item inventory',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

/**
 * PUT /api/inventory/items/:id
 */
export const updateInventoryItem = async (req, res) => {
  try {
    const { id } = req.params;
    const { code, name, unitId, description, isActive } = req.body;

    const [existing] = await myWaschenPool.query(
      'SELECT id FROM mst_inventory_item WHERE id = ? LIMIT 1',
      [id]
    );
    if (!existing.length) {
      return res.status(404).json({ success: false, message: 'Item tidak ditemukan' });
    }

    await myWaschenPool.query(
      `UPDATE mst_inventory_item
       SET code = COALESCE(?, code),
           name = COALESCE(?, name),
           unit_id = COALESCE(?, unit_id),
           description = COALESCE(?, description),
           is_active = COALESCE(?, is_active),
           updated_at = NOW()
       WHERE id = ?`,
      [
        code != null ? String(code).trim() : null,
        name != null ? String(name).trim() : null,
        unitId != null ? parseInt(unitId, 10) : null,
        description !== undefined ? (description || null) : null,
        isActive === undefined ? null : (isActive ? 1 : 0),
        id
      ]
    );

    const [rows] = await myWaschenPool.query(
      `SELECT i.*, u.symbol AS unit_symbol, u.name AS unit_name
       FROM mst_inventory_item i
       LEFT JOIN mst_unit u ON u.id = i.unit_id
       WHERE i.id = ?`,
      [id]
    );

    return res.status(200).json({
      success: true,
      message: 'Item inventory berhasil diperbarui',
      data: rows[0]
    });
  } catch (error) {
    console.error('updateInventoryItem:', error);
    const dup = error?.code === 'ER_DUP_ENTRY';
    return res.status(dup ? 400 : 500).json({
      success: false,
      message: dup ? 'Kode atau nama item sudah dipakai' : 'Gagal memperbarui item',
      error: error.message
    });
  }
};

/**
 * GET /api/inventory/stock?outlet_id=&low_stock=1&search=
 * Model WMS (Tahap 5): stok terkini = qty_current. Disertai Set outlet & SO Management terakhir
 * serta qty yang masih dalam pengiriman dari Warehouse.
 */
export const listOutletStock = async (req, res) => {
  try {
    const { outlet_id, low_stock, search, active } = req.query;
    if (!outlet_id || outlet_id === 'Semua') {
      return res.status(400).json({ success: false, message: 'outlet_id wajib diisi' });
    }
    const outletId = parseInt(outlet_id, 10);

    let sql = `
      SELECT s.id AS stock_id, s.outlet_id, s.item_id, s.qty_current, s.min_stock, s.par_stock,
             s.is_active AS stock_active, s.updated_at AS stock_updated_at,
             i.code AS item_code, i.name AS item_name, i.description AS item_description,
             i.owner_role, i.is_active AS item_active,
             u.id AS unit_id, u.symbol AS unit_symbol, u.name AS unit_name
      FROM tr_inventory_stock s
      INNER JOIN mst_inventory_item i ON i.id = s.item_id
      LEFT JOIN mst_unit u ON u.id = i.unit_id
      WHERE s.outlet_id = ?`;
    const params = [outletId];
    if (active !== '0' && active !== 'false') sql += ' AND i.is_active = 1 AND s.is_active = 1';
    if (search && String(search).trim()) {
      sql += ' AND (i.name LIKE ? OR i.code LIKE ?)';
      const q = `%${String(search).trim()}%`;
      params.push(q, q);
    }
    sql += ' ORDER BY i.name ASC';
    const [rows] = await myWaschenPool.query(sql, params);

    let counts = [];
    let transit = [];
    try {
      [counts] = await myWaschenPool.query(
        `SELECT c.item_id, c.source, c.qty_counted, c.employee_id,
                DATE_FORMAT(c.counted_at, '%Y-%m-%dT%H:%i:%s+07:00') AS counted_at
         FROM tr_stock_count c
         JOIN (SELECT item_id, IF(source = 'management', 'management', 'outlet') AS grp, MAX(id) AS id
               FROM tr_stock_count WHERE location_type = 'outlet' AND location_id = ?
               GROUP BY item_id, grp) x ON x.id = c.id`,
        [outletId]
      );
      [transit] = await myWaschenPool.query(
        `SELECT item_id, SUM(qty_expected) AS qty FROM tr_outlet_incoming
         WHERE outlet_id = ? AND status = 'Dikirim' GROUP BY item_id`,
        [outletId]
      );
    } catch (err) {
      if (err?.code !== 'ER_NO_SUCH_TABLE') throw err; // tabel WMS dibuat SuperApp saat start
    }
    const names = await resolveEmployeeNames(counts.map((c) => c.employee_id));
    const lastMap = new Map();
    for (const c of counts) {
      lastMap.set(`${c.item_id}:${c.source === 'management' ? 'management' : 'outlet'}`, {
        qty: parseFloat(c.qty_counted) || 0,
        at: c.counted_at,
        by: names.get(Number(c.employee_id)) || null,
        source: c.source
      });
    }
    const transitMap = new Map(transit.map((t) => [Number(t.item_id), parseFloat(t.qty) || 0]));

    let data = rows.map((r) => {
      const qty = parseFloat(r.qty_current) || 0;
      const min = parseFloat(r.min_stock) || 0;
      return {
        ...r,
        qty_sisa: qty,
        is_low_stock: min > 0 && qty < min ? 1 : 0,
        in_transit: transitMap.get(Number(r.item_id)) || 0,
        last_outlet: lastMap.get(`${r.item_id}:outlet`) || null,
        last_management: lastMap.get(`${r.item_id}:management`) || null
      };
    });
    if (low_stock === '1' || low_stock === 'true') data = data.filter((r) => r.is_low_stock === 1);

    return res.status(200).json({
      success: true,
      data,
      meta: { outletId, total: data.length, lowStockCount: data.filter((r) => r.is_low_stock === 1).length }
    });
  } catch (error) {
    console.error('listOutletStock:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil stok outlet', error: error.message });
  }
};

/**
 * POST /api/inventory/stock/set  { outletId, itemId, qty, notes? }
 * "Set" sisa stok dari outlet (SO Outlet). Satu-satunya cara outlet mengubah angka stok.
 */
export const setOutletStockHandler = async (req, res) => {
  const outletId = parseInt(req.body?.outletId, 10);
  const itemId = parseInt(req.body?.itemId, 10);
  const qty = parseFloat(String(req.body?.qty ?? '').replace(',', '.'));
  const notes = String(req.body?.notes || '').replace(/<[^>]*>/g, '').trim().slice(0, 500) || null;
  if (!outletId || !itemId) return res.status(400).json({ success: false, message: 'Outlet dan item wajib' });
  if (!Number.isFinite(qty) || qty < 0) return res.status(400).json({ success: false, message: 'Isi sisa stok dengan angka ≥ 0' });
  const employeeId = Number(req.auth?.employeeId) || parseInt(req.body?.employeeId, 10) || null;

  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    const r = await setOutletStock(conn, {
      outletId, itemId, qty, employeeId, source: 'outlet', notes: notes || 'Set My Waschen POS'
    });
    await conn.commit();
    broadcastStockChanged(outletId, { kind: 'stock' });
    return res.json({ success: true, message: `Sisa stok diset ${r.qtyAfter}`, data: r });
  } catch (error) {
    await conn.rollback().catch(() => {});
    console.error('setOutletStockHandler:', error);
    return res.status(500).json({ success: false, message: 'Gagal menyimpan sisa stok' });
  } finally {
    conn.release();
  }
};

/**
 * PUT /api/inventory/stock/:stockId
 * Update min_stock / par_stock / qty_opening / period_start / is_active
 */
export const updateStockThresholds = async (req, res) => {
  try {
    const { stockId } = req.params;
    // Model WMS: stok awal periode tidak dipakai lagi → hanya min / par / aktif
    const { minStock, parStock, isActive } = req.body;

    const [existing] = await myWaschenPool.query(
      'SELECT * FROM tr_inventory_stock WHERE id = ? LIMIT 1',
      [stockId]
    );
    if (!existing.length) {
      return res.status(404).json({ success: false, message: 'Baris stok tidak ditemukan' });
    }

    await myWaschenPool.query(
      `UPDATE tr_inventory_stock
       SET min_stock = COALESCE(?, min_stock),
           par_stock = COALESCE(?, par_stock),
           is_active = COALESCE(?, is_active),
           updated_at = NOW()
       WHERE id = ?`,
      [
        minStock !== undefined && minStock !== null ? parseFloat(minStock) : null,
        parStock !== undefined && parStock !== null ? parseFloat(parStock) : null,
        isActive === undefined ? null : (isActive ? 1 : 0),
        stockId
      ]
    );

    const [rows] = await myWaschenPool.query(
      `SELECT s.*, i.name AS item_name, i.code AS item_code
       FROM tr_inventory_stock s
       INNER JOIN mst_inventory_item i ON i.id = s.item_id
       WHERE s.id = ?`,
      [stockId]
    );

    return res.status(200).json({
      success: true,
      message: 'Data stok berhasil diperbarui',
      data: rows[0]
    });
  } catch (error) {
    console.error('updateStockThresholds:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal memperbarui data stok',
      error: error.message
    });
  }
};

/**
 * PUT /api/inventory/opname — input pemakaian sudah tidak dipakai (model WMS: hanya Set).
 */
export const saveStockOpname = async (_req, res) =>
  res.status(410).json({ success: false, message: 'Input pemakaian sudah tidak dipakai. Gunakan Set sisa stok.' });

/**
 * POST /api/inventory/stock/ensure
 * Pastikan semua item aktif punya baris stok di outlet
 */
export const ensureOutletStockRows = async (req, res) => {
  try {
    const outletId = parseInt(req.body.outletId, 10);
    if (!outletId) {
      return res.status(400).json({ success: false, message: 'outletId wajib' });
    }

    const sql = `
      INSERT IGNORE INTO tr_inventory_stock
        (outlet_id, item_id, qty_opening, qty_current, min_stock, par_stock, is_active)
      SELECT ?, i.id, 0, 0, 0, 0, 1
      FROM mst_inventory_item i
      WHERE i.is_active = 1
      ORDER BY i.id ASC`;

    const maxAttempts = 3;
    let result = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        [result] = await myWaschenPool.query(sql, [outletId]);
        break;
      } catch (err) {
        // MySQL: deadlock saat concurrent ensure / ensureStockRow / seed item
        if (err?.code !== 'ER_LOCK_DEADLOCK' || attempt === maxAttempts) throw err;
        await new Promise((r) => setTimeout(r, 40 * attempt + Math.floor(Math.random() * 40)));
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Baris stok outlet disinkronkan',
      data: { affectedRows: result?.affectedRows || 0 }
    });
  } catch (error) {
    console.error('ensureOutletStockRows:', error);
    return res.status(500).json({
      success: false,
      message: error?.code === 'ER_LOCK_DEADLOCK'
        ? 'Server sibuk (deadlock stok). Coba refresh lagi.'
        : 'Gagal sinkron stok outlet',
      error: error.message
    });
  }
};

/**
 * POST /api/inventory/movements
 * Body: { outletId, itemId, movementType, qty, setAbsolute?, notes, employeeId }
 */
export const createStockMovement = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  try {
    const {
      outletId,
      itemId,
      movementType = 'Adjust',
      qty,
      setAbsolute = false,
      notes,
      employeeId
    } = req.body;

    if (!outletId || !itemId) {
      return res.status(400).json({ success: false, message: 'outletId dan itemId wajib' });
    }

    await connection.beginTransaction();
    const result = await applyStockMovement(connection, {
      outletId,
      itemId,
      movementType,
      qty,
      setAbsolute: Boolean(setAbsolute),
      employeeId: employeeId || parseInt(req.body.cashierEmployeeId, 10) || null,
      referenceType: 'manual',
      notes: notes || null
    });
    await connection.commit();

    return res.status(201).json({
      success: true,
      message: 'Mutasi stok berhasil dicatat',
      data: result
    });
  } catch (error) {
    await connection.rollback();
    console.error('createStockMovement:', error);
    return res.status(400).json({
      success: false,
      message: error.message || 'Gagal mencatat mutasi stok',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

/**
 * GET /api/inventory/logs?outlet_id=&item_id=&limit=
 */
export const listInventoryLogs = async (req, res) => {
  try {
    const { outlet_id, item_id, limit = 100 } = req.query;
    const bomEnabled = await isBomAutoEnabled();
    let sql = `
      SELECT
        l.*,
        i.code AS item_code,
        i.name AS item_name,
        u.symbol AS unit_symbol,
        o.name AS outlet_name
      FROM tr_inventory_log l
      INNER JOIN mst_inventory_item i ON i.id = l.item_id
      LEFT JOIN mst_unit u ON u.id = i.unit_id
      LEFT JOIN mst_outlet o ON o.id = l.outlet_id
      WHERE 1=1${hideBomLogSql(bomEnabled, 'l')}
    `;
    const params = [];

    if (outlet_id && outlet_id !== 'Semua') {
      sql += ' AND l.outlet_id = ?';
      params.push(parseInt(outlet_id, 10));
    }
    if (item_id) {
      sql += ' AND l.item_id = ?';
      params.push(parseInt(item_id, 10));
    }

    sql += ' ORDER BY l.id DESC LIMIT ?';
    params.push(Math.min(parseInt(limit, 10) || 100, 500));

    const [rows] = await myWaschenPool.query(sql, params);
    const nameMap = await resolveEmployeeNames(rows.map((r) => r.employee_id));

    const data = rows.map((r) => ({
      ...r,
      employee_name:
        nameMap.get(Number(r.employee_id)) ||
        (r.employee_id ? `Karyawan #${r.employee_id}` : '-')
    }));

    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('listInventoryLogs:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil riwayat inventory',
      error: error.message
    });
  }
};

/**
 * GET /api/inventory/service-bom/:serviceId
 */
export const getServiceBom = async (req, res) => {
  try {
    const { serviceId } = req.params;
    const [rows] = await myWaschenPool.query(
      `SELECT
         si.*,
         i.code AS item_code,
         i.name AS item_name,
         u.symbol AS unit_symbol
       FROM mst_service_inventory si
       INNER JOIN mst_inventory_item i ON i.id = si.item_id
       LEFT JOIN mst_unit u ON u.id = i.unit_id
       WHERE si.service_id = ?
       ORDER BY i.name ASC`,
      [serviceId]
    );
    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    console.error('getServiceBom:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil BOM layanan',
      error: error.message
    });
  }
};

/**
 * PUT /api/inventory/service-bom/:serviceId
 * Body: { items: [{ itemId, qtyPerService, notes?, isActive? }] }
 * Replace-all aktif untuk service tersebut.
 */
export const saveServiceBom = async (req, res) => {
  const connection = await myWaschenPool.getConnection();
  try {
    const { serviceId } = req.params;
    const items = Array.isArray(req.body.items) ? req.body.items : [];

    const [svc] = await connection.query(
      'SELECT id, name FROM mst_service WHERE id = ? LIMIT 1',
      [serviceId]
    );
    if (!svc.length) {
      return res.status(404).json({ success: false, message: 'Layanan tidak ditemukan' });
    }

    await connection.beginTransaction();

    // Soft-deactivate semua dulu, lalu upsert yang dikirim
    await connection.query(
      `UPDATE mst_service_inventory SET is_active = 0, updated_at = NOW() WHERE service_id = ?`,
      [serviceId]
    );

    for (const row of items) {
      const itemId = parseInt(row.itemId || row.item_id, 10);
      const qty = parseFloat(row.qtyPerService ?? row.qty_per_service);
      if (!itemId || !(qty > 0)) continue;

      await connection.query(
        `INSERT INTO mst_service_inventory (service_id, item_id, qty_per_service, is_active, notes)
         VALUES (?, ?, ?, 1, ?)
         ON DUPLICATE KEY UPDATE
           qty_per_service = VALUES(qty_per_service),
           is_active = 1,
           notes = VALUES(notes),
           updated_at = NOW()`,
        [serviceId, itemId, qty, row.notes || null]
      );
    }

    await connection.commit();

    const [rows] = await myWaschenPool.query(
      `SELECT si.*, i.code AS item_code, i.name AS item_name, u.symbol AS unit_symbol
       FROM mst_service_inventory si
       INNER JOIN mst_inventory_item i ON i.id = si.item_id
       LEFT JOIN mst_unit u ON u.id = i.unit_id
       WHERE si.service_id = ? AND si.is_active = 1
       ORDER BY i.name ASC`,
      [serviceId]
    );

    return res.status(200).json({
      success: true,
      message: `BOM layanan "${svc[0].name}" disimpan (${rows.length} item)`,
      data: rows
    });
  } catch (error) {
    await connection.rollback();
    console.error('saveServiceBom:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal menyimpan BOM layanan',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

/** Helper export untuk seed/ensure dari luar */
export { ensureStockRow };
