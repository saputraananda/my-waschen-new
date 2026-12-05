import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import { Search, Check, X, Clock, ChevronRight, FileText, ImageOff, Maximize2, FileSpreadsheet, ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { exportPettyCashToExcel } from '../../../utils/exportPettyCash.js';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import ImageLightbox from '../../../components/ImageLightbox.jsx';
import { formatEmployeeName } from '../../../utils/FormatName.js';

/** "3 × Rp 23.000" untuk Uang Keluar dengan qty ≠ 1 (kosong untuk qty 1 / Uang Masuk). */
export function qtyBreakdown(log) {
  const q = Number(log?.qty) || 1;
  if (log?.type !== 'Keluar' || q === 1) return '';
  return `${String(q).replace('.', ',')} × Rp ${Number(log.unitPrice || 0).toLocaleString('id-ID')}`;
}

const STATUS_STYLE = {
  Pengajuan: 'bg-amber-100 text-amber-800',
  Disetujui: 'bg-emerald-100 text-emerald-800',
  Ditolak: 'bg-rose-100 text-rose-800'
};

const formatRp = (n) => `Rp ${(Number(n) || 0).toLocaleString('id-ID')}`;
const isPdf = (url) => /\.pdf(\?|$)/i.test(String(url || ''));

/** Pratinjau bukti di dalam modal rincian; ketuk untuk layar penuh. */
function ProofPreview({ url, title }) {
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);

  if (!url) {
    return <p className="text-xs font-bold text-slate-400">Tidak ada bukti</p>;
  }
  if (isPdf(url)) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-[#e0e0e0] text-xs font-black text-[#5f1340] hover:border-[#5f1340]"
      >
        <FileText className="h-4 w-4" /> Buka bukti (PDF)
      </a>
    );
  }
  if (failed) {
    return (
      <div className="rounded-xl border border-dashed border-[#e0e0e0] bg-slate-50 py-6 flex flex-col items-center gap-1 text-center">
        <ImageOff className="h-6 w-6 text-slate-300" />
        <p className="text-xs font-bold text-slate-500">Gambar tidak dapat dimuat</p>
        <p className="text-[11px] text-slate-400">File bukti tidak ditemukan di server.</p>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setZoom(true)}
        className="group relative block w-full overflow-hidden rounded-xl border border-[#e0e0e0] bg-slate-50 cursor-zoom-in"
        title="Perbesar bukti"
      >
        <img src={url} alt={title} onError={() => setFailed(true)} className="w-full max-h-64 object-contain" />
        <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-lg bg-black/55 px-2 py-1 text-[10px] font-bold text-white opacity-90 group-hover:opacity-100">
          <Maximize2 className="h-3 w-3" /> Perbesar
        </span>
      </button>
      {zoom && <ImageLightbox src={url} alt={title} title={title} onClose={() => setZoom(false)} />}
    </>
  );
}

