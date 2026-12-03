import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Search, RefreshCw, Clock, CheckCircle2, XCircle, FileText, Loader2, History, Pencil, Trash2, X, Save } from 'lucide-react';
import { useNetworkRestored } from '../../../hooks/useNetworkRestored.js';
import DateModeFilter from '../../../components/DateModeFilter.jsx';
import { getCutoffMonthKey, getCutoffRangeForMonth, formatDateKeyId } from '../../../utils/dateCutoffFilter.js';
import { useRememberedState } from '../../../hooks/usePageMemory.js';
import { formatRupiah, parseRupiah } from '../../../utils/FormatRupiah.js';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import { todayWibISO, toWibDateKey } from '../../../utils/wib.js';

const authCfg = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` } });

const STATUS_STYLE = {
  Pengajuan: { cls: 'bg-amber-50 text-amber-800 border-amber-200', Icon: Clock, label: 'Menunggu ACC' },
  Disetujui: { cls: 'bg-emerald-50 text-emerald-800 border-emerald-200', Icon: CheckCircle2, label: 'Disetujui' },
  Ditolak: { cls: 'bg-rose-50 text-rose-700 border-rose-200', Icon: XCircle, label: 'Ditolak' }
};

/** "ANANDA PRATHAMA" → "Ananda Prathama" */
const fmtName = (v) => String(v || '').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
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

/** Ubah pengajuan yang masih menunggu ACC: paket, nominal, alasan, nota referensi. */
function EditRequestModal({ row, outletId, onClose, onSaved, showAlert }) {
  const [packages, setPackages] = useState([]);
  const [packageId, setPackageId] = useState(String(row.package_id || ''));
  const [amount, setAmount] = useState(formatRupiah(row.amount));
  const [reason, setReason] = useState(row.reason || '');
  const [entryDate, setEntryDate] = useState(toWibDateKey(row.created_at) || todayWibISO());
  const [refs, setRefs] = useState(row.ref_transactions || []);
  const [notaSearch, setNotaSearch] = useState('');
  const [notaResults, setNotaResults] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    axios.get('/api/memberships/packages', { params: { outlet_id: outletId || undefined } })
      .then((res) => setPackages((res.data?.data || []).filter((pk) => pk.package_kind === 'Deposit' && Number(pk.is_paid_deposit) !== 1)))
      .catch(() => setPackages([]));
  }, [outletId]);

  useEffect(() => {
    const q = notaSearch.trim();
    if (q.length < 3) { setNotaResults([]); return undefined; }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      axios.get('/api/memberships/nota-search', { signal: ctrl.signal, params: { q } })
        .then((res) => setNotaResults(res.data?.data || []))
        .catch(() => {});
    }, 300);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [notaSearch]);

  const amountNum = parseRupiah(amount);
  const canSave = amountNum > 0 && reason.trim() && entryDate && entryDate <= todayWibISO() && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const res = await axios.patch(`/api/memberships/deposit-requests/${row.id}`, {
        packageId: packageId || undefined,
        amount: amountNum,
        reason: reason.trim(),
        requestDate: entryDate,
        refTransactions: refs.map((r) => ({ id: r.id, order_no: r.order_no }))
      }, authCfg());
      showAlert({ title: 'Tersimpan', message: res.data?.message || 'Pengajuan diperbarui', type: 'success' });
      onSaved();
    } catch (err) {
      showAlert({ title: 'Gagal', message: err.response?.data?.message || 'Gagal mengubah pengajuan', type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const INPUT = 'w-full h-11 px-3 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl text-xs font-bold text-[#313030] outline-none focus:border-[#5f1340]';

  return (
    <div className="fixed inset-0 z-[120] bg-slate-900/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => !saving && onClose()}>
      <div onClick={(e) => e.stopPropagation()} className="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl shadow-xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[#eee]">
          <div className="min-w-0">
            <h3 className="font-black text-[#313030] text-sm">Ubah Pengajuan Deposit</h3>
            <p className="text-[11px] font-semibold text-slate-500 truncate">{row.customer_name} · {row.customer_phone || '-'}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-5 space-y-3.5 overflow-y-auto">
          <label className="block">
            <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Kategori</span>
            <select value={packageId} onChange={(e) => setPackageId(e.target.value)} className={`${INPUT} mt-1 cursor-pointer`}>
              {!packages.some((pk) => String(pk.id) === packageId) && <option value={packageId}>{row.category}</option>}
              {packages.map((pk) => <option key={pk.id} value={String(pk.id)}>{pk.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Tanggal Pengajuan</span>
            <input type="date" value={entryDate} max={todayWibISO()} onChange={(e) => setEntryDate(e.target.value)} className={`${INPUT} mt-1 cursor-pointer`} />
          </label>
          <label className="block">
            <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Nominal</span>
            <div className="relative mt-1">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-black text-slate-400">Rp</span>
              <input inputMode="numeric" value={amount} onChange={(e) => setAmount(formatRupiah(e.target.value))} className={`${INPUT} pl-9 tabular-nums`} />
            </div>
          </label>
          <label className="block">
            <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Alasan</span>
            <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className={`${INPUT} mt-1 h-auto py-2.5 resize-none`} />
          </label>
          <div>
            <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Nota referensi (opsional)</span>
            {refs.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {refs.map((x) => (
                  <span key={x.order_no} className="inline-flex items-center gap-1 bg-sky-50 border border-sky-200 text-sky-800 rounded-lg pl-2 pr-1 py-0.5 text-[10px] font-bold">
                    {x.order_no}
                    <button type="button" onClick={() => setRefs((prev) => prev.filter((r) => r.order_no !== x.order_no))} className="p-0.5 rounded hover:bg-sky-100 cursor-pointer"><X className="h-3 w-3" /></button>
                  </span>
                ))}
              </div>
            )}
            <div className="relative mt-1.5">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input value={notaSearch} onChange={(e) => setNotaSearch(e.target.value)} placeholder="Cari nomor nota / nama customer..." className={`${INPUT} pl-9 font-semibold`} />
            </div>
            {notaResults.length > 0 && (
              <ul className="mt-1 border border-[#e0e0e0] rounded-xl divide-y divide-[#eee] max-h-44 overflow-y-auto">
                {notaResults.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => { setRefs((prev) => (prev.some((r) => r.order_no === n.order_no) ? prev : [...prev, { id: n.id, order_no: n.order_no }])); setNotaSearch(''); }}
                      className="w-full text-left px-3 py-2 hover:bg-slate-50 cursor-pointer"
                    >
                      <p className="text-[11px] font-black text-[#313030]">{n.order_no}</p>
                      <p className="text-[10px] font-semibold text-slate-400 truncate">{n.customer_name || '-'}</p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 px-5 py-4 border-t border-[#eee] bg-[#fafafa]">
          <button type="button" disabled={saving} onClick={onClose} className="h-11 rounded-xl border border-[#e0e0e0] bg-white text-xs font-black text-slate-600 cursor-pointer disabled:opacity-50">Batal</button>
          <button type="button" disabled={!canSave} onClick={save} className="h-11 rounded-xl bg-[#5f1340] text-white text-xs font-black inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Simpan
          </button>
        </div>
      </div>
    </div>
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
  const [editRow, setEditRow] = useState(null);
  const { showAlert, showConfirm } = useAppDialog();

  // Filter tanggal pengajuan (default cutoff 26 → 25, sama dengan halaman lain)
  const [dateMode, setDateMode] = useRememberedState('depositHistory.dateMode', 'cutoff');
  const [cutoffMonth, setCutoffMonth] = useRememberedState('depositHistory.cutoffMonth', getCutoffMonthKey());
  const [rangeStart, setRangeStart] = useRememberedState('depositHistory.rangeStart', '');
  const [rangeEnd, setRangeEnd] = useRememberedState('depositHistory.rangeEnd', '');
  const period = useMemo(() => (
    dateMode === 'cutoff' ? getCutoffRangeForMonth(cutoffMonth) : { start: rangeStart, end: rangeEnd }
  ), [dateMode, cutoffMonth, rangeStart, rangeEnd]);
  const periodLabel = period.start || period.end
    ? `${period.start ? formatDateKeyId(period.start) : '…'} – ${period.end ? formatDateKeyId(period.end) : '…'}`
    : 'Semua tanggal';

  const load = useCallback(() => {
    setLoading(true);
    axios.get('/api/memberships/deposit-requests', {
      params: { outlet_id: outletId || undefined, start_date: period.start || undefined, end_date: period.end || undefined }
    })
      .then((res) => setRows(res.data?.data || []))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, [outletId, period.start, period.end]);

  const handleDelete = async (r) => {
    const ok = await showConfirm({
      title: 'Hapus pengajuan?',
      message: `Pengajuan ${r.category} ${fmtIDR(r.amount)} untuk ${r.customer_name} dihapus. Saldo customer tidak berubah.`,
      confirmLabel: 'Ya, Hapus'
    });
    if (!ok) return;
    try {
      const res = await axios.delete(`/api/memberships/deposit-requests/${r.id}`, authCfg());
      showAlert({ title: 'Dihapus', message: res.data?.message || 'Pengajuan dihapus', type: 'success' });
    } catch (err) {
      showAlert({ title: 'Gagal', message: err.response?.data?.message || 'Gagal menghapus pengajuan', type: 'error' });
    }
    load();
  };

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

      <div className="flex flex-wrap items-center gap-2">
        <DateModeFilter
          mode={dateMode}
          onModeChange={setDateMode}
          rangeStart={rangeStart}
          rangeEnd={rangeEnd}
          onRangeStartChange={setRangeStart}
          onRangeEndChange={setRangeEnd}
          cutoffMonth={cutoffMonth}
          onCutoffMonthChange={setCutoffMonth}
          showCutoffLabel={false}
        />
        <span className="text-[11px] font-bold text-slate-400">{periodLabel}</span>
      </div>

      {loading && rows.length === 0 ? (
        <div className="py-12 flex justify-center text-slate-400"><Loader2 className="h-5 w-5 animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <p className="py-12 text-center text-xs font-semibold text-slate-400">
          {rows.length === 0 ? 'Belum ada pengajuan deposit di periode ini.' : 'Tidak ada pengajuan yang cocok.'}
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
                <span>
                  Diajukan oleh <b className="font-black text-slate-600">{fmtName(r.requested_by_name) || '-'}</b> · {fmtDateTime(r.created_at)}
                </span>
                {r.status !== 'Pengajuan' && (
                  <span>
                    {r.status === 'Ditolak' ? 'Ditolak' : 'Disetujui'} oleh <b className="font-black text-slate-600">{fmtName(r.reviewed_by_name) || 'Admin'}</b> · {fmtDateTime(r.reviewed_at)}
                  </span>
                )}
              </div>

              {r.status === 'Pengajuan' && (
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => handleDelete(r)} className="h-9 rounded-xl border border-rose-200 bg-white text-rose-700 text-[11px] font-black inline-flex items-center justify-center gap-1.5 hover:bg-rose-50 cursor-pointer">
                    <Trash2 className="h-3.5 w-3.5" /> Hapus
                  </button>
                  <button type="button" onClick={() => setEditRow(r)} className="h-9 rounded-xl border border-[#5f1340]/30 bg-[#5f1340]/5 text-[#5f1340] text-[11px] font-black inline-flex items-center justify-center gap-1.5 hover:bg-[#5f1340]/10 cursor-pointer">
                    <Pencil className="h-3.5 w-3.5" /> Ubah
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {editRow && (
        <EditRequestModal
          row={editRow}
          outletId={outletId}
          showAlert={showAlert}
          onClose={() => setEditRow(null)}
          onSaved={() => { setEditRow(null); load(); }}
        />
      )}
    </div>
  );
}
