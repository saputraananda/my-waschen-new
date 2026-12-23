import React, { useMemo, useState } from 'react';
import axios from 'axios';
import { Search, AlertTriangle, RefreshCcw, SlidersHorizontal, ClipboardCheck, Truck } from 'lucide-react';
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

function ownerLabel(value) {
  if (!value) return '';
  return String(value).split(',').map((part) => ROLE_LABEL[part.trim()] || part.trim()).join(', ');
}

function fmtQty(n) {
  const v = parseFloat(n);
  if (Number.isNaN(v)) return '0';
  return v.toLocaleString('id-ID', { maximumFractionDigits: 2 });
}

const numCls = 'w-full px-3 py-2.5 border border-[#e0e0e0] rounded-xl text-sm font-black outline-none focus:border-[#5f1340] [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none';

function LastCount({ value, unit }) {
  if (!value) return <span className="text-slate-300">–</span>;
  return (
    <span className="block leading-tight">
      <span className="font-black text-[#313030]">{fmtQty(value.qty)}</span>
      <span className="text-slate-400"> {unit || ''}</span>
      <span className="block text-[10px] font-semibold text-slate-400">
        {formatWibDateTime(value.at)}{value.by ? ` · ${value.by}` : ''}
      </span>
    </span>
  );
}

function ThresholdModal({ row, onClose, onDone }) {
  const { showAlert } = useAppDialog();
  const [minStock, setMinStock] = useState(String(row.min_stock ?? 0));
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      const res = await axios.put(`/api/inventory/stock/${row.stock_id}`, { minStock: parseFloat(minStock) || 0 });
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
    <div className="fixed inset-0 z-[100] bg-[#313030]/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-3xl border w-full max-w-sm shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="p-4 border-b bg-[#f8f8f8]">
          <h3 className="text-sm font-black">Min Stock</h3>
          <p className="text-[11px] text-slate-500 font-bold">{row.item_name}</p>
        </div>
        <div className="p-4">
          <label className="text-[10px] font-extrabold uppercase block mb-1">Peringatan bila stok di bawah</label>
          <input type="number" step="0.01" min="0" value={minStock} onChange={(e) => setMinStock(e.target.value)} className={numCls} />
        </div>
        <div className="p-4 border-t bg-[#f8f8f8] flex gap-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border text-xs font-black cursor-pointer">Batal</button>
          <button type="button" disabled={saving} onClick={submit} className="flex-1 py-2.5 rounded-xl bg-[#5f1340] text-white text-xs font-black cursor-pointer disabled:opacity-50">
            Simpan
          </button>
        </div>
      </div>
    </div>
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
      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#5f1340] text-white text-[11px] font-black cursor-pointer hover:bg-[#4a0d31]">
      <ClipboardCheck className="h-3.5 w-3.5" /> Set
    </button>
  );
}