/** Modal rincian satu pengajuan kas (HP: bottom sheet, desktop: dialog tengah). */
function PettyCashDetailModal({ log, isApprover, reviewing, onReview, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const isOut = log.type === 'Keluar';
  const rows = [
    ['Tanggal', log.date],
    ['Diajukan oleh', log.requesterName ? formatEmployeeName(log.requesterName) : '-'],
    ...(log.status !== 'Pengajuan' && log.reviewerName
      ? [[log.status === 'Ditolak' ? 'Ditolak oleh' : 'Disetujui oleh', formatEmployeeName(log.reviewerName)]]
      : []),
    ['Tipe', log.type],
    ['Keterangan', log.desc],
    ['Sumber', log.isPettyCash === false ? 'Central Cash' : 'Petty Cash'],
  ];

  return createPortal(
    <div
      className="fixed inset-0 z-[200] bg-[#313030]/60 backdrop-blur-[2px] flex items-end sm:items-center justify-center sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Rincian kas"
        className="w-full sm:max-w-md max-h-[92vh] overflow-y-auto bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl"
      >
        <div className="sticky top-0 bg-white px-5 pt-5 pb-3 flex items-start justify-between gap-3 border-b border-[#e0e0e0]/70">
          <div className="min-w-0">
            <span className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-black ${STATUS_STYLE[log.status] || 'bg-slate-100 text-slate-600'}`}>
              {log.status || 'Pengajuan'}
            </span>
            <h3 className="mt-1.5 text-base font-black text-[#313030] leading-snug break-words">{log.category || 'Petty Cash'}</h3>
            <p className={`mt-0.5 text-xl font-black ${isOut ? 'text-rose-600' : 'text-emerald-600'}`}>
              {isOut ? '−' : '+'} {formatRp(log.amount)}
            </p>
            {qtyBreakdown(log) && (
              <p className="text-[11px] font-bold text-slate-500 tabular-nums">{qtyBreakdown(log)}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="shrink-0 h-9 w-9 grid place-items-center rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 py-4 flex flex-col gap-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
            {rows.map(([k, v]) => (
              <React.Fragment key={k}>
                <dt className="font-bold text-slate-400">{k}</dt>
                <dd className="font-bold text-[#313030] text-right break-words">{v || '-'}</dd>
              </React.Fragment>
            ))}
          </dl>

          {log.status === 'Ditolak' && log.rejectedReason && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2.5">
              <p className="text-[10px] font-black uppercase tracking-wider text-rose-700">Alasan ditolak</p>
              <p className="mt-0.5 text-xs font-semibold text-rose-800 break-words">{log.rejectedReason}</p>
            </div>
          )}

          <div>
            <p className="mb-2 text-[10px] font-black uppercase tracking-wider text-slate-400">Bukti</p>
            <ProofPreview url={log.receiptPhotoUrl} title={`Bukti — ${log.desc}`} />
          </div>
        </div>

        {isApprover && log.status === 'Pengajuan' && (
          <div className="sticky bottom-0 bg-white px-5 py-4 border-t border-[#e0e0e0]/70 grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={reviewing}
              onClick={() => onReview(log, 'reject')}
              className="h-11 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-sm font-black inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <X className="h-4 w-4" /> Tolak
            </button>
            <button
              type="button"
              disabled={reviewing}
              onClick={() => onReview(log, 'approve')}
              className="h-11 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 text-sm font-black inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Check className="h-4 w-4" /> Setujui
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export default function DashboardPettyCash({
  cashLogs,
  initialPettyCashFloat,
  currentBalance,
  drawerMeta,
  pendingCount = 0,
  activeOutletName,
  isApprover,
  onRefresh,
  dateFilter = null,
  periodLabel = ''
}) {
  const { showAlert, showConfirm } = useAppDialog();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTypeFilter, setSelectedTypeFilter] = useState('Semua');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState('Semua');
  const [reviewingId, setReviewingId] = useState(null);
  const [detailLog, setDetailLog] = useState(null);

  // Saldo = buku kas outlet (Kas Masuk − Kas Keluar Petty Cash, keduanya termasuk yang masih Pengajuan;
  // bila ditolak admin, otomatis kembali). Dihitung server dari seluruh catatan.
  const netCashInDrawer = Number.isFinite(currentBalance)
    ? currentBalance
    : initialPettyCashFloat + (drawerMeta?.approvedIn || 0) + (drawerMeta?.pendingIn || 0)
      - (drawerMeta?.approvedOut || 0) - (drawerMeta?.pendingOut || 0);
  const [exporting, setExporting] = useState(false);

  const filteredLogs = cashLogs.filter(log => {
    const matchesSearch = log.desc.toLowerCase().includes(searchQuery.toLowerCase()) ||
      log.category.toLowerCase().includes(searchQuery.toLowerCase());
    const matchType = selectedTypeFilter === 'Semua' || log.type === selectedTypeFilter;
    const matchStatus = selectedStatusFilter === 'Semua' || log.status === selectedStatusFilter;
    return matchesSearch && matchType && matchStatus;
  }).sort((a, b) => (b.ts || 0) - (a.ts || 0) || (Number(b.id) || 0) - (Number(a.id) || 0));

  // Kartu Kas Masuk / Keluar / Menunggu = mengikuti filter aktif (periode, cari, status, jenis)
  const sumApproved = (type) => filteredLogs
    .filter((l) => l.type === type && l.status === 'Disetujui')
    .reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const totalCashIn = sumApproved('Masuk');
  // Kas keluar dipisah: Petty Cash (uang laci) vs Central Cash (uang manajemen, tidak kurangi laci)
  const totalOutCentral = filteredLogs
    .filter((l) => l.type === 'Keluar' && l.status === 'Disetujui' && l.isPettyCash === false)
    .reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const totalOutPetty = sumApproved('Keluar') - totalOutCentral;
  const filteredPending = filteredLogs.filter((l) => l.status === 'Pengajuan').length;

  const handleExport = async () => {
    if (!filteredLogs.length || exporting) return;
    setExporting(true);
    try {
      const parts = [];
      if (selectedStatusFilter !== 'Semua') parts.push(`Status ${selectedStatusFilter}`);
      if (selectedTypeFilter !== 'Semua') parts.push(`Kas ${selectedTypeFilter}`);
      if (searchQuery.trim()) parts.push(`Cari "${searchQuery.trim()}"`);
      await exportPettyCashToExcel({
        logs: filteredLogs,
        outletName: activeOutletName,
        periodLabel,
        filterLabel: parts.join(' · ')
      });
    } catch (err) {
      await showAlert({ title: 'Gagal Export', message: err?.message || 'Gagal membuat file Excel', type: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const handleReview = async (log, action) => {
    if (action === 'reject') {
      const ok = await showConfirm({
        title: 'Tolak pengajuan?',
        message: `${log.category} — Rp ${log.amount.toLocaleString('id-ID')}`,
        confirmLabel: 'Tolak',
        variant: 'danger'
      });
      if (!ok) return;
    }

    setReviewingId(log.id);
    try {
      const res = await axios.patch(`/api/petty-cash/${log.id}/review`, {
        action,
        reviewerEmployeeId: parseInt(localStorage.getItem('employeeId'), 10) || null
      });
      if (!res.data?.success) throw new Error(res.data?.message || 'Gagal');
      setDetailLog(null);
      await showAlert({
        title: action === 'approve' ? 'Disetujui' : 'Ditolak',
        message: res.data.message,
        type: 'success'
      });
      onRefresh?.();
    } catch (err) {
      await showAlert({
        title: 'Gagal',
        message: err?.response?.data?.message || err.message,
        type: 'error'
      });
    } finally {
      setReviewingId(null);
    }
  };

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-2.5 sm:gap-4">
        <div className="col-span-2 lg:col-span-4 xl:col-span-1 bg-gradient-to-tr from-[#420a2c] to-[#5f1340] text-white rounded-2xl p-4 sm:p-5 shadow-md flex flex-col justify-between">
          <span className="text-[10px] uppercase font-bold tracking-widest text-rose-200 block">Uang Tunai Di Laci</span>
          <span className="text-2xl font-black block mt-1.5 sm:mt-2 text-amber-300 tabular-nums">Rp {netCashInDrawer.toLocaleString('id-ID')}</span>
          <span className="text-[10px] text-rose-100/80 block mt-1.5 sm:mt-2 font-medium truncate">Saldo buku kas · {activeOutletName}</span>
        </div>

        <div className="min-w-0 bg-white border border-[#e0e0e0] rounded-2xl p-3.5 sm:p-5 shadow-xs">
          <span className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            <span className="h-5 w-5 rounded-md bg-emerald-50 text-emerald-600 grid place-items-center shrink-0"><ArrowDownLeft className="h-3.5 w-3.5" /></span>
            Uang Masuk<span className="hidden sm:inline">&nbsp;(Disetujui)</span>
          </span>
          <span className="text-base sm:text-lg font-black text-emerald-700 block mt-1.5 truncate tabular-nums">+ Rp {totalCashIn.toLocaleString('id-ID')}</span>
          {periodLabel && <span className="hidden sm:block text-[10px] text-slate-400 mt-1 font-semibold">{periodLabel}</span>}
        </div>

        <div className="min-w-0 bg-white border border-[#e0e0e0] rounded-2xl p-3.5 sm:p-5 shadow-xs">
          <span className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            <span className="h-5 w-5 rounded-md bg-rose-50 text-rose-600 grid place-items-center shrink-0"><ArrowUpRight className="h-3.5 w-3.5" /></span>
            Keluar Petty Cash
          </span>
          <span className="text-base sm:text-lg font-black text-rose-700 block mt-1.5 truncate tabular-nums">Rp {totalOutPetty.toLocaleString('id-ID')}</span>
          <span className="block text-[10px] text-slate-400 mt-1 font-semibold truncate">Mengurangi laci<span className="hidden sm:inline"> · disetujui</span></span>
        </div>

        <div className="min-w-0 bg-white border border-[#e0e0e0] rounded-2xl p-3.5 sm:p-5 shadow-xs">
          <span className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            <span className="h-5 w-5 rounded-md bg-amber-50 text-amber-600 grid place-items-center shrink-0"><ArrowUpRight className="h-3.5 w-3.5" /></span>
            Keluar Central Cash
          </span>
          <span className="text-base sm:text-lg font-black text-amber-700 block mt-1.5 truncate tabular-nums">Rp {totalOutCentral.toLocaleString('id-ID')}</span>
          <span className="block text-[10px] text-slate-400 mt-1 font-semibold truncate">Tidak kurangi laci<span className="hidden sm:inline"> · disetujui</span></span>
        </div>

        <div className="min-w-0 bg-white border border-amber-200 rounded-2xl p-3.5 sm:p-5 shadow-xs">
          <span className="text-[10px] font-bold text-amber-600 uppercase tracking-wider flex items-center gap-1">
            <Clock className="h-3.5 w-3.5 shrink-0" /> Menunggu<span className="hidden sm:inline">&nbsp;Persetujuan</span>
          </span>
          <span className="block">
            <span className="text-xl sm:text-2xl font-black text-amber-700 block mt-1">{filteredPending}</span>
            {pendingCount > filteredPending && (
              <span className="text-[10px] text-amber-600/80 block mt-1 font-semibold">dari {pendingCount} total</span>
            )}
          </span>
        </div>
      </div>

      <div className="bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">{dateFilter}</div>
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting || filteredLogs.length === 0}
            className="w-full sm:w-auto whitespace-nowrap px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            title="Export Excel sesuai filter"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0" />
            {exporting ? 'Mengekspor...' : 'Export Excel'}
          </button>
        </div>
        <div className="flex flex-col lg:flex-row lg:justify-between lg:items-center gap-3 lg:gap-4 pb-4 border-b border-[#e0e0e0]">
          <div className="relative w-full lg:w-72">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              placeholder="Cari kategori / keterangan"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 sm:py-2 border border-[#e0e0e0] rounded-xl text-xs font-bold outline-none focus:border-[#5f1340]"
            />
          </div>

          {/* HP: dua baris chip yang bisa digeser; laptop: satu baris */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:justify-end min-w-0">
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1">
              {['Semua', 'Pengajuan', 'Disetujui', 'Ditolak'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setSelectedStatusFilter(st)}
                  className={`shrink-0 px-3 py-1.5 rounded-xl text-[11px] font-black transition-all cursor-pointer ${selectedStatusFilter === st ? 'bg-[#5f1340] text-white' : 'bg-[#f8f8f8] text-slate-600 hover:bg-[#e0e0e0]'}`}
                >
                  {st === 'Semua' ? 'Semua Status' : st}
                </button>
              ))}
            </div>
            <span className="w-px h-6 bg-[#e0e0e0] hidden sm:block" />
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1">
              {['Semua', 'Masuk', 'Keluar'].map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setSelectedTypeFilter(type)}
                  className={`shrink-0 px-3 py-1.5 rounded-xl text-[11px] font-black transition-all cursor-pointer ${selectedTypeFilter === type ? 'bg-slate-700 text-white' : 'bg-[#f8f8f8] text-slate-600 hover:bg-[#e0e0e0]'}`}
                >
                  {type === 'Semua' ? 'Semua Jenis' : `Uang ${type}`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Daftar ringkas: tanggal, nama, kategori, nominal — klik baris untuk rincian + bukti */}
        {filteredLogs.length > 0 ? (
          <>
            {/* Desktop / tablet: tabel */}
            <div className="hidden md:block overflow-hidden rounded-2xl border border-[#e0e0e0]/80">
              <table className="w-full table-fixed text-left border-collapse">
                <colgroup>
                  <col className="w-[170px]" />
                  <col className="w-[120px]" />
                  <col />
                  <col className="w-[210px]" />
                  <col className="w-[130px]" />
                  <col className="w-[160px]" />
                  <col className="w-[44px]" />
                </colgroup>
                <thead>
                  <tr className="bg-[#f8f8f8] text-[10px] uppercase font-extrabold tracking-wider text-slate-400">
                    <th className="py-3 pl-5 pr-3">Tanggal</th>
                    <th className="py-3 px-3">Jenis</th>
                    <th className="py-3 px-3">Kategori</th>
                    <th className="py-3 px-3">Pengaju</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3 text-right">Nominal</th>
                    <th className="py-3 pr-4" aria-label="Rincian" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e0e0e0]/70">
                  {filteredLogs.map((log) => {
                    const isOut = log.type === 'Keluar';
                    const rejected = log.status === 'Ditolak';
                    return (
                      <tr
                        key={log.id}
                        onClick={() => setDetailLog(log)}
                        className="group cursor-pointer hover:bg-[#5f1340]/[0.03] transition-colors"
                        title="Klik untuk melihat rincian & bukti"
                      >
                        <td className="py-3.5 pl-5 pr-3 text-xs font-semibold text-slate-500 whitespace-nowrap">{log.date}</td>
                        <td className="py-3.5 px-3">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black whitespace-nowrap ${isOut ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                            {isOut ? 'Uang Keluar' : 'Uang Masuk'}
                          </span>
                        </td>
                        <td className="py-3.5 px-3">
                          <span className={`block truncate text-sm font-extrabold ${rejected ? 'text-slate-400 line-through' : 'text-[#313030]'}`}>
                            {log.category || '-'}
                          </span>
                        </td>
                        <td className="py-3.5 px-3">
                          <span className="block truncate text-xs font-bold text-slate-600">
                            {log.requesterName ? formatEmployeeName(log.requesterName) : '-'}
                          </span>
                        </td>
                        <td className="py-3.5 px-3">
                          <span className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-black ${STATUS_STYLE[log.status] || 'bg-slate-100 text-slate-600'}`}>
                            {log.status || 'Pengajuan'}
                          </span>
                        </td>
                        <td className={`py-3.5 px-3 text-right text-sm font-black tabular-nums whitespace-nowrap ${isOut ? 'text-rose-600' : 'text-emerald-600'} ${rejected ? 'opacity-50' : ''}`}>
                          {isOut ? '−' : '+'} {formatRp(log.amount)}
                          {qtyBreakdown(log) && (
                            <span className="block text-[10px] font-bold text-slate-400">{qtyBreakdown(log)}</span>
                          )}
                        </td>
                        <td className="py-3.5 pr-4 text-right">
                          <ChevronRight className="inline h-4 w-4 text-slate-300 group-hover:text-[#5f1340]" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* HP: kartu per transaksi */}
            <ul className="md:hidden space-y-2.5">
              {filteredLogs.map((log) => {
                const isOut = log.type === 'Keluar';
                const rejected = log.status === 'Ditolak';
                return (
                  <li key={log.id}>
                    <button
                      type="button"
                      onClick={() => setDetailLog(log)}
                      className={`relative w-full overflow-hidden rounded-2xl border bg-white pl-4 pr-3 py-3 text-left shadow-2xs active:scale-[0.99] transition-transform cursor-pointer ${
                        log.status === 'Pengajuan' ? 'border-amber-200' : 'border-[#e0e0e0]'
                      } ${rejected ? 'opacity-70' : ''}`}
                    >
                      <span className={`absolute left-0 top-0 bottom-0 w-1 ${isOut ? 'bg-rose-500' : 'bg-emerald-500'}`} aria-hidden />
                      <div className="flex items-center justify-between gap-2">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black ${isOut ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                          {isOut ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownLeft className="h-3 w-3" />}
                          {isOut ? 'Uang Keluar' : 'Uang Masuk'}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${STATUS_STYLE[log.status] || 'bg-slate-100 text-slate-600'}`}>
                          {log.status || 'Pengajuan'}
                        </span>
                      </div>
                      <div className="mt-2 flex items-end justify-between gap-3">
                        <div className="min-w-0">
                          <p className={`text-sm font-extrabold leading-snug ${rejected ? 'text-slate-400 line-through' : 'text-[#313030]'}`}>
                            {log.category || '-'}
                          </p>
                          {log.desc && log.desc !== log.category && (
                            <p className="mt-0.5 text-[11px] font-medium text-slate-500 line-clamp-2">{log.desc}</p>
                          )}
                        </div>
                        <span className="shrink-0 text-right">
                          <span className={`block text-base font-black tabular-nums whitespace-nowrap ${isOut ? 'text-rose-600' : 'text-emerald-600'} ${rejected ? 'line-through' : ''}`}>
                            {isOut ? '−' : '+'} {formatRp(log.amount)}
                          </span>
                          {qtyBreakdown(log) && (
                            <span className="block text-[10px] font-bold text-slate-400 tabular-nums">{qtyBreakdown(log)}</span>
                          )}
                        </span>
                      </div>
                      <div className="mt-2.5 pt-2 border-t border-dashed border-[#e0e0e0] flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-400">
                        <span className="truncate">
                          {log.date}{log.requesterName ? ` · ${formatEmployeeName(log.requesterName)}` : ''}
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className="py-12 text-center text-xs text-slate-400 font-bold">Tidak ada data transaksi kas.</p>
        )}
      </div>

      {detailLog && (
        <PettyCashDetailModal
          log={detailLog}
          isApprover={isApprover}
          reviewing={reviewingId === detailLog.id}
          onReview={handleReview}
          onClose={() => setDetailLog(null)}
        />
      )}
    </>
  );
}
