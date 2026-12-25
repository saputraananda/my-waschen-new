import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import axios from 'axios';
import {
  Loader2, Search, Lock, CheckCircle2, MapPin, User, Inbox, Send, X, Clock, ChevronDown, CalendarDays,
  ScanLine, XCircle, Undo2, History, AlertTriangle, PlayCircle, RotateCcw
} from 'lucide-react';
import { extractOrderNo } from '../../utils/extractOrderNo.js';
import { formatDateId } from '../../utils/FilterDate.js';
import TablePagination, { usePagination } from '../History/components/TablePagination.jsx';
import { useAppDialog } from '../../context/AppDialogContext.jsx';
import { distCfg, DIST_API, fmtQty, fmtDateTime } from './api.js';
import ItemHistoryModal from './ItemHistoryModal.jsx';
import PinVerifyModal from '../Shift/PinVerifyModal.jsx';

const FILTERS = [
  { key: 'unassigned', label: 'Belum Dibagi' },
  { key: 'assigned', label: 'Sudah Dibagi' },
  { key: 'all', label: 'Semua' }
];

const CHECK_CLS = 'h-4 w-4 shrink-0 rounded border-slate-300 accent-[#5f1340] cursor-pointer disabled:cursor-not-allowed disabled:opacity-40';

const DP_SCANNER_ID = 'dp-nota-scanner';

/** "Waschen Laundry Canadian" / "Drop Point Transyogi" → "Canadian" / "Transyogi" */
const shortOutlet = (n) => String(n || '-').replace(/^(waschen laundry|drop point)\s+/i, '');

/** Lencana posisi item di daftar Distribusi. */
function ItemBadge({ it, outletId }) {
  const mine = String(it.holder_outlet_id) === String(outletId);
  const base = 'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-extrabold max-w-full whitespace-nowrap';
  if (it.waiting_confirm) {
    return (
      <span className={`${base} bg-amber-50 border border-amber-200 text-amber-800`}>
        <AlertTriangle className="h-3 w-3 shrink-0" /> <span className="truncate">Temuan · perlu konfirmasi</span>
      </span>
    );
  }
  if (it.pending) {
    return (
      <span className={`${base} bg-sky-50 border border-sky-100 text-sky-700`}>
        <Send className="h-3 w-3 shrink-0" /> <span className="truncate">Ke {shortOutlet(it.to_outlet_name)} · belum diterima</span>
      </span>
    );
  }
  if (it.ready_return) {
    return (
      <span className={`${base} bg-emerald-50 border border-emerald-200 text-emerald-800`}>
        <CheckCircle2 className="h-3 w-3 shrink-0" /> <span className="truncate">Siap kembali ke {shortOutlet(it.nota_outlet_name)}</span>
      </span>
    );
  }
  if (!mine) {
    return (
      <span className={`${base} bg-emerald-50 border border-emerald-100 text-emerald-700`}>
        <Lock className="h-3 w-3 shrink-0" /> <span className="truncate">Di {shortOutlet(it.holder_outlet_name)}</span>
      </span>
    );
  }
  if (!it.can_send) {
    return (
      <span className={`${base} bg-slate-100 text-slate-500`}>
        <Lock className="h-3 w-3 shrink-0" /> <span className="truncate">{Number(it.is_on_hold) === 1 ? 'Sedang di-hold' : it.item_work_status}</span>
      </span>
    );
  }
  if (it.dist_status === 'Diterima' && String(it.to_outlet_id) === String(outletId)) {
    return (
      <span className={`${base} bg-violet-50 border border-violet-100 text-violet-700`}>
        <CheckCircle2 className="h-3 w-3 shrink-0" /> <span className="truncate">Dari {shortOutlet(it.from_outlet_name)}</span>
      </span>
    );
  }
  return (
    <span className="rounded-full bg-amber-50 border border-amber-100 px-2.5 py-1 text-[10px] sm:text-[11px] font-extrabold text-amber-700 whitespace-nowrap">
      Belum dibagi
    </span>
  );
}

