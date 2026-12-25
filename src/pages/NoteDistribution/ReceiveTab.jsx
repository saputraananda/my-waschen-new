import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { extractOrderNo } from '../../utils/extractOrderNo.js';
import axios from 'axios';
import { Loader2, Search, Inbox, X, CheckCircle2, History, AlertTriangle, User, MapPin, ScanLine } from 'lucide-react';
import { useAppDialog } from '../../context/AppDialogContext.jsx';
import { QcSheet } from '../Dashboard/components/QCFrontDeliv.jsx';
import TablePagination, { usePagination } from '../History/components/TablePagination.jsx';
import { distCfg, DIST_API, fmtQty, RECEIVE_MODE_LABEL } from './api.js';
import ItemHistoryModal from './ItemHistoryModal.jsx';
import PinVerifyModal from '../Shift/PinVerifyModal.jsx';

/** "Waschen Laundry Canadian" / "Drop Point Transyogi" → "Canadian" / "Transyogi" */
const shortOutlet = (n) => String(n || '-').replace(/^(waschen laundry|drop point)\s+/i, '');

/** Tanggal ringkas: "24 Des, 15.12" (tahun hanya bila bukan tahun ini). */
const fmtShort = (v) => {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '-';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit'
  });
};

const RECEIVE_SCANNER_ID = 'receive-nota-scanner';

const VIEWS = [
  { key: 'pending', label: 'Menunggu Diterima' },
  { key: 'history', label: 'Riwayat' }
];

/**
 * Tab Terima: item yang dikirim outlet lain ke outlet ini. Klik Terima wajib; di form Terima
 * ada QC Penerimaan (digabung QC Frontliner bila item belum QC Frontliner).
 */
