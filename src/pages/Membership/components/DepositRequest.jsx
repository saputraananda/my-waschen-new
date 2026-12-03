import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Search, X, Send, Wallet, FileText, Loader2, Paperclip } from 'lucide-react';
import { formatRupiah, parseRupiah } from '../../../utils/FormatRupiah.js';
import { todayWibISO } from '../../../utils/wib.js';

const authCfg = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` } });

/**
 * Ajukan Deposit (Kompensasi / Partnership): saldo saja, tanpa tier & masa berlaku, tidak bisa dicairkan.
 * Saldo baru bertambah setelah disetujui admin di Alora SuperApp.
 */
export default function DepositRequest({ showToast }) {
  const outletId = localStorage.getItem('activeOutletId') || '';
  const [packages, setPackages] = useState([]);
  const [packageId, setPackageId] = useState('');
  const [custSearch, setCustSearch] = useState('');
  const [custResults, setCustResults] = useState([]);
  const [customer, setCustomer] = useState(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [notaSearch, setNotaSearch] = useState('');
  const [notaResults, setNotaResults] = useState([]);
  const [refs, setRefs] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  // Tanggal pengajuan (default hari ini, tidak boleh ke depan)
  const [entryDate, setEntryDate] = useState(todayWibISO());
  // Deposit berbayar (paket "Deposit"): metode bayar + bukti wajib, saldo langsung masuk tanpa ACC
  const [payMethods, setPayMethods] = useState([]);
  const [payMethod, setPayMethod] = useState('');
  const [proof, setProof] = useState(null);

  useEffect(() => {
    axios.get('/api/memberships/packages', { params: { outlet_id: outletId || undefined } })
      .then((res) => {
        const list = (res.data?.data || []).filter((p) => p.package_kind === 'Deposit');
        setPackages(list);
        if (list[0]) setPackageId(String(list[0].id));
      })
      .catch(() => setPackages([]));
    axios.get('/api/masters/payment-methods')
      .then((res) => setPayMethods((res.data?.data || []).filter((m) => Number(m.requires_member_balance) !== 1 && !/saldo\s*member/i.test(m.name || ''))))
      .catch(() => setPayMethods([]));
  }, []);

  // Cari customer
  useEffect(() => {
    const q = custSearch.trim();
    if (customer || q.length < 2) { setCustResults([]); return undefined; }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      axios.get('/api/customers', { signal: ctrl.signal, params: { search: q, limit: 8, page: 1 } })
        .then((res) => setCustResults(res.data?.data || []))
        .catch(() => {});
    }, 300);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [custSearch, customer]);

  // Cari nota referensi (opsional)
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

  const selectedPackage = useMemo(() => packages.find((p) => String(p.id) === String(packageId)), [packages, packageId]);
  const isPaid = Number(selectedPackage?.is_paid_deposit) === 1;
  const payGroups = payMethods.reduce((m, x) => { (m[x.group] ||= []).push(x); return m; }, {});
  const amountNum = parseRupiah(amount);

  const addRef = (n) => {
    setRefs((prev) => (prev.some((r) => r.order_no === n.order_no) ? prev : [...prev, n]));
    setNotaSearch('');
    setNotaResults([]);
  };

  const resetForm = () => {
    setCustomer(null); setCustSearch(''); setAmount(''); setReason(''); setRefs([]); setNotaSearch(''); setPayMethod(''); setProof(null);
    setEntryDate(todayWibISO());
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!customer) return showToast('Customer Belum Dipilih', 'Cari dan pilih customer dulu.', 'error');
    if (!selectedPackage) return showToast('Paket Deposit Kosong', 'Belum ada paket deposit aktif. Hubungi admin.', 'error');
    if (amountNum <= 0) return showToast('Nominal Tidak Valid', 'Isi nominal deposit.', 'error');
    if (!entryDate || entryDate > todayWibISO()) return showToast('Tanggal Tidak Valid', 'Tanggal tidak boleh kosong atau melebihi hari ini.', 'error');
    if (isPaid) {
      if (!payMethod) return showToast('Metode Bayar Kosong', 'Pilih metode bayar.', 'error');
      if (!proof) return showToast('Bukti Bayar Kosong', 'Bukti bayar wajib dilampirkan.', 'error');
      setSubmitting(true);
      try {
        const fd = new FormData();
        fd.append('customerId', customer.id);
        fd.append('packageId', selectedPackage.id);
        fd.append('outletId', Number(outletId) || '');
        fd.append('amount', amountNum);
        fd.append('paymentMethod', payMethod);
        fd.append('requestDate', entryDate);
        if (reason.trim()) fd.append('notes', reason.trim());
        fd.append('proof', proof);
        const res = await axios.post('/api/memberships/deposit-paid', fd, authCfg());
        showToast('Deposit Masuk', res.data?.message || 'Saldo customer bertambah.');
        resetForm();
      } catch (err) {
        showToast('Gagal', err.response?.data?.message || 'Gagal menyimpan deposit', 'error');
      } finally {
        setSubmitting(false);
      }
      return;
    }
    if (!reason.trim()) return showToast('Alasan Kosong', 'Alasan wajib diisi.', 'error');
    setSubmitting(true);
    try {
      const res = await axios.post('/api/memberships/deposit-requests', {
        customerId: customer.id,
        packageId: selectedPackage.id,
        outletId: Number(outletId) || null,
        amount: amountNum,
        reason: reason.trim(),
        requestDate: entryDate,
        refTransactions: refs.map((r) => ({ id: r.id, order_no: r.order_no }))
      }, authCfg());
      showToast('Pengajuan Terkirim', res.data?.message || 'Menunggu persetujuan admin.');
      resetForm();
    } catch (err) {
      showToast('Gagal', err.response?.data?.message || 'Gagal mengajukan deposit', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-w-0">
      <form onSubmit={submit} className="bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-6 shadow-xs flex flex-col gap-5 min-w-0">
        <div>
          <h2 className="text-base font-black text-[#313030] flex items-center gap-2"><Wallet className="h-5 w-5 text-[#5f1340]" /> Ajukan Deposit</h2>
          <p className="text-[11px] text-slate-500 font-medium mt-1 leading-snug">
            {isPaid
              ? <>Customer non-member <b>membayar</b> untuk mengisi saldo — saldo <b>langsung masuk</b> setelah disimpan (metode & bukti bayar wajib). Tanpa masa berlaku, tidak bisa dicairkan.</>
              : <>Saldo {selectedPackage?.name || 'Kompensasi / Partnership'} diberikan tanpa bayar — tanpa status member & masa berlaku, tidak bisa dicairkan. Saldo bertambah setelah <b>disetujui admin</b> di Alora SuperApp.</>}
          </p>
        </div>

        {/* 1. Customer & 2. Tanggal */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="flex flex-col gap-2 sm:col-span-2 min-w-0">
          <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">1. Customer</span>
          {customer ? (
            <div className="flex items-start justify-between gap-3 rounded-2xl border border-[#5f1340]/20 bg-[#5f1340]/[0.03] px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-black text-[#313030] truncate">{customer.name}</p>
                <p className="text-[11px] text-slate-500 font-semibold">{customer.phone || '-'} · Saldo Rp {Number(customer.deposit_balance || 0).toLocaleString('id-ID')}</p>
              </div>
              <button type="button" onClick={() => { setCustomer(null); setCustSearch(''); }} className="text-[11px] font-black text-[#5f1340] cursor-pointer shrink-0">Ganti</button>
            </div>
          ) : (
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                value={custSearch}
                onChange={(e) => setCustSearch(e.target.value)}
                placeholder="Cari nama / no HP customer"
                className="w-full pl-10 pr-4 py-3 border border-[#e0e0e0] rounded-xl text-xs font-bold outline-none focus:border-[#5f1340]"
              />
              {custResults.length > 0 && (
                <ul className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-2xl border border-[#e0e0e0] bg-white shadow-lg">
                  {custResults.map((c) => (
                    <li key={c.id}>
                      <button type="button" onClick={() => { setCustomer(c); setCustResults([]); }} className="w-full text-left px-4 py-2.5 hover:bg-[#f8f8f8] cursor-pointer">
                        <span className="block text-xs font-black text-[#313030]">{c.name}</span>
                        <span className="block text-[11px] text-slate-500">{c.phone || '-'} · {c.full_address || c.address || '-'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <label className="flex flex-col gap-2">
          <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">2. {isPaid ? 'Tanggal Deposit' : 'Tanggal Pengajuan'}</span>
          <input
            type="date"
            value={entryDate}
            max={todayWibISO()}
            onChange={(e) => setEntryDate(e.target.value)}
            className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white text-xs font-black outline-none focus:border-[#5f1340] cursor-pointer"
          />
        </label>
        </div>

        {/* 3. Kategori & nominal */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="flex flex-col gap-2">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">3. Kategori Deposit</span>
            <select
              value={packageId}
              onChange={(e) => setPackageId(e.target.value)}
              disabled={!packages.length}
              className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white text-xs font-black outline-none focus:border-[#5f1340] cursor-pointer"
            >
              {!packages.length && <option value="">Belum ada paket deposit</option>}
              {packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">4. Nominal Deposit</span>
            <input
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(formatRupiah(e.target.value))}
              placeholder="Contoh : 50.000"
              className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white font-black text-base text-[#5f1340] outline-none focus:border-[#5f1340]"
            />
          </label>
        </div>

        {/* 4. Alasan */}
        <label className="flex flex-col gap-2">
          <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">5. {isPaid ? 'Catatan (opsional)' : 'Alasan *'}</span>
          <textarea
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={2000}
            placeholder="Contoh: kompensasi baju luntur, nota WL…"
            className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl text-xs font-semibold outline-none focus:border-[#5f1340] resize-none"
          />
        </label>

        {isPaid && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-2">
              <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">6. Metode Bayar *</span>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)}
                className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white text-xs font-black outline-none focus:border-[#5f1340] cursor-pointer"
              >
                <option value="">Pilih metode bayar</option>
                {Object.entries(payGroups).map(([g, list]) => (
                  <optgroup key={g} label={g}>
                    {list.map((m) => {
                      const v = m.name === g ? m.name : `${m.name} (${g})`;
                      return <option key={m.id} value={v}>{m.label || m.name}</option>;
                    })}
                  </optgroup>
                ))}
              </select>
            </label>
            <div className="flex flex-col gap-2">
              <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">7. Bukti Bayar *</span>
              <label className="flex items-center gap-2 px-4 py-3 border border-dashed border-[#c9c9c9] rounded-xl text-xs font-bold text-slate-600 cursor-pointer hover:bg-[#f8f8f8]">
                <Paperclip className="h-4 w-4 shrink-0" />
                <span className="truncate">{proof ? proof.name : 'Pilih foto / PDF'}</span>
                <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => setProof(e.target.files?.[0] || null)} />
              </label>
            </div>
          </div>
        )}

        {/* 5. Nota referensi (opsional) — hanya deposit gratis (Kompensasi dll) */}
        {!isPaid && (
        <div className="flex flex-col gap-2">
          <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">6. Nota Referensi (opsional, bisa lebih dari satu)</span>
          {refs.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {refs.map((r) => (
                <div key={r.order_no} className="flex items-start justify-between gap-2 rounded-xl border border-[#e0e0e0] bg-[#f8f8f8] px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-xs font-black font-mono text-[#5f1340]">{r.order_no}</p>
                    <p className="text-[11px] text-slate-500 truncate">{r.customer_name || '-'} · {r.customer_address || '-'}</p>
                  </div>
                  <button type="button" aria-label="Hapus nota" onClick={() => setRefs((p) => p.filter((x) => x.order_no !== r.order_no))} className="text-slate-400 hover:text-rose-600 cursor-pointer shrink-0">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="relative">
            <FileText className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              value={notaSearch}
              onChange={(e) => setNotaSearch(e.target.value)}
              placeholder="Cari no nota / nama / no HP customer"
              className="w-full pl-10 pr-4 py-2.5 border border-[#e0e0e0] rounded-xl text-xs font-bold outline-none focus:border-[#5f1340]"
            />
            {notaResults.length > 0 && (
              <ul className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-2xl border border-[#e0e0e0] bg-white shadow-lg">
                {notaResults.map((n) => (
                  <li key={n.id}>
                    <button type="button" onClick={() => addRef(n)} className="w-full text-left px-4 py-2.5 hover:bg-[#f8f8f8] cursor-pointer">
                      <span className="block text-xs font-black font-mono text-[#5f1340]">{n.order_no}</span>
                      <span className="block text-[11px] text-slate-500">{n.customer_name || '-'} · {n.customer_address || '-'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3.5 rounded-2xl bg-[#5f1340] hover:bg-[#4a0f32] text-white text-sm font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
        >
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {isPaid ? 'Simpan Deposit' : 'Ajukan Deposit'}{amountNum > 0 ? ` Rp ${amountNum.toLocaleString('id-ID')}` : ''}
        </button>
      </form>
    </div>
  );
}
