import React, { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { formatRupiah, parseRupiah, formatSignedRupiah, parseSignedRupiah } from '../../utils/FormatRupiah.js';
import { formatEmployeeName } from '../../utils/FormatName.js';
import { exportShiftTransactionsToExcel } from '../../utils/exportDailyReport.js';
import { Check, X, ClipboardCheck, AlertTriangle, FileSpreadsheet, Loader2 } from 'lucide-react';
import PinVerifyModal from './PinVerifyModal.jsx';
import { useAppDialog } from '../../context/AppDialogContext.jsx';

// Close Final baru muncul mulai jam ini (WIB). Samakan dengan FINAL_CLOSE_FROM di shift.controller.js.
const FINAL_CLOSE_FROM = '16:30';
const nowWib = () => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).format(new Date());

export default function CloseShiftModal({
  shift,
  employeeId,
  onClose,
  onClosed
}) {
  const [txns, setTxns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [actualCash, setActualCash] = useState('');
  const [actualPetty, setActualPetty] = useState('');
  const [revenueTunai, setRevenueTunai] = useState('');
  // Pelunasan tunai backdate: revenue ke tanggal lain, uangnya ada di laci shift ini (wajib setor)
  const [backdateCash, setBackdateCash] = useState({ in: 0, out: 0 });
  const [revenueNonTunai, setRevenueNonTunai] = useState('');
  // Potong Saldo Kompensasi/Partnership/KOL: bukan revenue, tetap tanggung jawab shift
  const [nonRevenue, setNonRevenue] = useState(0);
  const [tab, setTab] = useState('close');
  const [showPinModal, setShowPinModal] = useState(false);
  const verifiedPinRef = useRef(null);
  const [verifiedCloserId, setVerifiedCloserId] = useState(null);
  // Handover dihapus: closing selalu Final (satu shift per outlet per hari)
  const closeType = 'Final';
  const { showConfirm } = useAppDialog();

  const [finalAllowed, setFinalAllowed] = useState(() => nowWib() >= FINAL_CLOSE_FROM);
  useEffect(() => {
    const t = setInterval(() => setFinalAllowed(nowWib() >= FINAL_CLOSE_FROM), 30000);
    return () => clearInterval(t);
  }, []);

  const shiftId = shift?.id;
  // Close Final baru boleh mulai FINAL_CLOSE_FROM (pengaman salah klik di siang hari)
  const finalBlocked = !finalAllowed;
  const isBackupCloser = Number(shift?.cashier_employee_id) !== Number(employeeId);
  const openerLabel = formatEmployeeName(shift?.opener_name, 'Kasir');
  const [cashierFilter, setCashierFilter] = useState('Semua');
  // Daily Report: tampilkan semua / hanya yang belum diceklis
  const [onlyPending, setOnlyPending] = useState(false);
  // Nota yang sedang disimpan ceklisnya (cegah ketukan dobel)
  const [verifyingIds, setVerifyingIds] = useState(() => new Set());

  const frontliners = useMemo(() => {
    const seen = new Map();
    txns.forEach((t) => {
      const id = t.cashier_employee_id;
      if (id && !seen.has(id)) {
        seen.set(id, {
          id,
          name: t.cashier_name || `Karyawan #${id}`,
          role: t.cashier_role || 'Kasir'
        });
      }
    });
    return Array.from(seen.values());
  }, [txns]);

  const filteredTxns = useMemo(() => {
    if (cashierFilter === 'Semua') return txns;
    const match = cashierFilter.match(/^frontliner-(\d+)$/);
    if (!match) return txns;
    const fl = frontliners[parseInt(match[1], 10)];
    if (!fl) return txns;
    return txns.filter((t) => Number(t.cashier_employee_id) === Number(fl.id));
  }, [txns, cashierFilter, frontliners]);

  // Daftar card Daily Report (filter pembuat nota + "Belum dicek")
  const shownTxns = useMemo(
    () => (onlyPending ? filteredTxns.filter((t) => Number(t.is_verified) !== 1) : filteredTxns),
    [filteredTxns, onlyPending]
  );
  const verifiedCount = txns.filter((t) => Number(t.is_verified) === 1).length;

  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      const fl = cashierFilter === 'Semua' ? null : frontliners[parseInt(cashierFilter.replace('frontliner-', ''), 10)];
      await exportShiftTransactionsToExcel({
        shift,
        txns: filteredTxns,
        label: fl ? `Pembuat nota: ${formatEmployeeName(fl.name)}` : ''
      });
    } catch (err) {
      setError('Gagal export Excel: ' + (err.message || err));
    } finally {
      setExporting(false);
    }
  };

  const loadTxns = async () => {
    if (!shiftId) return;
    setLoading(true);
    try {
      const res = await axios.get(`/api/shifts/${shiftId}/transactions`);
      if (res.data?.success) {
        setTxns(res.data.data || []);
        // Revenue = pembayaran yang masuk di shift ini, dipisah per pembayaran oleh server
        let tunai = Number(res.data.meta?.revenue?.tunai);
        let nonTunai = Number(res.data.meta?.revenue?.nonTunai);
        if (!Number.isFinite(tunai) || !Number.isFinite(nonTunai)) {
          tunai = 0;
          nonTunai = 0;
          for (const t of res.data.data || []) {
            const amt = parseFloat(t.paid_here) || 0;
            if (/potong\s*saldo\s*(kompensasi|partnership|kol)\b/i.test(t.payment_method || '')) continue;
            if (/tunai|cash/i.test(t.payment_method || '')) tunai += amt;
            else nonTunai += amt;
          }
        }
        setRevenueTunai(formatRupiah(String(Math.round(tunai))));
        setRevenueNonTunai(formatRupiah(String(Math.round(nonTunai))));
        setNonRevenue(Number(res.data.meta?.revenue?.nonRevenue) || 0);
        setBackdateCash({
          in: Number(res.data.meta?.revenue?.backdateCashIn) || 0,
          out: Number(res.data.meta?.revenue?.backdateCashOut) || 0
        });
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTxns();
    if (shift) {
      setActualCash(formatRupiah(String(Math.round(parseFloat(shift.initial_cash) || 0))));
      setActualPetty(formatSignedRupiah(Math.round(parseFloat(shift.initial_petty_cash) || 0)));
      // Usulan petty cash aktual = saldo buku kas outlet (Kas Masuk − Kas Keluar).
      // Kasir tetap bisa mengubahnya sesuai hitungan fisik.
      if (shift.outlet_id) {
        axios.get('/api/petty-cash', { params: { outlet_id: shift.outlet_id } })
          .then((res) => {
            const meta = res.data?.meta || {};
            if (!res.data?.success || Number(meta.shiftId) !== Number(shiftId)) return;
            const bal = Number(res.data.currentBalance);
            // Saldo boleh minus (laci berutang) — jangan dipaksa 0, dibawa ke shift berikutnya
            if (Number.isFinite(bal)) setActualPetty(formatSignedRupiah(Math.round(bal)));
          })
          .catch(() => {});
      }
    }
  }, [shiftId]);

  const allVerified = txns.length === 0 || txns.every((t) => Number(t.is_verified) === 1);

  const toggleVerify = async (txn) => {
    if (verifyingIds.has(txn.id)) return;
    const next = !(Number(txn.is_verified) === 1);
    setVerifyingIds((prev) => new Set(prev).add(txn.id));
    try {
      await axios.post(`/api/shifts/${shiftId}/verify-txn`, {
        transactionId: txn.id,
        verifiedBy: parseInt(employeeId),
        verified: next
      });
      setTxns((prev) =>
        prev.map((t) => (t.id === txn.id ? { ...t, is_verified: next ? 1 : 0 } : t))
      );
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setVerifyingIds((prev) => {
        const s = new Set(prev);
        s.delete(txn.id);
        return s;
      });
    }
  };

  const submitClose = async (closingEmployeeId, codePin) => {
    const resolvedCloserId = closingEmployeeId || verifiedCloserId || parseInt(employeeId, 10);
    setSubmitting(true);
    setError('');
    try {
      const res = await axios.post(`/api/shifts/${shiftId}/close`, {
        actualCash: parseRupiah(actualCash),
        actualPettyCash: parseSignedRupiah(actualPetty),
        declaredRevenueTunai: parseRupiah(revenueTunai),
        declaredRevenueNonTunai: parseRupiah(revenueNonTunai),
        declaredRevenue: parseRupiah(revenueTunai) + parseRupiah(revenueNonTunai),
        closeType,
        cashierEmployeeId: resolvedCloserId,
        codePin: codePin || verifiedPinRef.current || undefined
      });
      if (res.data?.success) {
        const text = res.data.reportText || res.data.data?.report_text || '';
        try {
          if (text) await navigator.clipboard.writeText(text);
        } catch (_) { /* clipboard optional */ }
        if (onClosed) onClosed(res.data);
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = async (e) => {
    e.preventDefault();
    if (finalBlocked) {
      setError(`Close Final baru bisa dilakukan mulai jam ${FINAL_CLOSE_FROM}.`);
      return;
    }
    if (!allVerified) {
      setError('Centang semua nota terlebih dahulu');
      return;
    }
    // Konfirmasi: Close Final mengunci outlet sampai besok
    const ok = await showConfirm({
      title: 'Tutup hari ini?',
      message: 'Close Final menutup hari operasional outlet. Setelah ini shift tidak bisa dibuka lagi sampai besok, dan staf tidak bisa membuat nota sampai shift baru dibuka.',
      confirmLabel: 'Ya, Close Final',
      variant: 'warning'
    });
    if (!ok) return;
    if (isBackupCloser && !verifiedCloserId) {
      setShowPinModal(true);
      return;
    }
    await submitClose();
  };

  if (showPinModal) {
    return (
      <PinVerifyModal
        outletId={shift?.outlet_id}
        defaultEmployeeId={employeeId}
        mode="employee"
        title="PIN Closing Shift"
        description={`Shift dibuka oleh ${openerLabel}. Masukkan PIN akun Anda yang sedang login untuk menutup shift sebagai kasir pengganti.`}
        requireEmployeeId={employeeId}
        requireEmployeeMessage="PIN tidak sesuai dengan akun yang sedang login. Gunakan PIN milik akun Anda sendiri."
        submitLabel="Verifikasi & Lanjut Closing"
        onCancel={() => setShowPinModal(false)}
        onVerified={({ employeeId: pinEmployeeId, pin: enteredPin }) => {
          verifiedPinRef.current = enteredPin;
          setVerifiedCloserId(pinEmployeeId);
          setShowPinModal(false);
          submitClose(pinEmployeeId, enteredPin);
        }}
      />
    );
  }

  return (
    <div className="fixed inset-0 z-[60] bg-[#313030]/70 backdrop-blur-sm flex justify-center items-center p-4">
      <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-3xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="p-5 border-b border-[#e0e0e0] bg-[#f8f8f8] flex justify-between items-center shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-[#5f1340]/10 text-[#5f1340] rounded-xl">
              <ClipboardCheck className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-[#313030]">
                Closing Shift
              </h3>
              <p className="text-[10px] text-slate-400">Ceklis semua nota, lalu isi cash / petty / revenue tunai dan non tunai</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-[#313030]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleClose} className="flex flex-col flex-1 overflow-hidden">
          <div className="p-5 overflow-y-auto flex-1 space-y-4">
            {error && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-bold">{error}</div>
            )}

            <div className="flex gap-2">
              {[['close', 'Closing'], ['report', `Daily Report (${txns.filter((t) => Number(t.is_verified) === 1).length}/${txns.length})`]].map(([k, l]) => (
                <button key={k} type="button" onClick={() => setTab(k)}
                  className={`flex-1 py-2 rounded-xl text-xs font-black cursor-pointer ${tab === k ? 'bg-[#5f1340] text-white' : 'bg-white border border-[#e0e0e0] text-slate-600'}`}>{l}</button>
              ))}
            </div>

            {tab === 'close' && (<>
            <div className="p-3 bg-slate-50 border border-[#e0e0e0] rounded-xl text-[11px] space-y-1">
              <span className="font-black text-[#313030] block">
                Riwayat shift: dibuka oleh {openerLabel}
                {shift?.opened_at && (
                  <> · {new Date(shift.opened_at).toLocaleString('id-ID', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' })}</>
                )}
              </span>
              {isBackupCloser && (
                <span className="text-amber-800 font-bold flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  Anda menutup shift sebagai kasir pengganti — PIN wajib saat submit.
                </span>
              )}
            </div>

            {/* Closing selalu Final (Handover dihapus 2026-11-29): satu shift per outlet per hari */}
            <div className={`px-3 py-2.5 border rounded-xl text-[11px] font-bold ${finalAllowed
              ? 'bg-slate-50 border-[#e0e0e0] text-slate-600'
              : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
              {finalAllowed
                ? 'Close Final menutup hari operasional outlet. Setelah ditutup, shift tidak bisa dibuka lagi sampai besok.'
                : `Close Final baru bisa dilakukan mulai jam ${FINAL_CLOSE_FROM}. Shift tetap berjalan untuk semua staf yang masuk hari ini.`}
            </div>

            </>)}

            {tab === 'report' && (<>
            {frontliners.length > 0 && (
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-slate-500 uppercase block">Filter Pembuat Nota</label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setCashierFilter('Semua')}
                    className={`px-3.5 py-1.5 rounded-xl text-[11px] font-black transition-all cursor-pointer ${
                      cashierFilter === 'Semua'
                        ? 'bg-[#5f1340] text-white shadow-xs'
                        : 'bg-white border border-[#e0e0e0] text-slate-600 hover:border-[#5f1340]/40'
                    }`}
                  >
                    Semua
                  </button>
                  {frontliners.map((fl, idx) => {
                    const key = `frontliner-${idx}`;
                    const active = cashierFilter === key;
                    const count = txns.filter((t) => Number(t.cashier_employee_id) === Number(fl.id)).length;
                    const sameRole = frontliners.filter((x) => x.role === fl.role).length;
                    const seq = frontliners.slice(0, idx + 1).filter((x) => x.role === fl.role).length;
                    const label = sameRole > 1 ? `${fl.role} ${seq}` : fl.role;
                    return (
                      <button
                        key={fl.id}
                        type="button"
                        onClick={() => setCashierFilter(key)}
                        title={formatEmployeeName(fl.name)}
                        className={`px-3.5 py-1.5 rounded-xl text-[11px] font-black transition-all cursor-pointer ${
                          active
                            ? 'bg-[#5f1340] text-white shadow-xs'
                            : 'bg-white border border-[#e0e0e0] text-slate-600 hover:border-[#5f1340]/40'
                        }`}
                      >
                        {label}
                        <span className={`ml-1.5 text-[9px] ${active ? 'text-white/80' : 'text-slate-400'}`}>
                          ({count})
                        </span>
                      </button>
                    );
                  })}
                </div>
                {cashierFilter !== 'Semua' && frontliners[parseInt(cashierFilter.replace('frontliner-', ''), 10)] && (
                  <p className="text-[10px] text-slate-500 font-medium">
                    Menampilkan nota oleh{' '}
                    <b className="text-[#313030]">
                      {formatEmployeeName(frontliners[parseInt(cashierFilter.replace('frontliner-', ''), 10)].name)}
                    </b>
                  </p>
                )}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleExport}
                disabled={exporting || loading || filteredTxns.length === 0}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[11px] font-black flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                {exporting ? 'Mengekspor...' : 'Export Excel'}
              </button>
            </div>

            {/* Progres ceklis + filter "Belum dicek" */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 p-3 bg-slate-50 border border-[#e0e0e0] rounded-2xl">
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between text-[11px] font-black mb-1.5">
                  <span className="text-slate-500">Nota diceklis</span>
                  <span className={verifiedCount === txns.length && txns.length ? 'text-emerald-700' : 'text-[#5f1340]'}>
                    {verifiedCount}/{txns.length}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all"
                    style={{ width: `${txns.length ? (verifiedCount / txns.length) * 100 : 0}%` }}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOnlyPending((v) => !v)}
                aria-pressed={onlyPending}
                className={`shrink-0 px-3 py-1.5 rounded-xl text-[11px] font-black border transition-colors cursor-pointer ${
                  onlyPending ? 'bg-amber-500 border-amber-500 text-white' : 'bg-white border-[#e0e0e0] text-slate-600 hover:border-amber-400'
                }`}
              >
                Belum dicek ({txns.length - verifiedCount})
              </button>
            </div>

            {/* Card nota: ketuk di mana saja untuk ceklis */}
            {loading ? (
              <p className="py-8 text-center text-xs font-bold text-slate-400">Memuat transaksi...</p>
            ) : txns.length === 0 ? (
              <p className="py-8 text-center text-xs font-bold text-slate-400">Belum ada pembayaran di shift ini</p>
            ) : shownTxns.length === 0 ? (
              <p className="py-8 text-center text-xs font-bold text-emerald-700">
                {onlyPending ? 'Semua nota untuk filter ini sudah diceklis ✓' : 'Tidak ada transaksi untuk filter ini'}
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {shownTxns.map((t) => {
                  const d = new Date(t.last_paid_at || t.order_date);
                  const verified = Number(t.is_verified) === 1;
                  const busy = verifyingIds.has(t.id);
                  const dp = t.payment_status === 'DP';
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => toggleVerify(t)}
                      disabled={busy}
                      aria-pressed={verified}
                      title={verified ? 'Ketuk untuk batalkan ceklis' : 'Ketuk untuk ceklis nota ini'}
                      className={`w-full text-left flex items-stretch gap-3 p-3 rounded-2xl border-2 transition-all cursor-pointer disabled:cursor-wait ${
                        verified
                          ? 'bg-emerald-50 border-emerald-400'
                          : 'bg-white border-[#e0e0e0] hover:border-[#5f1340]/40 active:bg-slate-50'
                      }`}
                    >
                      <span className={`shrink-0 self-center w-9 h-9 rounded-xl grid place-items-center border-2 transition-colors ${
                        verified ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white border-slate-300 text-transparent'
                      }`}>
                        {busy ? <Loader2 className={`h-4 w-4 animate-spin ${verified ? 'text-white' : 'text-slate-400'}`} /> : <Check className="h-5 w-5" strokeWidth={3} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-mono font-black text-[#5f1340] text-[13px] truncate">{t.order_no}</span>
                          <span className="shrink-0 text-[10px] font-bold text-slate-400">
                            {d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit' })} · {d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </span>
                        <span className="block text-sm font-black text-[#313030] leading-tight mt-1 truncate">{t.customer_name || '-'}</span>
                        {t.customer_address && (
                          <span className="block text-[11px] font-medium text-slate-400 truncate" title={t.customer_address}>{t.customer_address}</span>
                        )}
                        <span className="flex items-end justify-between gap-2 mt-2">
                          <span className={`text-[11px] font-black truncate ${dp ? 'text-amber-700' : 'text-slate-500'}`}>
                            {dp ? 'DP ' : ''}{t.payment_method || '-'}
                          </span>
                          <span className="shrink-0 text-base font-black text-[#313030]">
                            Rp {(parseFloat(t.paid_here) || 0).toLocaleString('id-ID')}
                          </span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            </>)}

            {tab === 'close' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Cash Modal (aktual) *</label>
                <input
                  required
                  type="text"
                  value={actualCash}
                  onChange={(e) => setActualCash(formatRupiah(e.target.value))}
                  className="w-full px-3 py-2.5 border border-[#e0e0e0] rounded-xl font-black text-sm outline-none focus:border-[#5f1340]"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Petty Cash (aktual) *</label>
                <input
                  required
                  type="text"
                  value={actualPetty}
                  onChange={(e) => setActualPetty(formatSignedRupiah(e.target.value))}
                  className="w-full px-3 py-2.5 border border-[#e0e0e0] rounded-xl font-black text-sm outline-none focus:border-[#5f1340]"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Revenue Tunai *</label>
                <input
                  required
                  type="text"
                  value={revenueTunai}
                  onChange={(e) => setRevenueTunai(formatRupiah(e.target.value))}
                  className="w-full px-3 py-2.5 border border-[#e0e0e0] rounded-xl font-black text-sm outline-none focus:border-[#5f1340]"
                />
                {backdateCash.in > 0 && (
                  <p className="mt-1 text-[10px] font-bold leading-snug text-amber-700">
                    + Tunai pelunasan backdate Rp {Math.round(backdateCash.in).toLocaleString('id-ID')} (revenue tanggal sebelumnya) — uangnya ada di laci & wajib ikut disetor.
                  </p>
                )}
                {backdateCash.out > 0 && (
                  <p className="mt-1 text-[10px] font-bold leading-snug text-slate-500">
                    Termasuk tunai backdate Rp {Math.round(backdateCash.out).toLocaleString('id-ID')} yang uangnya disetor di hari input, bukan di laci shift ini.
                  </p>
                )}
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Revenue Non Tunai *</label>
                <input
                  required
                  type="text"
                  value={revenueNonTunai}
                  onChange={(e) => setRevenueNonTunai(formatRupiah(e.target.value))}
                  className="w-full px-3 py-2.5 border border-[#e0e0e0] rounded-xl font-black text-sm outline-none focus:border-[#5f1340]"
                />
              </div>
              {nonRevenue > 0 && (
                <div className="col-span-full rounded-xl border border-cyan-200 bg-cyan-50 px-3 py-2 text-[11px] font-bold text-cyan-900">
                  Potong Saldo Kompensasi/Partnership/KOL: Rp {Math.round(nonRevenue).toLocaleString('id-ID')} — bukan revenue, tetap tanggung jawab shift ini (nota ada di daftar).
                </div>
              )}
            </div>
            )}
          </div>

          <div className="p-4 border-t border-[#e0e0e0] bg-slate-50 flex justify-between items-center gap-3 shrink-0">
            <span className="text-[10px] font-bold text-slate-500">
              {txns.filter((t) => Number(t.is_verified) === 1).length}/{txns.length} nota disetujui
            </span>
            <button
              type="submit"
              disabled={submitting || !allVerified || finalBlocked}
              className="px-6 py-3 bg-[#5f1340] hover:bg-[#4d0f33] text-white font-black rounded-2xl text-xs disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Menyimpan...' : 'Close Final'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
