import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { PackageCheck, Camera, Check, X, Image as ImageIcon, RefreshCcw, Truck } from 'lucide-react';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import { formatWibDateTime } from '../../../utils/wib.js';
import { getSocket } from '../../../utils/socket.js';

const STATUS = [
  { key: 'Dikirim', label: 'Menunggu' },
  { key: 'Diterima', label: 'Diterima' },
  { key: 'Ditolak', label: 'Ditolak' }
];

const fmtQty = (n) => (parseFloat(n) || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });
const parseQty = (v) => parseFloat(String(v ?? '').replace(',', '.')) || 0;
const cleanQty = (v) => String(v ?? '').replace(/[^\d.,]/g, '');
const errMsg = (err) => err?.response?.data?.message || err.message;
const isPetty = (r) => r.source === 'petty_cash';
/** Kunci aksi: id kiriman Warehouse, atau "pc-<id>" untuk petty cash yang belum diproses */
const keyOf = (r) => r.key || String(r.id);
const refOf = (r) => (isPetty(r) ? `Petty Cash #${r.source_id}` : r.transfer_no);
const sentLabel = (r) => (isPetty(r) ? 'dibeli' : 'dikirim');

/**
 * Barang Masuk outlet → Approve penerimaan (petugas, jam, qty, foto).
 *   Distribusi Warehouse Alora: stok outlet + qty diterima, stok Warehouse − qty dikirim.
 *   Petty cash Disetujui ber-item: stok outlet + qty diterima.
 * Realtime: muat ulang saat ada kiriman baru / petty cash disetujui (socket).
 */