export default function ReceiveTab({ outletId, refreshKey, onChanged }) {
  const { showConfirm } = useAppDialog();
  const [view, setView] = useState('pending');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sheet, setSheet] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [historyItem, setHistoryItem] = useState(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanError, setScanError] = useState('');
  const scannerRef = useRef(null);
  const scanDoneRef = useRef(false);

  // Muat ulang realtime (tampilan & cari sama) berjalan diam-diam, tanpa loading berkedip
  const loadedKeyRef = useRef('');
  const load = useCallback(async () => {
    const key = `${view}|${search}`;
    const silent = loadedKeyRef.current === key;
    if (!silent) setLoading(true);
    try {
      const res = await axios.get(`${DIST_API}/incoming`, distCfg(outletId, { view, search }));
      setRows(res.data?.data || []);
      setError('');
      loadedKeyRef.current = key;
    } catch (err) {
      if (!silent) setError(err.response?.data?.message || 'Gagal memuat item masuk');
    } finally {
      setLoading(false);
    }
  }, [outletId, view, search]);

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search, refreshKey]);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  // Kelompok per nota
  const grouped = useMemo(() => {
    const map = new Map();
    rows.forEach((r) => {
      if (!map.has(r.transaction_id)) map.set(r.transaction_id, { head: r, rows: [] });
      map.get(r.transaction_id).rows.push(r);
    });
    return [...map.values()];
  }, [rows]);
  const pagination = usePagination(grouped, `${view}|${search}|${outletId}`, 10);

  const done = (msg) => {
    setSheet(null);
    setNotice(msg);
    load();
    onChanged();
  };

  /** Item sudah dicuci / tahap lanjut: langsung terima. */
  const [directPin, setDirectPin] = useState(null);
  // Terima wajib PIN: pemilik PIN tercatat sebagai penerima
  const receiveDirect = (r) => { setError(''); setDirectPin(r); };
  const doReceiveDirect = async (r, pin) => {
    setDirectPin(null);
    setBusyId(r.id);
    setError('');
    try {
      const fd = new FormData();
      fd.append('distId', String(r.id));
      fd.append('pin', pin);
      const res = await axios.post(`${DIST_API}/receive`, fd, distCfg(outletId));
      done(res.data?.message || 'Item diterima');
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal menerima item');
    } finally {
      setBusyId(null);
    }
  };

  const openReceive = (r) => {
    if (r.receive_kind === 'dilewati') {
      receiveDirect(r);
      return;
    }
    const url = `${DIST_API}/receive`;
    setSheet({
      target: {
        txn: { order_no: r.order_no, customer_phone: r.customer_phone },
        item: {
          id: r.transaction_detail_id,
          service_name: r.service_name,
          qty: r.qty,
          unit: r.unit,
          category_code: r.category_code,
          requires_ironing: r.requires_ironing,
          condition_notes: r.condition_notes,
          has_finding: r.has_finding,
          finding_note: r.finding_note,
          is_cleanox: r.is_cleanox
        },
        stage: 'frontliner'
      },
      receive: {
        kind: r.receive_kind,
        dist: r,
        fromName: r.from_outlet_name,
        url,
        outletId,
        cfg: () => distCfg(outletId)
      }
    });
  };

  /**
   * Scan nota → tampilkan item nota itu yang menunggu diterima. Satu item → form Terima langsung terbuka.
   */
  const onScanned = useCallback(async (text) => {
    const key = extractOrderNo(text) || String(text || '').trim();
    if (!key) return;
    setScanOpen(false);
    setError('');
    setView('pending');
    setSearch(key);
    try {
      const res = await axios.get(`${DIST_API}/incoming`, distCfg(outletId, { view: 'pending', search: key }));
      const list = (res.data?.data || []).filter((r) => String(r.order_no || '').toUpperCase() === key.toUpperCase());
      if (!list.length) {
        setError(`${key}: tidak ada item yang menunggu diterima di outlet ini.`);
        return;
      }
      // Item yang masih dikerjakan outlet lain tidak langsung dibuka: petugas lihat dulu tahap yang dilewati
      if (list.length === 1 && !list[0].skip_stages?.length) openReceive(list[0]);
      else setNotice(`${key} — ${list.length} item menunggu diterima`);
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal mencari nota');
    }
  }, [outletId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!scanOpen) return undefined;
    let cancelled = false;
    scanDoneRef.current = false;
    setScanError('');
    const start = async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (cancelled) return;
      const el = document.getElementById(RECEIVE_SCANNER_ID);
      if (el) el.innerHTML = '';
      const scanner = new Html5Qrcode(RECEIVE_SCANNER_ID, {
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
          (decoded) => {
            if (cancelled || scanDoneRef.current) return;
            scanDoneRef.current = true;
            try { navigator.vibrate?.(60); } catch { /* ignore */ }
            onScanned(decoded);
          },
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
  }, [scanOpen, onScanned]);

  return (
    <section className="bg-white border border-[#e9e9e9] rounded-3xl p-3 sm:p-5 flex flex-col gap-4 shadow-[0_2px_16px_rgba(0,0,0,0.03)]">
      <div className="flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
        <div className="grid grid-cols-2 sm:inline-flex rounded-2xl bg-[#f4f4f5] p-1 self-stretch sm:self-start">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              onClick={() => setView(v.key)}
              aria-pressed={view === v.key}
              className={`px-3 sm:px-4 py-2 rounded-xl text-xs font-black cursor-pointer transition-all ${
                view === v.key ? 'bg-[#5f1340] text-white shadow-sm' : 'text-slate-500 hover:text-[#5f1340]'
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <div className="flex gap-2 lg:w-[26rem]">
          <div className="relative flex-1 min-w-0">
          <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            enterKeyHint="search"
            placeholder="Cari nota / nama / HP"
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
            title="Scan barcode nota"
            className="shrink-0 inline-flex items-center gap-1.5 rounded-2xl bg-[#5f1340] hover:bg-[#4c0f33] text-white px-3.5 py-2.5 text-xs font-black cursor-pointer transition-colors"
          >
            <ScanLine className="h-4 w-4" />
            Scan
          </button>
        </div>
      </div>

      {error && <p className="text-sm font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-2.5">{error}</p>}
      {notice && (
        <p className="flex items-center gap-2 text-sm font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-2.5">
          <CheckCircle2 className="h-4 w-4 shrink-0" /> {notice}
        </p>
      )}

      {loading ? (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => <div key={i} className="h-28 rounded-2xl bg-[#f4f4f5] animate-pulse" />)}
        </div>
      ) : !grouped.length ? (
        <div className="py-14 flex flex-col items-center text-center">
          <span className="h-14 w-14 rounded-2xl bg-[#5f1340]/5 text-[#5f1340]/60 flex items-center justify-center">
            <Inbox className="h-7 w-7" />
          </span>
          <p className="mt-3 text-sm font-black text-slate-600">
            {view === 'pending' ? 'Tidak ada item yang menunggu diterima' : 'Belum ada riwayat terima'}
          </p>
          {search && <p className="text-xs text-slate-400">Coba kata kunci lain.</p>}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {pagination.pageItems.map(({ head, rows: items }) => (
            <article key={head.transaction_id} className="rounded-2xl border border-[#ececec] bg-white overflow-hidden">
              {/* Kepala: nomor nota (fokus), customer, alamat; asal kiriman kecil */}
              <div className="px-4 pt-3.5 pb-3">
                <p className="font-mono text-lg sm:text-xl font-black tracking-wide text-[#5f1340] leading-tight break-all">{head.order_no}</p>
                <p className="mt-1.5 flex items-start gap-1.5 text-[15px] font-extrabold text-[#313030] min-w-0">
                  <User className="h-4 w-4 shrink-0 mt-0.5 text-slate-400" />
                  <span className="break-words">{head.customer_name || '-'}</span>
                </p>
                <p className="mt-1 flex items-start gap-1.5 text-[13px] text-slate-600 min-w-0">
                  <MapPin className="h-4 w-4 shrink-0 mt-px text-slate-400" />
                  <span className="break-words">{head.customer_address || 'Alamat belum diisi'}</span>
                </p>
                <p className="mt-2 text-[11px] font-semibold text-slate-400 truncate">
                  dari <b className="font-extrabold text-slate-600">{shortOutlet(head.from_outlet_name)}</b> · {fmtShort(head.sent_at)}
                </p>
              </div>

              {/* Item: angka qty besar di kiri sebagai titik fokus, tombol di kanan */}
              <ul className="border-t border-[#f2f2f2] divide-y divide-[#f2f2f2]">
                {items.map((r) => {
                  const finalQc = r.purpose === 'kembali';
                  const showStatus = !finalQc && !r.pull && !['Antrean', 'Pencucian'].includes(r.item_work_status);
                  return (
                    <li key={r.id} className="flex items-center gap-3 px-4 py-3">
                      <div className="w-[64px] shrink-0 text-center">
                        <p className="text-2xl font-black leading-none text-[#5f1340] tabular-nums">{fmtQty(r.qty)}</p>
                        <p className="mt-1 text-[11px] font-bold uppercase text-slate-400">{r.unit}</p>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-[15px] font-extrabold text-[#313030] leading-snug break-words">{r.service_name}</p>
                        {finalQc && view === 'pending' && !r.skip_stages?.length && (
                          <p className="mt-0.5 text-[11px] font-black text-emerald-700 break-words">
                            Selesai packing · QC Akhir{r.carried_by_name ? ` · diserahkan ${r.carried_by_name}` : ''}
                          </p>
                        )}
                        {r.pull && view === 'pending' && (
                          <p className="mt-0.5 flex items-start gap-1 text-[11px] font-black text-amber-700 break-words">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
                            <span>
                              {r.skip_stages?.length
                                ? <>Masih {r.item_work_status} di {shortOutlet(r.from_outlet_name)} — Terima akan melewati {r.skip_stages.join(', ')}</>
                                : <>Belum diserahkan {shortOutlet(r.from_outlet_name)} — terima bila barang sudah ada di sini</>}
                            </span>
                          </p>
                        )}
                        {r.purpose === 'perbaikan' && view === 'pending' && (
                          <p className="mt-0.5 text-[11px] font-black text-amber-700">Dikembalikan untuk diperbaiki packing</p>
                        )}
                        {showStatus && view === 'pending' && r.purpose !== 'perbaikan' && (
                          <p className="mt-0.5 text-[11px] font-bold text-slate-500">Sudah {r.item_work_status}</p>
                        )}
                        {view === 'history' && (
                          <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                            {r.status === 'Diterima' ? (RECEIVE_MODE_LABEL[r.receive_mode] || 'Diterima') : r.status}
                            {' · '}{fmtShort(r.received_at || r.cancelled_at || r.hold_resolved_at)}
                          </p>
                        )}
                        {view === 'history' && r.hold_status === 'menunggu' && (
                          <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-black text-amber-700">
                            <AlertTriangle className="h-3.5 w-3.5" /> Menunggu konfirmasi
                          </p>
                        )}
                      </div>
                      {view === 'pending' ? (
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={() => openReceive(r)}
                          className="shrink-0 h-10 px-4 rounded-xl bg-[#5f1340] hover:bg-[#4c0f33] text-white text-sm font-black inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {busyId === r.id && <Loader2 className="h-4 w-4 animate-spin" />}
                          Terima
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setHistoryItem({ id: r.transaction_detail_id, service_name: r.service_name, order_no: r.order_no, qty: r.qty, unit: r.unit })}
                          aria-label={`Riwayat ${r.service_name}`}
                          className="shrink-0 h-10 w-10 rounded-xl border border-[#e0e0e0] text-slate-500 hover:text-[#5f1340] grid place-items-center cursor-pointer"
                        >
                          <History className="h-4 w-4" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </article>
          ))}
        </div>
      )}

      {!loading && grouped.length > 0 && <TablePagination pagination={pagination} unit="nota" />}

      {scanOpen && (
        <div className="fixed inset-0 z-[200] bg-black/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#e0e0e0] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-black text-[#5f1340]">Scan nota</p>
                <p className="text-[11px] text-slate-500">Arahkan kamera ke barcode / QR nota</p>
              </div>
              <button type="button" onClick={() => setScanOpen(false)} aria-label="Tutup scanner" className="w-8 h-8 shrink-0 rounded-xl border border-[#e0e0e0] grid place-items-center cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4">
              {scanError && <p className="mb-2 text-xs font-bold text-red-600">{scanError}</p>}
              <div id={RECEIVE_SCANNER_ID} className="w-full overflow-hidden rounded-2xl bg-black min-h-[220px] max-h-[55dvh]" />
            </div>
          </div>
        </div>
      )}

      {sheet && (
        <QcSheet target={sheet.target} receive={sheet.receive} onClose={() => setSheet(null)} onSaved={done} />
      )}
      {historyItem && (
        <ItemHistoryModal item={historyItem} outletId={outletId} onClose={() => setHistoryItem(null)} />
      )}
      {directPin && (
        <PinVerifyModal
          outletId={outletId}
          mode="pin"
          title="PIN Penerima"
          description={`${directPin.service_name} (${directPin.order_no}) sudah di tahap ${directPin.item_work_status}. Masukkan PIN karyawan yang menerima.`}
          submitLabel="Terima"
          onCancel={() => setDirectPin(null)}
          onVerified={({ pin }) => doReceiveDirect(directPin, pin)}
        />
      )}
    </section>
  );
}
