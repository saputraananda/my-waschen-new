import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Loader2, Search, Share2, Lock, CheckCircle2, MapPin, User, Package, Inbox, Building2, Send, X, Clock, ChevronDown, CalendarDays, ScanLine, XCircle
} from 'lucide-react';
import { extractOrderNo } from '../../utils/extractOrderNo.js';
import { formatDateId } from '../../utils/FilterDate.js';
import HeaderNav from '../../components/HeaderNav';
import TablePagination, { usePagination } from '../History/components/TablePagination.jsx';
import { isDropPointOutletId } from '../../utils/authSession.js';

const authCfg = () => ({
  headers: {
    Authorization: `Bearer ${localStorage.getItem('token') || ''}`,
    'X-Active-Outlet-Id': localStorage.getItem('activeOutletId') || ''
  }
});

const FILTERS = [
  { key: 'unassigned', label: 'Belum Dibagi' },
  { key: 'assigned', label: 'Sudah Dibagi' },
  { key: 'all', label: 'Semua' }
];

const CHECK_CLS = 'h-4 w-4 shrink-0 rounded border-slate-300 accent-[#5f1340] cursor-pointer disabled:cursor-not-allowed disabled:opacity-40';

const DP_SCANNER_ID = 'dp-nota-scanner';

const fmtQty = (n) => Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });

/**
 * Bagi item nota Drop Point ke cabang produksi (atau kembalikan ke drop point).
 * Terkunci setelah item dicuci (boleh dibagi saat Antrean atau sesudah QC awal / Pencucian).
 */