export default function StockDashboard({ stockRows, stockMeta, loading, activeOutletId, activeOutletName, onRefresh }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterLow, setFilterLow] = useState(false);
  const [roleFilter, setRoleFilter] = useState('');
  const [thRow, setThRow] = useState(null);
  const [setRow, setSetRow] = useState(null);

  const filtered = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return stockRows.filter((r) => {
      const matchQ = !q
        || String(r.item_name || '').toLowerCase().includes(q)
        || String(r.item_code || '').toLowerCase().includes(q);
      const matchLow = !filterLow || Number(r.is_low_stock) === 1;
      const matchRole = !roleFilter || String(r.owner_role || '').split(',').map((s) => s.trim()).includes(roleFilter);
      return matchQ && matchLow && matchRole;
    });
  }, [stockRows, searchQuery, filterLow, roleFilter]);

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
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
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
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" /> Di Bawah Min
          </span>
          <span className={`text-2xl font-black mt-1 block ${(stockMeta.lowStockCount || 0) > 0 ? 'text-amber-600' : 'text-emerald-700'}`}>
            {initialLoading ? '…' : (stockMeta.lowStockCount || 0)}
          </span>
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
                placeholder="Contoh : Hanger Uk 16 / HRG-001"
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
              onClick={() => setFilterLow((v) => !v)}
              className={`flex-1 xl:flex-none justify-center whitespace-nowrap px-3 py-2 rounded-xl text-[11px] font-black cursor-pointer flex items-center gap-1.5 ${
                filterLow ? 'bg-amber-500 text-white' : 'bg-[#f8f8f8] text-slate-600'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" /> Low Stock
            </button>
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
        <div className="md:hidden flex flex-col gap-3">
          {initialLoading ? (
            <div className="py-10 text-center text-slate-400 text-xs font-semibold">Memuat stok…</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-slate-400 text-xs font-semibold">Tidak ada item</div>
          ) : filtered.map((r) => {
            const low = Number(r.is_low_stock) === 1;
            return (
              <div key={r.stock_id} className={`border rounded-2xl p-3.5 ${low ? 'border-amber-300 bg-amber-50/40' : 'border-[#e0e0e0] bg-white'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-black text-[#313030] text-xs block break-words">{r.item_name}</span>
                    <span className="text-[10px] text-slate-400 font-bold">{r.item_code}{r.owner_role ? ` · ${ownerLabel(r.owner_role)}` : ''}</span>
                  </div>
                  <span className="shrink-0 text-right">
                    <span className={`block text-lg font-black leading-none ${low ? 'text-amber-700' : 'text-[#5f1340]'}`}>{fmtQty(r.qty_sisa)}</span>
                    <span className="text-[10px] font-bold text-slate-400">{r.unit_symbol} · min {fmtQty(r.min_stock)}</span>
                  </span>
                </div>
                {(parseFloat(r.in_transit) || 0) > 0 && (
                  <p className="mt-2 text-[10px] font-black text-sky-700">+{fmtQty(r.in_transit)} {r.unit_symbol} dalam pengiriman</p>
                )}
                <div className="grid grid-cols-2 gap-2 mt-3 text-[11px]">
                  <div className="bg-[#f8f8f8] rounded-xl px-2.5 py-2">
                    <span className="text-[9px] font-bold text-slate-400 uppercase block">Set Outlet</span>
                    <LastCount value={r.last_outlet} unit={r.unit_symbol} />
                  </div>
                  <div className="bg-[#f8f8f8] rounded-xl px-2.5 py-2">
                    <span className="text-[9px] font-bold text-slate-400 uppercase block">SO Management</span>
                    <LastCount value={r.last_management} unit={r.unit_symbol} />
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button type="button" title="Min stock" onClick={() => setThRow(r)}
                    className="shrink-0 inline-flex p-2 rounded-lg bg-slate-100 text-slate-600 cursor-pointer">
                    <SlidersHorizontal className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => setSetRow(r)}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[#5f1340] text-white text-xs font-black cursor-pointer">
                    <ClipboardCheck className="h-4 w-4" /> Set Sisa Stok
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-[#f8f8f8] text-slate-400 font-extrabold uppercase text-[10px] border-b">
                <th className="py-3 px-3 text-left">Item</th>
                <th className="py-3 px-3 text-center">Stok</th>
                <th className="py-3 px-3 text-center">Min</th>
                <th className="py-3 px-3 text-center">Set Outlet Terakhir</th>
                <th className="py-3 px-3 text-center">SO Management Terakhir</th>
                <th className="py-3 px-3 text-center">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e0e0e0]/70 font-semibold">
              {loading && filtered.length === 0 ? (
                <tr><td colSpan={6} className="py-10 text-center text-slate-400">Memuat stok…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={6} className="py-10 text-center text-slate-400">Tidak ada item</td></tr>
              ) : filtered.map((r) => {
                const low = Number(r.is_low_stock) === 1;
                return (
                  <tr key={r.stock_id} className={`hover:bg-[#f8f8f8] ${low ? 'bg-amber-50/40' : ''}`}>
                    <td className="py-3 px-3">
                      <span className="font-black text-[#313030] block">{r.item_name}</span>
                      <span className="text-[10px] text-slate-400 font-bold">
                        {r.item_code}{r.owner_role ? ` · ${ownerLabel(r.owner_role)}` : ''}
                      </span>
                      {low && (
                        <span className="inline-flex items-center gap-1 mt-1 text-[9px] font-black text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded-md">
                          <AlertTriangle className="h-3 w-3" /> Di bawah min
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-center">
                      <span className={`block text-sm font-black ${low ? 'text-amber-700' : 'text-[#5f1340]'}`}>{fmtQty(r.qty_sisa)}</span>
                      <span className="text-[10px] text-slate-400">{r.unit_symbol || ''}</span>
                      {(parseFloat(r.in_transit) || 0) > 0 && (
                        <span className="block text-[10px] font-black text-sky-700">+{fmtQty(r.in_transit)} dikirim</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-center">{fmtQty(r.min_stock)}</td>
                    <td className="py-3 px-3 text-center"><LastCount value={r.last_outlet} unit={r.unit_symbol} /></td>
                    <td className="py-3 px-3 text-center"><LastCount value={r.last_management} unit={r.unit_symbol} /></td>
                    <td className="py-3 px-3 text-center whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <SetButton onClick={() => setSetRow(r)} />
                        <button type="button" title="Min stock" onClick={() => setThRow(r)}
                          className="inline-flex p-1.5 rounded-lg bg-slate-100 text-slate-600 cursor-pointer hover:bg-slate-200">
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {setRow && <SetModal row={setRow} onClose={() => setSetRow(null)} onDone={onRefresh} />}
      {thRow && <ThresholdModal row={thRow} onClose={() => setThRow(null)} onDone={onRefresh} />}
    </>
  );
}
