import { formatEmployeeName } from './FormatName.js';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5F1340' } };
const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' } };
const RUPIAH_FMT = '"Rp" #,##0';

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('id-ID') : '-');
const fmtTime = (v) => (v ? new Date(v).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-');
const fmtDateTime = (v) => (v ? new Date(v).toLocaleString('id-ID') : '-');

const paymentLabel = (t) => `${t.payment_status === 'DP' ? 'DP ' : ''}${t.payment_method || '-'}`;

const addTransactionTable = (ws, txns) => {
  const header = ws.addRow(['Tanggal', 'Jam', 'No Nota', 'Customer', 'Alamat', 'Pembuat Nota', 'Bayar', 'Nominal', 'Disetujui']);
  header.eachCell((c) => { c.fill = HEADER_FILL; c.font = HEADER_FONT; });
  const first = ws.rowCount + 1;
  txns.forEach((t) => {
    const when = t.last_paid_at || t.order_date;
    const row = ws.addRow([
      fmtDate(when),
      fmtTime(when),
      t.order_no,
      t.customer_name || '-',
      t.customer_address || '',
      t.cashier_name ? formatEmployeeName(t.cashier_name) : '',
      paymentLabel(t),
      Number(t.paid_here) || 0,
      Number(t.is_verified) === 1 ? 'Ya' : 'Belum'
    ]);
    row.getCell(8).numFmt = RUPIAH_FMT;
  });
  const last = ws.rowCount;
  const total = ws.addRow(['', '', '', '', '', '', 'TOTAL', txns.length ? { formula: `SUM(H${first}:H${last})` } : 0, '']);
  total.font = { bold: true };
  total.getCell(8).numFmt = RUPIAH_FMT;
  [12, 8, 22, 24, 30, 22, 14, 16, 12].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
};

const addShiftSummary = (ws, shift) => {
  const rows = [
    ['Shift', Number(shift.shift_number) === 2 ? 'Siang' : 'Pagi'],
    ['Status', `${shift.status || '-'}${shift.close_type ? ` · ${shift.close_type}` : ''}`],
    ['Dibuka', `${fmtDateTime(shift.opened_at)}${shift.opener_name ? ` oleh ${formatEmployeeName(shift.opener_name)}` : ''}`],
    ['Ditutup', shift.closed_at ? `${fmtDateTime(shift.closed_at)}${shift.closed_by_name ? ` oleh ${formatEmployeeName(shift.closed_by_name)}` : ''}` : '-']
  ];
  rows.forEach(([k, v]) => { ws.addRow([k, v]).getCell(1).font = { bold: true }; });
  const money = [
    ['Cash Modal Open', shift.initial_cash],
    ['Petty Open', shift.initial_petty_cash],
    ['Cash Aktual Close', shift.actual_cash],
    ['Revenue Tunai', shift.revenue_tunai],
    ['Revenue Non Tunai', shift.revenue_non_tunai],
    ['Revenue Total', shift.revenue_total],
    ['Revenue Dilaporkan (closing)', shift.declared_revenue]
  ];
  money.forEach(([k, v]) => {
    const r = ws.addRow([k, Number(v) || 0]);
    r.getCell(1).font = { bold: true };
    r.getCell(2).numFmt = RUPIAH_FMT;
    r.getCell(2).alignment = { horizontal: 'left' };
  });
  ws.addRow([]);
};

const download = async (wb, filename) => {
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};

const newWorkbook = async () => {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Waschen Laundry';
  return wb;
};

const shiftLabel = (s) => (Number(s.shift_number) === 2 ? 'Siang' : 'Pagi');
const person = (v) => (v ? formatEmployeeName(v) : '-');

const styleHeader = (row) => row.eachCell((c) => {
  c.fill = HEADER_FILL;
  c.font = HEADER_FONT;
  c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
});

const addTitle = (ws, title, lines) => {
  ws.addRow([title]).getCell(1).font = { bold: true, size: 14, color: { argb: 'FF5F1340' } };
  lines.filter(Boolean).forEach((l) => { ws.addRow([l]).getCell(1).font = { italic: true, color: { argb: 'FF64748B' } }; });
  ws.addRow([]);
};

/** Sheet Ringkasan: satu baris per shift. */
const buildSummarySheet = (wb, shifts, { dateLabel, outletName }) => {
  const ws = wb.addWorksheet('Ringkasan');
  addTitle(ws, `Ringkasan Daily Report · ${outletName || 'Outlet'}`, [
    `Tanggal: ${dateLabel}`,
    `Diekspor: ${new Date().toLocaleString('id-ID')}`
  ]);
  const H = ['No', 'Tanggal', 'Shift', 'Status', 'Dibuka Oleh', 'Buka', 'Ditutup Oleh', 'Tutup', 'Cash Modal Open', 'Petty Open',
    'Cash Aktual Close', 'Petty Aktual Close', 'Revenue Tunai', 'Revenue Non Tunai', 'Revenue Total', 'Revenue Dilaporkan', 'Jumlah Nota', 'Catatan Closing'];
  styleHeader(ws.addRow(H));
  const first = ws.rowCount + 1;
  shifts.forEach((s, i) => {
    const row = ws.addRow([
      i + 1,
      fmtDate(s.opened_at),
      shiftLabel(s),
      `${s.status || '-'}${s.close_type ? ` · ${s.close_type}` : ''}`,
      person(s.opener_name),
      fmtTime(s.opened_at),
      s.closed_at ? person(s.closed_by_name) : '-',
      s.closed_at ? fmtDateTime(s.closed_at) : '-',
      Number(s.initial_cash) || 0,
      Number(s.initial_petty_cash) || 0,
      s.actual_cash != null ? Number(s.actual_cash) : null,
      s.actual_petty_cash != null ? Number(s.actual_petty_cash) : null,
      Number(s.revenue_tunai) || 0,
      Number(s.revenue_non_tunai) || 0,
      Number(s.revenue_total) || 0,
      s.declared_revenue != null ? Number(s.declared_revenue) : null,
      (s.transactions || []).length,
      s.closing_notes || ''
    ]);
    for (let c = 9; c <= 16; c++) row.getCell(c).numFmt = RUPIAH_FMT;
  });
  const last = ws.rowCount;
  if (shifts.length) {
    const sum = (col) => ({ formula: `SUM(${col}${first}:${col}${last})` });
    const total = ws.addRow(['', `TOTAL (${shifts.length} shift)`, '', '', '', '', '', '', '', '', '', '',
      sum('M'), sum('N'), sum('O'), sum('P'), sum('Q'), '']);
    total.font = { bold: true };
    for (let c = 13; c <= 16; c++) total.getCell(c).numFmt = RUPIAH_FMT;
  }
  [5, 12, 12, 16, 22, 8, 22, 18, 16, 14, 16, 16, 15, 17, 15, 17, 11, 40].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: first - 1 }];
};