export default function DropPointDistribution() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('unassigned');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState([]);
  const [branches, setBranches] = useState([]);
  const [targetOutlet, setTargetOutlet] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  // Nota yang item-nya sedang dibuka (default tertutup: fokus ke nota, customer, alamat)
  const [expanded, setExpanded] = useState(() => new Set());
  const toggleExpand = (id) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Semua item yang pernah dimuat (id -> item): pilihan tetap terbaca walau nota tidak tampil di hasil cari
  const knownRef = useRef(new Map());
  const selectedRef = useRef(selected);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  selectedRef.current = selected;
  // Scan nota beruntun: kamera tetap terbuka, tiap nota yang di-scan ikut tercentang
  const [scanOpen, setScanOpen] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanLog, setScanLog] = useState([]);
  const scannerRef = useRef(null);
  const lastScanRef = useRef({ key: '', at: 0 });
  const scanBusyRef = useRef(false);
  const [activeOutletName, setActiveOutletName] = useState(localStorage.getItem('activeOutletName') || '');
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '');
  // Drop Point yang sedang didistribusikan (beberapa drop point bisa aktif bersamaan)
  const [dropPoints, setDropPoints] = useState([]);
  const [dropPointId, setDropPointId] = useState(isDropPointOutletId(activeOutletId) ? String(activeOutletId) : '');
  const [userProfile] = useState(() => ({
    fullName: localStorage.getItem('fullName') || 'Kasir Waschen',
    role: localStorage.getItem('companyId') === '1' ? 'Management Alora' : (localStorage.getItem('activeRole') || 'Staff Kasir')
  }));

  useEffect(() => {
    document.title = 'Distribusi Drop Point | Waschen Laundry';
    if (!localStorage.getItem('token')) navigate('/login', { replace: true });
  }, [navigate]);

  // Ganti outlet di header ke drop point lain -> halaman ikut pindah drop point
  useEffect(() => {
    if (isDropPointOutletId(activeOutletId)) setDropPointId(String(activeOutletId));
    axios.get('/api/drop-point/list', authCfg())
      .then((res) => {
        const list = res.data?.data || [];
        setDropPoints(list);
        setDropPointId((cur) => (list.some((dp) => String(dp.id) === cur) ? cur : String(list[0]?.id || '')));
      })
      .catch(() => setDropPoints([]));
  }, [activeOutletId]);

  const load = useCallback(async () => {
    if (!dropPointId) {
      setItems([]);
      setSummary([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await axios.get('/api/drop-point/items', { params: { dropPointOutletId: dropPointId, filter, search }, ...authCfg() });
      const list = res.data?.data || [];
      list.forEach((it) => knownRef.current.set(it.id, it));
      setItems(list);
      setSummary(res.data?.summary || []);
      // Pilihan TIDAK direset saat cari / scan nota lain → bisa pilih banyak nota
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal memuat item Drop Point');
    } finally {
      setLoading(false);
    }
  }, [dropPointId, filter, search]);

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  // Ganti drop point → pilihan lama tidak berlaku
  useEffect(() => {
    setSelected(new Set());
    knownRef.current = new Map();
  }, [dropPointId]);

  /**
   * Cari nota (ketik + Enter / scan) lalu centang semua item nota itu yang belum terkunci.
   * Pilihan nota sebelumnya tetap dipertahankan.
   */
  const pickNota = useCallback(async (raw) => {
    const key = (extractOrderNo(raw) || String(raw || '')).trim();
    if (!key || !dropPointId) return null;
    try {
      const res = await axios.get('/api/drop-point/items', {
        params: { dropPointOutletId: dropPointId, filter: 'all', search: key },
        ...authCfg()
      });
      const rows = res.data?.data || [];
      rows.forEach((it) => knownRef.current.set(it.id, it));
      const exact = rows.filter((it) => String(it.order_no || '').toUpperCase() === key.toUpperCase());
      const txCount = new Set(rows.map((it) => it.transaction_id)).size;
      const target = exact.length ? exact : txCount === 1 ? rows : [];
      if (!target.length) {
        return { key, ok: false, msg: rows.length ? `${txCount} nota cocok, ketik nomor nota lengkap` : 'Nota tidak ada di drop point ini' };
      }
      const orderNo = target[0].order_no;
      const ids = target.filter((it) => !it.locked).map((it) => it.id);
      if (!ids.length) return { key: orderNo, ok: false, msg: 'Semua item sudah dicuci (terkunci)' };
      const already = ids.every((id) => selectedRef.current.has(id));
      setSelected((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        return next;
      });
      // Tampilkan nota yang baru dipilih di daftar
      setSearch(orderNo);
      if (filterRef.current === 'unassigned' && target.some((it) => it.production_outlet_id != null)) setFilter('all');
      return { key: orderNo, ok: true, msg: already ? 'Sudah dipilih sebelumnya' : `${ids.length} item dicentang`, customer: target[0].customer_name };
    } catch (err) {
      return { key, ok: false, msg: err.response?.data?.message || 'Gagal mencari nota' };
    }
  }, [dropPointId]);

  const searchEnter = async () => {
    const r = await pickNota(search);
    if (!r) return;
    if (r.ok) { setError(''); setNotice(`${r.key} — ${r.msg}`); } else setError(`${r.key}: ${r.msg}`);
  };

  const closeScanner = useCallback(() => setScanOpen(false), []);

  useEffect(() => {
    if (!scanOpen) return undefined;
    let cancelled = false;
    setScanError('');
    setScanLog([]);
    lastScanRef.current = { key: '', at: 0 };

    const onDecoded = (text) => {
      const key = extractOrderNo(text);
      if (cancelled || !key || scanBusyRef.current) return;
      const now = Date.now();
      // Barcode yang sama terbaca berkali-kali per detik → abaikan 2,5 detik
      if (lastScanRef.current.key === key && now - lastScanRef.current.at < 2500) return;
      lastScanRef.current = { key, at: now };
      scanBusyRef.current = true;
      pickNota(text)
        .then((r) => {
          if (!r || cancelled) return;
          setScanLog((log) => [{ ...r, at: now }, ...log.filter((l) => l.key !== r.key)].slice(0, 30));
          try { navigator.vibrate?.(r.ok ? 60 : [40, 60, 40]); } catch { /* ignore */ }
        })
        .finally(() => { scanBusyRef.current = false; });
    };

    const start = async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (cancelled) return;
      const el = document.getElementById(DP_SCANNER_ID);
      if (el) el.innerHTML = '';
      const scanner = new Html5Qrcode(DP_SCANNER_ID, {
        verbose: false,
        formatsToSupport: [
          Html5QrcodeSupportedFormats.QR_CODE,
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.EAN_13
        ]
      });
      scannerRef.current = scanner;
      try {
        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 12,
            qrbox: (viewW, viewH) => {
              const side = Math.floor(Math.min(viewW, viewH) * 0.72);
              return { width: Math.max(180, side), height: Math.max(180, side) };
            }
          },
          onDecoded,
          () => {}
        );
      } catch (err) {
        scannerRef.current = null;
        if (!cancelled) {
          setScanError(String(err?.message || '').includes('NotAllowed')
            ? 'Akses kamera ditolak. Izinkan kamera lalu coba lagi.'
            : 'Tidak dapat membuka kamera.');
        }
      }
    };
    start();
    return () => {
      cancelled = true;
      const scanner = scannerRef.current;
      scannerRef.current = null;
      if (scanner) {
        Promise.resolve(scanner.isScanning ? scanner.stop() : null)
          .catch(() => {})
          .finally(() => { try { scanner.clear(); } catch { /* ignore */ } });
      }
    };
  }, [scanOpen, pickNota]);

  useEffect(() => {
    axios.get('/api/drop-point/outlets', authCfg())
      .then((res) => setBranches(res.data?.data || []))
      .catch(() => setBranches([]));
  }, []);

  // Notifikasi sukses hilang sendiri
  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const selectable = useMemo(() => items.filter((it) => !it.locked), [items]);
  const allSelected = selectable.length > 0 && selectable.every((it) => selected.has(it.id));

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(selectable.map((it) => it.id)));
  // Klik satu nota -> pilih / batal pilih semua item nota itu yang belum terkunci
  const toggleNota = (rows) => setSelected((prev) => {
    const ids = rows.filter((it) => !it.locked).map((it) => it.id);
    const next = new Set(prev);
    if (ids.every((id) => next.has(id))) ids.forEach((id) => next.delete(id));
    else ids.forEach((id) => next.add(id));
    return next;
  });

  // Nota yang dicentang naik ke paling atas halaman 1 (terbaru dicentang paling atas),
  // Saat TIDAK mencari: nota terpilih dari filter lain ikut tampil di atas.
  // Saat mencari: hanya hasil pencarian yang tampil (pilihan lain tetap tersimpan, tidak hilang).
  const grouped = useMemo(() => {
    const shown = new Set(items.map((it) => it.id));
    const extra = [];
    if (!search.trim()) selected.forEach((id) => {
      if (shown.has(id)) return;
      const it = knownRef.current.get(id);
      if (it) extra.push(it);
    });
    const map = new Map();
    [...extra, ...items].forEach((it) => {
      if (!map.has(it.transaction_id)) map.set(it.transaction_id, { head: it, rows: [] });
      map.get(it.transaction_id).rows.push(it);
    });
    const rank = new Map();
    let i = 0;
    selected.forEach((id) => {
      const it = knownRef.current.get(id);
      if (it) rank.set(it.transaction_id, i++);
    });
    const groups = [...map.values()];
    const picked = groups.filter((g) => rank.has(g.head.transaction_id))
      .sort((a, b) => rank.get(b.head.transaction_id) - rank.get(a.head.transaction_id));
    return [...picked, ...groups.filter((g) => !rank.has(g.head.transaction_id))];
  }, [items, selected, search]);

  // Pagination per nota; kembali ke halaman 1 saat filter / pencarian / drop point berubah
  const pagination = usePagination(grouped, `${filter}|${search}|${dropPointId}`, 10);

  const assign = async () => {
    if (!selected.size || !targetOutlet) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await axios.post('/api/drop-point/assign', { dropPointOutletId: Number(dropPointId), itemIds: [...selected], outletId: Number(targetOutlet) }, authCfg());
      setSelected(new Set());
      await load();
      setNotice(res.data?.message || 'Berhasil dibagi');
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal membagi item');
    } finally {
      setSaving(false);
    }
  };

  // Jumlah nota yang sedang dipilih (lintas pencarian)
  const selectedNotas = useMemo(() => {
    const map = new Map();
    selected.forEach((id) => {
      const it = knownRef.current.get(id);
      const key = it?.transaction_id ?? `x${id}`;
      if (!map.has(key)) map.set(key, { orderNo: it?.order_no || `Item #${id}`, ids: [] });
      map.get(key).ids.push(id);
    });
    return [...map.values()];
  }, [selected]);

  const branchSummary = summary.filter((s) => s.production_outlet_id != null);
  const currentDropPoint = dropPoints.find((dp) => String(dp.id) === String(dropPointId)) || dropPoints[0] || null;

  return (
    <div className="min-h-screen bg-[#f8f8f8] text-[#313030] overflow-x-clip flex flex-col">
      <HeaderNav
        activeOutletName={activeOutletName}
        setActiveOutletName={setActiveOutletName}
        activeOutletId={activeOutletId}
        setActiveOutletId={setActiveOutletId}
        userProfile={userProfile}
      />
      <main className="max-w-[1500px] w-full min-w-0 mx-auto p-3 sm:p-6 flex-grow flex flex-col gap-4 sm:gap-5">
        {/* ── Header sederhana: judul, drop point, ringkasan ── */}
        <section className="bg-white border border-[#e9e9e9] rounded-3xl p-4 sm:p-5 flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h1 className="flex items-center gap-2.5 min-w-0 text-lg sm:text-xl font-black">
              <span className="h-9 w-9 shrink-0 rounded-xl bg-[#5f1340]/10 text-[#5f1340] flex items-center justify-center">
                <Share2 className="h-[18px] w-[18px]" />
              </span>
              Distribusi Drop Point
            </h1>
            {dropPoints.length > 1 ? (
              <select
                value={dropPointId}
                onChange={(e) => setDropPointId(e.target.value)}
                className="w-full sm:w-auto sm:min-w-[240px] rounded-xl border border-[#e0e0e0] bg-white px-3 py-2.5 text-sm font-bold outline-none focus:border-[#5f1340] cursor-pointer"
                aria-label="Pilih Drop Point"
              >
                {dropPoints.map((dp) => (
                  <option key={dp.id} value={String(dp.id)}>
                    {(dp.full_name || dp.name) + (dp.active ? '' : ' (nonaktif)')}
                  </option>
                ))}
              </select>
            ) : currentDropPoint ? (
              <span className="inline-flex items-center gap-1.5 self-start sm:self-auto text-sm font-extrabold text-[#5f1340]">
                <Building2 className="h-4 w-4" />
                {currentDropPoint.full_name || currentDropPoint.name}
              </span>
            ) : null}
          </div>

          {branchSummary.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {branchSummary.map((s) => (
                <span key={s.production_outlet_id} className="px-3 py-1.5 rounded-xl bg-[#f8f8f8] border border-[#e0e0e0] text-xs font-bold">
                  {s.outlet_name}: {s.done_items || 0}/{s.total_items} selesai
                </span>
              ))}
            </div>
          )}
        </section>

        {/* ── Bar bagikan: menempel di atas layar saat ada item dipilih (tidak perlu scroll ke bawah) ── */}
        {selected.size > 0 && (
          <div className="sticky top-2 z-30 -mb-1">
            <div className="rounded-2xl sm:rounded-3xl bg-gradient-to-r from-[#5f1340] to-[#7a1d54] text-white shadow-[0_14px_36px_-12px_rgba(95,19,64,0.65)] ring-1 ring-white/10 p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
              <div className="flex items-center justify-between sm:justify-start gap-3 min-w-0">
                <span className="inline-flex items-center gap-2 text-sm font-black">
                  <span className="h-7 min-w-[1.75rem] px-1.5 rounded-lg bg-white text-[#5f1340] text-xs font-black flex items-center justify-center tabular-nums">
                    {selected.size}
                  </span>
                  item dipilih
                  <span className="font-bold text-white/70">· {selectedNotas.length} nota</span>
                </span>
                <button type="button" onClick={() => setSelected(new Set())}
                  className="text-[11px] font-bold text-white/70 hover:text-white underline-offset-2 hover:underline cursor-pointer">
                  Batal pilih
                </button>
              </div>
              <div className="flex flex-col min-[480px]:flex-row gap-2 sm:ml-auto sm:min-w-[440px]">
                <select
                  value={targetOutlet}
                  onChange={(e) => setTargetOutlet(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl bg-white text-[#5f1340] px-3 py-2.5 text-sm font-bold outline-none cursor-pointer border border-white focus:ring-4 focus:ring-white/20"
                  aria-label="Cabang tujuan"
                >
                  <option value="">Pilih cabang tujuan…</option>
                  {dropPointId && (
                    <option value={dropPointId}>Kerjakan di drop point (tidak dibagi)</option>
                  )}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.full_name || b.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={assign}
                  disabled={saving || !targetOutlet}
                  className="px-5 py-2.5 rounded-xl bg-white text-[#5f1340] text-sm font-black hover:bg-[#fdf2f8] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap ring-1 ring-white/40"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  Bagi ke cabang
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Daftar item ── */}
        <section className="bg-white border border-[#e9e9e9] rounded-3xl p-3 sm:p-5 flex flex-col gap-4 shadow-[0_2px_16px_rgba(0,0,0,0.03)]">
          <div className="flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
            <div className="grid grid-cols-3 sm:inline-flex rounded-2xl bg-[#f4f4f5] p-1 self-stretch sm:self-start">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setFilter(f.key)}
                  aria-pressed={filter === f.key}
                  className={`px-3 sm:px-4 py-2 rounded-xl text-xs font-black cursor-pointer transition-all ${
                    filter === f.key ? 'bg-[#5f1340] text-white shadow-sm' : 'text-slate-500 hover:text-[#5f1340]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="flex gap-2 lg:w-[26rem]">
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); searchEnter(); } }}
                enterKeyHint="search"
                placeholder="Cari nota / nama / HP — Enter = centang"
                className="w-full pl-10 pr-9 py-2.5 rounded-2xl border border-[#e5e5e5] bg-[#fafafa] text-sm outline-none focus:bg-white focus:border-[#5f1340]/40 focus:ring-4 focus:ring-[#5f1340]/5 transition"
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} aria-label="Hapus pencarian"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 h-6 w-6 rounded-full text-slate-400 hover:bg-slate-100 flex items-center justify-center cursor-pointer">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setScanOpen(true)}
              disabled={!dropPointId}
              title="Scan barcode nota — bisa beruntun, semua nota ikut tercentang"
              className="shrink-0 inline-flex items-center gap-1.5 rounded-2xl bg-[#5f1340] hover:bg-[#4c0f33] text-white px-3.5 py-2.5 text-xs font-black cursor-pointer disabled:opacity-50 transition-colors"
            >
              <ScanLine className="h-4 w-4" />
              Scan
            </button>
            </div>
          </div>

          {/* Pilih semua */}
          {!loading && selectable.length > 0 && (
            <label className="flex items-center gap-2.5 px-1 text-xs font-extrabold text-slate-600 cursor-pointer select-none">
              <input type="checkbox" className={CHECK_CLS} checked={allSelected} onChange={toggleAll} />
              Pilih semua item yang bisa dibagi
              <span className="text-slate-400 font-bold">({selectable.length})</span>
            </label>
          )}

          {error && <p className="text-sm font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-2.5">{error}</p>}
          {notice && (
            <p className="flex items-center gap-2 text-sm font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0" /> {notice}
            </p>
          )}

          {loading ? (
            <div className="flex flex-col gap-3">
              {[0, 1, 2].map((i) => <div key={i} className="h-32 rounded-2xl bg-[#f4f4f5] animate-pulse" />)}
            </div>
          ) : !grouped.length ? (
            <div className="py-14 flex flex-col items-center text-center">
              <span className="h-14 w-14 rounded-2xl bg-[#5f1340]/5 text-[#5f1340]/60 flex items-center justify-center">
                <Inbox className="h-7 w-7" />
              </span>
              <p className="mt-3 text-sm font-black text-slate-600">Tidak ada item di sini</p>
              <p className="text-xs text-slate-400">
                {search ? 'Coba kata kunci lain.' : filter === 'unassigned' ? 'Semua item sudah dibagi ke cabang.' : 'Belum ada item pada filter ini.'}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {pagination.pageItems.map(({ head, rows }) => {
                const open = rows.filter((it) => !it.locked);
                const picked = open.filter((it) => selected.has(it.id)).length;
                const notaChecked = open.length > 0 && picked === open.length;
                const isOpen = expanded.has(head.transaction_id);
                const waiting = rows.filter((it) => !it.production_outlet_name && !it.locked).length;
                const kg = rows.reduce((t, it) => t + (String(it.unit || '').toLowerCase() === 'kg' ? Number(it.qty) || 0 : 0), 0);
                return (
                  <article
                    key={head.transaction_id}
                    className={`rounded-2xl border overflow-hidden transition-all ${
                      picked ? 'border-[#5f1340]/40 shadow-[0_6px_20px_-10px_rgba(95,19,64,0.45)]' : 'border-[#ececec] hover:border-[#5f1340]/20'
                    }`}
                  >
                    {/* Klik di mana saja pada kartu = pilih / batal pilih nota; tombol item = buka rincian */}
                    <div
                      role="button"
                      tabIndex={open.length ? 0 : -1}
                      aria-pressed={notaChecked}
                      onClick={() => { if (open.length) toggleNota(rows); }}
                      onKeyDown={(e) => { if (open.length && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleNota(rows); } }}
                      className={`flex items-start gap-3 px-3.5 sm:px-4 py-3.5 transition-colors select-none ${
                        open.length ? 'cursor-pointer' : 'cursor-default'
                      } ${picked ? 'bg-[#5f1340]/[0.06]' : 'bg-white hover:bg-[#fafafa]'}`}
                    >
                      <input
                        type="checkbox"
                        className={`${CHECK_CLS} mt-1 pointer-events-none`}
                        checked={notaChecked}
                        ref={(el) => { if (el) el.indeterminate = picked > 0 && !notaChecked; }}
                        disabled={!open.length}
                        readOnly
                        tabIndex={-1}
                        aria-label={`Pilih semua item nota ${head.order_no}`}
                      />
                      <div className="min-w-0 flex-1">
                        {/* Baris 1: nomor nota (menonjol) + tombol rincian item */}
                        <div className="flex items-start justify-between gap-2">
                          <p className="min-w-0 font-mono text-[15px] sm:text-[17px] font-black tracking-wide text-[#5f1340] break-all leading-tight">
                            {head.order_no}
                          </p>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); toggleExpand(head.transaction_id); }}
                            aria-expanded={isOpen}
                            title={isOpen ? 'Tutup rincian item' : 'Lihat rincian item'}
                            className="shrink-0 inline-flex items-center gap-1 rounded-full bg-slate-100 hover:bg-[#5f1340]/10 hover:text-[#5f1340] px-2.5 py-1 text-[10px] sm:text-[11px] font-black text-slate-600 cursor-pointer transition-colors whitespace-nowrap"
                          >
                            {rows.length} item{kg ? ` · ${fmtQty(kg)} kg` : ''}
                            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                          </button>
                        </div>
                        {/* Baris berikut memakai lebar penuh kartu supaya tidak patah 2 baris */}
                        <p className="mt-1.5 flex items-start gap-1.5 text-sm sm:text-[15px] font-extrabold text-[#313030] min-w-0">
                          <User className="h-4 w-4 shrink-0 mt-0.5 text-slate-400" />
                          <span className="break-words">{head.customer_name || '-'}</span>
                        </p>
                        <p className="mt-1 flex items-start gap-1.5 text-xs sm:text-[13px] text-slate-500 min-w-0">
                          <MapPin className="h-3.5 w-3.5 shrink-0 mt-px text-slate-400" />
                          <span className="break-words">{head.customer_address || 'Alamat belum diisi'}</span>
                        </p>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                          <p className="flex items-center gap-1.5 text-xs sm:text-[13px] text-slate-500 whitespace-nowrap">
                            <CalendarDays className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="font-semibold text-slate-600">Nota {formatDateId(head.order_date, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                          </p>
                          {picked > 0 ? (
                            <span className="rounded-full bg-[#5f1340] px-2 py-0.5 text-[10px] font-black text-white whitespace-nowrap">
                              {picked}/{open.length} dipilih
                            </span>
                          ) : waiting > 0 ? (
                            <span className="rounded-full bg-amber-50 border border-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-700 whitespace-nowrap">{waiting} belum dibagi</span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 whitespace-nowrap">
                              <CheckCircle2 className="h-3 w-3" /> Sudah dibagi
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {isOpen && (
                    <ul className="divide-y divide-[#f2f2f2] bg-white border-t border-[#f2f2f2]">
                      {rows.map((it) => {
                        const isPicked = selected.has(it.id);
                        return (
                          <li key={it.id}>
                            <label className={`flex items-center gap-3 px-3.5 sm:px-4 py-2.5 transition-colors ${
                              it.locked ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-[#5f1340]/[0.03]'
                            } ${isPicked ? 'bg-[#5f1340]/[0.04]' : ''}`}>
                              <input
                                type="checkbox"
                                className={CHECK_CLS}
                                checked={isPicked}
                                disabled={it.locked}
                                onChange={() => toggle(it.id)}
                                aria-label={`Pilih ${it.service_name}`}
                              />
                              <span className="hidden min-[420px]:flex h-8 w-8 shrink-0 rounded-xl bg-[#f4f4f5] text-slate-500 items-center justify-center">
                                <Package className="h-4 w-4" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-bold text-[#313030] truncate">{it.service_name}</p>
                                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                  <span className="font-black text-slate-600 tabular-nums">{fmtQty(it.qty)} {it.unit}</span>
                                  <span className="text-slate-300">•</span>
                                  <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />{it.item_work_status}</span>
                                </p>
                              </div>
                              {it.locked ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[10px] sm:text-[11px] font-extrabold text-slate-500 max-w-[45%] truncate">
                                  <Lock className="h-3 w-3 shrink-0" /> <span className="truncate">{it.production_outlet_name || 'Diproses di drop point'}</span>
                                </span>
                              ) : it.production_outlet_name ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-100 px-2.5 py-1 text-[10px] sm:text-[11px] font-extrabold text-emerald-700 max-w-[45%] truncate">
                                  <CheckCircle2 className="h-3 w-3 shrink-0" /> <span className="truncate">{it.production_outlet_name}</span>
                                </span>
                              ) : (
                                <span className="rounded-full bg-amber-50 border border-amber-100 px-2.5 py-1 text-[10px] sm:text-[11px] font-extrabold text-amber-700 whitespace-nowrap">
                                  Belum dibagi
                                </span>
                              )}
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {!loading && grouped.length > 0 && (
            <TablePagination pagination={pagination} unit="nota" />
          )}
        </section>
      </main>

      {scanOpen && (
        <div className="fixed inset-0 z-[200] bg-black/70 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-3xl sm:rounded-3xl border border-[#e0e0e0] w-full max-w-md max-h-[100dvh] flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]">
            <div className="px-4 py-3 border-b border-[#e0e0e0] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-black text-[#5f1340]">Scan nota beruntun</p>
                <p className="text-[11px] text-slate-500">Scan terus — setiap nota otomatis tercentang</p>
              </div>
              <button type="button" onClick={closeScanner} aria-label="Tutup scanner" className="w-8 h-8 shrink-0 rounded-xl border border-[#e0e0e0] grid place-items-center cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 pb-2">
              {scanError && <p className="mb-2 text-xs font-bold text-red-600">{scanError}</p>}
              <div id={DP_SCANNER_ID} className="w-full overflow-hidden rounded-2xl bg-black min-h-[200px] max-h-[45dvh]" />
            </div>
            <div className="px-4 flex-1 min-h-0 overflow-y-auto">
              {scanLog.length === 0 ? (
                <p className="py-3 text-center text-xs text-slate-400">Arahkan kamera ke barcode / QR nota</p>
              ) : (
                <ul className="flex flex-col gap-1.5 py-1">
                  {scanLog.map((l) => (
                    <li key={l.key} className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${l.ok ? 'border-emerald-100 bg-emerald-50/60' : 'border-rose-100 bg-rose-50/60'}`}>
                      {l.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" /> : <XCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-500" />}
                      <div className="min-w-0">
                        <p className="font-mono text-[13px] font-black text-[#5f1340] break-all">{l.key}</p>
                        <p className={`text-[11px] font-semibold ${l.ok ? 'text-emerald-700' : 'text-rose-600'}`}>
                          {l.customer ? `${l.customer} · ` : ''}{l.msg}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="p-4 pt-3 border-t border-[#f0f0f0]">
              <button type="button" onClick={closeScanner}
                className="w-full rounded-2xl bg-[#5f1340] hover:bg-[#4c0f33] text-white py-3 text-sm font-black cursor-pointer">
                Selesai · {selectedNotas.length} nota ({selected.size} item) dipilih
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
