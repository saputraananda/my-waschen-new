import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  ChevronLeft,
  ChevronRight,
  Printer,
  CheckCircle2,
  Clock,
  AlertCircle,
  Truck,
  Layers,
  X,
  RotateCcw,
  CreditCard,
  Upload,

  History,
  ExternalLink,
  QrCode,
  MessageCircle
} from 'lucide-react';
import axios from 'axios';
import { formatName } from '../../../utils/FormatName.js';

import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import { STATUS_STEPS, DEFAULT_WORK_STATUSES, getWorkPercentage, percentageTone, formatWorkPercentage } from '../../../utils/workStatusMeta.js';
import { NOTA_QUEUE_TABS, matchesNotaQueueTab, getNotaQueueLabel } from '../../../utils/notaQueueMeta.js';
import CascadingPaymentSelector, { resolvePaymentMethodString, isWalletPaymentMethod } from '../../../components/CascadingPaymentSelector.jsx';
import PaymentProofFields from '../../../components/PaymentProofFields.jsx';
import BackdatePaymentField, { paidDatePayload } from '../../../components/BackdatePaymentField.jsx';
import PaymentAmountField, { PAY_MODE_FULL, resolvePayAmount } from '../../../components/PaymentAmountField.jsx';
import SplitPaymentLines, { computeSplitPayments, validateSplitPayments, buildSplitPayload } from '../../../components/SplitPaymentLines.jsx';
import TransactionBarcodeCard from '../../../components/TransactionBarcodeCard.jsx';
import ModalLacakNota from '../../../components/ModalLacakNota.jsx';
import ChangeFulfillmentModal from '../../../components/ChangeFulfillmentModal.jsx';
import PinVerifyModal from '../../Shift/PinVerifyModal.jsx';
import { useShiftOptional } from '../../../context/ShiftContext.jsx';
import DateModeFilter from '../../../components/DateModeFilter.jsx';
import { passesDateModeFilter, formatDateKeyId, getOrderDateKey } from '../../../utils/dateCutoffFilter.js';
import { paymentProofOptional } from '../../../utils/authSession.js';
import { ProofLink } from '../../../components/ImageLightbox.jsx';
import {
  sendCustomerNotaWhatsAppFromOrder,
  describeCustomerNotaWaResult
} from '../../../utils/customerNotaWhatsApp.js';