/** Sheet Detail: semua nota yang dibayar di rentang tanggal, urut waktu bayar. */
const buildDetailSheet = (wb, shifts, { dateLabel, outletName }) => {
  const ws = wb.addWorksheet('Detail');
  const items = [];
  shifts.forEach((s) => (s.transactions || []).forEach((t) => items.push({ s, t })));
  items.sort((a, b) => new Date(a.t.last_paid_at || a.t.order_date || 0) - new Date(b.t.last_paid_at || b.t.order_date || 0));

  addTitle(ws, `Detail Daily Report · ${outletName || 'Outlet'}`, [
    `Tanggal: ${dateLabel}   |   ${shifts.length} shift   |   ${items.length} nota dibayar`,
    `Diekspor: ${new Date().toLocaleString('id-ID')}`
  ]);
  styleHeader(ws.addRow(['Tanggal', 'Jam', 'Shift', 'Penanggung Jawab Shift', 'No Nota', 'Customer', 'Alamat', 'Pembuat Nota', 'Bayar', 'Nominal', 'Disetujui']));
  const first = ws.rowCount + 1;
  items.forEach(({ s, t }) => {
    const when = t.last_paid_at || t.order_date;
    const row = ws.addRow([
      fmtDate(when),
      fmtTime(when),
      shiftLabel(s),
      person(s.opener_name),
      t.order_no,
      t.customer_name || '-',
      t.customer_address || '',
      t.cashier_name ? formatEmployeeName(t.cashier_name) : '',
      paymentLabel(t),
      Number(t.paid_here) || 0,
      Number(t.is_verified) === 1 ? 'Ya' : 'Belum'
    ]);
    row.getCell(10).numFmt = RUPIAH_FMT;
  });
  const last = ws.rowCount;
  const total = ws.addRow(['', '', '', '', '', '', '', '', `TOTAL (${items.length} nota)`, items.length ? { formula: `SUM(J${first}:J${last})` } : 0, '']);
  total.font = { bold: true };
  total.getCell(10).numFmt = RUPIAH_FMT;
  [12, 8, 12, 22, 22, 24, 30, 22, 18, 16, 12].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: first - 1 }];
};

/**
 * Halaman Daily Report: 2 sheet saja (sama konsep dengan Daily Report SuperApp).
 *   - Ringkasan: satu baris per shift di rentang tanggal.
 *   - Detail: seluruh nota yang dibayar di rentang tanggal, urut waktu bayar.
 */
export async function exportDailyReportToExcel({ shifts, date, dateTo = null, outletName }) {
  const wb = await newWorkbook();
  const end = dateTo && dateTo !== date ? dateTo : null;
  const dateLabel = end ? `${fmtDate(date)} – ${fmtDate(end)}` : fmtDate(date);
  buildSummarySheet(wb, shifts, { dateLabel, outletName });
  buildDetailSheet(wb, shifts, { dateLabel, outletName });
  await download(wb, `Daily-Report_${(outletName || 'Outlet').replace(/\s+/g, '-')}_${date}${end ? `_sd_${end}` : ''}.xlsx`);
}

/** Modal closing shift: transaksi (sudah terfilter) dari satu shift. */
export async function exportShiftTransactionsToExcel({ shift, txns, label }) {
  const wb = await newWorkbook();
  const ws = wb.addWorksheet('Daily Report');
  addShiftSummary(ws, shift);
  if (label) ws.addRow(['Filter', label]).getCell(1).font = { bold: true };
  addTransactionTable(ws, txns);
  const stamp = new Date().toISOString().slice(0, 10);
  await download(wb, `Daily-Report_Shift-${shift.id}_${stamp}.xlsx`);
}
