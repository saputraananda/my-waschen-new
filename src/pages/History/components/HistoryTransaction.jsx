import React, { useState, useEffect, useRef, useCallback } from 'react';
import { mapHistoryTxn } from '../mapHistoryTxn.js';
import WhatsAppPhoneLink from '../../../components/WhatsAppPhoneLink.jsx';
import { useNetworkRestored } from '../../../hooks/useNetworkRestored.js';
import { useRememberedState } from '../../../hooks/usePageMemory.js';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { formatName, formatEmployeeName } from '../../../utils/FormatName';

import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import { useShiftOptional } from '../../../context/ShiftContext.jsx';
import { getWorkPercentage, percentageTone, formatWorkPercentage } from '../../../utils/workStatusMeta.js';
import { NOTA_QUEUE_TABS, matchesNotaQueueTab } from '../../../utils/notaQueueMeta.js';
import {
  Search,
  Printer,
  CheckCircle2,
  AlertCircle,
  Truck,
  X,
  Trash2,
  RotateCcw,
  CreditCard,
  Upload,
  Wallet,
  History,
  QrCode,
  MessageCircle,
  ChevronDown,
  Store,
  Loader2,
  LayoutList,
  LayoutGrid,
  CalendarDays
} from 'lucide-react';
import CascadingPaymentSelector, { resolvePaymentMethodString, isWalletPaymentMethod } from '../../../components/CascadingPaymentSelector.jsx';
import PaymentProofFields from '../../../components/PaymentProofFields.jsx';
import BackdatePaymentField, { paidDatePayload } from '../../../components/BackdatePaymentField.jsx';
import PaymentAmountField, { PAY_MODE_FULL, resolvePayAmount } from '../../../components/PaymentAmountField.jsx';
import SplitPaymentLines, { computeSplitPayments, validateSplitPayments, buildSplitPayload } from '../../../components/SplitPaymentLines.jsx';
import ModalLacakNota from '../../../components/ModalLacakNota.jsx';
import PinVerifyModal from '../../Shift/PinVerifyModal.jsx';
import DateModeFilter from '../../../components/DateModeFilter.jsx';
import { getCutoffMonthKey, getCutoffRangeForMonth, formatDateKeyId, toDateKey } from '../../../utils/dateCutoffFilter.js';
import { formatDateId } from '../../../utils/FilterDate.js';
import {
  sendCustomerNotaWhatsAppFromOrder,
  describeCustomerNotaWaResult,
  toCustomerNotaReceipt
} from '../../../utils/customerNotaWhatsApp.js';
import ThermalNota from '../../../components/ThermalNota.jsx';
import { mapDbTransactionToReceipt } from '../../../utils/printerSettings.js';
import RefundRequestModal from './RefundRequestModal.jsx';
import { ProofLink } from '../../../components/ImageLightbox.jsx';
import { paymentProofOptional } from '../../../utils/authSession.js';

/** Pilihan tampilan Tabel/Card (laptop) — disembunyikan sementara atas permintaan user. */
const SHOW_VIEW_TOGGLE = false;

/** Tab antrean (Proses/Selesai · bayar) — disembunyikan sementara atas permintaan user. */
const SHOW_QUEUE_TABS = false;

