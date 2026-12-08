import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getSessionSecret } from '../../utils/sessionSecret.js';
import { mainPool, myWaschenPool } from '../../db/pool.js';
import { listDropPointOutlets, listEventOutlets } from '../../utils/dropPointOutlet.js';
import { insertPosLoginLog } from '../../utils/posLoginLog.js';

export const loginUser = async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({
      success: false,
      message: 'Username/Email dan Password wajib diisi'
    });
  }

  try {
    // Query users & join employee details
    const query = `
      SELECT 
        u.id AS user_id,
        u.name AS user_display_name,
        u.email AS user_email,
        u.username,
        u.password_hash,
        u.role AS user_role,
        u.avatar,
        e.employee_id,
        e.company_id,
        e.full_name,
        e.profile_path,
        p.position_name,
        d.department_name
      FROM users u
      LEFT JOIN mst_employee e ON u.email = e.email
      LEFT JOIN mst_position p ON e.position_id = p.position_id
      LEFT JOIN mst_department d ON e.department_id = d.department_id
      WHERE u.username = ? OR u.email = ?
      LIMIT 1
    `;

    const [rows] = await mainPool.query(query, [username, username]);

    if (rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: 'Kredensial tidak valid (User tidak ditemukan)'
      });
    }

    const user = rows[0];

    // Verify password hash
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Kredensial tidak valid (Password salah)'
      });
    }

    // Generate JWT token
    const token = jwt.sign(
      { 
        userId: user.user_id, 
        username: user.username, 
        email: user.user_email, 
        role: user.user_role,
        employeeId: user.employee_id || null,
        companyId: user.company_id ?? null
      },
      getSessionSecret(),
      { expiresIn: '24h' }
    );

    // Fetch assigned role and outlet from my_waschen
    let assignedRole = null;
    // Tanpa baris mst_role (mis. Manajemen) → POS mewajibkan pilih outlet setiap login
    let hasMasterRole = false;
    let assignedOutletId = null;
    let assignedOutletName = null;
    let assignedOutletFlags = null;

    if (user.employee_id) {
      const [roleRows] = await myWaschenPool.query(
        'SELECT role, outlet_id, employee_name FROM mst_role WHERE employee_id = ? LIMIT 1',
        [user.employee_id]
      );
      if (roleRows.length > 0) {
        hasMasterRole = true;
        assignedRole = roleRows[0].role;
        assignedOutletId = roleRows[0].outlet_id;
        if (!user.full_name && roleRows[0].employee_name) {
          user.full_name = roleRows[0].employee_name;
        }

        if (assignedOutletId) {
          const [outletRows] = await myWaschenPool.query(
            `SELECT name, full_name,
                    COALESCE(is_drop_point, 0) AS is_drop_point,
                    COALESCE(is_event, 0) AS is_event,
                    COALESCE(is_active, 0) AS is_active,
                    COALESCE(requires_shift, 1) AS requires_shift
             FROM mst_outlet WHERE id = ? LIMIT 1`,
            [assignedOutletId]
          );
          if (outletRows.length > 0) {
            assignedOutletName = outletRows[0].full_name || outletRows[0].name;
            assignedOutletFlags = {
              is_drop_point: Number(outletRows[0].is_drop_point),
              is_event: Number(outletRows[0].is_event),
              is_active: Number(outletRows[0].is_active),
              requires_shift: Number(outletRows[0].requires_shift)
            };
          }
        }
      }
    }

    // Semua outlet (+ flag) untuk semua role: Manajemen & staf (karyawan backup) bisa pilih outlet di POS
    let outlets = [];
    {
      const [outletRows] = await myWaschenPool.query(
        `SELECT id, name, full_name,
                COALESCE(is_drop_point, 0) AS is_drop_point,
                COALESCE(is_event, 0) AS is_event,
                COALESCE(is_active, 0) AS is_active,
                COALESCE(requires_shift, 1) AS requires_shift
         FROM mst_outlet ORDER BY name ASC`
      );
      outlets = outletRows.map((o) => ({
        ...o,
        is_drop_point: Number(o.is_drop_point),
        is_event: Number(o.is_event),
        is_active: Number(o.is_active),
        requires_shift: Number(o.requires_shift)
      }));
    }

    // Outlet Drop Point (bisa lebih dari satu). Staf outlet boleh memilih outlet sendiri
    // atau salah satu drop point yang sedang aktif (active); drop point nonaktif tetap dikirim untuk audit.
    const dropPointOutlets = await listDropPointOutlets();
    // Outlet Event (is_event): stand event yang bisa dipilih semua staf di pilihan outlet POS
    const eventOutlets = await listEventOutlets();

    // Log siapa yang login (outlet = outlet penempatan; pilihan outlet aktif tercatat saat Masuk Shift)
    await insertPosLoginLog(req, {
      event: 'Login',
      employeeId: user.employee_id || null,
      userId: user.user_id,
      employeeName: user.full_name || user.username,
      role: assignedRole || (user.company_id === 1 ? 'Management' : null),
      outletId: assignedOutletId || null
    });

    // Return success response with user and employee info
    return res.status(200).json({
      success: true,
      message: 'Login berhasil',
      token,
      user: {
        userId: user.user_id,
        username: user.username,
        email: user.user_email,
        role: user.user_role,
        avatar: user.avatar,
        employeeId: user.employee_id,
        companyId: user.company_id,
        fullName: user.full_name || user.user_display_name,
        position: user.position_name || 'Staff',
        department: user.department_name || 'Waschen Laundry',
        profilePath: user.profile_path || user.avatar,
        assignedRole,
        hasMasterRole,
        assignedOutletId,
        assignedOutletName,
        // { is_drop_point, is_active, requires_shift } outlet asal staf (null bila tidak ada)
        assignedOutletFlags
      },
      outlets,
      dropPointOutlets,
      eventOutlets
    });

  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server saat login',
      error: error.message
    });
  }
};