export default function TrackingService({
  filteredOrders,
  orders,
  ordersLoading = false,
  searchQuery,
  setSearchQuery,
  activeFilterTab,
  setActiveFilterTab,
  handlePrintNota,
  fetchLiveDashboardData,
  dateMode,
  setDateMode,
  rangeStart,
  setRangeStart,
  rangeEnd,
  setRangeEnd,
  cutoffMonth,
  setCutoffMonth
}) {
  const navigate = useNavigate();
  const { showAlert } = useAppDialog();
  const shiftCtx = useShiftOptional();
  const ensureShiftForOrder = shiftCtx?.ensureShiftForOrder;
  /** Shift belum dibuka → munculkan modal Open Shift dan batalkan aksi, sama
   *  seperti stat card & menu cepat di dashboard. */
  const guardShift = () => (
    typeof ensureShiftForOrder === 'function' ? ensureShiftForOrder() : true
  );
  const [selectedOrderModal, setSelectedOrderModal] = useState(null);
  const [isLacakModalOpen, setIsLacakModalOpen] = useState(false);
  const [workStatusOptions, setWorkStatusOptions] = useState(DEFAULT_WORK_STATUSES);
  const [updatingItemId, setUpdatingItemId] = useState(null);
  const [outlets, setOutlets] = useState([]);

  // Payment update modal (sama seperti HistoryTransaction & Payment.jsx)
  const [paymentModalOrder, setPaymentModalOrder] = useState(null);
  const [paymentDetail, setPaymentDetail] = useState(null);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [mainCategory, setMainCategory] = useState('Tunai');
  const [edcCardType, setEdcCardType] = useState('Debit Card');
  const [isCrossTransfer, setIsCrossTransfer] = useState(false);
  const [crossBankOutletId, setCrossBankOutletId] = useState(1);
  const [paymentForm, setPaymentForm] = useState({ notes: '' });
  const [paidDate, setPaidDate] = useState('');
  // Lunas (dikunci = sisa) atau Bayar Sebagian (DP susulan)
  const [payMode, setPayMode] = useState(PAY_MODE_FULL);
  const [payAmountText, setPayAmountText] = useState('');
  // Split payment (lebih dari 1 metode): metode 1 = pilihan utama, baris tambahan di splitLines
  const [splitLines, setSplitLines] = useState([]);
  const [splitMainAmount, setSplitMainAmount] = useState(0);
  const splitMain = () => ({ mainCategory, edcCardType, isCrossTransfer, crossBankOutletId, proofFile });
  const splitTotalNow = () => resolvePayAmount(payMode, payAmountText, remainingOf(paymentModalOrder)).amount;
  const [proofFile, setProofFile] = useState(null);
  const [cashProof, setCashProof] = useState(null);
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const [isLoadingPayment, setIsLoadingPayment] = useState(false);
  const [sendingNotaWa, setSendingNotaWa] = useState(false);
  const [fulfillmentModalOpen, setFulfillmentModalOpen] = useState(false);
  const [showPayPinModal, setShowPayPinModal] = useState(false);
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(1);

  const normalizePaymentStatus = (status) => {
    if (status === 'Belum Lunas') return 'Outstanding';
    return status || 'Outstanding';
  };

  useEffect(() => {
    axios.get('/api/masters/work-statuses')
      .then((res) => {
        if (res.data?.success && res.data.data?.length) {
          setWorkStatusOptions(res.data.data.map((s) => s.name || s.label).filter(Boolean));
        }
      })
      .catch(() => setWorkStatusOptions(DEFAULT_WORK_STATUSES));
  }, []);

  const handleKirimNotaDigital = async (e, order) => {
    if (e) e.stopPropagation();
    const target = order || selectedOrderModal;
    if (!target?.id || sendingNotaWa) return;
    setSendingNotaWa(true);
    try {
      const result = await sendCustomerNotaWhatsAppFromOrder(target, { fetchDetail: true });
      const info = describeCustomerNotaWaResult(result);
      if (info) showAlert(info);
    } catch (err) {
      showAlert({
        title: 'Gagal Kirim Nota',
        message: err?.code === 'NO_PHONE'
          ? 'Nomor WhatsApp pelanggan kosong.'
          : (err?.message || 'Tidak bisa membuka WhatsApp'),
        type: 'error'
      });
    } finally {
      setSendingNotaWa(false);
    }
  };

  const openOrderModal = (order) => {
    if (!guardShift()) return;
    setSelectedOrderModal(order);
  };

  const handleUpdateItemStatus = async (item, nextStatus) => {
    if (!selectedOrderModal?.dbId || !item?.id) {
      showAlert({ title: 'Gagal Update', message: 'ID item tidak valid', type: 'error' });
      return;
    }
    if ((item.status || selectedOrderModal.workStatus) === nextStatus) return;

    setUpdatingItemId(item.id);
    try {
      const res = await axios.patch(
        `/api/transactions/${selectedOrderModal.dbId}/items/${item.id}/status`,
        {
          workStatus: nextStatus,
          employeeId: parseInt(localStorage.getItem('employeeId'), 10) || 167
        }
      );
      if (!res.data?.success) {
        showAlert({ title: 'Gagal Update', message: res.data?.message || 'Gagal mengubah status item', type: 'error' });
        return;
      }

      const accumulated = res.data.data?.workStatus || nextStatus;
      setSelectedOrderModal((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          workStatus: accumulated,
          items: (prev.items || []).map((it) => (
            it.id === item.id ? { ...it, status: nextStatus } : it
          ))
        };
      });
      showAlert({ title: 'Status Item Diperbarui', message: `${item.serviceName || 'Item'} → ${nextStatus}`, type: 'success' });
      if (typeof fetchLiveDashboardData === 'function') fetchLiveDashboardData();
    } catch (err) {
      console.error('Gagal update status item:', err);
      showAlert({ title: 'Gagal Update', message: err.response?.data?.message || 'Koneksi server gagal', type: 'error' });
    } finally {
      setUpdatingItemId(null);
    }
  };

  const openPaymentModal = async (order, e) => {
    if (e) e.stopPropagation();
    // Tombol bayar menghentikan propagasi, jadi guard row tidak kena — cek lagi.
    if (!guardShift()) return;
    const initialBalance = parseFloat(
      order.memberBalance ?? order.member_balance ?? order.customerBalance ?? order.deposit_balance ?? order.customer_deposit_balance ?? 0
    ) || 0;
    const modalOrder = {
      ...order,
      grandTotal: order.grandTotal ?? order.totalAmount ?? 0,
      paidAmount: order.paidAmount ?? 0,
      memberBalance: initialBalance,
      customerBalance: initialBalance
    };
    setPaymentModalOrder(modalOrder);
    setCashProof(null);
    setMainCategory('Tunai');
    setEdcCardType('Debit Card');
    setIsCrossTransfer(false);
    setCrossBankOutletId(1);
    setPaymentForm({ notes: '' });
    setPaidDate('');
    setPayMode(PAY_MODE_FULL);
    setPayAmountText('');
    setSplitLines([]);
    setSplitMainAmount(0);
    setProofFile(null);
    setIsLoadingPayment(true);
    try {
      const [logsRes, methodsRes] = await Promise.all([
        axios.get(`/api/history/transactions/${order.dbId || order.id}/payments`),
        axios.get('/api/masters/payment-methods')
      ]);
      if (logsRes.data?.success) {
        const detail = logsRes.data.data;
        setPaymentDetail(detail);
        // Saldo member diambil fresh dari join mst_customer di endpoint payments
        const freshBal = parseFloat(
          detail?.order?.member_balance ?? detail?.order?.customer_deposit_balance ?? initialBalance
        ) || 0;
        setPaymentModalOrder((prev) => (prev ? {
          ...prev,
          memberBalance: freshBal,
          customerBalance: freshBal,
          walletBalances: detail?.order?.wallet_balances || null,
          grandTotal: detail?.grandTotal ?? prev.grandTotal,
          paidAmount: detail?.paidAmount ?? prev.paidAmount,
          paymentStatus: detail?.order?.payment_status || prev.paymentStatus
        } : prev));
      }
      if (methodsRes.data?.success) {
        setPaymentMethods(methodsRes.data.data || []);
      }
    } catch (err) {
      console.error('Gagal memuat detail pembayaran:', err);
      showAlert({ title: 'Gagal Memuat', message: err.response?.data?.message || 'Tidak dapat memuat riwayat pembayaran', type: 'error' });
    } finally {
      setIsLoadingPayment(false);
    }
  };

  // Nominal pelunasan dikunci = sisa tagihan (Phase 13)
  const remainingOf = (order) => paymentDetail?.remaining
    ?? Math.max(0, (order?.grandTotal || 0) - (order?.paidAmount || 0));

  const requestSubmitPaymentUpdate = () => {
    if (!paymentModalOrder) return;
    if (normalizePaymentStatus(paymentModalOrder.paymentStatus) === 'Lunas' || remainingOf(paymentModalOrder) <= 0) {
      showAlert({ title: 'Sudah Lunas', message: 'Nota ini sudah lunas.', type: 'error' });
      return;
    }
    if (splitLines.length) {
      const splitCheck = resolvePayAmount(payMode, payAmountText, remainingOf(paymentModalOrder));
      const splitErr = splitCheck.error || validateSplitPayments(
        computeSplitPayments({ total: splitCheck.amount, main: splitMain(), mainAmount: splitMainAmount, lines: splitLines }),
        { total: splitCheck.amount, customer: paymentModalOrder }
      );
      if (splitErr) {
        showAlert({ title: 'Split Belum Sesuai', message: splitErr, type: 'warning' });
        return;
      }
      setShowPayPinModal(true);
      return;
    }
    if (mainCategory !== 'Tunai' && !isWalletPaymentMethod(mainCategory) && !proofFile && !paymentProofOptional()) {
      showAlert({
        title: 'Bukti Pembayaran Wajib',
        message: 'Foto atau PDF bukti bayar wajib untuk pembayaran selain tunai.',
        type: 'warning'
      });
      return;
    }
    const payCheck = resolvePayAmount(payMode, payAmountText, remainingOf(paymentModalOrder));
    if (payCheck.error) {
      showAlert({ title: 'Nominal Belum Sesuai', message: payCheck.error, type: 'warning' });
      return;
    }
    setShowPayPinModal(true);
  };

  // Tutup modal; kalau pembayaran tunai sudah tersimpan (tahap unggah bukti), muat ulang dashboard
  const closePaymentModal = () => {
    const alreadyPaid = Boolean(cashProof);
    setPaymentModalOrder(null);
    setPaymentDetail(null);
    setCashProof(null);
    setProofFile(null);
    if (alreadyPaid) {
      setSelectedOrderModal(null);
      if (typeof fetchLiveDashboardData === 'function') fetchLiveDashboardData();
    }
  };

  const saveCashProof = async () => {
    if (!cashProof?.txnId || !proofFile) return;
    setIsSubmittingPayment(true);
    try {
      const fd = new FormData();
      fd.append('proof', proofFile);
      await axios.post(`/api/history/transactions/${cashProof.txnId}/payment-proof`, fd, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
      });
      setCashProof(null);
      setProofFile(null);
      setPaymentModalOrder(null);
      setPaymentDetail(null);
      setSelectedOrderModal(null);
      if (typeof fetchLiveDashboardData === 'function') fetchLiveDashboardData();
    } catch (err) {
      showAlert({ title: 'Gagal Upload', message: err.response?.data?.message || 'Gagal upload bukti pembayaran', type: 'error' });
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const handleSubmitPaymentUpdate = async (cashierEmployeeId) => {
    if (!paymentModalOrder) return;
    const addAmount = remainingOf(paymentModalOrder);
    const payPlan = resolvePayAmount(payMode, payAmountText, addAmount);
    const resolvedCashierId = Number(cashierEmployeeId);
    if (!resolvedCashierId) {
      showAlert({
        title: 'PIN Tidak Valid',
        message: 'Identitas kasir dari PIN tidak ditemukan.',
        type: 'error'
      });
      return;
    }

    if (normalizePaymentStatus(paymentModalOrder.paymentStatus) === 'Lunas') {
      showAlert({ title: 'Sudah Lunas', message: 'Nota ini sudah lunas.', type: 'error' });
      return;
    }
    if (addAmount <= 0) {
      showAlert({
        title: 'Nominal Kosong',
        message: 'Nominal bayar wajib diisi sebelum menyimpan pembayaran.',
        type: 'warning'
      });
      return;
    }

    const resolvedMethod = resolvePaymentMethodString({
      mainCategory,
      edcCardType,
      isCrossTransfer,
      crossBankOutletId,
      activeOutletId: localStorage.getItem('activeOutletId') || 2,
      activeOutletName: localStorage.getItem('activeOutletName') || 'Waschen Laundry Citra Gran',
      outlets
    });

    setShowPayPinModal(false);
    setIsSubmittingPayment(true);
    try {
      const txnId = paymentModalOrder.dbId || paymentModalOrder.id;
      let proofUrl = paymentDetail?.order?.payment_proof_url || paymentModalOrder.paymentProofUrl || null;

      if (proofFile && mainCategory !== 'Tunai' && !isWalletPaymentMethod(mainCategory)) {
        const fd = new FormData();
        fd.append('proof', proofFile);
        const up = await axios.post(`/api/history/transactions/${txnId}/payment-proof?stage=before_payment`, fd, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
        });
        proofUrl = up.data?.data?.paymentProofUrl || proofUrl;
      }

      // Split: unggah bukti tiap metode lalu kirim rincian per metode
      const splitPays = splitLines.length
        ? await buildSplitPayload(
          computeSplitPayments({ total: payPlan.amount, main: { ...splitMain(), proofFile: null }, mainAmount: splitMainAmount, lines: splitLines }),
          {
            activeOutletId: localStorage.getItem('activeOutletId') || 2,
            activeOutletName: localStorage.getItem('activeOutletName') || 'Waschen Laundry Citra Gran',
            outlets,
            mainProofUrl: proofFile && mainCategory !== 'Tunai' ? proofUrl : null,
            mainPaidDate: paidDate
          }
        )
        : undefined;

      const res = await axios.patch(`/api/history/transactions/${txnId}/payment`, {
        payments: splitPays,
        additionalAmount: payPlan.amount,
        partial: payPlan.partial,
        paymentMethod: resolvedMethod,
        paymentProofUrl: proofUrl,
        notes: paymentForm.notes || (payPlan.partial ? null : `Pelunasan nota ${paymentModalOrder.id}`),
        cashierEmployeeId: resolvedCashierId,
        paidDate: paidDatePayload(paidDate)
      });

      const updated = res.data?.data;
      if (mainCategory === 'Tunai' || splitLines.some((l) => l.mainCategory === 'Tunai')) {
        setCashProof({ txnId, orderNo: paymentModalOrder.id });
        setProofFile(null);
        // Ringkasan modal (Sudah Bayar / Sisa / riwayat) ikut diperbarui
        axios.get(`/api/history/transactions/${txnId}/payments`)
          .then((r) => { if (r.data?.success) setPaymentDetail(r.data.data); })
          .catch(() => {});
        showAlert({
          title: 'Pembayaran Tunai Tersimpan',
          message: 'Cetak nota, minta tanda tangan konsumen, lalu unggah fotonya.',
          type: 'success'
        });
        return;
      }
      showAlert({
        title: 'Pembayaran Diperbarui',
        message: `Nota ${paymentModalOrder.id} — ${updated?.paymentStatus || 'OK'}`,
        type: 'success'
      });
      setPaymentModalOrder(null);
      setPaymentDetail(null);
      setSelectedOrderModal(null);
      if (typeof fetchLiveDashboardData === 'function') {
        fetchLiveDashboardData();
      }
    } catch (err) {
      console.error('Gagal memperbarui pembayaran:', err);
      showAlert({ title: 'Gagal Bayar', message: err.response?.data?.message || 'Terjadi kesalahan sistem', type: 'error' });
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  // Filter tanggal dikontrol dari Dashboard (sama dengan Ringkasan Operasional)
  const dateFilterState = { mode: dateMode, start: rangeStart, end: rangeEnd, cutoffMonth };

  const passesDateFilter = (order) => passesDateModeFilter(order, dateFilterState);

  // filteredOrders sudah difilter tab antrean di Dashboard; di sini hanya filter tanggal
  const displayOrders = filteredOrders
    .filter(passesDateFilter)
    .slice()
    .sort((a, b) => (b.rawDate?.getTime?.() || 0) - (a.rawDate?.getTime?.() || 0));

  const totalPages = pageSize === 'all' ? 1 : Math.max(1, Math.ceil(displayOrders.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageStart = pageSize === 'all' ? 0 : (currentPage - 1) * pageSize;
  const pagedOrders = pageSize === 'all'
    ? displayOrders
    : displayOrders.slice(pageStart, pageStart + pageSize);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, activeFilterTab, dateMode, rangeStart, rangeEnd, cutoffMonth, pageSize]);

  const getTabCount = (tabName) => {
    const baseList = orders.filter(passesDateFilter);
    if (tabName === 'Semua') return baseList.length;
    return baseList.filter((o) => matchesNotaQueueTab(o, tabName)).length;
  };

  return (
    <div id="tracking-service-section" className="bg-white border border-[#e0e0e0]/70 rounded-3xl shadow-xs flex flex-col overflow-hidden transition-all duration-300">
      {/* Header: judul + toolbar wrap */}
      <div className="p-4 sm:p-5 border-b border-[#e0e0e0]/70 bg-slate-50/50 flex flex-col gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-extrabold text-[#313030] tracking-tight">Tabel Transaksi</h3>
          </div>
          <p className="text-xs text-slate-400 font-medium mt-0.5">Filter berdasarkan progress nota, pembayaran & pengambilan barang</p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="relative w-full sm:flex-1 sm:min-w-[14rem] sm:max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
            <input
              id="tracking-search-input"
              type="text"
              placeholder="Contoh : WS-0826001 / Budi"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-7 py-1.5 border border-[#e0e0e0] rounded-xl text-xs bg-white focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340] outline-none font-medium text-[#313030]"
            />
            {searchQuery && (
              <button type="button" onClick={() => setSearchQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs font-bold leading-none">&times;</button>
            )}
          </div>

          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:overflow-visible sm:ml-auto">
            <button
              type="button"
              onClick={() => setIsLacakModalOpen(true)}
              className="shrink-0 px-3 py-1.5 bg-white border border-[#e0e0e0] hover:border-[#5f1340] text-[#5f1340] font-black rounded-xl text-xs flex items-center gap-1.5 cursor-pointer shadow-2xs transition-colors"
              title="Scan Barcode / QR Kamera untuk lacak nota"
            >
              <QrCode className="h-3.5 w-3.5" />
              <span>Scan</span>
            </button>

            <DateModeFilter
              mode={dateMode}
              onModeChange={setDateMode}
              rangeStart={rangeStart}
              rangeEnd={rangeEnd}
              onRangeStartChange={setRangeStart}
              onRangeEndChange={setRangeEnd}
              cutoffMonth={cutoffMonth}
              onCutoffMonthChange={setCutoffMonth}
              className="shrink-0 flex-nowrap"
            />
          </div>
        </div>
      </div>

      {/* Filter Tabs — satu baris, geser horizontal di layar sempit */}
      <div className="px-4 sm:px-5 border-b border-[#e0e0e0]/60 flex items-center gap-1.5 py-2.5 bg-slate-50/30 overflow-x-auto no-scrollbar">
        {['Semua', ...NOTA_QUEUE_TABS.map((t) => t.key)].map((tab) => {
          const active = activeFilterTab === tab;
          const count = getTabCount(tab);
          const label = tab === 'Semua' ? 'Semua' : (NOTA_QUEUE_TABS.find((t) => t.key === tab)?.label || tab);
          const [head, ...rest] = label.split(' · ');

          return (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveFilterTab(tab)}
              title={label}
              className={`shrink-0 px-3 py-1.5 rounded-xl text-[11px] transition-all duration-200 cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                active
                  ? 'bg-[#5f1340] text-white shadow-2xs'
                  : 'bg-white border border-[#e0e0e0]/70 text-slate-600 hover:border-[#5f1340]/40 hover:text-[#5f1340]'
              }`}
            >
              <span className="font-extrabold">{head}</span>
              {rest.length > 0 && (
                <span className={`font-bold ${active ? 'text-white/70' : 'text-slate-400'}`}>
                  {rest.join(' · ')}
                </span>
              )}
              <span className={`px-1.5 rounded-full text-[9px] font-black ${
                active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
              }`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Table / empty state ringkas */}
      {displayOrders.length === 0 ? (
        <div className="px-5 py-6 text-center text-xs text-slate-400 font-semibold">
          {ordersLoading ? 'Memuat transaksi…' : 'Tidak ada data antrean yang sesuai dengan filter.'}
        </div>
      ) : (
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#e0e0e0]/70 text-[10px] uppercase font-extrabold text-slate-400 tracking-wider bg-slate-50/70">
              <th className="py-3.5 px-6">No. Struk Nota</th>
              <th className="py-3.5 px-6">Tanggal Pembuatan Nota</th>
              <th className="py-3.5 px-6 text-center">Pelanggan</th>
              <th className="py-3.5 px-6 text-center">Status Pengerjaan</th>
              <th className="py-3.5 px-6">Tagihan</th>
              <th className="py-3.5 px-6 text-center">Status Bayar</th>
              <th className="py-3.5 px-6 text-center">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#e0e0e0]/40 text-xs font-medium">
              {pagedOrders.map((order) => {
                const workPct = getWorkPercentage(order.workStatus);
                const pctTone = percentageTone(workPct);

                return (
                  <tr
                    key={order.id}
                    onClick={() => openOrderModal(order)}
                    className="hover:bg-[#5f1340]/[0.03] cursor-pointer transition-colors group"
                    title="Klik untuk update status per item (modal cepat)"
                  >
                    {/* No Struk */}
                    <td className="py-3.5 px-6 font-mono font-black text-[#5f1340] whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm tracking-tight group-hover:underline">{order.id}</span>
                        {order.isDelivery && (
                          <span className="bg-blue-50 text-blue-700 border border-blue-200 text-[8px] font-extrabold px-1.5 py-0.5 rounded-md flex items-center gap-0.5">
                            <Truck className="h-2.5 w-2.5" /> Delivery
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-3.5 px-6 whitespace-nowrap">
                      <span className="font-bold text-[#313030] block">{formatDateKeyId(getOrderDateKey(order))}</span>
                      {order.createdAt && order.createdAt !== '-' && (
                        <span className="text-[10px] text-slate-400 font-semibold">{order.createdAt}</span>
                      )}
                    </td>

                    {/* Pelanggan */}
                    <td className="py-3.5 px-6 text-center">
                      <div className="mx-auto min-w-[160px] max-w-[260px]">
                        <span className="block text-sm sm:text-[15px] font-black text-[#313030] leading-tight break-words">
                          {formatName(order.customerName)}
                        </span>
                        <span className="text-[10px] text-slate-500 font-mono font-bold mt-0.5 block">{order.customerPhone}</span>
                        {order.customerAddress && order.customerAddress !== '-' && (
                          <span
                            className="mt-1 block text-[11px] font-medium text-slate-500 leading-snug line-clamp-2 break-words"
                            title={order.customerAddress}
                          >
                            {order.customerAddress}
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Status Pengerjaan */}
                    <td className="py-3.5 px-6 text-center whitespace-nowrap">
                      <span
                        title={`${getNotaQueueLabel(order)} · ${formatWorkPercentage(order.workStatus)}`}
                        className={`inline-flex items-center justify-center min-w-[52px] px-3 py-1 rounded-full border text-xs font-black shadow-2xs ${pctTone.bg} ${pctTone.text}`}
                      >
                        {formatWorkPercentage(order.workStatus)}
                      </span>
                    </td>

                    {/* Tagihan */}
                    <td className="py-3.5 px-6 font-black text-[#313030] text-sm whitespace-nowrap">
                      Rp {order.totalAmount.toLocaleString('id-ID')}
                    </td>

                    {/* Status Bayar */}
                    <td className="py-3.5 px-6 text-center whitespace-nowrap">
                      {order.paymentStatus === 'Lunas' ? (
                        <span className="px-3 py-1 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-black inline-flex items-center gap-1 shadow-2xs whitespace-nowrap">
                          <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                          <span>Lunas ({order.paymentMethod})</span>
                        </span>
                      ) : order.paymentStatus === 'DP' ? (
                        <button
                          type="button"
                          onClick={(e) => openPaymentModal(order, e)}
                          className="px-3 py-1 rounded-xl bg-amber-50 hover:bg-amber-600 text-amber-800 hover:text-white border border-amber-200 text-[10px] font-black inline-flex items-center gap-1 transition-all shadow-2xs cursor-pointer whitespace-nowrap group/pay"
                          title="Klik untuk update pembayaran / pelunasan"
                        >
                          <AlertCircle className="h-3 w-3" />
                          <span>DP ({order.paymentMethod})</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => openPaymentModal(order, e)}
                          className="px-3 py-1 rounded-xl bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 text-[10px] font-black inline-flex items-center gap-1 transition-all shadow-2xs cursor-pointer whitespace-nowrap group/pay"
                          title="Klik untuk update pembayaran / pelunasan"
                        >
                          <AlertCircle className="h-3 w-3 text-rose-600 group-hover/pay:text-white" />
                          <span>Outstanding</span>
                        </button>
                      )}
                    </td>

                    {/* Aksi Kasir */}
                    <td className="py-3.5 px-6 text-center whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePrintNota(order);
                          }}
                          className="p-2 rounded-xl border border-[#e0e0e0] bg-white hover:bg-[#5f1340] hover:text-white text-slate-700 transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center group/print"
                          title="Cetak Struk Nota Bluetooth"
                        >
                          <Printer className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleKirimNotaDigital(e, order)}
                          disabled={sendingNotaWa || !order.customerPhone || order.customerPhone === '-'}
                          className="p-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-600 hover:text-white text-emerald-700 transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed"
                          title="Kirim Nota Digital ke WhatsApp"
                        >
                          <MessageCircle className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
          }
          </tbody>
        </table>
      </div>
      )}

      {/* Table footer */}
      <div className="px-4 py-2.5 border-t border-[#e0e0e0]/70 bg-slate-50/50 flex flex-wrap justify-between items-center gap-2 text-[10px] text-slate-400 font-bold">
        <span>
          Menampilkan {pagedOrders.length === 0 ? 0 : pageStart + 1}–{pageStart + pagedOrders.length} dari {displayOrders.length} transaksi
        </span>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5">
            <span>Baris</span>
            <select
              value={String(pageSize)}
              onChange={(e) => setPageSize(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              className="px-2 py-1 rounded-lg border border-[#e0e0e0] bg-white text-[11px] font-bold text-[#313030] outline-none focus:border-[#5f1340] cursor-pointer"
            >
              <option value="10">10</option>
              <option value="50">50</option>
              <option value="100">100</option>
              <option value="all">All</option>
            </select>
          </label>
          {pageSize !== 'all' && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setPage(Math.max(1, currentPage - 1))}
                className="p-1.5 rounded-lg border border-[#e0e0e0] bg-white disabled:opacity-40 hover:bg-slate-100 cursor-pointer disabled:cursor-not-allowed"
                aria-label="Halaman sebelumnya"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[4.5rem] text-center text-[#313030]">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setPage(Math.min(totalPages, currentPage + 1))}
                className="p-1.5 rounded-lg border border-[#e0e0e0] bg-white disabled:opacity-40 hover:bg-slate-100 cursor-pointer disabled:cursor-not-allowed"
                aria-label="Halaman berikutnya"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Modal Rincian Status Per Item */}
      {selectedOrderModal && (
        <div className="fixed inset-0 z-50 bg-[#313030]/60 backdrop-blur-sm flex justify-center items-center p-4">
          <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-2xl shadow-2xl overflow-hidden animate-fade-in flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="p-5 border-b border-[#e0e0e0] flex justify-between items-center bg-gradient-to-r from-slate-50 via-white to-pink-50/20">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-black text-[#313030]">Rincian Status Nota {selectedOrderModal.id}</h3>
                  <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border ${percentageTone(getWorkPercentage(selectedOrderModal.workStatus)).bg} ${percentageTone(getWorkPercentage(selectedOrderModal.workStatus)).text}`}>
                    Akumulasi: {formatWorkPercentage(selectedOrderModal.workStatus)}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">Detail pengerjaan item cucian & status pelunasan</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrderModal(null)}
                className="p-1.5 hover:bg-slate-100 rounded-xl text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto flex flex-col gap-5 text-xs">
              {/* Customer & Order Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 bg-slate-50 border border-[#e0e0e0] rounded-2xl">
                <div>
                  <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Pelanggan</span>
                  <span className="font-extrabold text-[#313030] text-sm mt-0.5 block">{selectedOrderModal.customerName}</span>
                  <span className="text-[10px] text-slate-500 font-mono font-bold">{selectedOrderModal.customerPhone}</span>
                  {selectedOrderModal.customerAddress && selectedOrderModal.customerAddress !== '-' && (
                    <span className="mt-1 block text-[11px] text-slate-500 leading-snug break-words">
                      {selectedOrderModal.customerAddress}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Kategori & Parfum</span>
                  <span className="font-extrabold text-[#313030] mt-0.5 block">{selectedOrderModal.serviceType}</span>
                  <span className="text-[10px] text-pink-700 font-bold block">Aroma: {selectedOrderModal.perfume || 'Standar'}</span>
                  <div className="mt-1 flex items-center gap-2 flex-wrap">
                    <span className={`text-[9px] font-extrabold px-1.5 py-0.5 rounded-full border ${
                      selectedOrderModal.isDelivery
                        ? 'bg-orange-50 text-orange-700 border-orange-200'
                        : 'bg-slate-100 text-slate-600 border-slate-200'
                    }`}>
                      {selectedOrderModal.isDelivery ? 'Diantar' : 'Ambil di outlet'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFulfillmentModalOpen(true)}
                      className="text-[10px] font-black text-[#5f1340] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Truck className="h-3 w-3" />
                      Ubah pengambilan
                    </button>
                  </div>
                </div>
                <div>
                  <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Tagihan & Bayar</span>
                  <span className="font-black text-[#5f1340] text-sm mt-0.5 block">Rp {selectedOrderModal.totalAmount.toLocaleString('id-ID')}</span>
                  <span className={`text-[10px] font-extrabold ${selectedOrderModal.paymentStatus === 'Lunas' ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {selectedOrderModal.paymentStatus} ({selectedOrderModal.paymentMethod})
                  </span>
                </div>
              </div>

              {/* Barcode & QR Code Section */}
              <TransactionBarcodeCard
                orderNo={selectedOrderModal.id}
                barcodeValue={selectedOrderModal.barcode || selectedOrderModal.id}
                onPrint={() => handlePrintNota(selectedOrderModal)}
              />

              {/* Rincian Status Per Item Section */}
              <div>
                <div className="flex justify-between items-center mb-2.5">
                  <h4 className="font-black text-[#313030] text-xs uppercase tracking-wider flex items-center gap-1.5">
                    <Layers className="h-4 w-4 text-[#5f1340]" />
                    <span>Rincian Pengerjaan Item Cucian ({selectedOrderModal.items?.length || 1} Item)</span>
                  </h4>
                  <span className="text-[10px] text-slate-400">Ubah status via dropdown per item</span>
                </div>

                <div className="border border-[#e0e0e0] rounded-2xl overflow-hidden">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-100/70 border-b border-[#e0e0e0] text-[10px] uppercase font-extrabold text-slate-500 tracking-wider">
                        <th className="py-2.5 px-4">Nama Item / Layanan</th>
                        <th className="py-2.5 px-4">Qty</th>
                        <th className="py-2.5 px-4">Status Item</th>
                        <th className="py-2.5 px-4 text-right">Subtotal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e0e0e0] text-xs font-semibold">
                      {(selectedOrderModal.items && selectedOrderModal.items.length > 0) ? (
                        selectedOrderModal.items.map((it, idx) => {
                          const currentStatus = it.status || selectedOrderModal.workStatus || 'Antrean';
                          const itemMeta = STATUS_STEPS[currentStatus] || { text: 'text-slate-600', bg: 'bg-slate-100 border-slate-200', icon: Clock };
                          const options = workStatusOptions.includes(currentStatus)
                            ? workStatusOptions
                            : [currentStatus, ...workStatusOptions];

                          return (
                            <tr key={it.id || idx} className="hover:bg-slate-50">
                              <td className="py-3 px-4">
                                <span className="font-extrabold text-[#313030] block">{it.serviceName || selectedOrderModal.serviceType}</span>
                                <div className="flex items-center gap-1 flex-wrap mt-0.5">
                                  {(it.is_dry_clean === 1 || it.isDryClean || it.laundry_method_code === 'DC') && (
                                    <span className="text-[9px] font-black text-amber-900 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded-full">Dry Clean (DC)</span>
                                  )}
                                  {(it.is_cleanox === 1 || it.isCleanox) && (
                                    <span className="text-[9px] font-black text-sky-800 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded-full">Cleanox</span>
                                  )}
                                </div>
                                {it.conditionNotes && it.conditionNotes !== '-' && (
                                  <span className="text-[10px] text-slate-400 block font-normal mt-0.5">Catatan: {it.conditionNotes}</span>
                                )}
                              </td>
                              <td className="py-3 px-4 font-bold text-slate-600">
                                {it.qty}
                              </td>
                              <td className="py-3 px-4">
                                <select
                                  value={currentStatus}
                                  disabled={updatingItemId === it.id || !it.id}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => handleUpdateItemStatus(it, e.target.value)}
                                  className={`w-full min-w-[140px] max-w-[180px] px-2.5 py-1.5 rounded-xl border text-[10px] font-black outline-none cursor-pointer disabled:opacity-60 ${itemMeta.bg} ${itemMeta.text}`}
                                >
                                  {options.map((s) => (
                                    <option key={s} value={s}>{getWorkPercentage(s)}% · {s}</option>
                                  ))}
                                </select>
                              </td>
                              <td className="py-3 px-4 text-right font-mono font-bold text-[#313030]">
                                Rp {(it.subtotal || selectedOrderModal.totalAmount).toLocaleString('id-ID')}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr className="hover:bg-slate-50">
                          <td className="py-3 px-4 font-extrabold text-[#313030]">
                            {selectedOrderModal.serviceType}
                          </td>
                          <td className="py-3 px-4 font-bold text-slate-600">
                            {selectedOrderModal.qty}
                          </td>
                          <td className="py-3 px-4">
                            <span className={`inline-flex items-center justify-center min-w-[52px] px-2.5 py-0.5 rounded-full border text-[10px] font-black ${percentageTone(getWorkPercentage(selectedOrderModal.workStatus)).bg} ${percentageTone(getWorkPercentage(selectedOrderModal.workStatus)).text}`}>
                              {formatWorkPercentage(selectedOrderModal.workStatus)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-bold text-[#313030]">
                            Rp {selectedOrderModal.totalAmount.toLocaleString('id-ID')}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Action Buttons Inside Modal */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-3 border-t border-[#e0e0e0] mt-2">
                {selectedOrderModal.paymentStatus !== 'Lunas' && (
                  <button
                    type="button"
                    onClick={() => openPaymentModal(selectedOrderModal)}
                    className="w-full px-3 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-black rounded-xl shadow-xs cursor-pointer inline-flex items-center justify-center gap-1.5"
                  >
                    Bayar Pelunasan
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedOrderModal(null);
                    navigate(`/riwayat/${selectedOrderModal.id}`, { state: { from: '/dashboard' } });
                  }}
                  className="w-full px-3 py-2.5 border border-[#5f1340]/30 bg-[#5f1340]/5 hover:bg-[#5f1340] hover:text-white text-[#5f1340] text-xs font-black rounded-xl cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Detail Lengkap</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => handleKirimNotaDigital(e, selectedOrderModal)}
                  disabled={sendingNotaWa || !selectedOrderModal.customerPhone || selectedOrderModal.customerPhone === '-'}
                  className="w-full px-3 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black rounded-xl cursor-pointer inline-flex items-center justify-center gap-1.5"
                  title="Kirim nota digital + QR ke WhatsApp"
                >
                  <MessageCircle className="h-4 w-4 shrink-0" />
                  <span className="truncate">{sendingNotaWa ? 'Menyiapkan…' : 'Kirim Nota Digital'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handlePrintNota(selectedOrderModal);
                  }}
                  className="w-full px-3 py-2.5 border border-[#e0e0e0] bg-white hover:bg-slate-800 hover:text-white text-slate-700 text-xs font-bold rounded-xl cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  <Printer className="h-4 w-4 shrink-0" />
                  <span className="truncate">Cetak Struk</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedOrderModal(null)}
                  className="w-full sm:col-span-2 lg:col-span-1 px-3 py-2.5 border border-[#e0e0e0] bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl cursor-pointer"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ChangeFulfillmentModal
        open={fulfillmentModalOpen && !!selectedOrderModal}
        onClose={() => setFulfillmentModalOpen(false)}
        order={selectedOrderModal ? {
          ...selectedOrderModal,
          dbId: selectedOrderModal.dbId,
          id: selectedOrderModal.id,
          isDelivery: selectedOrderModal.isDelivery,
          customerAddress: selectedOrderModal.customerAddress,
          deliveryAddress: selectedOrderModal.deliveryAddress,
          deliveryNotes: selectedOrderModal.deliveryNotes
        } : null}
        items={selectedOrderModal?.items || []}
        showAlert={showAlert}
        onSuccess={(data) => {
          setSelectedOrderModal((prev) => {
            if (!prev) return prev;
            const updatedIds = new Set(data?.updatedItemIds || []);
            const nextType = data?.isDelivery ? 'Delivery_Kurir' : 'Ambil_Di_Outlet';
            return {
              ...prev,
              isDelivery: !!data?.isDelivery,
              deliveryAddress: data?.deliveryAddress || prev.deliveryAddress,
              deliveryNotes: data?.deliveryNotes || prev.deliveryNotes,
              workStatus: data?.workStatus ?? prev.workStatus,
              items: (prev.items || []).map((it) => {
                if (!updatedIds.has(it.id)) return it;
                const row = (data?.items || []).find((x) => x.id === it.id);
                return {
                  ...it,
                  fulfillmentType: row?.fulfillment_type || nextType,
                  status: row?.item_work_status || it.status
                };
              })
            };
          });
          if (typeof fetchLiveDashboardData === 'function') fetchLiveDashboardData();
        }}
      />

      {/* MODAL: UPDATE PEMBAYARAN / PELUNASAN */}
      {paymentModalOrder && (
        <div className="fixed inset-0 z-[60] bg-[#313030]/75 backdrop-blur-xs flex justify-center items-end sm:items-center p-0 sm:p-6 overflow-y-auto">
          <div className="bg-white rounded-t-3xl sm:rounded-3xl border border-[#e0e0e0] w-full max-w-lg shadow-2xl overflow-hidden animate-fade-in flex flex-col max-h-[92vh] sm:max-h-[85vh] sm:my-auto">
            <div className="p-4 sm:p-5 border-b border-[#e0e0e0] flex justify-between items-center bg-[#5f1340]/5 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <CreditCard className="h-5 w-5 text-[#5f1340]" />
                <div>
                  <h3 className="text-sm font-black text-[#313030] leading-tight">Update Pembayaran<span className="hidden sm:inline"> — </span><span className="block sm:inline font-mono text-[12px] sm:text-sm text-[#5f1340] sm:text-[#313030] break-all">{paymentModalOrder.id}</span></h3>
                  <span className="text-[10px] text-slate-400">{formatName(paymentModalOrder.customerName)}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={closePaymentModal}
                className="p-1 text-slate-400 hover:text-[#313030]"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 text-xs overflow-y-auto flex-1">
              {isLoadingPayment ? (
                <div className="py-8 text-center text-slate-400 font-bold">Memuat riwayat pembayaran...</div>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="px-1.5 py-2.5 sm:p-3 bg-slate-50 border border-[#e0e0e0] rounded-xl text-center">
                      <span className="text-[9px] sm:text-[10px] font-bold text-slate-400 block uppercase leading-tight">Tagihan</span>
                      <span className="font-black text-[#5f1340] text-[13px] sm:text-sm block whitespace-nowrap mt-0.5">
                        Rp {(paymentDetail?.grandTotal || paymentModalOrder.grandTotal || 0).toLocaleString('id-ID')}
                      </span>
                    </div>
                    <div className="px-1.5 py-2.5 sm:p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
                      <span className="text-[9px] sm:text-[10px] font-bold text-emerald-600 block uppercase leading-tight">Sudah Bayar</span>
                      <span className="font-black text-emerald-800 text-[13px] sm:text-sm block whitespace-nowrap mt-0.5">
                        Rp {(paymentDetail?.paidAmount ?? paymentModalOrder.paidAmount ?? 0).toLocaleString('id-ID')}
                      </span>
                    </div>
                    <div className="px-1.5 py-2.5 sm:p-3 bg-rose-50 border border-rose-200 rounded-xl text-center">
                      <span className="text-[9px] sm:text-[10px] font-bold text-rose-600 block uppercase leading-tight">Sisa</span>
                      <span className="font-black text-rose-800 text-[13px] sm:text-sm block whitespace-nowrap mt-0.5">
                        Rp {(paymentDetail?.remaining ?? Math.max(0, (paymentModalOrder.grandTotal || 0) - (paymentModalOrder.paidAmount || 0))).toLocaleString('id-ID')}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Status:</span>
                    <span className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                      normalizePaymentStatus(paymentModalOrder.paymentStatus) === 'DP'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}>
                      {normalizePaymentStatus(paymentModalOrder.paymentStatus)}
                    </span>
                  </div>

                  {(paymentDetail?.order?.payment_proof_url || paymentModalOrder.paymentProofUrl) && (
                    <div className="p-3 bg-slate-50 border border-[#e0e0e0] rounded-xl">
                      <span className="text-[10px] font-bold text-slate-400 block mb-1">Bukti Pembayaran Terakhir</span>
                      <ProofLink
                        url={paymentDetail?.order?.payment_proof_url || paymentModalOrder.paymentProofUrl}
                        title="Bukti pembayaran terakhir"
                        className="text-[11px] font-bold text-[#5f1340] hover:underline cursor-pointer"
                      >
                        Lihat bukti pembayaran
                      </ProofLink>
                    </div>
                  )}

                  {paymentDetail?.logs?.length > 0 && (
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-2 flex items-center gap-1">
                        <History className="h-3.5 w-3.5" /> Riwayat Pembayaran
                      </span>
                      <div className="space-y-1.5 max-h-32 overflow-y-auto">
                        {paymentDetail.logs.map((log) => (
                          <div key={log.id} className="p-2.5 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl flex justify-between items-start gap-2">
                            <div className="min-w-0">
                              <span className="font-black text-[#313030] block">{log.log_type}</span>
                              <span className="text-[10px] text-slate-500">{log.payment_method} • {new Date(log.created_at).toLocaleString('id-ID')}</span>
                              {log.notes && <span className="text-[10px] text-slate-400 block">{log.notes}</span>}
                            </div>
                            <span className="font-black text-[#5f1340] shrink-0 whitespace-nowrap">Rp {parseFloat(log.amount || 0).toLocaleString('id-ID')}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {normalizePaymentStatus(paymentModalOrder.paymentStatus) !== 'Lunas' && (
                    <>
                      {!cashProof && <>
                      <CascadingPaymentSelector
                        mainCategory={mainCategory}
                        setMainCategory={setMainCategory}
                        edcCardType={edcCardType}
                        setEdcCardType={setEdcCardType}
                        isCrossTransfer={isCrossTransfer}
                        setIsCrossTransfer={setIsCrossTransfer}
                        crossBankOutletId={crossBankOutletId}
                        setCrossBankOutletId={setCrossBankOutletId}
                        activeOutletId={localStorage.getItem('activeOutletId') || 2}
                        activeOutletName={localStorage.getItem('activeOutletName') || 'Waschen Laundry Citra Gran'}
                        outlets={outlets}
                        paymentMethods={paymentMethods}
                        selectedCustomer={paymentModalOrder}
                        grandTotal={splitLines.length ? splitMainAmount : payMode === 'partial' ? (Number(payAmountText) || 0) : paymentDetail?.remaining || Math.max(0, (paymentModalOrder.grandTotal || 0) - (paymentModalOrder.paidAmount || 0))}
                      />
                      <BackdatePaymentField value={paidDate} onChange={setPaidDate} paymentMethod={mainCategory} minDate={paymentModalOrder.rawDate} label={splitLines.length ? 'Tanggal Bayar Metode 1' : undefined} />

                      <PaymentAmountField
                        remaining={remainingOf(paymentModalOrder)}
                        mode={payMode}
                        onModeChange={(m) => { setPayMode(m); setPayAmountText(''); }}
                        amount={payAmountText}
                        onAmountChange={setPayAmountText}
                      />
                      <SplitPaymentLines
                        total={splitTotalNow()}
                        main={splitMain()}
                        mainAmount={splitMainAmount}
                        setMainAmount={setSplitMainAmount}
                        lines={splitLines}
                        setLines={setSplitLines}
                        showPaidDate
                        backdateMinDate={paymentModalOrder.rawDate}
                        mainPaidDate={paidDate}
                        selectedCustomer={paymentModalOrder}
                        activeOutletId={localStorage.getItem('activeOutletId') || 2}
                        activeOutletName={localStorage.getItem('activeOutletName') || 'Waschen Laundry Citra Gran'}
                        outlets={outlets}
                        paymentMethods={paymentMethods}
                        proofLabelPrefix={paymentModalOrder.id}
                        mainProof={mainCategory !== 'Tunai' && !isWalletPaymentMethod(mainCategory)
                          ? <PaymentProofFields orderNo={`${paymentModalOrder.id} (Metode 1)`} file={proofFile} onFile={setProofFile} />
                          : null}
                      />

                      <div>
                        <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                          Catatan Pembayaran
                        </label>
                        <input
                          type="text"
                          value={paymentForm.notes}
                          onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
                          placeholder="Contoh : Transfer BCA a/n pelanggan"
                          className="w-full px-4 py-2.5 bg-white border border-[#e0e0e0] rounded-xl text-xs font-medium outline-none focus:border-[#5f1340]"
                        />
                      </div>
                      </>}

                      {!cashProof && splitLines.length > 0 ? null : cashProof ? (
                        <div className="space-y-2">
                          <p className="text-[11px] font-bold text-slate-600 leading-relaxed">
                            Pembayaran tunai tersimpan. Unggah foto nota yang sudah ditandatangani konsumen.
                          </p>
                          <PaymentProofFields orderNo={cashProof.orderNo} file={proofFile} onFile={setProofFile} />
                        </div>
                      ) : isWalletPaymentMethod(mainCategory) ? (
                        <p className="text-[11px] font-bold text-slate-500 leading-relaxed">
                          {mainCategory}: tidak perlu upload bukti pembayaran.
                        </p>
                      ) : mainCategory === 'Tunai' ? (
                        <p className="text-[11px] font-bold text-slate-500 leading-relaxed">
                          Pembayaran tunai: bukti diunggah setelah nota dicetak dan ditandatangani konsumen.
                        </p>
                      ) : (
                        <PaymentProofFields orderNo={paymentModalOrder.id} file={proofFile} onFile={setProofFile} />
                      )}

                    </>
                  )}
                </>
              )}
            </div>

            {normalizePaymentStatus(paymentModalOrder.paymentStatus) !== 'Lunas' && !isLoadingPayment && (
              <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-4 border-t border-[#e0e0e0] bg-[#f8f8f8] flex gap-2 shrink-0">
                <button
                  type="button"
                  onClick={closePaymentModal}
                  className="px-4 py-2.5 bg-white border border-[#e0e0e0] hover:bg-slate-100 text-slate-700 font-bold rounded-xl text-xs cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isSubmittingPayment || (cashProof && !proofFile)}
                  onClick={cashProof ? saveCashProof : requestSubmitPaymentUpdate}
                  className="flex-1 py-2.5 bg-[#5f1340] hover:bg-[#4d0f33] disabled:opacity-50 text-white font-black rounded-xl text-xs cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{isSubmittingPayment ? 'Menyimpan...' : cashProof ? 'Simpan Bukti' : 'Simpan Pembayaran'}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal Scanner & Lacak Nota Barcode */}
      <ModalLacakNota
        isOpen={isLacakModalOpen}
        onClose={() => setIsLacakModalOpen(false)}
      />

      {showPayPinModal && (
        <PinVerifyModal
          outletId={localStorage.getItem('activeOutletId') || paymentModalOrder?.outletId}
          mode="pin"
          title="PIN Pelunasan Nota"
          description="Masukkan PIN frontliner yang menerima pelunasan (jumlah digit bebas)."
          submitLabel="Lanjut Simpan Pembayaran"
          onCancel={() => setShowPayPinModal(false)}
          onVerified={({ employeeId }) => handleSubmitPaymentUpdate(employeeId)}
        />
      )}
    </div>
  );
}
