import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import { CalendarClock, Loader2, MapPin, CalendarDays, Inbox, Search, X, ArrowLeft } from 'lucide-react';
import { mapHistoryTxn } from '../mapHistoryTxn.js';
import WhatsAppPhoneLink from '../../../components/WhatsAppPhoneLink.jsx';
import { formatName } from '../../../utils/FormatName';
import { getWorkPercentage, percentageTone, formatWorkPercentage } from '../../../utils/workStatusMeta.js';
import { todayWibISO, addWibDays, toWibDateKey } from '../../../utils/wib.js';
import { useNetworkRestored } from '../../../hooks/useNetworkRestored.js';
import { useRememberedState } from '../../../hooks/usePageMemory.js';

const PAGE_SIZE = 24;

const fmtDate = (key) => {
  if (!key) return '';
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('id-ID', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  });
};

const fmtTime = (value) => new Date(value).toLocaleTimeString('id-ID', {
  timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit'
});

/** Selisih hari kalender WIB (b - a). */
const dayDiff = (aKey, bKey) => {
  const toUtc = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((toUtc(bKey) - toUtc(aKey)) / 86400000);
};

/**
 * Fitur Estimasi (tab di halaman Riwayat): nota dalam bentuk card dengan estimasi selesainya.
 * Default semua nota, aging terendah (nota terbaru) di atas. Bisa dipilih satu tanggal estimasi
 * atau tombol cepat Terlambat / Hari ini / Besok / Lusa.
 */
