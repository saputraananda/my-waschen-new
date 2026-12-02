import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Search, RefreshCw, Clock, CheckCircle2, XCircle, FileText, Loader2, History } from 'lucide-react';
import { useNetworkRestored } from '../../../hooks/useNetworkRestored.js';

const STATUS_STYLE = {
  Pengajuan: { cls: 'bg-amber-50 text-amber-800 border-amber-200', Icon: Clock, label: 'Menunggu ACC' },
  Disetujui: { cls: 'bg-emerald-50 text-emerald-800 border-emerald-200', Icon: CheckCircle2, label: 'Disetujui' },
  Ditolak: { cls: 'bg-rose-50 text-rose-700 border-rose-200', Icon: XCircle, label: 'Ditolak' }
};

const fmtIDR = (v) => `Rp ${(Number(v) || 0).toLocaleString('id-ID')}`;
const fmtDateTime = (v) => (v
  ? new Date(v).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '-');

function StatusBadge({ status }) {
  const s = STATUS_STYLE[status] || { cls: 'bg-slate-50 text-slate-600 border-slate-200', Icon: Clock, label: status || '-' };
  const { Icon } = s;
  return (
    <span className={`inline-flex items-center gap-1 border rounded-full px-2.5 py-1 text-[10px] font-black whitespace-nowrap ${s.cls}`}>
      <Icon className="h-3 w-3" />
      {s.label}
    </span>
  );
}

/**
 * Riwayat pengajuan deposit (Kompensasi / Partnership / KOL) outlet aktif beserta statusnya:
 * Menunggu ACC → Disetujui (saldo masuk) / Ditolak (dengan alasan) oleh admin di Alora SuperApp.
 */
export default function DepositHistory() {
  const outletId = localStorage.getItem('activeOutletId') || '';
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('Semua');
  const [search, setSearch] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    axios.get('/api/memberships/deposit-requests', { params: { outlet_id: outletId || undefined } })
      .then((res) => setRows(res.data?.data || []))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, [outletId]);

  useEffect(() => { load(); }, [load]);
  useNetworkRestored(load);

  const counts = useMemo(() => {
    const c = { Semua: rows.length, Pengajuan: 0, Disetujui: 0, Ditolak: 0 };
    rows.forEach((r) => { if (c[r.status] !== undefined) c[r.status] += 1; });
    return c;
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => (statusFilter === 'Semua' || r.status === statusFilter)
      && (!q || [r.customer_name, r.customer_phone, r.category, r.reason, r.requested_by_name,
        ...(r.ref_transactions || []).map((x) => x.order_no)]
        .some((v) => String(v || '').toLowerCase().includes(q))));
  }, [rows, statusFilter, search]);

  return (
    <div className="bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-5 shadow-xs flex flex-col gap-4 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-black text-[#313030] flex items-center gap-2">
            <History className="h-5 w-5 text-[#5f1340] shrink-0" />
            Riwayat Pengajuan Deposit
          </h2>
          <p className="text-[11px] font-semibold text-slate-500">
            Pengajuan outlet ini. Saldo masuk setelah disetujui admin di Alora SuperApp.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="self-start sm:self-auto inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-[#e0e0e0] bg-[#f8f8f8] text-[11px] font-black text-slate-600 hover:bg-slate-100 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Muat ulang
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div className="relative sm:col-span-2">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari customer, kategori, alasan, nota..."
            className="w-full h-10 pl-9 pr-3 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl text-xs font-semibold outline-none focus:border-[#5f1340]"
          />
        </div>
        <select
          aria-label="Status pengajuan"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-10 px-3 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl text-xs font-bold text-[#313030] outline-none focus:border-[#5f1340] cursor-pointer"
        >
          <option value="Semua">Semua status ({counts.Semua})</option>
          <option value="Pengajuan">Menunggu ACC ({counts.Pengajuan})</option>
          <option value="Disetujui">Disetujui ({counts.Disetujui})</option>
          <option value="Ditolak">Ditolak ({counts.Ditolak})</option>
        </select>
      </div>

      {loading && rows.length === 0 ? (
        <div className="py-12 flex justify-center text-slate-400"><Loader2 className="h-5 w-5 animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <p className="py-12 text-center text-xs font-semibold text-slate-400">
          {rows.length === 0 ? 'Belum ada pengajuan deposit dari outlet ini.' : 'Tidak ada pengajuan yang cocok.'}
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {filtered.map((r) => (
            <div key={r.id} className="border border-[#e0e0e0] rounded-2xl p-4 flex flex-col gap-2.5 min-w-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-black text-sm text-[#313030] truncate">{r.customer_name || '-'}</p>
                  <p className="text-[11px] font-semibold text-slate-500 truncate">{r.customer_phone || '-'}</p>
                </div>
                <StatusBadge status={r.status} />
              </div>

              <div className="flex items-center justify-between gap-2 bg-[#f8f8f8] rounded-xl px-3 py-2">
                <span className="text-[11px] font-black text-[#5f1340] uppercase tracking-wider">{r.category}</span>
                <span className="text-sm font-black text-[#313030] tabular-nums">{fmtIDR(r.amount)}</span>
              </div>

              {r.reason && (
                <p className="text-[11px] text-slate-600 leading-relaxed break-words">
                  <span className="font-black text-slate-500">Alasan: </span>{r.reason}
                </p>
              )}

              {(r.ref_transactions || []).length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {r.ref_transactions.map((x) => (
                    <span key={x.order_no || x.id} className="inline-flex items-center gap-1 bg-sky-50 border border-sky-200 text-sky-800 rounded-lg px-2 py-0.5 text-[10px] font-bold">
                      <FileText className="h-3 w-3" />{x.order_no}
                    </span>
                  ))}
                </div>
              )}

              {r.status === 'Ditolak' && r.rejected_reason && (
                <p className="text-[11px] bg-rose-50 border border-rose-200 text-rose-800 rounded-xl px-3 py-2 break-words">
                  <span className="font-black">Alasan ditolak: </span>{r.rejected_reason}
                </p>
              )}

              <div className="text-[10px] font-semibold text-slate-400 flex flex-wrap gap-x-3 gap-y-0.5 pt-1 border-t border-dashed border-[#e0e0e0]">
                <span>Diajukan {fmtDateTime(r.created_at)}{r.requested_by_name ? ` · ${r.requested_by_name}` : ''}</span>
                {r.status !== 'Pengajuan' && (
                  <span>
                    {r.status === 'Ditolak' ? 'Ditolak' : 'Disetujui'} {fmtDateTime(r.reviewed_at)}
                    {r.reviewed_by_name ? ` · ${r.reviewed_by_name}` : ''}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
