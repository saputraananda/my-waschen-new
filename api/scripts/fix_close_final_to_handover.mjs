/**
 * Koreksi salah klik: Shift Pagi ter-close FINAL padahal seharusnya HANDOVER.
 * Akibat Final: shift berikutnya hari itu tidak bisa dibuka (shift.controller openShift).
 * Setelah koreksi: close_type = 'Handover' → Shift Siang (shift 2) bisa dibuka seperti biasa.
 *
 * Pengaman (skrip menolak bila tidak terpenuhi):
 *  - shift ada, status Closed, close_type Final, shift_number 1, dibuka HARI INI (WIB, tanggal server DB)
 *  - belum ada shift lain di outlet yang sama yang dibuka setelahnya
 * Setiap run sungguhan menulis backup baris + SQL pembatalan ke my-waschen-new/backup_prod/.
 *
 * Pakai (dari folder my-waschen-new):
 *   node api/scripts/fix_close_final_to_handover.mjs <nama_db> --outlet=<nama outlet / id> [--shift-id=<id>] [--dry]
 *   contoh: node api/scripts/fix_close_final_to_handover.mjs myWaschen_prod --outlet="Raffles Hills" --dry
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';

const DB = process.argv[2];
const DRY = process.argv.includes('--dry');
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=');
const OUTLET = arg('outlet');
const SHIFT_ID = Number(arg('shift-id')) || null;

if (!DB || (!OUTLET && !SHIFT_ID)) {
  console.error('Pakai: node api/scripts/fix_close_final_to_handover.mjs <nama_db> --outlet=<nama/id> [--shift-id=<id>] [--dry]');
  process.exit(1);
}

const E = process.env;
const c = await mysql.createConnection({
  host: E.DB_HOST_MY_WASCHEN, user: E.DB_USER_MY_WASCHEN, password: E.DB_PASS_MY_WASCHEN,
  port: E.DB_PORT_MY_WASCHEN, database: DB, dateStrings: true, connectTimeout: 30000
});

const fail = (msg) => { console.error(`TIDAK DIUBAH: ${msg}`); process.exitCode = 1; };

async function main() {
  let shift;
  if (SHIFT_ID) {
    [[shift]] = await c.query('SELECT s.*, o.name AS outlet_name FROM tr_cashier_shift s LEFT JOIN mst_outlet o ON o.id = s.outlet_id WHERE s.id = ?', [SHIFT_ID]);
  } else {
    const [outlets] = await c.query(
      /^\d+$/.test(OUTLET) ? 'SELECT id, name FROM mst_outlet WHERE id = ?' : 'SELECT id, name FROM mst_outlet WHERE name LIKE ?',
      [/^\d+$/.test(OUTLET) ? Number(OUTLET) : `%${OUTLET}%`]
    );
    if (outlets.length !== 1) {
      fail(`outlet "${OUTLET}" cocok ${outlets.length} baris: ${outlets.map((o) => `${o.id} ${o.name}`).join(' | ') || '-'}. Pakai --outlet=<id>.`);
      return;
    }
    [[shift]] = await c.query(
      `SELECT s.*, o.name AS outlet_name FROM tr_cashier_shift s LEFT JOIN mst_outlet o ON o.id = s.outlet_id
       WHERE s.outlet_id = ? AND DATE(s.opened_at) = CURDATE() ORDER BY s.id DESC LIMIT 1`,
      [outlets[0].id]
    );
  }
  if (!shift) return fail('shift tidak ditemukan (hari ini).');

  const [[{ today }]] = await c.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
  console.log(`${DRY ? '[DRY] ' : ''}${DB} · ${shift.outlet_name} · shift #${shift.id} (shift ${shift.shift_number})`);
  console.log(`  dibuka ${shift.opened_at} · ditutup ${shift.closed_at} · status ${shift.status} · close_type ${shift.close_type}`);

  if (shift.status !== 'Closed') return fail(`status shift ${shift.status}, bukan Closed.`);
  if (shift.close_type !== 'Final') return fail(`close_type sudah ${shift.close_type}.`);
  if (Number(shift.shift_number) !== 1) return fail(`ini shift ${shift.shift_number}, bukan Shift Pagi (1).`);
  if (String(shift.opened_at).slice(0, 10) !== today) return fail(`shift dibuka ${String(shift.opened_at).slice(0, 10)}, bukan hari ini (${today}).`);
  const [later] = await c.query('SELECT id, shift_number, status FROM tr_cashier_shift WHERE outlet_id = ? AND id > ?', [shift.outlet_id, shift.id]);
  if (later.length) return fail(`sudah ada shift lain setelahnya: ${later.map((s) => `#${s.id}`).join(', ')}.`);

  console.log(`  ~ UPDATE tr_cashier_shift SET close_type = 'Handover' WHERE id = ${shift.id}`);
  if (DRY) { console.log('[DRY] Tidak ada yang diubah.'); return; }

  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  const dir = path.resolve('backup_prod');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${DB}_tr_cashier_shift_${shift.id}_final_to_handover_${ts}`);
  const [[before]] = await c.query('SELECT * FROM tr_cashier_shift WHERE id = ?', [shift.id]);
  fs.writeFileSync(`${base}.json`, JSON.stringify(before, null, 1));
  fs.writeFileSync(`${base}_rollback.sql`,
    `-- Batalkan koreksi Final->Handover shift #${shift.id} (${DB}, ${ts}). Jangan jalankan bila Shift 2 sudah dibuka.\n`
    + `UPDATE tr_cashier_shift SET close_type = 'Final' WHERE id = ${shift.id} AND close_type = 'Handover';\n`);

  const [res] = await c.query(
    "UPDATE tr_cashier_shift SET close_type = 'Handover' WHERE id = ? AND status = 'Closed' AND close_type = 'Final'",
    [shift.id]
  );
  console.log(`Selesai: ${res.affectedRows} baris diubah. Shift Siang sekarang bisa dibuka.`);
  console.log(`Backup   : ${base}.json`);
  console.log(`Rollback : ${base}_rollback.sql`);
}

try {
  await main();
} catch (err) {
  console.error('GAGAL:', err.message);
  process.exitCode = 1;
} finally {
  await c.end();
}