export default function HistoryTransaction({
  outletId,
  outlets = [],
  onTotalChange,
  onDeleteRequested
}) {
  const navigate = useNavigate();
  // Shift belum dibuka → lihat & cetak saja (tanpa pelunasan, refund, hapus)
  const viewOnly = Boolean(useShiftOptional()?.viewOnly);
  const { showAlert } = useAppDialog();

  // Search & Filter States
  // Filter / cari / halaman diingat per entri riwayat → kembali dari rincian nota pulih seperti semula
  const [searchQuery, setSearchQuery] = useRememberedState('riwayat.search', '');
  const [isLacakModalOpen, setIsLacakModalOpen] = useState(false);
  // Tampilan laptop/komputer: 'card' (bawaan, sama dengan card HP) | 'table'. Diingat per perangkat.
  const [savedViewMode, setViewModeState] = useState(() => {
    try { return localStorage.getItem('riwayatViewMode') === 'table' ? 'table' : 'card'; } catch { return 'card'; }
  });
  // Tombol Tabel/Card disembunyikan sementara -> selalu Card. Ubah SHOW_VIEW_TOGGLE untuk menampilkan lagi.
  const viewMode = SHOW_VIEW_TOGGLE ? savedViewMode : 'card';
  const setViewMode = (mode) => {
    setViewModeState(mode);
    try { localStorage.setItem('riwayatViewMode', mode); } catch { /* abaikan */ }
  };
  // Default Outstanding (belum bayar); tombol: Outstanding | DP | Lunas | Semua (= enum payment_status)
  const [paymentFilter, setPaymentFilter] = useRememberedState('riwayat.payment', 'Outstanding');
  const [activeFilterTab, setActiveFilterTab] = useRememberedState('riwayat.queueTab', 'Semua'); // Kategori antrean nota (NOTA_QUEUE_TABS)
  const [selectedBranchFilter, setSelectedBranchFilter] = useRememberedState('riwayat.branch', () => localStorage.getItem('activeOutletName') || 'Semua');
  // Default semua periode; daftar tetap ringan karena diambil per halaman dari server.
  const [dateMode, setDateMode] = useRememberedState('riwayat.dateMode', 'all'); // 'all' | 'cutoff' | 'range'
  const [rangeStart, setRangeStart] = useRememberedState('riwayat.rangeStart', '');
  const [rangeEnd, setRangeEnd] = useRememberedState('riwayat.rangeEnd', '');
  const [cutoffMonth, setCutoffMonth] = useRememberedState('riwayat.cutoffMonth', getCutoffMonthKey);
  // Periode & urutan berdasarkan: 'created' = Buat Nota, 'settled' = Pelunasan
  const [dateBy, setDateBy] = useRememberedState('riwayat.dateBy', 'created');

  // Ketik cari → tunggu sebentar baru tanya server
  const [debouncedSearch, setDebouncedSearch] = useState(() => searchQuery.trim());
  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(searchQuery.trim()), 350);
    return () => clearTimeout(id);
  }, [searchQuery]);

  // Pagination: ribuan baris sekaligus membuat halaman berat, jadi tabel dibagi per halaman.
  const [pageSize, setPageSize] = useRememberedState('riwayat.pageSize', 50);
  const [page, setPage] = useRememberedState('riwayat.page', 1);
  // Lewati render pertama: halaman / cabang hasil pemulihan jangan langsung di-reset
  const filtersMounted = useRef(false);
  useEffect(() => {
    if (!filtersMounted.current) return;
    setPage(1);
  }, [debouncedSearch, paymentFilter, activeFilterTab, selectedBranchFilter, dateMode, rangeStart, rangeEnd, cutoffMonth, pageSize, outletId, dateBy]);

  // Ganti outlet di header → filter cabang ikut outlet baru
  useEffect(() => {
    if (!filtersMounted.current) return;
    setSelectedBranchFilter(localStorage.getItem('activeOutletName') || 'Semua');
  }, [outletId]);
  useEffect(() => { filtersMounted.current = true; }, []);

  // Data halaman aktif (pencarian, filter, & paginasi dikerjakan server)
  const [transactions, setTransactions] = useState([]);
  const [transactionsLoading, setTransactionsLoading] = useState(true);
  const [totalCount, setTotalCount] = useState(0);
  const requestSeq = useRef(0);
  const listTopRef = useRef(null);
  // Ganti halaman → langsung tampil memuat + gulir ke atas daftar
  const goToPage = (n) => {
    if (n === page) return;
    setTransactionsLoading(true);
    setPage(n);
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // "Semua Cabang" = tanpa filter outlet (server mengembalikan nota semua cabang).
  const branchOutletId = selectedBranchFilter === 'Semua'
    ? undefined
    : (outlets.find((o) => (o.full_name || o.name) === selectedBranchFilter)?.id ?? outletId);

  // Cari = di atas semua filter tanggal & pembayaran: hasil pencarian tidak dibatasi keduanya.
  const searchAllPeriods = Boolean(debouncedSearch);
  const dateWindow = searchAllPeriods || dateMode === 'all'
    ? {}
    : dateMode === 'cutoff'
      ? getCutoffRangeForMonth(cutoffMonth)
      : { start: rangeStart || undefined, end: rangeEnd || undefined };

  const fetchTransactions = useCallback(async () => {
    const seq = ++requestSeq.current;
    setTransactionsLoading(true);
    const load = () => axios.get('/api/transactions', {
      params: {
        lite: 1,
        outlet_id: branchOutletId || undefined,
        date_from: dateWindow.start || undefined,
        date_to: dateWindow.end || undefined,
        date_by: dateBy === 'settled' ? 'settled' : undefined,
        delete_requested: 'exclude',
        payment_status: !searchAllPeriods && paymentFilter !== 'Semua' ? paymentFilter : undefined,
        search: debouncedSearch || undefined,
        page,
        page_size: pageSize
      },
      timeout: 20000
    });
    try {
      let res;
      try {
        res = await load();
      } catch (err) {
        if (err.response && err.response.status < 500) throw err;
        res = await load();
      }
      if (seq !== requestSeq.current) return; // ada permintaan yang lebih baru
      if (res.data?.success) {
        setTransactions(res.data.data.map(mapHistoryTxn));
        const total = Number(res.data.total) || 0;
        setTotalCount(total);
        onTotalChange?.(total);
      }
    } catch (err) {
      if (seq === requestSeq.current) console.error('Gagal mengambil data transaksi:', err);
    } finally {
      if (seq === requestSeq.current) setTransactionsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchOutletId, dateWindow.start, dateWindow.end, paymentFilter, debouncedSearch, page, pageSize, dateBy]);

  useEffect(() => {
    fetchTransactions();
  }, [fetchTransactions]);
  useNetworkRestored(() => fetchTransactions());

  // Samakan bentuk order dengan TrackingService agar kategori antrean konsisten
  const toQueueOrder = (order) => ({
    ...order,
    workStatus: order.progressStatus ?? order.workStatus
  });

  // Modals
  const [selectedReceipt, setSelectedReceipt] = useState(null);
  const [printReceipt, setPrintReceipt] = useState(null);
  const [printingNotaId, setPrintingNotaId] = useState(null);
  const [deleteModalOrder, setDeleteModalOrder] = useState(null);
  const [deleteReason, setDeleteReason] = useState('');
  // Nota sudah dibayar: 'refund' = hapus nota + refund, 'void' = hapus pelunasan saja (nota tetap)
  const [deleteMode, setDeleteMode] = useState('refund');
  const [deleteAttachment, setDeleteAttachment] = useState(null);
  const [isSubmittingDelete, setIsSubmittingDelete] = useState(false);
  const [refundModalOrder, setRefundModalOrder] = useState(null);

  // Payment update modal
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
  const [sendingNotaWaId, setSendingNotaWaId] = useState(null);
  const [showPayPinModal, setShowPayPinModal] = useState(false);

  const normalizePaymentStatus = (status) => {
    if (status === 'Belum Lunas') return 'Outstanding';
    return status || 'Outstanding';
  };

  const renderWhen = (value) => {
    if (!value) return <span className="text-slate-300 font-bold">—</span>;
    return (
      <>
        <span className="font-bold text-[#313030] block">{formatDateKeyId(toDateKey(value))}</span>
        <span className="text-[10px] text-slate-400 font-semibold">
          {formatDateId(value, { hour: '2-digit', minute: '2-digit' })}
        </span>
      </>
    );
  };

  const matchesPaymentFilter = (order) => {
    const ps = normalizePaymentStatus(order.paymentStatus);
    if (paymentFilter === 'Semua') return true;
    if (paymentFilter === 'Lunas') return ps === 'Lunas';
    if (paymentFilter === 'DP') return ps === 'DP';
    if (paymentFilter === 'Outstanding') return ps === 'Outstanding';
    return true;
  };

  const handleKirimNotaDigital = async (e, order) => {
    if (e) e.stopPropagation();
    if (!order?.id || sendingNotaWaId) return;
    setSendingNotaWaId(order.id);
    try {
      const result = await sendCustomerNotaWhatsAppFromOrder(order, { fetchDetail: true });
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
      setSendingNotaWaId(null);
    }
  };

  const openThermalPrint = async (order, e) => {
    if (e) e.stopPropagation();
    if (!order?.id) return;
    setPrintingNotaId(order.id);
    try {
      const res = await axios.get(`/api/transactions/${order.id}`);
      if (res.data?.success && res.data.data) {
        setPrintReceipt(mapDbTransactionToReceipt(
          res.data.data,
          order.branch || localStorage.getItem('activeOutletName') || ''
        ));
        return;
      }
      setPrintReceipt(toCustomerNotaReceipt(order));
    } catch (err) {
      console.warn('fetch receipt for thermal:', err);
      setPrintReceipt(toCustomerNotaReceipt(order));
    } finally {
      setPrintingNotaId(null);
    }
  };

  const openPaymentModal = async (order, e) => {
    if (e) e.stopPropagation();
    if (viewOnly) return; // shift belum dibuka: status bayar hanya ditampilkan
    const initialBalance = parseFloat(
      order.memberBalance ?? order.member_balance ?? order.customerBalance ?? order.deposit_balance ?? order.customer_deposit_balance ?? 0
    ) || 0;
    const modalOrder = {
      ...order,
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

  // Tutup modal; kalau pembayaran tunai sudah tersimpan (tahap unggah bukti), muat ulang daftar
  const closePaymentModal = () => {
    const alreadyPaid = Boolean(cashProof);
    setPaymentModalOrder(null);
    setPaymentDetail(null);
    setCashProof(null);
    setProofFile(null);
    if (alreadyPaid) fetchTransactions();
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
      fetchTransactions();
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

    if (normalizePaymentStatus(paymentModalOrder.paymentStatus) === 'Lunas' || addAmount <= 0) {
      showAlert({ title: 'Sudah Lunas', message: 'Nota ini sudah lunas.', type: 'error' });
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

      if (proofFile && mainCategory !== 'Tunai') {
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
      setTransactions(transactions.map((t) => (
        t.id === paymentModalOrder.id
          ? {
              ...t,
              paymentStatus: updated?.paymentStatus || t.paymentStatus,
              paymentMethod: updated?.paymentMethod || t.paymentMethod,
              paidAmount: updated?.paidAmount ?? t.paidAmount,
              paymentProofUrl: updated?.paymentProofUrl || t.paymentProofUrl
            }
          : t
      )));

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
      showAlert({ title: 'Pembayaran Diperbarui', message: `Nota ${paymentModalOrder.id} — ${updated?.paymentStatus || 'OK'}`, type: 'success' });
      setPaymentModalOrder(null);
      setPaymentDetail(null);
      fetchTransactions();
    } catch (err) {
      console.error('Gagal memperbarui pembayaran:', err);
      showAlert({ title: 'Gagal Bayar', message: err.response?.data?.message || 'Terjadi kesalahan sistem', type: 'error' });
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const deleteModalPaid = (Number(deleteModalOrder?.paidAmount) || 0) > 0;
  useEffect(() => { setDeleteMode('refund'); }, [deleteModalOrder]);

  // Submit Delete Request
  const handleSubmitDeleteRequest = async () => {
    if (!deleteModalOrder) return;
    if (!deleteReason.trim()) {
      showAlert({
        title: 'Alasan Wajib Diisi',
        message: 'Harap isi alasan pengajuan hapus nota sebelum mengirim request.',
        type: 'warning'
      });
      return;
    }
    if (!deleteAttachment) {
      showAlert({
        title: 'Lampiran Wajib',
        message: 'Lampirkan foto atau dokumen (PDF) pendukung sebelum mengirim pengajuan hapus nota.',
        type: 'warning'
      });
      return;
    }

    setIsSubmittingDelete(true);
    const isVoid = deleteModalPaid && deleteMode === 'void';
    try {
      const fd = new FormData();
      fd.append('reason', deleteReason);
      fd.append('attachment', deleteAttachment);
      const res = await axios.patch(
        `/api/transactions/${deleteModalOrder.dbId || deleteModalOrder.id}/${isVoid ? 'request-void-payment' : 'request-delete'}`,
        fd,
        { headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` } }
      );

      showAlert(isVoid
        ? { title: 'Request Hapus Pelunasan Dikirim', message: res.data?.message || `Pengajuan hapus pelunasan nota ${deleteModalOrder.id} dikirim (Status: Pending)`, type: 'success' }
        : { title: 'Request Hapus Dikirim', message: `Pengajuan hapus nota ${deleteModalOrder.id} telah dikirim (Status: Pending)`, type: 'success' });
      setDeleteModalOrder(null);
      setDeleteReason('');
      setDeleteAttachment(null);
      fetchTransactions();
      onDeleteRequested?.();
    } catch (err) {
      console.error('Gagal pengajuan hapus nota:', err);
      showAlert({ title: 'Gagal Request Hapus', message: err.response?.data?.message || 'Terjadi kesalahan sistem', type: 'error' });
    } finally {
      setIsSubmittingDelete(false);
    }
  };

  // Satu halaman dari server (cari, cabang, bayar, periode sudah difilter di sana)
  const activeTransactions = transactions;
  const displayOrders = SHOW_QUEUE_TABS
    ? transactions.filter((order) => matchesNotaQueueTab(toQueueOrder(order), activeFilterTab))
    : transactions;

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * pageSize;
  const pageEnd = pageStart + displayOrders.length;
  // Nomor halaman yang ditampilkan: 1 ... (sekitar halaman aktif) ... terakhir
  const pageNumbers = (() => {
    const set = new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
    const nums = [...set].filter(n => n >= 1 && n <= totalPages).sort((a, b) => a - b);
    const out = [];
    nums.forEach((n, i) => {
      if (i > 0 && n - nums[i - 1] > 1) out.push('gap-' + n);
      out.push(n);
    });
    return out;
  })();

  // Helper for Status Tab Counts
  const getTabCount = (tabName) => {
    const baseList = activeTransactions; // sudah difilter server

    if (tabName === 'Semua') return baseList.length;
    return baseList.filter((o) => matchesNotaQueueTab(toQueueOrder(o), tabName)).length;
  };

  // Dipakai bersama oleh tabel (desktop) dan kartu (HP/tablet)
  const renderOrderBadges = (order) => (
    <>
                        {order.isDelivery && (
                          <span className="bg-blue-50 text-blue-700 border border-blue-200 text-[8px] font-extrabold px-1.5 py-0.5 rounded-md flex items-center gap-0.5">
                            <Truck className="h-2.5 w-2.5" /> Delivery
                          </span>
                        )}
                        {order.isSmartlink && (
                          <span
                            className="bg-amber-50 text-amber-700 border border-amber-200 text-[8px] font-extrabold px-1.5 py-0.5 rounded-md font-sans"
                            title="Nota lama yang dipindahkan dari Smartlink"
                          >
                            Backdate (Smartlink)
                          </span>
                        )}
                        {order.isCompliment && (
                          <span
                            className="bg-cyan-50 text-cyan-800 border border-cyan-200 text-[8px] font-extrabold px-1.5 py-0.5 rounded-md font-sans"
                            title="Dibayar dengan Potong Saldo Kompensasi/Partnership/KOL — tidak masuk revenue"
                          >
                            Compliment
                          </span>
                        )}
                        {order.cleanoxHoldCount > 0 && (
                          <span
                            className="bg-rose-50 text-rose-700 border border-rose-200 text-[8px] font-extrabold px-1.5 py-0.5 rounded-md font-sans"
                            title="Item Cleanox ditahan, menunggu keputusan frontliner di rincian nota"
                          >
                            Cleanox Hold ({order.cleanoxHoldCount})
                          </span>
                        )}
    </>
  );

  const renderPaymentBadge = (order) => {
                        const ps = normalizePaymentStatus(order.paymentStatus);
                        if (ps === 'Lunas') {
                          return (
                            <span
                              title={order.paymentMethod ? `Lunas (${order.paymentMethod})` : 'Lunas'}
                              className="px-3 py-1 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-black inline-flex items-center gap-1 shadow-2xs whitespace-nowrap"
                            >
                              <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                              <span>Lunas</span>
                            </span>
                          );
                        }
                        if (ps === 'DP') {
                          return (
                            <button
                              type="button"
                              onClick={(e) => openPaymentModal(order, e)}
                              className="px-3 py-1 rounded-xl bg-amber-50 hover:bg-amber-600 text-amber-800 hover:text-white border border-amber-200 text-[10px] font-black inline-flex items-center gap-1 transition-all shadow-2xs cursor-pointer whitespace-nowrap group/pay"
                              title={`DP Rp ${(order.paidAmount || 0).toLocaleString('id-ID')} — klik untuk pelunasan / update pembayaran`}
                            >
                              <Wallet className="h-3 w-3" />
                              <span>DP</span>
                            </button>
                          );
                        }
                        return (
                          <button
                            type="button"
                            onClick={(e) => openPaymentModal(order, e)}
                            className="px-3 py-1 rounded-xl bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 text-[10px] font-black inline-flex items-center gap-1 transition-all shadow-2xs cursor-pointer whitespace-nowrap group/pay"
                            title="Klik untuk proses pembayaran nota outstanding"
                          >
                            <AlertCircle className="h-3 w-3 text-rose-600 group-hover/pay:text-white" />
                            <span>Outstanding</span>
                          </button>
                        );
  };

  const renderRowActions = (order) => (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => openThermalPrint(order, e)}
                          disabled={printingNotaId === order.id}
                          className="p-2 rounded-xl border border-[#e0e0e0] bg-white hover:bg-[#5f1340] hover:text-white text-slate-700 transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center group/print disabled:opacity-50"
                          title="Cetak Struk Nota Bluetooth"
                        >
                          <Printer className={`h-4 w-4 ${printingNotaId === order.id ? 'animate-pulse' : ''}`} />
                        </button>

                        <button
                          type="button"
                          onClick={(e) => handleKirimNotaDigital(e, order)}
                          disabled={sendingNotaWaId === order.id || !order.customerPhone || order.customerPhone === '-'}
                          className="p-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-600 hover:text-white text-emerald-700 transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed"
                          title="Kirim Nota Digital ke WhatsApp"
                        >
                          <MessageCircle className="h-4 w-4" />
                        </button>

                        {!viewOnly && (() => {
                          const pendingRefunds = order.refundPendingCount || 0;
                          const unpaid = (order.paidAmount || 0) <= 0;
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRefundModalOrder(order);
                              }}
                              disabled={unpaid}
                              className="relative p-2 rounded-xl border border-sky-200 bg-sky-50/80 hover:bg-sky-600 hover:text-white text-sky-700 transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-sky-50/80 disabled:hover:text-sky-700"
                              title={unpaid
                                ? 'Nota belum ada pembayaran'
                                : pendingRefunds > 0
                                  ? `Ajukan Refund / Deposit / Tips (${pendingRefunds} pengajuan masih Pending)`
                                  : 'Ajukan Refund / Deposit / Tips'}
                            >
                              <RotateCcw className="h-4 w-4" />
                              {pendingRefunds > 0 && (
                                <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[9px] font-black leading-4 text-center">
                                  {pendingRefunds}
                                </span>
                              )}
                            </button>
                          );
                        })()}

                        {!viewOnly && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteReason('');
                              setDeleteAttachment(null);
                              setDeleteModalOrder(order);
                            }}
                            className="p-2 rounded-xl border border-rose-200 bg-rose-50/80 hover:bg-rose-600 hover:text-white text-rose-700 transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center group/del"
                            title="Ajukan Hapus Nota (Request Hapus)"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
  );

  return (
    <div id="tracking-service-section" className="bg-white border border-[#e0e0e0]/70 rounded-3xl shadow-xs flex flex-col overflow-hidden transition-all duration-300">
      {/* Header: judul + toolbar yang wrap natural */}
      <div className="p-4 sm:p-5 border-b border-[#e0e0e0]/70 bg-slate-50/50 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-extrabold text-[#313030] tracking-tight">Riwayat Transaksi</h3>
              <span className="px-2.5 py-0.5 rounded-full bg-[#5f1340]/10 text-[#5f1340] text-[10px] font-black border border-[#5f1340]/15">
                {totalCount.toLocaleString('id-ID')} Order
              </span>
              {/* Pilihan tampilan (komputer). HP selalu card. */}
              {SHOW_VIEW_TOGGLE && (
              <div role="group" aria-label="Tampilan riwayat" className="hidden lg:inline-flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-lg">
                {[
                  { key: 'table', label: 'Tabel', Icon: LayoutList },
                  { key: 'card', label: 'Card', Icon: LayoutGrid }
                ].map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={viewMode === key}
                    onClick={() => setViewMode(key)}
                    className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-[11px] font-black cursor-pointer transition-colors ${
                      viewMode === key ? 'bg-white text-[#5f1340] shadow-xs' : 'text-slate-500 hover:text-[#313030]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" /> {label}
                  </button>
                ))}
              </div>
              )}
            </div>
          </div>

          {(dateMode !== 'all' || paymentFilter !== 'Outstanding' || selectedBranchFilter !== (localStorage.getItem('activeOutletName') || 'Semua') || activeFilterTab !== 'Semua' || searchQuery) && (
            <button
              type="button"
              onClick={() => {
                setDateMode('all');
                setRangeStart('');
                setRangeEnd('');
                setCutoffMonth(getCutoffMonthKey());
                setPaymentFilter('Outstanding');
                setSelectedBranchFilter(localStorage.getItem('activeOutletName') || 'Semua');
                setActiveFilterTab('Semua');
                setSearchQuery('');
              }}
              className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-[#e0e0e0] hover:bg-slate-100 text-slate-600 rounded-xl text-[11px] font-bold transition-all cursor-pointer"
              title="Reset Semua Filter"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          )}
        </div>

        {/* Toolbar: HP = bertumpuk rapi (tanpa geser ke samping); desktop = satu baris */}
        <div className="flex flex-col gap-2 xl:flex-row xl:items-center">
          {/* Cari + Scan */}
          <div className="flex items-center gap-2 xl:flex-1 xl:min-w-[16rem]">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
              <input
                type="text"
                placeholder="Cari no. nota / nama / no. WA"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-10 pl-9 pr-9 border border-[#e0e0e0] rounded-xl text-sm bg-white focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340] outline-none font-medium text-[#313030] placeholder:text-slate-400"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Hapus pencarian"
                  className="absolute right-2 top-1/2 -translate-y-1/2 h-6 w-6 grid place-items-center rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setIsLacakModalOpen(true)}
              className="shrink-0 h-10 px-3 bg-white border border-[#e0e0e0] hover:border-[#5f1340] text-[#5f1340] font-black rounded-xl text-xs flex items-center gap-1.5 cursor-pointer shadow-2xs transition-colors"
              title="Scan Barcode / QR Kamera untuk lacak nota"
            >
              <QrCode className="h-4 w-4" />
              <span className="hidden sm:inline">Scan</span>
            </button>
          </div>

          {/* Cabang (penuh di HP) */}
          <div className="xl:shrink-0">
            <label className="relative block min-w-0 xl:w-52">
              <span className="sr-only">Filter cabang</span>
              <Store className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
              <select
                value={selectedBranchFilter}
                onChange={(e) => setSelectedBranchFilter(e.target.value)}
                className={`appearance-none w-full h-10 pl-8 pr-8 border rounded-xl outline-none focus:border-[#5f1340] text-xs font-bold cursor-pointer truncate ${
                  selectedBranchFilter !== 'Semua' ? 'border-[#5f1340]/40 bg-[#5f1340]/5 text-[#5f1340]' : 'border-[#e0e0e0] bg-white text-[#313030]'
                }`}
                title="Filter cabang"
              >
                <option value="Semua">Semua Cabang</option>
                {outlets.map((o) => (
                  <option key={o.id} value={o.full_name || o.name}>{o.full_name || o.name}</option>
                ))}
              </select>
              <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
            </label>

          </div>

          {/* Status bayar: tombol langsung (tanpa dropdown), 4 kolom rata di HP */}
          <div role="group" aria-label="Filter status bayar" title={searchAllPeriods ? 'Diabaikan selama mencari' : undefined} className={`grid grid-cols-[1.6fr_1fr_1fr_1fr] gap-1 p-1 bg-slate-100 rounded-xl xl:shrink-0 transition-opacity ${searchAllPeriods ? 'opacity-40' : ''}`}>
            {[
              { key: 'Outstanding', label: 'Outstanding', active: 'bg-rose-600 text-white' },
              { key: 'DP', label: 'DP', active: 'bg-amber-500 text-white' },
              { key: 'Lunas', label: 'Lunas', active: 'bg-emerald-600 text-white' },
              { key: 'Semua', label: 'Semua', active: 'bg-[#5f1340] text-white' }
            ].map((b) => (
              <button
                key={b.key}
                type="button"
                aria-pressed={paymentFilter === b.key}
                onClick={() => setPaymentFilter(b.key)}
                className={`h-8 px-1.5 xl:px-3 rounded-lg text-[11px] font-black whitespace-nowrap transition-colors cursor-pointer ${
                  paymentFilter === b.key ? `${b.active} shadow-xs` : 'text-slate-500 hover:text-[#313030] hover:bg-white'
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>

        </div>

        {/* Baris tanggal: dasar periode & urutan (Buat Nota / Pelunasan) + periode.
            HP = bertumpuk penuh lebar; sm+ = satu baris di kiri. */}
        <div className="mt-2 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center">
          <div
            role="group"
            aria-label="Periode & urutan berdasarkan tanggal"
            className="grid grid-cols-2 sm:inline-flex shrink-0 rounded-xl border border-[#e0e0e0] bg-white overflow-hidden shadow-2xs"
          >
            {[['created', 'Tgl Buat Nota'], ['settled', 'Tgl Pelunasan']].map(([key, label], i) => (
              <button
                key={key}
                type="button"
                aria-pressed={dateBy === key}
                onClick={() => setDateBy(key)}
                title={key === 'settled' ? 'Periode & urutan berdasarkan tanggal pelunasan' : 'Periode & urutan berdasarkan tanggal buat nota'}
                className={`px-3 py-2 sm:py-1.5 text-[11px] sm:text-[10px] font-black whitespace-nowrap transition-colors cursor-pointer ${i > 0 ? 'border-l border-[#e0e0e0]' : ''} ${
                  dateBy === key ? 'bg-[#5f1340] text-white' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Periode (redup = diabaikan selama mencari) */}
          <div className={`min-w-0 transition-opacity ${searchAllPeriods ? 'opacity-40' : ''}`} title={searchAllPeriods ? 'Diabaikan selama mencari' : undefined}>
            <DateModeFilter
              allowAll
              mode={dateMode}
              onModeChange={setDateMode}
              rangeStart={rangeStart}
              rangeEnd={rangeEnd}
              onRangeStartChange={setRangeStart}
              onRangeEndChange={setRangeEnd}
              cutoffMonth={cutoffMonth}
              onCutoffMonthChange={setCutoffMonth}
              className="max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:[&>span]:hidden max-sm:[&>div:first-child]:col-span-2 max-sm:[&>div:first-child]:grid max-sm:[&>div:first-child]:grid-cols-3 max-sm:[&>div:first-child>button]:py-2 max-sm:[&>div:first-child>button]:text-[11px] max-sm:[&>input]:w-full max-sm:[&>input]:py-2 max-sm:[&>select]:w-full max-sm:[&>select]:py-2 max-sm:[&>button]:col-span-2 max-sm:[&>button]:justify-center max-sm:[&>button]:py-2"
            />
          </div>
        </div>
      </div>

      {/* Tab antrean — DISEMBUNYIKAN sementara di semua layar (permintaan user). Ubah SHOW_QUEUE_TABS untuk menampilkan lagi. */}
      {SHOW_QUEUE_TABS && (
      <div className="hidden sm:grid px-5 border-b border-[#e0e0e0]/60 py-2.5 bg-slate-50/30 grid-cols-3 gap-1.5 xl:flex xl:flex-wrap">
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
              aria-pressed={active}
              className={`min-w-0 px-3 py-2 xl:py-1.5 rounded-xl text-[11px] transition-all duration-200 cursor-pointer flex items-center justify-between xl:justify-start gap-1.5 text-left ${
                active
                  ? 'bg-[#5f1340] text-white shadow-2xs'
                  : 'bg-white border border-[#e0e0e0]/70 text-slate-600 hover:border-[#5f1340]/40 hover:text-[#5f1340]'
              }`}
            >
              <span className="min-w-0 leading-tight xl:whitespace-nowrap">
                <span className="font-extrabold">{head}</span>
                {rest.length > 0 && (
                  <span className={`block xl:inline xl:ml-1 font-bold truncate ${active ? 'text-white/70' : 'text-slate-400'}`}>
                    {rest.join(' · ')}
                  </span>
                )}
              </span>
              <span className={`shrink-0 px-1.5 rounded-full text-[9px] font-black ${
                active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
              }`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>
      )}

      {/* Table / empty state ringkas */}
      {displayOrders.length === 0 ? (
        <div className="px-5 py-6 text-center text-xs text-slate-400 font-semibold">
          {transactionsLoading ? (
            <span className="inline-flex items-center gap-2 text-[#5f1340]">
              <Loader2 className="h-4 w-4 animate-spin" /> Memuat riwayat transaksi…
            </span>
          ) : 'Tidak ada data riwayat transaksi yang sesuai dengan filter.'}
        </div>
      ) : (
      <div ref={listTopRef} className="relative" aria-busy={transactionsLoading}>
      {/* Ganti halaman/filter: data lama diredupkan + indikator memuat, supaya tidak terlihat macet */}
      {transactionsLoading && (
        <div className="absolute inset-0 z-10 flex items-start justify-center bg-white/60 backdrop-blur-[1px] pt-16">
          <span className="sticky top-24 inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-xs font-extrabold text-[#5f1340] shadow-lg border border-[#5f1340]/15">
            <Loader2 className="h-4 w-4 animate-spin" /> Memuat halaman {page}…
          </span>
        </div>
      )}
      {/* Card: HP/tablet selalu; laptop bila tampilan Card (desain sama, kolom lebih banyak) */}
      <div className={`${viewMode === 'card' ? 'grid' : 'grid lg:hidden'} grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3 lg:gap-4 p-3 lg:p-5 bg-slate-50/40`}>
        {displayOrders.map((order) => {
          const workStatus = order.progressStatus || order.workStatus || 'Antrean';
          const pctTone = percentageTone(getWorkPercentage(workStatus));
          const openDetail = () => navigate(`/riwayat/${order.id}`, { state: { from: '/riwayat' } });
          const hasPhone = order.customerPhone && order.customerPhone !== '-';
          const hasAddress = order.customerAddress && order.customerAddress !== '-';
          return (
            <div
              key={order.id}
              role="button"
              tabIndex={0}
              onClick={openDetail}
              onKeyDown={(e) => { if (e.key === 'Enter') openDetail(); }}
              className="bg-white border border-[#e0e0e0]/80 rounded-2xl p-4 shadow-2xs flex flex-col gap-3 cursor-pointer transition-colors hover:border-[#5f1340]/30 active:bg-[#5f1340]/[0.03]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-mono font-black text-[#5f1340] text-sm lg:text-base tracking-tight break-all">{order.id}</p>
                  <div className="mt-1 flex flex-wrap gap-1 empty:hidden">{renderOrderBadges(order)}</div>
                </div>
                <span
                  title={workStatus}
                  className={`shrink-0 inline-flex items-center justify-center min-w-[52px] px-3 py-1 rounded-full border text-xs font-black shadow-2xs ${pctTone.bg} ${pctTone.text}`}
                >
                  {formatWorkPercentage(workStatus)}
                </span>
              </div>

              <div className="min-w-0">
                <p className="text-[15px] lg:text-lg font-black text-[#313030] leading-tight break-words">{formatName(order.customerName)}</p>
                {hasAddress && (
                  <p className="mt-1 text-[11px] lg:text-sm font-medium text-slate-500 leading-snug line-clamp-2 break-words" title={order.customerAddress}>
                    {order.customerAddress}
                  </p>
                )}
                {hasPhone && (
                  <p className="mt-1 text-xs text-slate-600 font-mono font-bold"><WhatsAppPhoneLink phone={order.customerPhone} /></p>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs">
                <div className="min-w-0">
                  <p className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider mb-0.5">Buat Nota</p>
                  {renderWhen(order.rawDate)}
                </div>
                <div className="min-w-0">
                  <p className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider mb-0.5">Selesai</p>
                  {renderWhen(order.estimatedFinishedAt)}
                </div>
                <div>
                  <p className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider mb-0.5">Pelunasan</p>
                  {renderWhen(order.settledAt || (normalizePaymentStatus(order.paymentStatus) === 'Lunas' ? order.paidAt : null))}
                </div>
              </div>

              <div className="flex items-end justify-between gap-2">
                <div>
                  <p className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider">Tagihan</p>
                  <p className="text-base font-black text-[#313030]">Rp {(order.grandTotal || order.totalAmount || 0).toLocaleString('id-ID')}</p>
                </div>
                {renderPaymentBadge(order)}
              </div>

              <div className="pt-3 border-t border-[#e0e0e0]/60 flex justify-end" onClick={(e) => e.stopPropagation()}>
                {renderRowActions(order)}
              </div>
            </div>
          );
        })}
      </div>

      <div className={viewMode === 'card' ? 'hidden' : 'hidden lg:block overflow-x-auto'}>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#e0e0e0]/70 text-[10px] uppercase font-extrabold text-slate-400 tracking-wider bg-slate-50/70">
              <th className="py-3.5 px-6">No. Struk Nota</th>
              <th className="py-3.5 px-6">Buat Nota</th>
              <th className="py-3.5 px-6" title="Estimasi selesai">Selesai</th>
              <th className="py-3.5 px-6 text-center">Pelanggan</th>
              <th className="py-3.5 px-6 text-center">No. WhatsApp</th>
              <th className="py-3.5 px-6 text-center">Status Pengerjaan</th>
              <th className="py-3.5 px-6">Tagihan</th>
              <th className="py-3.5 px-6 text-center">Status Bayar</th>
              <th className="py-3.5 px-6">Pelunasan</th>
              <th className="py-3.5 px-6 text-center">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#e0e0e0]/40 text-xs font-medium">
              {displayOrders.map((order) => {
                const workStatus = order.progressStatus || order.workStatus || 'Antrean';
                const workPct = getWorkPercentage(workStatus);
                const pctTone = percentageTone(workPct);

                return (
                  <tr
                    key={order.id}
                    onClick={() => navigate(`/riwayat/${order.id}`, { state: { from: '/riwayat' } })}
                    className="hover:bg-[#5f1340]/[0.03] cursor-pointer transition-colors group"
                    title="Klik untuk membuka halaman rincian transaksi"
                  >
                    {/* No Struk */}
                    <td className="py-3.5 px-6 font-mono font-black text-[#5f1340] whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm tracking-tight group-hover:underline">{order.id}</span>
                        {renderOrderBadges(order)}
                      </div>
                    </td>

                    <td className="py-3.5 px-6 whitespace-nowrap">
                      {renderWhen(order.rawDate)}
                    </td>

                    {/* Selesai = estimasi selesai nota */}
                    <td className="py-3.5 px-6 whitespace-nowrap">
                      {renderWhen(order.estimatedFinishedAt)}
                    </td>

                    {/* Pelanggan */}
                    <td className="py-3.5 px-6 text-center">
                      <div className="mx-auto min-w-[160px] max-w-[260px]">
                        <span className="block text-sm sm:text-[15px] font-black text-[#313030] leading-tight break-words">
                          {formatName(order.customerName)}
                        </span>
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

                    {/* No. WhatsApp (Clickable — buka chat WA langsung) */}
                    <td className="py-3.5 px-6 text-center whitespace-nowrap">
                      {order.customerPhone && order.customerPhone !== '-' ? (
                        <WhatsAppPhoneLink phone={order.customerPhone} className="text-xs text-slate-600 font-mono font-bold" />
                      ) : (
                        <span className="text-slate-300 font-bold">—</span>
                      )}
                    </td>

                    {/* Status Pengerjaan (Center Aligned, Badge ONLY) */}
                    <td className="py-3.5 px-6 text-center whitespace-nowrap">
                      <span
                        title={workStatus}
                        className={`inline-flex items-center justify-center min-w-[52px] px-3 py-1 rounded-full border text-xs font-black shadow-2xs ${pctTone.bg} ${pctTone.text}`}
                      >
                        {formatWorkPercentage(workStatus)}
                      </span>
                    </td>

                    {/* Tagihan (Single Line) */}
                    <td className="py-3.5 px-6 font-black text-[#313030] text-sm whitespace-nowrap">
                      Rp {(order.grandTotal || order.totalAmount || 0).toLocaleString('id-ID')}
                    </td>

                    {/* Status Bayar (Center Aligned, Single Line) */}
                    <td className="py-3.5 px-6 text-center whitespace-nowrap">
                      {renderPaymentBadge(order)}
                    </td>

                    <td className="py-3.5 px-6 whitespace-nowrap">
                      {renderWhen(order.settledAt || (normalizePaymentStatus(order.paymentStatus) === 'Lunas' ? order.paidAt : null))}
                    </td>

                    {/* Aksi Kasir (Center Aligned, Print & Delete Request Icon Buttons) */}
                    <td className="py-3.5 px-6 text-center whitespace-nowrap">
                      {renderRowActions(order)}
                    </td>
                  </tr>
                );
              })
          }
          </tbody>
        </table>
      </div>
      </div>
      )}

      {/* Table footer */}
      <div className="px-4 py-2.5 border-t border-[#e0e0e0]/70 bg-slate-50/50 flex flex-col lg:flex-row justify-between lg:items-center gap-2 text-[10px] text-slate-400 font-bold">
        <span>
          Menampilkan {displayOrders.length === 0 ? 0 : pageStart + 1}–{pageEnd} dari {totalCount.toLocaleString('id-ID')} nota{transactionsLoading ? ' · memuat…' : ''}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="flex items-center gap-1.5 mr-2">
            <span>Baris/halaman</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="px-2 py-1 rounded-lg border border-[#e0e0e0] bg-white text-slate-600 font-extrabold cursor-pointer"
            >
              {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button
            type="button"
            disabled={currentPage <= 1 || transactionsLoading}
            onClick={() => goToPage(currentPage - 1)}
            className="px-2.5 py-1 rounded-lg bg-[#5f1340]/10 text-[#5f1340] font-extrabold hover:bg-[#5f1340]/20 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            ‹ Sebelumnya
          </button>
          {pageNumbers.map((n) => (typeof n === 'string' ? (
            <span key={n} className="px-1">…</span>
          ) : (
            <button
              key={n}
              type="button"
              onClick={() => goToPage(n)}
              disabled={transactionsLoading}
              className={`min-w-[28px] px-2 py-1 rounded-lg font-extrabold cursor-pointer disabled:cursor-wait inline-flex items-center justify-center ${
                n === currentPage ? 'bg-[#5f1340] text-white' : 'bg-[#5f1340]/10 text-[#5f1340] hover:bg-[#5f1340]/20'
              }`}
            >
              {n === currentPage && transactionsLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : n}
            </button>
          )))}
          <button
            type="button"
            disabled={currentPage >= totalPages || transactionsLoading}
            onClick={() => goToPage(currentPage + 1)}
            className="px-2.5 py-1 rounded-lg bg-[#5f1340]/10 text-[#5f1340] font-extrabold hover:bg-[#5f1340]/20 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Berikutnya ›
          </button>
        </div>
      </div>

      {/* MODAL: AKSI REFUND */}
      {refundModalOrder && (
        <RefundRequestModal
          order={refundModalOrder}
          onClose={() => setRefundModalOrder(null)}
          onSubmitted={() => {
            setRefundModalOrder(null);
            fetchTransactions();
          }}
        />
      )}

      {/* MODAL: REQUEST DELETE TRANSACTION */}
      {deleteModalOrder && (
        <div className="fixed inset-0 z-50 bg-[#313030]/60 backdrop-blur-xs flex justify-center items-center p-4">
          <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-md shadow-2xl overflow-hidden animate-fade-in flex flex-col max-h-[calc(100vh-2rem)]">
            <div className="p-5 border-b border-[#e0e0e0] flex justify-between items-center bg-rose-50/50 shrink-0">
              <div className="flex items-center gap-2">
                <Trash2 className="h-5 w-5 text-rose-600" />
                <div>
                  <h3 className="text-sm font-black text-[#313030]">
                    {deleteModalPaid && deleteMode === 'void' ? 'Request Hapus Pelunasan' : 'Request Hapus Nota'} {deleteModalOrder.id}
                  </h3>
                  <span className="text-[10px] text-slate-400">Menunggu approval SuperApp</span>
                </div>
              </div>
              <button onClick={() => setDeleteModalOrder(null)} className="p-1 text-slate-400 hover:text-[#313030]">
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
              <div className="p-3 bg-slate-50 border border-[#e0e0e0] rounded-xl space-y-1">
                <div className="flex justify-between">
                  <span className="font-bold text-slate-500">Pelanggan:</span>
                  <span className="font-extrabold text-[#313030]">{deleteModalOrder.customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-slate-500">Tagihan Nota:</span>
                  <span className="font-extrabold text-[#5f1340]">Rp {(deleteModalOrder.grandTotal || deleteModalOrder.totalAmount || 0).toLocaleString('id-ID')}</span>
                </div>
                {deleteModalPaid && (
                  <div className="flex justify-between">
                    <span className="font-bold text-slate-500">Sudah Dibayar:</span>
                    <span className="font-extrabold text-emerald-700">
                      Rp {(Number(deleteModalOrder.paidAmount) || 0).toLocaleString('id-ID')} · {deleteModalOrder.paymentStatus}
                    </span>
                  </div>
                )}
              </div>

              {deleteModalPaid && (
                <div>
                  <span className="block text-xs font-bold text-[#313030] mb-1.5">
                    Nota ini sudah dibayar. Mau diapakan? <span className="text-rose-600">*</span>
                  </span>
                  <div className="grid gap-2">
                    {[
                      {
                        id: 'refund',
                        title: 'Hapus nota + refund',
                        desc: 'Nota dihapus dan uang dikembalikan ke pelanggan (otomatis dibuat Request Refund). Tidak masuk revenue.'
                      },
                      {
                        id: 'void',
                        title: 'Hapus pelunasan saja',
                        desc: 'Nota TIDAK dihapus. Hanya pembayaran terakhir yang dibatalkan, jadi nota kembali belum lunas.'
                      }
                    ].map((opt) => {
                      const active = deleteMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDeleteMode(opt.id)}
                          className={`text-left p-3 rounded-xl border-2 transition-all cursor-pointer flex gap-2.5 ${
                            active
                              ? opt.id === 'void' ? 'border-sky-600 bg-sky-50/60' : 'border-rose-600 bg-rose-50/60'
                              : 'border-[#e0e0e0] bg-white hover:border-slate-300'
                          }`}
                        >
                          <span className={`mt-0.5 h-4 w-4 shrink-0 rounded-full border-2 flex items-center justify-center ${
                            active ? (opt.id === 'void' ? 'border-sky-600' : 'border-rose-600') : 'border-slate-300'
                          }`}>
                            {active && <span className={`h-2 w-2 rounded-full ${opt.id === 'void' ? 'bg-sky-600' : 'bg-rose-600'}`} />}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-black text-[#313030]">{opt.title}</span>
                            <span className="block text-[11px] text-slate-500 font-medium mt-0.5">{opt.desc}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-[#313030] mb-1.5">
                  {deleteModalPaid && deleteMode === 'void' ? 'Alasan Hapus Pelunasan' : 'Alasan Pengajuan Hapus'} <span className="text-rose-600">*</span>
                </label>
                <textarea
                  rows="3"
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Contoh : Salah input layanan kiloan, double input nota"
                  className="w-full p-3 border border-[#e0e0e0] rounded-xl text-xs outline-none focus:border-rose-600 focus:ring-1 focus:ring-rose-600 text-[#313030]"
                />
              </div>

              <PaymentProofFields
                orderNo={deleteModalOrder.id}
                file={deleteAttachment}
                onFile={setDeleteAttachment}
                stage="delete_request"
                label="Lampiran Pendukung — Foto / Dokumen PDF (Wajib)"
                cameraTitle="Ambil Foto Lampiran Hapus Nota"
              />

              {deleteModalPaid && deleteMode === 'void' ? (
                <div className="p-3 bg-sky-50 border border-sky-200 rounded-xl text-[11px] text-sky-900 font-medium">
                  <strong>Catatan:</strong> Sampai disetujui SuperApp, pembayaran tetap tercatat. Setelah disetujui, <strong>pembayaran terakhir</strong> dibatalkan:
                  status bayar turun (Lunas → DP / Belum Bayar), revenue berkurang di tanggal bayar aslinya, dan Potong Saldo Member dikembalikan ke saldo.
                </div>
              ) : (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800 font-medium">
                  <strong>Catatan:</strong> Nota tidak akan langsung terhapus permanen dari sistem. Status akan berubah menjadi <strong>Pending Approval</strong> dan menunggu persetujuan dari Aplikasi Utama / Manager.
                  {deleteModalPaid && <> Pembayaran nota ini otomatis diajukan sebagai <strong>Refund</strong>.</>}
                </div>
              )}
            </div>

            <div className="p-4 bg-slate-50 border-t border-[#e0e0e0] flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setDeleteModalOrder(null)}
                className="px-4 py-2 bg-white border border-[#e0e0e0] hover:bg-slate-100 text-slate-700 font-bold rounded-xl text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isSubmittingDelete || !deleteReason.trim() || !deleteAttachment}
                onClick={handleSubmitDeleteRequest}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold rounded-xl text-xs cursor-pointer flex items-center gap-1.5 shadow-2xs"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{isSubmittingDelete ? 'Mengirim...' : deleteModalPaid && deleteMode === 'void' ? 'Kirim Request Hapus Pelunasan' : 'Kirim Request Hapus'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: DETAIL STRUK NOTA & CETAK THERMAL */}
      {selectedReceipt && (
        <div className="fixed inset-0 z-50 bg-[#313030]/60 backdrop-blur-xs flex justify-center items-center p-4">
          <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-sm shadow-2xl overflow-hidden animate-fade-in">
            <div className="p-4 border-b border-[#e0e0e0] flex justify-between items-center bg-[#f8f8f8]">
              <div className="flex items-center gap-2">
                <Printer className="h-5 w-5 text-[#5f1340]" />
                <h3 className="text-sm font-black text-[#313030]">Detail Struk Transaksi</h3>
              </div>
              <button onClick={() => setSelectedReceipt(null)} className="p-1 text-slate-400 hover:text-[#313030]">
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            {/* Thermal Slip Simulation */}
            <div className="p-5 font-mono text-xs text-slate-800 space-y-3 bg-[#fffefb] border-b border-dashed border-slate-300">
              <div className="text-center pb-2 border-b border-dashed border-slate-300">
                <span className="font-black text-sm block">WASCHEN LAUNDRY</span>
                <span className="text-[10px] text-slate-500 block">{selectedReceipt.branch}</span>
                <span className="text-[9px] text-slate-400 block mt-0.5">{selectedReceipt.createdAt}</span>
              </div>

              <div>
                <span className="font-bold block">No. Nota: {selectedReceipt.id}</span>
                <span>Pelanggan: {selectedReceipt.customerName} ({selectedReceipt.customerPhone})</span>
                <span className="text-[10px] text-slate-500 block">Kasir: {formatEmployeeName(selectedReceipt.cashierName)}</span>
              </div>

              <div className="border-t border-b border-dashed border-slate-300 py-2 space-y-1">
                <div className="flex justify-between">
                  <span>{selectedReceipt.serviceType}</span>
                  <span>{selectedReceipt.qty}</span>
                </div>
                <div className="flex justify-between text-[10px] text-slate-500">
                  <span>Aroma: {selectedReceipt.perfume}</span>
                  <span>{selectedReceipt.speed}</span>
                </div>
              </div>

              <div className="flex justify-between font-black text-sm pt-1">
                <span>TOTAL:</span>
                <span>Rp {(selectedReceipt.grandTotal || selectedReceipt.totalAmount || 0).toLocaleString('id-ID')}</span>
              </div>
              <div className="flex justify-between text-[10px]">
                <span>Status Payment:</span>
                <span className={`font-bold ${
                  normalizePaymentStatus(selectedReceipt.paymentStatus) === 'Lunas'
                    ? 'text-emerald-700'
                    : normalizePaymentStatus(selectedReceipt.paymentStatus) === 'DP'
                      ? 'text-amber-700'
                      : 'text-rose-700'
                }`}>
                  {normalizePaymentStatus(selectedReceipt.paymentStatus)} ({selectedReceipt.paymentMethod})
                </span>
              </div>
              {(selectedReceipt.paidAmount || 0) > 0 && (
                <div className="flex justify-between text-[10px]">
                  <span>Sudah Dibayar:</span>
                  <span className="font-bold">Rp {(selectedReceipt.paidAmount || 0).toLocaleString('id-ID')}</span>
                </div>
              )}
              {normalizePaymentStatus(selectedReceipt.paymentStatus) !== 'Lunas' && (
                <div className="flex justify-between text-[10px] text-rose-700">
                  <span>Sisa Tagihan:</span>
                  <span className="font-bold">Rp {Math.max(0, (selectedReceipt.grandTotal || 0) - (selectedReceipt.paidAmount || 0)).toLocaleString('id-ID')}</span>
                </div>
              )}
              <div className="flex justify-between text-[10px]">
                <span>Status Pengerjaan:</span>
                <span className="font-bold">{formatWorkPercentage(selectedReceipt.progressStatus ?? selectedReceipt.workStatus)}</span>
              </div>
            </div>

            <div className="p-4 bg-[#f8f8f8] flex flex-wrap gap-2">
              {normalizePaymentStatus(selectedReceipt.paymentStatus) !== 'Lunas' && (
                <button
                  onClick={() => {
                    openPaymentModal(selectedReceipt);
                    setSelectedReceipt(null);
                  }}
                  className="px-3 py-2.5 bg-emerald-600 text-white rounded-xl font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CreditCard className="h-4 w-4" />
                  <span>Bayar / Pelunasan</span>
                </button>
              )}
              <button
                type="button"
                onClick={(e) => handleKirimNotaDigital(e, selectedReceipt)}
                disabled={sendingNotaWaId === selectedReceipt.id || !selectedReceipt.customerPhone || selectedReceipt.customerPhone === '-'}
                className="px-3 py-2.5 bg-emerald-50 border border-emerald-200 hover:bg-emerald-600 hover:text-white text-emerald-700 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <MessageCircle className="h-4 w-4" />
                <span>{sendingNotaWaId === selectedReceipt.id ? 'Menyiapkan…' : 'Kirim Nota Digital'}</span>
              </button>
              <button
                type="button"
                onClick={() => openThermalPrint(selectedReceipt)}
                disabled={printingNotaId === selectedReceipt.id}
                className="flex-1 py-2.5 bg-[#5f1340] hover:bg-[#4d0f33] text-white rounded-xl font-black text-xs flex items-center justify-center gap-2 cursor-pointer shadow-2xs disabled:opacity-50"
              >
                <Printer className={`h-4 w-4 ${printingNotaId === selectedReceipt.id ? 'animate-pulse' : ''}`} />
                <span>Cetak Thermal</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: UPDATE PEMBAYARAN / PELUNASAN */}
      {paymentModalOrder && (
        <div className="fixed inset-0 z-50 bg-[#313030]/75 backdrop-blur-xs flex justify-center items-end sm:items-center p-0 sm:p-6 overflow-y-auto">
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
                        title={`Bukti Pembayaran — ${paymentModalOrder.id || ''}`}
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

      {/* Modal Scanner Barcode / QR */}
      <ModalLacakNota
        isOpen={isLacakModalOpen}
        onClose={() => setIsLacakModalOpen(false)}
      />

      <ThermalNota
        createdOrderReceipt={printReceipt}
        onClose={() => setPrintReceipt(null)}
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
