import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import {
  Receipt,
  X,
  CheckSquare,
  Square,
  Upload,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Search,
  Plus,
  Users
} from 'lucide-react';
import CascadingPaymentSelector, { resolvePaymentMethodString, isWalletPaymentMethod, walletOfMethod } from './CascadingPaymentSelector.jsx';
import BackdatePaymentField, { paidDatePayload, toWibYmd } from './BackdatePaymentField.jsx';
import PaymentProofFields from './PaymentProofFields.jsx';
import { RupiahAmountInput } from './SplitPaymentLines.jsx';
import { formatRupiah } from '../utils/FormatRupiah.js';
import PinVerifyModal from '../pages/Shift/PinVerifyModal.jsx';
import { paymentProofOptional } from '../utils/authSession.js';
import { formatWibDateTime } from '../utils/wib.js';

/** Tanggal nota rapi WIB, mis. "08 Des 2026 13.16" (bukan ISO ...000Z) */
const fmtNotaDate = (v) => formatWibDateTime(v, { month: 'short' }) || (v ? String(v) : '-');

export default function CombinedReceiptModal({
  isOpen,
  onClose,
  customer,
  outstandingOrders = [],
  activeOutletId,
  activeOutletName,
  cashierEmployeeId,
  paymentMethods = [],
  onSuccess
}) {
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [mainCategory, setMainCategory] = useState('Tunai');
  const [edcCardType, setEdcCardType] = useState('Debit Card');
  const [isCrossTransfer, setIsCrossTransfer] = useState(false);
  const [crossBankOutletId, setCrossBankOutletId] = useState(1);

  const [paymentProofUrl, setPaymentProofUrl] = useState('');
  const [proofFile, setProofFile] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [notes, setNotes] = useState('');
  const [paidDate, setPaidDate] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [showPayPinModal, setShowPayPinModal] = useState(false);

  // Joinan: nota pelanggan lain yang ikut dibayar pelanggan ini
  const [extraOrders, setExtraOrders] = useState([]);
  const [joinQuery, setJoinQuery] = useState('');
  const [joinResults, setJoinResults] = useState([]);
  const [joinSearching, setJoinSearching] = useState(false);
  const payerId = Number(customer?.dbId || customer?.id) || 0;

  // Saldo per kategori PEMBAYAR (Member/Deposit/Kompensasi/...) supaya opsi Potong Saldo muncul
  const [walletBalances, setWalletBalances] = useState(null);
  useEffect(() => {
    if (!isOpen || !payerId) return undefined;
    let alive = true;
    axios
      .get(`/api/customers/${payerId}/wallets`)
      .then((res) => alive && setWalletBalances(res.data?.data || null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isOpen, payerId]);
  const payerWithWallets = useMemo(
    () => (walletBalances ? { ...customer, walletBalances } : customer),
    [customer, walletBalances]
  );
  const isWalletPay = isWalletPaymentMethod(mainCategory);
  const noProof = mainCategory === 'Tunai' || isWalletPay;

  // Split payment: metode ke-2 dst. Baris terakhir otomatis = sisa tagihan.
  const [mainAmount, setMainAmount] = useState(0);
  const [splitLines, setSplitLines] = useState([]);
  const isSplit = splitLines.length > 0;
  const newSplitLine = () => ({
    key: Date.now() + Math.random(),
    mainCategory: 'Tunai',
    edcCardType: 'Debit Card',
    isCrossTransfer: false,
    crossBankOutletId: 1,
    amount: 0,
    proofFile: null,
    // Tanggal bayar metode ini (backdate per metode); default = tanggal metode 1
    paidDate
  });
  const updateSplitLine = (key, patch) =>
    setSplitLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const ownUnpaidOrders = useMemo(() => {
    return outstandingOrders.filter((o) => {
      // Nota yang sudah diajukan hapus (Request Delete) tidak boleh ikut pelunasan gabungan
      if (o.isDeleteRequested || Number(o.is_delete_requested) === 1) return false;
      const ps = o.paymentStatus || o.payment_status;
      if (ps === 'Lunas') return false;
      return ps === 'Outstanding' || ps === 'DP' || (o.amount > (o.paidAmount || 0));
    });
  }, [outstandingOrders]);

  const unpaidOrders = useMemo(() => [...ownUnpaidOrders, ...extraOrders], [ownUnpaidOrders, extraOrders]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const q = joinQuery.trim();
    if (q.length < 3) {
      setJoinResults([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      setJoinSearching(true);
      try {
        const res = await axios.get('/api/transactions/unpaid-search', {
          params: { q, exclude_customer_id: payerId || undefined }
        });
        setJoinResults(res.data?.data || []);
      } catch {
        setJoinResults([]);
      } finally {
        setJoinSearching(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [joinQuery, isOpen, payerId]);

  const addExtraOrder = (r) => {
    const id = Number(r.id);
    if (unpaidOrders.some((o) => Number(o.dbId || o.id) === id)) return;
    setExtraOrders((prev) => [
      ...prev,
      {
        dbId: id,
        orderNo: r.order_no,
        category: r.order_category,
        amount: parseFloat(r.grand_total) || 0,
        paidAmount: parseFloat(r.paid_amount) || 0,
        paymentStatus: r.payment_status || 'Outstanding',
        date: r.order_date || '-',
        rawDate: r.order_date,
        customerName: r.customer_name,
        outletName: r.outlet_name,
        isOtherCustomer: true
      }
    ]);
    setSelectedOrderIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setJoinQuery('');
    setJoinResults([]);
  };

  const removeExtraOrder = (id) => {
    setExtraOrders((prev) => prev.filter((o) => o.dbId !== id));
    setSelectedOrderIds((prev) => prev.filter((x) => x !== id));
  };

  useEffect(() => {
    if (isOpen && (!paymentMethods || paymentMethods.length === 0)) {
      axios
        .get('/api/masters/payment-methods')
        .catch((err) => console.error('Error fetching payment methods:', err));
    }
  }, [isOpen, paymentMethods]);

  useEffect(() => {
    if (isOpen) {
      const allIds = ownUnpaidOrders.map((o) => o.dbId || o.id);
      setSelectedOrderIds(allIds);
      setExtraOrders([]);
      setJoinQuery('');
      setJoinResults([]);
      setErrorMessage('');
      setPaymentProofUrl('');
      setNotes('');
      setPaidDate('');
      setSplitLines([]);
      setMainAmount(0);
    }
  }, [isOpen, ownUnpaidOrders]);

  const hasJoinan = selectedOrders => selectedOrders.some((o) => o.isOtherCustomer);

  const selectedOrders = unpaidOrders.filter((o) =>
    selectedOrderIds.includes(o.dbId || o.id)
  );

  const totalSelectedAmount = selectedOrders.reduce((sum, o) => {
    const total = parseFloat(o.amount || o.grand_total || o.grandTotal) || 0;
    const paid = parseFloat(o.paidAmount || o.paid_amount) || 0;
    const unpaid = Math.max(0, total - paid);
    return sum + unpaid;
  }, 0);

  // Tanggal bayar backdate tidak boleh sebelum nota terbaru yang dipilih
  const latestOrderDate = selectedOrders
    .map((o) => toWibYmd(o.rawDate || o.order_date || o.createdAtRaw))
    .filter(Boolean)
    .sort()
    .pop();

  // Nominal per metode: baris terakhir = sisa (total − baris lain)
  const splitPayments = (() => {
    if (!isSplit) return [];
    const lines = [
      { key: 'main', mainCategory, edcCardType, isCrossTransfer, crossBankOutletId, amount: Number(mainAmount) || 0, proofFile },
      ...splitLines.map((l) => ({ ...l, amount: Number(l.amount) || 0 }))
    ];
    const others = lines.slice(0, -1).reduce((sum, l) => sum + l.amount, 0);
    lines[lines.length - 1].amount = Math.max(0, totalSelectedAmount - others);
    return lines;
  })();
  const splitAllocated = splitPayments.slice(0, -1).reduce((sum, l) => sum + l.amount, 0);

  const walletBalOf = (cat) => {
    const w = walletOfMethod(cat);
    return w ? Number(walletBalances?.[w]) || 0 : 0;
  };

  // Pilih Potong Saldo yang kurang → otomatis split: saldo dipakai habis, sisanya metode lain
  const handleMainCategory = (cat) => {
    setMainCategory(cat);
    if (!isSplit && isWalletPaymentMethod(cat)) {
      const bal = walletBalOf(cat);
      if (bal > 0 && bal < totalSelectedAmount) {
        setMainAmount(bal);
        setSplitLines([newSplitLine()]);
      }
    }
  };

  const startSplit = () => {
    const bal = isWalletPay ? walletBalOf(mainCategory) : 0;
    setMainAmount(bal > 0 && bal < totalSelectedAmount ? bal : Math.floor(totalSelectedAmount / 2));
    setSplitLines([newSplitLine()]);
  };
  const removeSplitLine = (key) => setSplitLines((prev) => prev.filter((l) => l.key !== key));
  // Tambah metode: sisa saat ini dibagi dua antara baris terakhir lama & baris baru
  const addSplitLine = () => {
    if (splitLines.length >= 3) return;
    const remainder = splitPayments[splitPayments.length - 1]?.amount || 0;
    const half = Math.floor(remainder / 2);
    setSplitLines((prev) => [
      ...prev.map((l, i) => (i === prev.length - 1 ? { ...l, amount: half } : l)),
      newSplitLine()
    ]);
  };


  if (!isOpen) return null;

  const toggleSelectOrder = (id) => {
    setSelectedOrderIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (selectedOrderIds.length === unpaidOrders.length) {
      setSelectedOrderIds([]);
    } else {
      setSelectedOrderIds(unpaidOrders.map((o) => o.dbId || o.id));
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    setErrorMessage('');

    try {
      const formData = new FormData();
      formData.append('proof', file);
      if (paymentProofUrl) {
        formData.append('oldUrl', paymentProofUrl);
      }
      const res = await axios.post('/api/upload', formData, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
      });

      if (res.data && res.data.url) {
        setPaymentProofUrl(res.data.url);
      }
    } catch (err) {
      console.error('Error uploading payment proof:', err);
      setErrorMessage('Gagal mengunggah foto bukti transfer. Silakan coba lagi.');
    } finally {
      setIsUploading(false);
    }
  };

  const requestSubmitBatch = () => {
    if (selectedOrderIds.length === 0) {
      setErrorMessage('Pilih minimal 1 nota tertunggak untuk dilunasi.');
      return;
    }

    if (totalSelectedAmount <= 0) {
      setErrorMessage('Total tagihan nota terpilih adalah Rp 0.');
      return;
    }

    if (isSplit) {
      if (splitPayments.some((l) => !(l.amount > 0)) || splitAllocated >= totalSelectedAmount) {
        setErrorMessage('Nominal tiap metode harus lebih dari 0 dan totalnya sama dengan total tagihan.');
        return;
      }
      const need = {};
      for (const l of splitPayments) {
        const w = walletOfMethod(l.mainCategory);
        if (w) need[w] = (need[w] || 0) + l.amount;
      }
      for (const [w, amt] of Object.entries(need)) {
        const bal = Number(walletBalances?.[w]) || 0;
        if (bal < amt) {
          setErrorMessage(`Saldo ${w} tidak cukup (Rp ${bal.toLocaleString('id-ID')}) untuk Rp ${amt.toLocaleString('id-ID')}.`);
          return;
        }
      }
      const missingProof = splitPayments.find(
        (l) => l.mainCategory !== 'Tunai' && !isWalletPaymentMethod(l.mainCategory) && !l.proofFile &&
          !(l.key === 'main' && paymentProofUrl)
      );
      if (missingProof && !paymentProofOptional()) {
        setErrorMessage(`Bukti bayar ${missingProof.mainCategory} wajib diunggah.`);
        return;
      }
      setErrorMessage('');
      setShowPayPinModal(true);
      return;
    }

    if (isWalletPay) {
      const w = walletOfMethod(mainCategory);
      const bal = Number(walletBalances?.[w]) || 0;
      if (bal < totalSelectedAmount) {
        setErrorMessage(`Saldo ${w} tidak cukup (Rp ${bal.toLocaleString('id-ID')}). Kurangi nota yang dipilih atau pakai metode lain.`);
        return;
      }
    }

    if (!noProof && !proofFile && !paymentProofUrl && !paymentProofOptional()) {
      setErrorMessage('Foto atau PDF bukti bayar wajib untuk pembayaran selain tunai.');
      return;
    }

    setErrorMessage('');
    setShowPayPinModal(true);
  };

  const handleSubmitBatch = async (pinCashierEmployeeId) => {
    if (selectedOrderIds.length === 0) {
      setErrorMessage('Pilih minimal 1 nota tertunggak untuk dilunasi.');
      return;
    }

    if (totalSelectedAmount <= 0) {
      setErrorMessage('Total tagihan nota terpilih adalah Rp 0.');
      return;
    }

    const resolvedCashierId = Number(
      pinCashierEmployeeId || cashierEmployeeId || localStorage.getItem('employeeId')
    );
    if (!resolvedCashierId) {
      setErrorMessage('Identitas kasir dari PIN tidak ditemukan.');
      return;
    }

    setShowPayPinModal(false);
    setIsSubmitting(true);
    setErrorMessage('');

    try {
      let proofUrl = noProof ? '' : paymentProofUrl;
      if (!noProof && proofFile) {
        const formData = new FormData();
        formData.append('proof', proofFile);
        if (paymentProofUrl) formData.append('oldUrl', paymentProofUrl);
        const up = await axios.post('/api/upload', formData, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
        });
        proofUrl = up.data?.url || proofUrl;
        if (!proofUrl) {
          setErrorMessage('Gagal mengunggah bukti pembayaran.');
          setIsSubmitting(false);
          return;
        }
      }

      const resolvedPaymentMethod = resolvePaymentMethodString({
        mainCategory,
        edcCardType,
        isCrossTransfer,
        crossBankOutletId,
        activeOutletId,
        activeOutletName
      });

      // Split payment: unggah bukti tiap metode non-tunai lalu kirim rincian per metode
      let payments;
      if (isSplit) {
        payments = [];
        for (const l of splitPayments) {
          const method = resolvePaymentMethodString({
            mainCategory: l.mainCategory,
            edcCardType: l.edcCardType,
            isCrossTransfer: l.isCrossTransfer,
            crossBankOutletId: l.crossBankOutletId,
            activeOutletId,
            activeOutletName
          });
          const lineNoProof = l.mainCategory === 'Tunai' || isWalletPaymentMethod(l.mainCategory);
          let lineProof = '';
          if (!lineNoProof) {
            if (l.key === 'main') {
              lineProof = proofUrl;
            } else if (l.proofFile) {
              const fd = new FormData();
              fd.append('proof', l.proofFile);
              const up = await axios.post('/api/upload', fd, {
                headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
              });
              lineProof = up.data?.url || '';
              if (!lineProof) {
                setErrorMessage(`Gagal mengunggah bukti ${l.mainCategory}.`);
                setIsSubmitting(false);
                return;
              }
            }
          }
          payments.push({
            method,
            amount: l.amount,
            proofUrl: lineProof || null,
            paidDate: paidDatePayload(l.key === 'main' ? paidDate : l.paidDate)
          });
        }
      }

      const payload = {
        payments,
        customerId: customer?.dbId || customer?.id,
        outletId: activeOutletId || parseInt(localStorage.getItem('activeOutletId'), 10) || 2,
        cashierEmployeeId: resolvedCashierId,
        paymentMethod: resolvedPaymentMethod,
        paymentProofUrl: proofUrl,
        notes,
        paidDate: paidDatePayload(paidDate),
        items: selectedOrders.map((o) => {
          const total = parseFloat(o.amount || o.grand_total || o.grandTotal) || 0;
          const paid = parseFloat(o.paidAmount || o.paid_amount) || 0;
          const unpaid = Math.max(0, total - paid);
          return {
            transactionId: o.dbId || o.transaction_id || o.id,
            amountToPay: unpaid
          };
        })
      };

      const res = await axios.post('/api/transactions/settle-batch', payload);

      if (res.data && res.data.success) {
        const data = {
          ...res.data.data,
          outletName: res.data.data?.outletName || res.data.data?.outlet_name || activeOutletName,
          customerName: res.data.data?.customerName || res.data.data?.customer_name || customer?.name,
          customerPhone: res.data.data?.customerPhone || res.data.data?.customer_phone || customer?.phone
        };
        if (onSuccess) {
          onSuccess(data);
        }
        onClose();
      } else {
        setErrorMessage(res.data?.message || 'Gagal memproses pelunasan gabungan.');
      }
    } catch (err) {
      console.error('Error processing batch settlement:', err);
      setErrorMessage(
        err.response?.data?.message || 'Terjadi kesalahan sistem saat memproses pelunasan.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] bg-slate-900/75 backdrop-blur-xs flex justify-center items-center px-3 sm:px-6 overflow-y-auto"
      // iPhone PWA (status bar transparan): jangan tertutup notch / home indicator
      style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))', paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
    >
      <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] sm:max-h-[85vh] my-auto animate-fade-in">
        <div className="px-5 py-4 bg-gradient-to-r from-[#420a2c] via-[#5f1340] to-[#340722] text-white flex justify-between items-center shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-white/10 rounded-xl">
              <Receipt className="h-5 w-5 text-amber-300" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-black tracking-tight text-white">
                Pelunasan Gabungan & Merged Nota
              </h3>
              <p className="text-[11px] text-rose-100/80">
                {customer?.name ? `Pembayar: ${customer.name}` : 'Satu kali bayar untuk beberapa nota tertunggak'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-rose-200 hover:text-white hover:bg-white/10 rounded-full transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-center gap-2.5 text-rose-800 text-xs font-bold">
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex justify-between items-center">
              <span className="text-xs font-black text-[#313030] uppercase tracking-wider block">
                1. Pilih Nota Tertunggak yang Ingin Digabung:
              </span>
              {unpaidOrders.length > 0 && (
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="text-xs font-extrabold text-[#5f1340] hover:underline cursor-pointer flex items-center gap-1"
                >
                  {selectedOrderIds.length === unpaidOrders.length ? (
                    <>
                      <CheckSquare className="h-3.5 w-3.5" /> Batalkan Semua
                    </>
                  ) : (
                    <>
                      <Square className="h-3.5 w-3.5" /> Pilih Semua ({unpaidOrders.length})
                    </>
                  )}
                </button>
              )}
            </div>

            {unpaidOrders.length === 0 ? (
              <div className="p-6 bg-slate-50 border border-slate-200 rounded-2xl text-center text-xs text-slate-400">
                Pelanggan ini tidak punya nota tertunggak. Tambahkan nota pelanggan lain di bawah.
              </div>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {unpaidOrders.map((o) => {
                  const id = o.dbId || o.id;
                  const isSelected = selectedOrderIds.includes(id);
                  const grandTotal = parseFloat(o.amount || o.grand_total || o.grandTotal) || 0;
                  const paidAmount = parseFloat(o.paidAmount || o.paid_amount) || 0;
                  const unpaidBalance = Math.max(0, grandTotal - paidAmount);

                  return (
                    <div
                      key={id}
                      onClick={() => toggleSelectOrder(id)}
                      className={`p-3 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                        isSelected
                          ? 'bg-[#5f1340]/5 border-[#5f1340] shadow-xs'
                          : 'bg-white border-[#e0e0e0] hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`p-1 rounded-lg ${isSelected ? 'text-[#5f1340]' : 'text-slate-300'}`}>
                          {isSelected ? <CheckSquare className="h-5 w-5" /> : <Square className="h-5 w-5" />}
                        </div>
                        <div className="min-w-0">
                          <span className="block truncate text-xs font-black text-[#313030]">{o.orderId || o.orderNo || o.order_no}</span>
                          {o.isOtherCustomer && (
                            <span className="mt-1 inline-flex max-w-full items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-black text-amber-800">
                              <Users className="h-3 w-3 shrink-0" />
                              <span className="truncate">Milik {o.customerName || 'pelanggan lain'}</span>
                            </span>
                          )}
                          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                            <span>{fmtNotaDate(o.rawDate || o.order_date || o.date)}</span>
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-bold text-slate-600">
                              {o.category || o.orderCategory || 'Laundry'}
                            </span>
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-xs font-black text-rose-600 block">
                          Sisa: Rp {unpaidBalance.toLocaleString('id-ID')}
                        </span>
                        <span className="text-[10px] text-slate-400 block">
                          Total: Rp {grandTotal.toLocaleString('id-ID')}
                        </span>
                        {o.isOtherCustomer && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeExtraOrder(id);
                            }}
                            className="mt-1 text-[10px] font-bold text-rose-600 hover:underline cursor-pointer"
                          >
                            Hapus
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-2xl border border-dashed border-[#5f1340]/30 bg-[#5f1340]/[0.03] p-3">
            <span className="flex items-center gap-1.5 text-xs font-black text-[#313030]">
              <Users className="h-3.5 w-3.5 text-[#5f1340]" /> Bayarkan Nota Pelanggan Lain (Joinan)
            </span>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={joinQuery}
                onChange={(e) => setJoinQuery(e.target.value)}
                placeholder="Cari no. nota, nama, atau HP pelanggan lain…"
                className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-9 text-xs font-medium text-slate-800 focus:outline-hidden focus:border-[#5f1340]"
              />
              {joinSearching && (
                <Loader2 className="absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-slate-400" />
              )}
            </div>
            {joinQuery.trim().length >= 3 && !joinSearching && joinResults.length === 0 && (
              <p className="px-1 text-[11px] text-slate-400">Tidak ada nota belum lunas yang cocok.</p>
            )}
            {joinResults.length > 0 && (
              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {joinResults.map((r) => {
                  const sisa = Math.max(0, (parseFloat(r.grand_total) || 0) - (parseFloat(r.paid_amount) || 0));
                  const added = unpaidOrders.some((o) => Number(o.dbId || o.id) === Number(r.id));
                  return (
                    <button
                      key={r.id}
                      type="button"
                      disabled={added}
                      onClick={() => addExtraOrder(r)}
                      className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left hover:border-[#5f1340] disabled:opacity-50 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <span className="block text-xs font-black text-[#313030]">{r.order_no}</span>
                        <span className="block truncate text-[10px] text-slate-500">
                          {r.customer_name || '-'} · {r.outlet_name} · {fmtNotaDate(r.order_date)}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-xs font-black text-rose-600">Rp {sisa.toLocaleString('id-ID')}</span>
                        {added ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <Plus className="h-4 w-4 text-[#5f1340]" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="p-4 bg-gradient-to-r from-amber-500/10 via-amber-50 to-amber-100/40 border border-amber-200/80 rounded-2xl flex items-center justify-between">
            <div>
              <span className="text-[10px] font-extrabold text-amber-800 uppercase tracking-wider block">
                Total Pelunasan Gabungan ({selectedOrders.length} Nota Selected)
              </span>
              <span className="text-lg sm:text-xl font-black text-[#5f1340]">
                Rp {totalSelectedAmount.toLocaleString('id-ID')}
              </span>
            </div>
            <span className="px-3 py-1 bg-amber-500 text-white text-xs font-black rounded-xl text-center">
              {hasJoinan(selectedOrders) ? 'Joinan · 1x Bayar' : '1 Kali Bayar'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              {isSplit && (
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-black text-[#5f1340] uppercase tracking-wider">Metode 1</span>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold text-slate-500">Nominal</span>
                    <RupiahAmountInput value={mainAmount} onChange={setMainAmount} />
                  </div>
                </div>
              )}
              <CascadingPaymentSelector
                allowPartialWallet
                partialWalletLabel="sisanya metode lain"
                mainCategory={mainCategory}
                setMainCategory={handleMainCategory}
                edcCardType={edcCardType}
                setEdcCardType={setEdcCardType}
                isCrossTransfer={isCrossTransfer}
                setIsCrossTransfer={setIsCrossTransfer}
                crossBankOutletId={crossBankOutletId}
                setCrossBankOutletId={setCrossBankOutletId}
                activeOutletId={activeOutletId}
                activeOutletName={activeOutletName}
                selectedCustomer={payerWithWallets}
                grandTotal={isSplit ? splitPayments[0]?.amount || 0 : totalSelectedAmount}
              />
              {isSplit && !noProof && (
                <div className="mt-3">
                  <PaymentProofFields orderNo="Pelunasan Gabungan" file={proofFile} onFile={setProofFile} />
                </div>
              )}
              {isSplit && (
                <div className="mt-3">
                  <BackdatePaymentField compact label="Tanggal Bayar Metode 1" value={paidDate} onChange={setPaidDate} paymentMethod={mainCategory} minDate={latestOrderDate} />
                </div>
              )}
            </div>

            {splitPayments.slice(1).map((l, idx) => {
              const isLast = idx === splitLines.length - 1;
              const lineWallet = isWalletPaymentMethod(l.mainCategory);
              return (
                <div key={l.key} className="sm:col-span-2 p-4 border border-dashed border-[#5f1340]/30 rounded-2xl bg-[#fdf7fa] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-black text-[#5f1340] uppercase tracking-wider">Metode {idx + 2}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-slate-500">{isLast ? 'Sisa' : 'Nominal'}</span>
                      {isLast ? (
                        <span className="w-40 px-3 py-2 bg-slate-100 border border-slate-200 rounded-xl text-sm font-black text-right text-[#313030]">
                          Rp {formatRupiah(l.amount) || '0'}
                        </span>
                      ) : (
                        <RupiahAmountInput value={l.amount} onChange={(v) => updateSplitLine(l.key, { amount: v })} />
                      )}
                      <button
                        type="button"
                        onClick={() => removeSplitLine(l.key)}
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                        title="Hapus metode ini"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <CascadingPaymentSelector
                    allowPartialWallet
                    partialWalletLabel="sisanya metode lain"
                    mainCategory={l.mainCategory}
                    setMainCategory={(v) => updateSplitLine(l.key, { mainCategory: v })}
                    edcCardType={l.edcCardType}
                    setEdcCardType={(v) => updateSplitLine(l.key, { edcCardType: v })}
                    isCrossTransfer={l.isCrossTransfer}
                    setIsCrossTransfer={(v) => updateSplitLine(l.key, { isCrossTransfer: v })}
                    crossBankOutletId={l.crossBankOutletId}
                    setCrossBankOutletId={(v) => updateSplitLine(l.key, { crossBankOutletId: v })}
                    activeOutletId={activeOutletId}
                    activeOutletName={activeOutletName}
                    selectedCustomer={payerWithWallets}
                    grandTotal={l.amount}
                  />
                  <BackdatePaymentField
                    compact
                    label={`Tanggal Bayar Metode ${idx + 2}`}
                    value={l.paidDate || ''}
                    onChange={(v) => updateSplitLine(l.key, { paidDate: v })}
                    paymentMethod={l.mainCategory}
                    minDate={latestOrderDate}
                  />
                  {l.mainCategory !== 'Tunai' && !lineWallet && (
                    <PaymentProofFields
                      orderNo={`Pelunasan Gabungan (Metode ${idx + 2})`}
                      file={l.proofFile}
                      onFile={(f) => updateSplitLine(l.key, { proofFile: f })}
                    />
                  )}
                </div>
              );
            })}

            <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
              {!isSplit ? (
                <button
                  type="button"
                  onClick={startSplit}
                  className="px-3.5 py-2 rounded-xl border border-[#5f1340]/40 text-[#5f1340] text-xs font-bold hover:bg-[#5f1340]/5 cursor-pointer flex items-center gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" /> Split Pembayaran (lebih dari 1 metode)
                </button>
              ) : (
                <>
                  {splitLines.length < 3 && (
                    <button
                      type="button"
                      onClick={addSplitLine}
                      className="px-3.5 py-2 rounded-xl border border-[#5f1340]/40 text-[#5f1340] text-xs font-bold hover:bg-[#5f1340]/5 cursor-pointer flex items-center gap-1.5"
                    >
                      <Plus className="h-3.5 w-3.5" /> Tambah Metode
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSplitLines([])}
                    className="px-3.5 py-2 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold hover:bg-slate-200 cursor-pointer"
                  >
                    Batalkan Split
                  </button>
                  {splitAllocated >= totalSelectedAmount && (
                    <span className="text-[11px] font-bold text-rose-600">
                      Nominal metode sebelumnya melebihi total tagihan.
                    </span>
                  )}
                </>
              )}
            </div>

            {!isSplit && (
              <div className="sm:col-span-2">
                <BackdatePaymentField value={paidDate} onChange={setPaidDate} paymentMethod={mainCategory} minDate={latestOrderDate} />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 block">Nominal Pelunasan (Rp)</label>
              <div className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-xs font-black text-slate-900">
                Rp {totalSelectedAmount.toLocaleString('id-ID')}
              </div>
              <p className="text-[10px] text-slate-500 font-medium">
                Terkunci sesuai total sisa tagihan. Kelebihan bayar diajukan lewat aksi Refund di Riwayat.
              </p>
            </div>

            <div className={`sm:col-span-2 ${isSplit ? 'hidden' : ''}`}>
              {isWalletPay ? (
                <p className="text-[11px] font-bold text-slate-500 leading-relaxed">
                  Potong saldo: tanpa bukti bayar.
                </p>
              ) : mainCategory === 'Tunai' ? (
                <p className="text-[11px] font-bold text-slate-500 leading-relaxed">
                  Pembayaran tunai: bukti diunggah setelah nota dicetak dan ditandatangani konsumen.
                </p>
              ) : (
                <PaymentProofFields orderNo="Pelunasan Gabungan" file={proofFile} onFile={setProofFile} />
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 block">Catatan Tambahan untuk Tim Finance</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Contoh : Transfer gabungan atas nama Bpk Budi (BCA 80rb)"
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:outline-hidden focus:border-[#5f1340]"
            />
          </div>
        </div>

        <div className="p-4 bg-slate-50 border-t border-[#e0e0e0] flex items-center justify-end gap-3 shrink-0">
          <div className="flex gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold rounded-xl cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={isSubmitting || selectedOrderIds.length === 0}
              onClick={requestSubmitBatch}
              className="flex-1 sm:flex-initial px-6 py-2.5 bg-[#5f1340] hover:bg-[#4d0f33] disabled:opacity-50 text-white text-xs font-black rounded-xl flex items-center justify-center gap-2 cursor-pointer shadow-md transition-all"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Memproses Pelunasan...</span>
                </>
              ) : (
                <>
                  <Receipt className="h-4 w-4 text-amber-300" />
                  <span>Proses & Cetak Nota Gabungan</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {showPayPinModal && (
        <PinVerifyModal
          outletId={activeOutletId || localStorage.getItem('activeOutletId')}
          mode="pin"
          title="PIN Pelunasan Gabungan"
          description="Masukkan PIN frontliner yang menerima pelunasan (jumlah digit bebas)."
          submitLabel="Lanjut Proses Pelunasan"
          onCancel={() => setShowPayPinModal(false)}
          onVerified={({ employeeId }) => handleSubmitBatch(employeeId)}
        />
      )}
    </div>,
    document.body
  );
}