export default function EstimasiNota({ activeOutletId, onBack }) {
  const navigate = useNavigate();
  const today = todayWibISO();
  // filter: 'all' | 'overdue' | 'date'
  // Filter, cari, dan jumlah halaman yang sudah dimuat diingat per entri riwayat:
  // buka rincian nota lalu kembali → Estimasi tampil seperti semula (scroll dipulihkan ScrollToTop).
  const [filter, setFilter] = useRememberedState('estimasi.filter', 'all');
  const [dateKey, setDateKey] = useRememberedState('estimasi.date', today);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useRememberedState('estimasi.page', 1);
  const restorePagesRef = useRef(page);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchInput, setSearchInput] = useRememberedState('estimasi.search', '');
  const [search, setSearch] = useState(() => searchInput.trim());
  const seq = useRef(0);

  // Cari nota: tunggu sebentar setelah mengetik baru tanya server
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async (nextPage = 1) => {
    const id = ++seq.current;
    // Pertama kali setelah kembali: ambil sekaligus semua halaman yang tadi sudah dimuat
    // (ingatan dihapus setelah respons dipakai — effect bisa terpanggil dua kali di mode dev)
    const restorePages = nextPage === 1 ? Math.min(restorePagesRef.current || 1, Math.floor(200 / PAGE_SIZE)) : 1;
    setLoading(true);
    setError('');
    try {
      const res = await axios.get('/api/transactions', {
        params: {
          lite: 1,
          outlet_id: activeOutletId || localStorage.getItem('activeOutletId') || undefined,
          delete_requested: 'exclude',
          exclude_cancelled: 1,
          est_date: filter === 'date' ? dateKey : undefined,
          est_overdue: filter === 'overdue' ? 1 : undefined,
          search: search || undefined,
          page: nextPage,
          page_size: PAGE_SIZE * restorePages
        },
        timeout: 20000
      });
      if (id !== seq.current) return;
      const list = (res.data?.data || []).map(mapHistoryTxn);
      setRows((prev) => (nextPage === 1 ? list : [...prev, ...list]));
      setTotal(Number(res.data?.total) || 0);
      setPage(nextPage === 1 ? restorePages : nextPage);
      restorePagesRef.current = 1;
    } catch (err) {
      if (id === seq.current) setError(err.response?.data?.message || 'Gagal memuat estimasi nota');
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [activeOutletId, filter, dateKey, search]);

  useEffect(() => { load(1); }, [load]);
  useNetworkRestored(() => load(1));

  const quick = [
    { key: 'all', label: 'Semua' },
    { key: 'overdue', label: 'Terlambat' },
    { key: today, label: 'Hari ini' },
    { key: addWibDays(today, 1), label: 'Besok' },
    { key: addWibDays(today, 2), label: 'Lusa' }
  ];
  const isActive = (q) => (q.key === 'all' || q.key === 'overdue' ? filter === q.key : filter === 'date' && dateKey === q.key);
  const pick = (q) => {
    if (q.key === 'all' || q.key === 'overdue') setFilter(q.key);
    else { setDateKey(q.key); setFilter('date'); }
  };

  const title = filter === 'all'
    ? 'Semua nota'
    : filter === 'overdue'
      ? 'Lewat estimasi, belum selesai'
      : fmtDate(dateKey);

  const estBadge = (order) => {
    const pct = getWorkPercentage(order.progressStatus || 'Antrean');
    if (pct >= 100) return { text: 'Selesai', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    if (!order.estimatedFinishedAt) return null;
    const diff = dayDiff(today, toWibDateKey(order.estimatedFinishedAt));
    if (new Date(order.estimatedFinishedAt) < new Date()) {
      return { text: diff < 0 ? `Terlambat ${-diff} hari` : 'Lewat estimasi', cls: 'bg-rose-50 text-rose-700 border-rose-200' };
    }
    if (diff === 0) return { text: 'Hari ini', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
    if (diff === 1) return { text: 'Besok', cls: 'bg-sky-50 text-sky-700 border-sky-200' };
    return { text: `${diff} hari lagi`, cls: 'bg-slate-50 text-slate-600 border-slate-200' };
  };

  return (
    <div className="bg-white border border-[#e0e0e0] rounded-3xl p-3 sm:p-5 shadow-2xs flex flex-col gap-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <h3 className="text-base font-extrabold text-[#313030] tracking-tight flex items-center gap-2">
            <CalendarClock className="h-5 w-5 text-[#5f1340] shrink-0" />
            Estimasi Selesai
            <span className="px-2.5 py-0.5 rounded-full bg-[#5f1340]/10 text-[#5f1340] text-[10px] font-black border border-[#5f1340]/15">
              {total.toLocaleString('id-ID')} Nota
            </span>
          </h3>
          <p className="text-[11px] text-slate-500 font-semibold mt-1">
            {title}{search ? ` · cari "${search}"` : ''}
          </p>
        </div>
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="self-start lg:self-auto lg:order-last inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#e0e0e0] bg-white text-[11px] font-black text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Kembali ke Riwayat
          </button>
        )}
      </div>

      {/* Cari nota + tombol cepat + tanggal */}
      <div className="flex flex-col gap-2 xl:flex-row xl:items-center">
        <div className="relative xl:flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Cari no. nota / nama / no. WA"
            className="w-full h-10 pl-9 pr-9 border border-[#e0e0e0] rounded-xl text-sm bg-white focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340] outline-none font-medium text-[#313030] placeholder:text-slate-400"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput('')}
              aria-label="Hapus pencarian"
              className="absolute right-2 top-1/2 -translate-y-1/2 h-6 w-6 grid place-items-center rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
          {/* Tombol cepat: HP 5 kolom rata, tanpa geser ke samping */}
          <div role="group" aria-label="Pilih estimasi" className="grid grid-cols-5 gap-1 p-1 bg-slate-100 rounded-xl">
            {quick.map((q) => (
              <button
                key={q.label}
                type="button"
                aria-pressed={isActive(q)}
                onClick={() => pick(q)}
                className={`h-8 px-1 sm:px-3 rounded-lg text-[11px] font-black whitespace-nowrap transition-colors cursor-pointer ${
                  isActive(q)
                    ? (q.key === 'overdue' ? 'bg-rose-600 text-white shadow-xs' : 'bg-[#5f1340] text-white shadow-xs')
                    : 'text-slate-500 hover:text-[#313030] hover:bg-white'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>
          <label className="relative block">
            <span className="sr-only">Pilih tanggal estimasi</span>
            <CalendarDays className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
            <input
              type="date"
              value={filter === 'date' ? dateKey : ''}
              onChange={(e) => { if (e.target.value) { setDateKey(e.target.value); setFilter('date'); } }}
              className={`w-full sm:w-44 h-10 pl-8 pr-2 border rounded-xl text-xs font-bold outline-none focus:border-[#5f1340] cursor-pointer ${
                filter === 'date' ? 'border-[#5f1340]/40 bg-[#5f1340]/5 text-[#5f1340]' : 'border-[#e0e0e0] bg-white text-[#313030]'
              }`}
            />
          </label>
        </div>
      </div>

      {error && <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-3">{error}</p>}

      {loading && rows.length === 0 ? (
        <div className="py-14 text-center text-xs font-bold text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin inline-block mr-2" />Memuat estimasi…
        </div>
      ) : rows.length === 0 ? (
        <div className="py-14 text-center text-slate-400">
          <Inbox className="h-9 w-9 mx-auto mb-3 text-slate-300" />
          <p className="text-xs font-black text-[#313030]">Tidak ada nota untuk pilihan ini</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3">
          {rows.map((order) => {
            const badge = estBadge(order);
            const pctTone = percentageTone(getWorkPercentage(order.progressStatus || 'Antrean'));
            const est = order.estimatedFinishedAt;
            const aging = order.rawDate ? Math.max(0, dayDiff(toWibDateKey(order.rawDate), today)) : null;
            const open = () => navigate(`/riwayat/${order.id}`, { state: { from: '/riwayat' } });
            return (
              <div
                key={order.id}
                role="button"
                tabIndex={0}
                onClick={open}
                onKeyDown={(e) => { if (e.key === 'Enter') open(); }}
                className="bg-white border border-[#e0e0e0]/80 rounded-2xl p-4 shadow-2xs flex flex-col gap-3 min-w-0 cursor-pointer transition-colors hover:border-[#5f1340]/30 active:bg-[#5f1340]/[0.03]"
              >
                {/* Estimasi = informasi utama */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider">Estimasi Selesai</p>
                    {est ? (
                      <p className="text-sm font-black text-[#313030] leading-tight mt-0.5">
                        {fmtDate(toWibDateKey(est)).replace(/ \d{4}$/, '')}
                        <span className="text-[#5f1340]"> · {fmtTime(est)}</span>
                      </p>
                    ) : (
                      <p className="text-sm font-black text-slate-300 mt-0.5">—</p>
                    )}
                  </div>
                  {badge && (
                    <span className={`shrink-0 px-2 py-0.5 rounded-full border text-[10px] font-black ${badge.cls}`}>{badge.text}</span>
                  )}
                </div>

                <div className="min-w-0 border-t border-[#e0e0e0]/60 pt-3">
                  <p className="text-[15px] font-black text-[#313030] leading-tight break-words">{formatName(order.customerName)}</p>
                  {order.customerPhone && order.customerPhone !== '-' && (
                    <p className="mt-1 text-xs font-mono font-bold" onClick={(e) => e.stopPropagation()}>
                      <WhatsAppPhoneLink phone={order.customerPhone} className="text-slate-600" />
                    </p>
                  )}
                  {order.customerAddress && order.customerAddress !== '-' && (
                    <p className="mt-1 text-[11px] font-medium text-slate-500 leading-snug flex items-start gap-1 min-w-0">
                      <MapPin className="h-3 w-3 shrink-0 mt-0.5" />
                      <span className="line-clamp-2 break-words">{order.customerAddress}</span>
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-400 mt-auto">
                  <span className="font-mono text-[#5f1340] truncate">{order.id}</span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {aging != null && <span title="Umur nota sejak dibuat">Umur {aging} hr</span>}
                    <span className={`px-2 py-0.5 rounded-full border font-black ${pctTone.bg} ${pctTone.text}`}>
                      {formatWorkPercentage(order.progressStatus || 'Antrean')}
                    </span>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {rows.length > 0 && rows.length < total && (
        <button
          type="button"
          disabled={loading}
          onClick={() => load(page + 1)}
          className="self-center px-5 py-2 rounded-xl border border-[#e0e0e0] bg-white text-xs font-black text-[#5f1340] hover:bg-[#5f1340]/5 disabled:opacity-50 cursor-pointer"
        >
          {loading ? 'Memuat…' : `Muat lebih banyak (${rows.length} dari ${total.toLocaleString('id-ID')})`}
        </button>
      )}
    </div>
  );
}
