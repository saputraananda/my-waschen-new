import React, { useMemo, useState } from 'react';
import axios from 'axios';
import { Search, RefreshCcw, ClipboardCheck, Truck } from 'lucide-react';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import { formatWibDateTime } from '../../../utils/wib.js';

/**
 * Stok outlet — model Warehouse Management System (AloraSuperApp/agent/WarehouseWaschen.md):
 *   Stok terkini = angka "Set" / SO terakhir + barang masuk sesudahnya.
 *   Outlet hanya "Set" sisa stok (tidak ada lagi input pemakaian).
 */

const ROLE_LABEL = {
  Frontliner: 'Frontliner',
  'Washing Staff': 'Tim Cuci',
  'Ironing Staff': 'Tim Setrika',
  'Packing Staff': 'Tim Packing',
  'Delivery Staff': 'Tim Delivery'
};

function fmtQty(n) {
  const v = parseFloat(n);
  if (Number.isNaN(v)) return '0';
  return v.toLocaleString('id-ID', { maximumFractionDigits: 2 });
}

const numCls = 'w-full px-3 py-2.5 border border-[#e0e0e0] rounded-xl text-sm font-black outline-none focus:border-[#5f1340] [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none';

/** Hitung fisik terakhir (Set outlet atau SO Management, mana yang paling baru). */
function lastCheckOf(r) {
  const list = [r.last_outlet && { ...r.last_outlet, kind: 'Set outlet' }, r.last_management && { ...r.last_management, kind: 'SO Management' }]
    .filter(Boolean)
    .sort((x, y) => String(y.at).localeCompare(String(x.at)));
  return list[0] || null;
}

function LastChecked({ row }) {
  const v = lastCheckOf(row);
  if (!v) return <span className="text-xs font-bold text-slate-300">Belum pernah</span>;
  return (
    <span className="block leading-tight">
      <span className="block text-[13px] font-bold text-slate-600 tabular-nums">{formatWibDateTime(v.at)}</span>
      <span className="mt-1 block text-[11px] font-semibold text-slate-400 truncate">{v.kind}{v.by ? ` · ${v.by}` : ''}</span>
    </span>
  );
}

