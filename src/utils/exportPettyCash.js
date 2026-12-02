import { formatEmployeeName } from './FormatName.js';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5F1340' } };
const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' } };
const RUPIAH_FMT = '"Rp" #,##0';

const fmtDate = (ts) => (ts ? new Date(ts).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' }) : '-');
const fmtTime = (ts) => (ts ? new Date(ts).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }) : '-');

/**
 * Export daftar Petty Cash (sudah terfilter: periode, cari, status, jenis) ke Excel.
 * Total Uang Masuk / Keluar hanya menghitung yang Disetujui.
 */
export async function exportPettyCashToExcel({ logs, outletName, periodLabel, filterLabel }) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Petty Cash');

  ws.addRow([`Petty Cash — ${outletName || 'Outlet'}`]).font = { bold: true, size: 13 };
  ws.addRow([`Periode: ${periodLabel || 'Semua tanggal'}`]);
  if (filterLabel) ws.addRow([`Filter: ${filterLabel}`]);
  ws.addRow([]);

  const header = ws.addRow([
    'Tanggal', 'Jam', 'Jenis', 'Kategori', 'Sumber / Asal Dana', 'Keterangan',
    'Pengaju', 'Status', 'Ditinjau oleh', 'Alasan Ditolak', 'Qty', 'Harga Satuan', 'Uang Masuk', 'Uang Keluar'
  ]);
  header.eachCell((c) => { c.fill = HEADER_FILL; c.font = HEADER_FONT; });

  const first = ws.rowCount + 1;
  logs.forEach((l) => {
    const isOut = l.type === 'Keluar';
    const row = ws.addRow([
      fmtDate(l.ts),
      fmtTime(l.ts),
      isOut ? 'Uang Keluar' : 'Uang Masuk',
      l.category || '-',
      l.isPettyCash === false ? 'Central Cash' : 'Petty Cash',
      l.desc || '',
      l.requesterName ? formatEmployeeName(l.requesterName) : '-',
      l.status || 'Pengajuan',
      l.reviewerName ? formatEmployeeName(l.reviewerName) : '',
      l.rejectedReason || '',
      isOut ? Number(l.qty) || 1 : null,
      isOut ? Number(l.unitPrice ?? l.amount) || 0 : null,
      isOut ? null : Number(l.amount) || 0,
      isOut ? Number(l.amount) || 0 : null
    ]);
    row.getCell(12).numFmt = RUPIAH_FMT;
    row.getCell(13).numFmt = RUPIAH_FMT;
    row.getCell(14).numFmt = RUPIAH_FMT;
    if (l.status === 'Ditolak') row.font = { color: { argb: 'FF94A3B8' }, strike: true };
  });
  const last = ws.rowCount;

  const sumIf = (col) => (logs.length
    ? { formula: `SUMIFS(${col}${first}:${col}${last},H${first}:H${last},"Disetujui")` }
    : 0);
  const total = ws.addRow(['', '', '', '', '', '', '', '', '', 'TOTAL DISETUJUI', '', '', sumIf('M'), sumIf('N')]);
  total.font = { bold: true };
  total.getCell(13).numFmt = RUPIAH_FMT;
  total.getCell(14).numFmt = RUPIAH_FMT;

  [12, 7, 13, 28, 16, 36, 22, 12, 20, 24, 7, 15, 15, 15].forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Petty-Cash_${(outletName || 'Outlet').replace(/\s+/g, '-')}_${(periodLabel || 'Semua').replace(/[^\w-]+/g, '-')}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