/** Temuan QC Penerimaan dari outlet tujuan yang menunggu keputusan outlet ini (pengirim). */
function ConfirmPanel({ outletId, refreshKey, onChanged }) {
  const { showConfirm } = useAppDialog();
  const [rows, setRows] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    axios.get(`${DIST_API}/confirmations`, distCfg(outletId))
      .then((res) => setRows(res.data?.data || []))
      .catch(() => setRows([]));
  }, [outletId]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const decide = async (r, action) => {
    const ok = await showConfirm(action === 'lanjut'
      ? {
        title: 'Lanjutkan pengerjaan?',
        message: `Hold dilepas, ${r.service_name} (${r.order_no}) dikerjakan ${r.to_outlet_name}.`,
        confirmLabel: 'Ya, Lanjutkan'
      }
      : {
        title: 'Tarik kembali item?',
        message: `${r.service_name} (${r.order_no}) ditarik dari ${r.to_outlet_name} dan kembali ke outlet ini.`,
        confirmLabel: 'Ya, Tarik kembali',
        variant: 'danger'
      });
    if (!ok) return;
    setBusyId(r.id);
    setError('');
    try {
      await axios.post(`${DIST_API}/confirm`, { distId: r.id, action }, distCfg(outletId));
      load();
      onChanged();
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal menyimpan konfirmasi');
    } finally {
      setBusyId(null);
    }
  };

  if (!rows.length) return null;
  return (
    <section className="bg-white border-2 border-amber-200 rounded-3xl p-3 sm:p-5 flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm sm:text-base font-black text-amber-800">
        <AlertTriangle className="h-5 w-5" /> Perlu Konfirmasi
        <span className="rounded-full bg-amber-600 text-white text-[11px] px-2 py-0.5 tabular-nums">{rows.length}</span>
      </h2>
      {error && <p className="text-sm font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-2.5">{error}</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        {rows.map((r) => {
          const pcs = (r.bags || []).reduce((s, b) => s + (Number(b.qty_pcs) || 0), 0);
          const kgGap = r.kg_received != null ? Math.round((Number(r.kg_received) - Number(r.qty)) * 100) / 100 : null;
          return (
            <article key={r.id} className="rounded-2xl border border-amber-200 bg-amber-50/40 p-3.5 flex flex-col gap-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-mono text-[15px] font-black text-[#5f1340] break-all">{r.order_no}</p>
                  <p className="text-sm font-extrabold text-[#313030] break-words">{r.service_name} · {fmtQty(r.qty)} {r.unit}</p>
                  <p className="text-xs text-slate-500 break-words">{r.customer_name || '-'}</p>
                </div>
                <span className="shrink-0 rounded-full bg-white border border-amber-200 px-2 py-0.5 text-[10px] font-black text-amber-800">{r.to_outlet_name}</span>
              </div>
              <div className="rounded-xl bg-white border border-amber-100 px-3 py-2 text-xs text-slate-700 flex flex-col gap-1">
                <p className="font-bold text-red-700 whitespace-pre-wrap break-words">{r.qc_notes || 'Ada temuan.'}</p>
                {r.kg_received != null && (
                  <p>Berat diterima <b>{fmtQty(r.kg_received)} kg</b> (nota {fmtQty(r.qty)} kg{kgGap ? `, selisih ${kgGap > 0 ? '+' : ''}${fmtQty(kgGap)} kg` : ''})</p>
                )}
                {pcs > 0 && <p>Dihitung <b>{pcs} pcs</b></p>}
                <p className="text-[11px] text-slate-500">Diterima {r.received_by_name || '-'} · {fmtDateTime(r.received_at)}</p>
              </div>
              {(r.photos || []).length > 0 && (
                <div className="flex gap-2 overflow-x-auto">
                  {r.photos.map((u) => (
                    <a key={u} href={u} target="_blank" rel="noreferrer" className="shrink-0">
                      <img src={u} alt="Foto temuan" className="h-16 w-16 rounded-lg object-cover border border-amber-200" />
                    </a>
                  ))}
                </div>
              )}
              {r.progress_id && !(r.photos || []).length && (
                <p className="text-[11px] text-slate-500">Foto temuan ada di QC Frontliner item ini.</p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button type="button" disabled={busyId === r.id} onClick={() => decide(r, 'tarik')}
                  className="py-2.5 rounded-xl border border-rose-200 bg-white text-rose-700 text-xs font-black inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50">
                  <RotateCcw className="h-4 w-4" /> Tarik kembali
                </button>
                <button type="button" disabled={busyId === r.id} onClick={() => decide(r, 'lanjut')}
                  className="py-2.5 rounded-xl bg-[#5f1340] text-white text-xs font-black inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50">
                  {busyId === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlayCircle className="h-4 w-4" />} Lanjutkan
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Tab Distribusi: bagi item nota yang dipegang outlet ini ke outlet lain. Item langsung muncul di
 * antrean outlet tujuan; kiriman bisa dibatalkan selama belum diterima.
 */
export default function DistributeTab({ outletId, refreshKey, onChanged }) {
  const { showConfirm } = useAppDialog();
  const [filter, setFilter] = useState('unassigned');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState([]);
  const [branches, setBranches] = useState([]);
  const [targetOutlet, setTargetOutlet] = useState('');
  const [selected, setSelected] = useState(() => new Set());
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
  const [historyItem, setHistoryItem] = useState(null);
  const knownRef = useRef(new Map());
  const selectedRef = useRef(selected);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  selectedRef.current = selected;
  const [scanOpen, setScanOpen] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanLog, setScanLog] = useState([]);
  const scannerRef = useRef(null);
  const lastScanRef = useRef({ key: '', at: 0 });
  const scanBusyRef = useRef(false);

  // Muat ulang realtime (filter & cari sama) berjalan diam-diam, tanpa loading berkedip
  const loadedKeyRef = useRef('');
  const load = useCallback(async () => {
    const key = `${filter}|${search}`;
    const silent = loadedKeyRef.current === key;
    if (!silent) setLoading(true);
    try {
      const res = await axios.get(`${DIST_API}/items`, distCfg(outletId, { filter, search }));
      const list = res.data?.data || [];
      list.forEach((it) => knownRef.current.set(it.id, it));
      setItems(list);
      setError('');
      loadedKeyRef.current = key;
    } catch (err) {
      if (!silent) setError(err.response?.data?.message || 'Gagal memuat item');
    } finally {
      setLoading(false);
    }
  }, [outletId, filter, search]);

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search, refreshKey]);

  // Ganti outlet → pilihan lama tidak berlaku
  useEffect(() => {
    setSelected(new Set());
    setTargetOutlet('');
    knownRef.current = new Map();
    axios.get(`${DIST_API}/outlets`, distCfg(outletId))
      .then((res) => setBranches(res.data?.data || []))
      .catch(() => setBranches([]));
  }, [outletId]);

  /** Cari nota (ketik + Enter / scan) lalu centang semua item nota itu yang bisa dibagi. */
  const pickNota = useCallback(async (raw) => {
    const key = (extractOrderNo(raw) || String(raw || '')).trim();
    if (!key) return null;
    try {
      const res = await axios.get(`${DIST_API}/items`, distCfg(outletId, { filter: 'all', search: key }));
      const rows = res.data?.data || [];
      rows.forEach((it) => knownRef.current.set(it.id, it));
      const exact = rows.filter((it) => String(it.order_no || '').toUpperCase() === key.toUpperCase());
      const txCount = new Set(rows.map((it) => it.transaction_id)).size;
      const target = exact.length ? exact : txCount === 1 ? rows : [];
      if (!target.length) {
        return { key, ok: false, msg: rows.length ? `${txCount} nota cocok, ketik nomor nota lengkap` : 'Nota tidak ada di outlet ini' };
      }
      const orderNo = target[0].order_no;
      const ids = target.filter((it) => it.can_send).map((it) => it.id);
      if (!ids.length) return { key: orderNo, ok: false, msg: 'Tidak ada item yang bisa dibagi' };
      const already = ids.every((id) => selectedRef.current.has(id));
      setSelected((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        return next;
      });
      setSearch(orderNo);
      if (filterRef.current !== 'all' && target.some((it) => !it.can_send)) setFilter('all');
      return { key: orderNo, ok: true, msg: already ? 'Sudah dipilih sebelumnya' : `${ids.length} item dicentang`, customer: target[0].customer_name };
    } catch (err) {
      return { key, ok: false, msg: err.response?.data?.message || 'Gagal mencari nota' };
    }
  }, [outletId]);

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
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const selectable = useMemo(() => items.filter((it) => it.can_send), [items]);
  const allSelected = selectable.length > 0 && selectable.every((it) => selected.has(it.id));

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(selectable.map((it) => it.id)));
  const toggleNota = (rows) => setSelected((prev) => {
    const ids = rows.filter((it) => it.can_send).map((it) => it.id);
    const next = new Set(prev);
    if (ids.every((id) => next.has(id))) ids.forEach((id) => next.delete(id));
    else ids.forEach((id) => next.add(id));
    return next;
  });

  // Nota yang dicentang naik ke paling atas (terbaru dicentang paling atas)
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

  const pagination = usePagination(grouped, `${filter}|${search}|${outletId}`, 10);

  const [sendPinOpen, setSendPinOpen] = useState(false);
  // Kirim wajib PIN: pemilik PIN tercatat sebagai pengirim
  const send = () => {
    if (!selected.size || !targetOutlet) return;
    setError('');
    setNotice('');
    setSendPinOpen(true);
  };
  const doSend = async (pin) => {
    setSendPinOpen(false);
    setSaving(true);
    try {
      const res = await axios.post(`${DIST_API}/send`, { itemIds: [...selected], toOutletId: Number(targetOutlet), pin }, distCfg(outletId));
      setSelected(new Set());
      await load();
      onChanged();
      setNotice(res.data?.message || 'Berhasil dikirim');
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal mengirim item');
    } finally {
      setSaving(false);
    }
  };

  const cancelRows = async (rows) => {
    const distIds = rows.filter((it) => it.can_cancel).map((it) => it.dist_id);
    if (!distIds.length) return;
    const ok = await showConfirm({
      title: 'Batalkan kiriman?',
      message: `${distIds.length} item kembali ke outlet ini dan hilang dari antrean ${rows.find((it) => it.can_cancel)?.to_outlet_name || 'outlet tujuan'}.`,
      confirmLabel: 'Ya, Batalkan',
      variant: 'danger'
    });
    if (!ok) return;
    setError('');
    try {
      const res = await axios.post(`${DIST_API}/cancel`, { distIds }, distCfg(outletId));
      await load();
      onChanged();
      setNotice(res.data?.message || 'Kiriman dibatalkan');
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal membatalkan kiriman');
    }
  };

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

  return (
    <>
      <ConfirmPanel outletId={outletId} refreshKey={refreshKey} onChanged={() => { load(); onChanged(); }} />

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
                aria-label="Outlet tujuan"
              >
                <option value="">Pilih outlet tujuan…</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.full_name || b.name}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={send}
                disabled={saving || !targetOutlet}
                className="px-5 py-2.5 rounded-xl bg-white text-[#5f1340] text-sm font-black hover:bg-[#fdf2f8] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap ring-1 ring-white/40"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Kirim
              </button>
            </div>
          </div>
        </div>
      )}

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
              title="Scan barcode nota — bisa beruntun, semua nota ikut tercentang"
              className="shrink-0 inline-flex items-center gap-1.5 rounded-2xl bg-[#5f1340] hover:bg-[#4c0f33] text-white px-3.5 py-2.5 text-xs font-black cursor-pointer transition-colors"
            >
              <ScanLine className="h-4 w-4" />
              Scan
            </button>
          </div>
        </div>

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
              {search ? 'Coba kata kunci lain.' : filter === 'unassigned' ? 'Semua item sudah dibagi.' : 'Belum ada item pada filter ini.'}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {pagination.pageItems.map(({ head, rows }) => {
              const open = rows.filter((it) => it.can_send);
              const picked = open.filter((it) => selected.has(it.id)).length;
              const notaChecked = open.length > 0 && picked === open.length;
              const isOpen = expanded.has(head.transaction_id);
              const cancellable = rows.filter((it) => it.can_cancel);
              const pendingCount = rows.filter((it) => it.pending).length;
              const confirmCount = rows.filter((it) => it.waiting_confirm).length;
              const kg = rows.reduce((t, it) => t + (String(it.unit || '').toLowerCase() === 'kg' ? Number(it.qty) || 0 : 0), 0);
              return (
                <article
                  key={head.transaction_id}
                  className={`rounded-2xl border overflow-hidden transition-all ${
                    picked ? 'border-[#5f1340]/40 shadow-[0_6px_20px_-10px_rgba(95,19,64,0.45)]' : 'border-[#ececec] hover:border-[#5f1340]/20'
                  }`}
                >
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
                    {open.length > 0 && (
                      <input
                        type="checkbox"
                        className={`${CHECK_CLS} mt-1 pointer-events-none`}
                        checked={notaChecked}
                        ref={(el) => { if (el) el.indeterminate = picked > 0 && !notaChecked; }}
                        readOnly
                        tabIndex={-1}
                        aria-label={`Pilih semua item nota ${head.order_no}`}
                      />
                    )}
                    <div className="min-w-0 flex-1">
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
                          {String(head.nota_outlet_id) !== String(outletId) && (
                            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-black text-slate-500">{shortOutlet(head.nota_outlet_name)}</span>
                          )}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {confirmCount > 0 && (
                            <span className="rounded-full bg-amber-100 border border-amber-200 px-2 py-0.5 text-[10px] font-black text-amber-800 whitespace-nowrap">{confirmCount} perlu konfirmasi</span>
                          )}
                          {pendingCount > 0 && (
                            <span className="rounded-full bg-sky-50 border border-sky-100 px-2 py-0.5 text-[10px] font-extrabold text-sky-700 whitespace-nowrap">{pendingCount} menunggu diterima</span>
                          )}
                          {picked > 0 ? (
                            <span className="rounded-full bg-[#5f1340] px-2 py-0.5 text-[10px] font-black text-white whitespace-nowrap">{picked}/{open.length} dipilih</span>
                          ) : open.length > 0 ? (
                            <span className="rounded-full bg-amber-50 border border-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-700 whitespace-nowrap">{open.length} bisa dibagi</span>
                          ) : !pendingCount && !confirmCount ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 whitespace-nowrap">
                              <CheckCircle2 className="h-3 w-3" /> Sudah dibagi
                            </span>
                          ) : null}
                          {cancellable.length > 0 && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); cancelRows(cancellable); }}
                              className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-white px-2 py-0.5 text-[10px] font-black text-rose-600 hover:bg-rose-50 cursor-pointer whitespace-nowrap"
                            >
                              <Undo2 className="h-3 w-3" /> Batalkan kiriman
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {isOpen && (
                    <ul className="divide-y divide-[#f2f2f2] bg-white border-t border-[#f2f2f2]">
                      {rows.map((it) => {
                        const isPicked = selected.has(it.id);
                        return (
                          <li key={it.id}>
                            {/* Klik baris item = pilih / lepas item ini saja */}
                            <div
                              onClick={it.can_send ? () => toggle(it.id) : undefined}
                              className={`flex items-start gap-3 px-3.5 sm:px-4 py-3 transition-colors select-none ${
                                isPicked ? 'bg-[#5f1340]/[0.04]' : ''
                              } ${it.can_send ? 'cursor-pointer hover:bg-[#5f1340]/[0.03]' : ''}`}>
                              {open.length > 0 && (it.can_send ? (
                                <input
                                  type="checkbox"
                                  className={`${CHECK_CLS} mt-0.5`}
                                  checked={isPicked}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={() => toggle(it.id)}
                                  aria-label={`Pilih ${it.service_name}`}
                                />
                              ) : <span className="w-4 shrink-0" aria-hidden="true" />)}
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-bold text-[#313030] break-words leading-snug">{it.service_name}</p>
                                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                  <span className="font-black text-slate-600 tabular-nums">{fmtQty(it.qty)} {it.unit}</span>
                                  <span className="text-slate-300">•</span>
                                  <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />{it.item_work_status}</span>
                                </p>
                                <div className="mt-1.5 flex">
                                  <ItemBadge it={it} outletId={outletId} />
                                </div>
                              </div>
                              {it.dist_id && (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); setHistoryItem(it); }}
                                  title="Riwayat distribusi item"
                                  aria-label={`Riwayat ${it.service_name}`}
                                  className="shrink-0 h-8 w-8 rounded-xl border border-[#e0e0e0] text-slate-500 hover:text-[#5f1340] hover:border-[#5f1340]/30 grid place-items-center cursor-pointer"
                                >
                                  <History className="h-4 w-4" />
                                </button>
                              )}
                            </div>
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

      {historyItem && (
        <ItemHistoryModal item={historyItem} outletId={outletId} onClose={() => setHistoryItem(null)} />
      )}

      {sendPinOpen && (
        <PinVerifyModal
          outletId={outletId}
          mode="pin"
          title="PIN Pengirim"
          description={`${selected.size} item dikirim ke ${branches.find((o) => String(o.id) === String(targetOutlet))?.name || 'outlet tujuan'}. Masukkan PIN karyawan yang mengirim.`}
          submitLabel="Kirim"
          onCancel={() => setSendPinOpen(false)}
          onVerified={({ pin }) => doSend(pin)}
        />
      )}
    </>
  );
}