export default function IncomingGoods({ activeOutletId, activeOutletName, onPendingChange, onReceived }) {
  const { showAlert } = useAppDialog();
  const [status, setStatus] = useState('Dikirim');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [receive, setReceive] = useState(null);
  const [reject, setReject] = useState(null);
  const hasOutlet = activeOutletId && activeOutletId !== 'Semua';

  const load = useCallback(async (quiet = false) => {
    if (!hasOutlet) { setRows([]); return; }
    if (!quiet) setLoading(true);
    try {
      const res = await axios.get('/api/inventory/incoming', { params: { outlet_id: activeOutletId, status } });
      setRows(res.data?.data || []);
      onPendingChange?.(res.data?.pending || 0);
    } catch (err) {
      if (!quiet) await showAlert({ title: 'Gagal Muat', message: errMsg(err), type: 'error' });
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [hasOutlet, activeOutletId, status, onPendingChange, showAlert]);

  useEffect(() => { load(); }, [load]);

  // Realtime: kiriman baru / dibatalkan Warehouse, petty cash disetujui, diproses layar lain
  useEffect(() => {
    if (!hasOutlet) return undefined;
    const socket = getSocket();
    const onChange = (p) => {
      if (p?.outletId && String(p.outletId) !== String(activeOutletId)) return;
      load(true);
    };
    socket.on('stock:updated', onChange);
    socket.on('petty-cash:updated', onChange);
    return () => {
      socket.off('stock:updated', onChange);
      socket.off('petty-cash:updated', onChange);
    };
  }, [hasOutlet, activeOutletId, load]);

  const done = async (message) => {
    setReceive(null);
    setReject(null);
    await showAlert({ title: 'Berhasil', message, type: 'success' });
    load();
    onReceived?.();
  };

  if (!hasOutlet) {
    return (
      <div className="bg-white border border-[#e0e0e0] rounded-3xl p-10 text-center text-sm font-bold text-slate-400">
        Pilih outlet dulu untuk melihat barang masuk.
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#e0e0e0] rounded-3xl shadow-xs overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-4 border-b border-[#eeeeee]">
        <div className="inline-flex bg-[#f8f8f8] border border-[#e0e0e0] p-1 rounded-2xl">
          {STATUS.map((s) => (
            <button key={s.key} type="button" onClick={() => setStatus(s.key)}
              className={`px-3.5 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer ${
                status === s.key ? 'bg-[#5f1340] text-white shadow-xs' : 'text-slate-500 hover:text-[#313030]'}`}>
              {s.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => load()} title="Muat ulang"
          className="ml-auto h-9 w-9 grid place-items-center rounded-xl border border-[#e0e0e0] text-slate-500 hover:text-[#5f1340] cursor-pointer">
          <RefreshCcw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {loading && !rows.length ? (
        <div className="py-14 text-center text-xs font-bold text-slate-400">Memuat…</div>
      ) : rows.length === 0 ? (
        <div className="py-14 flex flex-col items-center gap-2 text-slate-400">
          <Truck className="h-8 w-8" />
          <p className="text-xs font-bold">
            {status === 'Dikirim' ? `Tidak ada kiriman untuk ${activeOutletName}` : 'Belum ada data'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 p-4">
          {rows.map((r) => <IncomingCard key={keyOf(r)} r={r} onReceive={setReceive} onReject={setReject} />)}
        </div>
      )}

      {receive && (
        <ReceiveModal row={receive} outletId={activeOutletId} onClose={() => setReceive(null)} onDone={done}
          onError={(m) => showAlert({ title: 'Gagal', message: m, type: 'error' })} />
      )}
      {reject && (
        <RejectModal row={reject} outletId={activeOutletId} onClose={() => setReject(null)} onDone={done}
          onError={(m) => showAlert({ title: 'Gagal', message: m, type: 'error' })} />
      )}
    </div>
  );
}

function IncomingCard({ r, onReceive, onReject }) {
  const diff = r.qty_received == null ? 0 : Math.round((r.qty_received - r.qty_expected) * 100) / 100;
  return (
    <div className="border border-[#e0e0e0] rounded-2xl p-4 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-black text-[#313030] truncate">{r.item_name}</p>
          <p className="text-[11px] font-bold text-slate-400">{refOf(r)} · {formatWibDateTime(r.created_at)}</p>
          <span className={`mt-1 inline-block rounded-md px-1.5 py-0.5 text-[10px] font-black ${
            isPetty(r) ? 'bg-amber-50 text-amber-700' : 'bg-sky-50 text-sky-700'}`}>
            {isPetty(r) ? `Petty Cash${r.cashier_name ? ` · ${r.cashier_name}` : ''}` : 'Warehouse Alora'}
          </span>
        </div>
        <span className="shrink-0 text-right">
          <span className="block text-lg font-black text-[#5f1340] tabular-nums leading-none">{fmtQty(r.qty_expected)}</span>
          <span className="text-[10px] font-bold text-slate-400">{r.unit} {sentLabel(r)}</span>
        </span>
      </div>
      {(r.transfer_notes || r.petty_description) && (
        <p className="text-[11px] text-slate-500 bg-[#f8f8f8] rounded-xl px-3 py-2">{r.transfer_notes || r.petty_description}</p>
      )}

      {r.status === 'Dikirim' ? (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => onReject(r)}
            className="h-10 rounded-xl border border-[#e0e0e0] text-xs font-black text-slate-600 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 inline-flex items-center justify-center gap-1 cursor-pointer">
            <X className="h-4 w-4" /> Tolak
          </button>
          <button type="button" onClick={() => onReceive(r)}
            className="h-10 rounded-xl bg-[#5f1340] text-xs font-black text-white hover:bg-[#4a0d31] inline-flex items-center justify-center gap-1 cursor-pointer">
            <Check className="h-4 w-4" /> Terima
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border-t border-[#eeeeee] pt-3">
          <div className="min-w-0">
            {r.status === 'Diterima' ? (
              <p className="text-xs font-black text-emerald-700">
                Diterima {fmtQty(r.qty_received)} {r.unit}
                {diff !== 0 && <span className="text-amber-600"> (selisih {diff > 0 ? '+' : ''}{fmtQty(diff)})</span>}
              </p>
            ) : (
              <p className="text-xs font-black text-rose-600">Ditolak</p>
            )}
            <p className="text-[11px] font-bold text-slate-400 truncate">
              {r.received_by_name || '—'} · {formatWibDateTime(r.received_at)}
            </p>
            {r.notes && <p className="text-[11px] text-slate-500">{r.notes}</p>}
          </div>
          {r.photo_url && (
            <a href={r.photo_url} target="_blank" rel="noreferrer" title="Lihat foto"
              className="h-9 w-9 shrink-0 grid place-items-center rounded-xl border border-[#e0e0e0] text-slate-500 hover:text-[#5f1340]">
              <ImageIcon className="h-4 w-4" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function ModalShell({ title, subtitle, onClose, busy, children, footer }) {
  return (
    <div className="fixed inset-0 z-[100] bg-[#313030]/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={busy ? undefined : onClose}>
      <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-sm shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}>
        <div className="p-4 border-b bg-[#f8f8f8]">
          <h3 className="text-sm font-black text-[#313030]">{title}</h3>
          <p className="text-[11px] text-slate-500 font-bold truncate">{subtitle}</p>
        </div>
        <div className="p-4 space-y-3 overflow-y-auto">{children}</div>
        <div className="p-4 border-t flex gap-2">{footer}</div>
      </div>
    </div>
  );
}

const inputCls = 'w-full border border-[#e0e0e0] rounded-xl px-3 py-2.5 text-sm font-bold outline-none focus:border-[#5f1340]';
const labelCls = 'text-[11px] font-black text-slate-500 uppercase';

function ReceiveModal({ row, outletId, onClose, onDone, onError }) {
  const [qty, setQty] = useState(String(row.qty_expected).replace('.', ','));
  const [notes, setNotes] = useState('');
  const [photo, setPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const preview = useMemo(() => (photo ? URL.createObjectURL(photo) : null), [photo]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const q = parseQty(qty);
  const diff = Math.round((q - row.qty_expected) * 100) / 100;

  const submit = async () => {
    if (!(q > 0)) return onError('Qty diterima harus lebih dari 0 (pakai Tolak bila barang tidak datang)');
    if (!photo) return onError('Foto barang wajib dilampirkan');
    if (diff && !notes.trim()) return onError(`Qty berbeda dari ${isPetty(row) ? 'petty cash' : 'kiriman'} — isi catatan`);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('outlet_id', String(outletId));
      fd.append('qty_received', String(q));
      if (notes.trim()) fd.append('notes', notes.trim());
      fd.append('photo', photo);
      const res = await axios.post(`/api/inventory/incoming/${keyOf(row)}/receive`, fd);
      onDone(res.data?.message || 'Barang diterima');
    } catch (err) {
      onError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Terima Barang" subtitle={`${row.item_name} · ${refOf(row)}`} onClose={onClose} busy={busy}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy}
          className="flex-1 h-11 rounded-xl border border-[#e0e0e0] text-xs font-black text-slate-600 cursor-pointer">Batal</button>
        <button type="button" onClick={submit} disabled={busy}
          className="flex-1 h-11 rounded-xl bg-[#5f1340] text-xs font-black text-white disabled:opacity-60 cursor-pointer inline-flex items-center justify-center gap-1.5">
          <PackageCheck className="h-4 w-4" /> {busy ? 'Menyimpan…' : 'Konfirmasi Terima'}
        </button>
      </>}>
      <div className="bg-[#f8f8f8] rounded-xl px-3 py-2.5 flex justify-between text-xs font-bold">
        <span className="text-slate-500">{isPetty(row) ? 'Dibeli (petty cash)' : 'Dikirim Warehouse'}</span>
        <span className="text-[#313030]">{fmtQty(row.qty_expected)} {row.unit}</span>
      </div>
      <div className="space-y-1">
        <label className={labelCls}>Qty diterima ({row.unit}) *</label>
        <input value={qty} onChange={(e) => setQty(cleanQty(e.target.value))} inputMode="decimal" className={inputCls} />
        {diff !== 0 && q > 0 && (
          <p className="text-[11px] font-bold text-amber-600">
            {diff > 0 ? 'Lebih' : 'Kurang'} {fmtQty(Math.abs(diff))} {row.unit} dari {isPetty(row) ? 'pembelian' : 'kiriman'} — wajib isi catatan
          </p>
        )}
      </div>
      <div className="space-y-1">
        <label className={labelCls}>Catatan {diff !== 0 ? '*' : ''}</label>
        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500}
          placeholder="Mis. 1 pack rusak" className={`${inputCls} resize-none font-medium`} />
      </div>
      <div className="space-y-1">
        <label className={labelCls}>Foto barang *</label>
        <label className={`flex items-center gap-3 rounded-xl border border-dashed px-3 py-3 cursor-pointer ${photo ? 'border-emerald-300 bg-emerald-50/50' : 'border-[#d0d0d0]'}`}>
          {preview
            ? <img src={preview} alt="Pratinjau" className="h-14 w-14 rounded-lg object-cover" />
            : <span className="h-14 w-14 grid place-items-center rounded-lg bg-[#f8f8f8] text-slate-400"><Camera className="h-6 w-6" /></span>}
          <span className="text-xs font-bold text-slate-500 min-w-0 truncate">{photo ? photo.name : 'Ambil / pilih foto'}</span>
          <input type="file" accept="image/*" capture="environment" className="hidden"
            onChange={(e) => setPhoto(e.target.files?.[0] || null)} />
        </label>
      </div>
      <p className="text-[11px] text-slate-400">Penerima & jam tercatat otomatis. Stok outlet bertambah sesuai qty diterima.</p>
    </ModalShell>
  );
}

function RejectModal({ row, outletId, onClose, onDone, onError }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!reason.trim()) return onError('Alasan penolakan wajib diisi');
    setBusy(true);
    try {
      const res = await axios.post(`/api/inventory/incoming/${keyOf(row)}/reject`, { outlet_id: outletId, reason: reason.trim() });
      onDone(res.data?.message || 'Kiriman ditolak');
    } catch (err) {
      onError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalShell title={isPetty(row) ? 'Tolak Barang' : 'Tolak Kiriman'} subtitle={`${row.item_name} · ${refOf(row)}`} onClose={onClose} busy={busy}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy}
          className="flex-1 h-11 rounded-xl border border-[#e0e0e0] text-xs font-black text-slate-600 cursor-pointer">Batal</button>
        <button type="button" onClick={submit} disabled={busy}
          className="flex-1 h-11 rounded-xl bg-rose-600 text-xs font-black text-white disabled:opacity-60 cursor-pointer">
          {busy ? 'Menyimpan…' : 'Tolak'}
        </button>
      </>}>
      <p className="text-xs text-slate-500">
        Stok outlet tidak berubah.{isPetty(row) ? '' : ' Barang dianggap kembali ke Warehouse.'}
      </p>
      <div className="space-y-1">
        <label className={labelCls}>Alasan *</label>
        <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus
          placeholder="Mis. barang tidak datang / rusak semua" className={`${inputCls} resize-none font-medium`} />
      </div>
    </ModalShell>
  );
}