function SetModal({ row, onClose, onDone }) {
  const { showAlert } = useAppDialog();
  const [qty, setQty] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const n = parseFloat(String(qty).replace(',', '.'));
  const valid = qty !== '' && Number.isFinite(n) && n >= 0;
  const diff = valid ? Math.round((n - (parseFloat(row.qty_sisa) || 0)) * 100) / 100 : 0;

  const submit = async () => {
    if (!valid) {
      await showAlert({ title: 'Sisa stok wajib', message: 'Isi sisa stok sekarang dengan angka (≥ 0)', type: 'warning' });
      return;
    }
    setSaving(true);
    try {
      const res = await axios.post('/api/inventory/stock/set', {
        outletId: row.outlet_id,
        itemId: row.item_id,
        qty: n,
        notes: notes.trim() || undefined
      });
      if (!res.data?.success) throw new Error(res.data?.message || 'Gagal');
      onDone();
      onClose();
    } catch (err) {
      await showAlert({ title: 'Gagal', message: err?.response?.data?.message || err.message, type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] bg-[#313030]/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={saving ? undefined : onClose}>
      <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-sm shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="p-4 border-b bg-[#f8f8f8]">
          <h3 className="text-sm font-black text-[#313030]">Set Sisa Stok</h3>
          <p className="text-[11px] text-slate-500 font-bold mt-0.5">
            {row.item_name} · stok sistem <span className="text-[#5f1340]">{fmtQty(row.qty_sisa)}</span> {row.unit_symbol || ''}
          </p>
        </div>
        <div className="p-4 space-y-3">
          <div>
            <label className="text-[10px] font-extrabold uppercase text-slate-500 block mb-1">Sisa stok sekarang ({row.unit_symbol || '-'})</label>
            <input type="number" step="0.01" min="0" inputMode="decimal" autoFocus value={qty}
              onChange={(e) => setQty(e.target.value)} placeholder="Hitung fisik, mis. 12" className={`${numCls} text-center`} />
            {valid && diff !== 0 && (
              <p className={`mt-1 text-[11px] font-bold ${diff < 0 ? 'text-slate-500' : 'text-amber-600'}`}>
                {diff < 0 ? 'Berkurang' : 'Bertambah'} {fmtQty(Math.abs(diff))} dari stok sistem
              </p>
            )}
          </div>
          <div>
            <label className="text-[10px] font-extrabold uppercase text-slate-500 block mb-1">Catatan (opsional)</label>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500}
              className="w-full px-3 py-2.5 border border-[#e0e0e0] rounded-xl text-xs font-medium outline-none focus:border-[#5f1340]" />
          </div>
          <p className="text-[11px] text-slate-400">Angka ini langsung menjadi stok terkini. Petugas & jam tercatat otomatis.</p>
        </div>
        <div className="p-4 border-t bg-[#f8f8f8] flex gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="flex-1 py-2.5 rounded-xl border text-xs font-black cursor-pointer">Batal</button>
          <button type="button" disabled={saving} onClick={submit}
            className="flex-1 py-2.5 rounded-xl bg-[#5f1340] text-white text-xs font-black cursor-pointer disabled:opacity-50">
            {saving ? 'Menyimpan…' : 'Simpan'}
          </button>
        </div>
      </div>
    </div>
  );
}

function SetButton({ onClick }) {
  return (
    <button type="button" onClick={onClick}
      className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#5f1340] text-white text-xs font-black cursor-pointer transition hover:bg-[#4a0d31] active:scale-95">
      <ClipboardCheck className="h-4 w-4" /> Set Stok
    </button>
  );
}

export default function StockDashboard({ stockRows, stockMeta, loading, activeOutletId, activeOutletName, onRefresh }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [setRow, setSetRow] = useState(null);

  const filtered = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return stockRows.filter((r) => {
      const matchQ = !q
        || String(r.item_name || '').toLowerCase().includes(q)
        || String(r.item_code || '').toLowerCase().includes(q);
      const matchRole = !roleFilter || String(r.owner_role || '').split(',').map((s) => s.trim()).includes(roleFilter);
      return matchQ && matchRole;
    });
  }, [stockRows, searchQuery, roleFilter]);

  if (!activeOutletId || activeOutletId === 'Semua') {
    return (
      <div className="bg-white border border-[#e0e0e0] rounded-3xl p-10 text-center text-sm text-slate-500 font-bold">
        Pilih outlet spesifik di header untuk melihat stok.
      </div>
    );
  }

  const initialLoading = loading && stockRows.length === 0;
  const transitCount = stockRows.filter((r) => (parseFloat(r.in_transit) || 0) > 0).length;

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="col-span-2 lg:col-span-1 bg-gradient-to-tr from-[#420a2c] to-[#5f1340] text-white rounded-2xl p-5 shadow-md">
          <span className="text-[10px] uppercase font-bold tracking-widest text-rose-200 block">Outlet Aktif</span>
          <span className="text-lg font-black block mt-2">{activeOutletName}</span>
        </div>
        <div className="bg-white border border-[#e0e0e0] rounded-2xl p-5 shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Total Item</span>
          <span className="text-2xl font-black text-[#313030] mt-1 block">{initialLoading ? '…' : (stockMeta.total || 0)}</span>
        </div>
        <div className="bg-white border border-[#e0e0e0] rounded-2xl p-5 shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
            <Truck className="h-3.5 w-3.5 text-sky-500" /> Dalam Pengiriman
          </span>
          <span className="text-2xl font-black mt-1 block text-sky-700">{initialLoading ? '…' : transitCount}</span>
        </div>
      </div>

      <div className="bg-white border border-[#e0e0e0] rounded-3xl p-5 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col xl:flex-row xl:items-center gap-3 justify-between min-w-0">
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3 w-full min-w-0">
            <div className="relative w-full sm:flex-1 sm:min-w-[14rem] xl:max-w-xs">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Cari nama item, mis. Hanger Uk 16"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-[#e0e0e0] rounded-xl text-xs font-bold outline-none focus:border-[#5f1340]"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="w-full sm:w-auto min-w-0 px-3 py-2 border border-[#e0e0e0] rounded-xl text-xs font-bold outline-none focus:border-[#5f1340] bg-white"
            >
              <option value="">Semua tim</option>
              {Object.entries(ROLE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className="flex gap-2 shrink-0 w-full xl:w-auto">
            <button
              type="button"
              onClick={onRefresh}
              className="flex-1 xl:flex-none justify-center whitespace-nowrap px-3 py-2 rounded-xl text-[11px] font-black bg-[#f8f8f8] text-slate-600 cursor-pointer flex items-center gap-1.5"
            >
              <RefreshCcw className="h-3.5 w-3.5" /> Refresh
            </button>
          </div>
        </div>

        {/* HP / tablet kecil: kartu */}
        <div className="md:hidden flex flex-col gap-2.5">
          {initialLoading ? (
            <div className="py-10 text-center text-slate-400 text-xs font-semibold">Memuat stok…</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-slate-400 text-xs font-semibold">Tidak ada item</div>
          ) : filtered.map((r) => {
            const transit = parseFloat(r.in_transit) || 0;
            return (
              <div key={r.stock_id} className="rounded-2xl border border-[#e0e0e0] bg-white p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 text-[15px] font-black text-[#313030] break-words">{r.item_name}</span>
                  <span className="shrink-0 text-right leading-none">
                    <span className="text-2xl font-black text-[#5f1340] tabular-nums">{fmtQty(r.qty_sisa)}</span>
                    <span className="ml-1 text-xs font-bold text-slate-400">{r.unit_symbol}</span>
                  </span>
                </div>
                {transit > 0 && (
                  <p className="mt-1.5 flex items-center gap-1 text-[11px] font-black text-sky-700">
                    <Truck className="h-3.5 w-3.5" /> +{fmtQty(transit)} {r.unit_symbol} dalam pengiriman
                  </p>
                )}
                <div className="mt-3 flex items-center justify-between gap-3">
                  <LastChecked row={r} />
                  <SetButton onClick={() => setSetRow(r)} />
                </div>
              </div>
            );
          })}
        </div>

        <div className="hidden md:block overflow-x-auto rounded-2xl border border-[#e0e0e0]">
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr className="bg-[#f8f8f8] text-slate-500 font-extrabold uppercase tracking-wider text-[11px] border-b border-[#e0e0e0]">
                <th className="py-3.5 px-4 text-center w-[7%]">No</th>
                <th className="py-3.5 px-4 text-left w-[33%]">Item</th>
                <th className="py-3.5 px-4 text-center w-[20%]">Stok</th>
                <th className="py-3.5 px-4 text-center w-[24%]">Terakhir Dicek</th>
                <th className="py-3.5 px-4 text-center w-[16%]">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e0e0e0]/70">
              {loading && filtered.length === 0 ? (
                <tr><td colSpan={5} className="py-10 text-center text-sm text-slate-400">Memuat stok…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={5} className="py-10 text-center text-sm text-slate-400">Tidak ada item</td></tr>
              ) : filtered.map((r, i) => {
                const transit = parseFloat(r.in_transit) || 0;
                return (
                  <tr key={r.stock_id} className="align-middle hover:bg-[#fbf7f9] transition-colors">
                    <td className="py-4 px-4 text-center text-sm font-bold text-slate-400 tabular-nums">{i + 1}</td>
                    <td className="py-4 px-4 text-base font-black text-[#313030] break-words">{r.item_name}</td>
                    <td className="py-4 px-4 text-center">
                      {/* Angka rata kanan + satuan rata kiri di lebar tetap → koma & satuan sejajar antar baris */}
                      <div className="mx-auto grid w-[130px] grid-cols-[1fr_60px] items-baseline gap-1.5">
                        <span className="text-right text-2xl font-black leading-none text-[#5f1340] tabular-nums">{fmtQty(r.qty_sisa)}</span>
                        <span className="text-left text-sm font-bold leading-none text-slate-400 truncate">{r.unit_symbol || ''}</span>
                      </div>
                      {transit > 0 && (
                        <span className="mt-0.5 flex items-center justify-center gap-1 text-[11px] font-black text-sky-700">
                          <Truck className="h-3.5 w-3.5" /> +{fmtQty(transit)} dikirim
                        </span>
                      )}
                    </td>
                    <td className="py-4 px-4 text-center"><LastChecked row={r} /></td>
                    <td className="py-4 px-4 text-center whitespace-nowrap"><SetButton onClick={() => setSetRow(r)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {setRow && <SetModal row={setRow} onClose={() => setSetRow(null)} onDone={onRefresh} />}
    </>
  );
}
