import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import axios from 'axios';
import HeaderNav from '../../../components/HeaderNav.jsx';
import ThermalNota from '../../../components/ThermalNota.jsx';
import ThermalNotaMerge from '../../../components/ThermalNotaMerge.jsx';
import CombinedReceiptModal from '../../../components/CombinedReceiptModal.jsx';
import { formatName, formatEmployeeName } from '../../../utils/FormatName.js';

import { formatDateId } from '../../../utils/FilterDate.js';
import { STATUS_STEPS, DEFAULT_WORK_STATUSES, getWorkPercentage, percentageTone, formatWorkPercentage } from '../../../utils/workStatusMeta.js';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import { useShiftOptional } from '../../../context/ShiftContext.jsx';
import { getBankAccountForOutlet, getAllBankAccounts, OUTLET_BANK_ACCOUNTS } from '../../../utils/bankAccounts.js';
import CascadingPaymentSelector, { resolvePaymentMethodString, isWalletPaymentMethod } from '../../../components/CascadingPaymentSelector.jsx';
import PaymentProofFields from '../../../components/PaymentProofFields.jsx';
import BackdatePaymentField, { paidDatePayload } from '../../../components/BackdatePaymentField.jsx';
import PaymentAmountField, { PAY_MODE_FULL, resolvePayAmount } from '../../../components/PaymentAmountField.jsx';
import SplitPaymentLines, { computeSplitPayments, validateSplitPayments, buildSplitPayload } from '../../../components/SplitPaymentLines.jsx';
import TransactionBarcodeCard from '../../../components/TransactionBarcodeCard.jsx';
import ItemPhotosField from '../../../components/ItemPhotosField.jsx';
import ImageLightbox from '../../../components/ImageLightbox.jsx';
import ChangeFulfillmentModal from '../../../components/ChangeFulfillmentModal.jsx';
import PinVerifyModal from '../../Shift/PinVerifyModal.jsx';
import CleanoxItemsPanel from './CleanoxItemsPanel.jsx';
import { ProductionOutletBadge, ProductionOutletNote, ProductionOutletSummary } from './ProductionOutletNote';
import { KiloanRincian, KgCheckList } from './KiloanRincian.jsx';
import WhatsAppPhoneLink from '../../../components/WhatsAppPhoneLink.jsx';
import { getNotaPricing, isExpressRow, itemExtrasFromRow, orderExtrasFromRow, itemParfumeLabel, hasItemParfume } from '../../../utils/notaPricing.js';
import { paymentProofOptional } from '../../../utils/authSession.js';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,

  CreditCard,
  Printer,
  Receipt,
  Upload,
  Wallet,
  X,
  UserCheck,
  Building2,
  ArrowRightLeft,
  MessageCircle,
  Truck,
  Trash2,
  Loader2,
  Clock,
  FileText,
  Sparkles
} from 'lucide-react';
import {
  sendCustomerNotaWhatsAppFromOrder,
  describeCustomerNotaWaResult
} from '../../../utils/customerNotaWhatsApp.js';

// Tombol aksi header nota: ukuran sentuh 44px, ikon dalam chip, efek hover/tekan.
// Sama dengan backend transferItemToCleanox: item yang sudah siap/selesai tidak bisa dialihkan ke Cleanox
const CLEANOX_TRANSFER_BLOCKED = new Set(['Siap Diambil', 'Siap Diantar', 'Sedang Diantar', 'Selesai', 'Dibatalkan']);

const ACTION_BTN =
  'group w-full sm:w-auto min-h-[44px] px-3.5 py-2 rounded-2xl text-xs font-black inline-flex items-center justify-center sm:justify-start gap-2 cursor-pointer transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:translate-y-0 disabled:hover:shadow-none';
const ACTION_ICON =
  'h-7 w-7 shrink-0 rounded-xl inline-flex items-center justify-center transition-colors';

const normalizePaymentStatus = (status) => {
  if (status === 'Belum Lunas') return 'Outstanding';
  return status || 'Outstanding';
};

export default function DetailTransaction() {
  const { orderNo } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // Shift belum dibuka → hanya lihat & cetak; pelunasan, bukti bayar, ubah status/pengambilan disembunyikan
  const viewOnly = Boolean(useShiftOptional()?.viewOnly);
  const { showAlert, showConfirm } = useAppDialog();

  const [userProfile, setUserProfile] = useState(null);
  const [outlets, setOutlets] = useState([]);
  const [activeOutletName, setActiveOutletName] = useState(localStorage.getItem('activeOutletName') || 'Waschen Laundry');
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '');

  const [order, setOrder] = useState(null);
  const [items, setItems] = useState([]);
  const [cleanoxItems, setCleanoxItems] = useState([]);
  // Alihkan item ke Cleanox (lupa centang / rencana berubah): item yang dipilih → PIN → antrean Cleanox
  const [cleanoxTransferItem, setCleanoxTransferItem] = useState(null);
  const [cleanoxTransferringId, setCleanoxTransferringId] = useState(null);
  // Riwayat pembayaran nota (DP, cicilan, pelunasan) untuk kartu Kasir / Pelunasan
  const [payHistory, setPayHistory] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [expandedItemId, setExpandedItemId] = useState(null);
  const [workStatusOptions, setWorkStatusOptions] = useState(DEFAULT_WORK_STATUSES);
  const [updatingItemId, setUpdatingItemId] = useState(null);
  // "Selesaikan Nota Ini": pilih item (default semua tercentang) → Selesai sekaligus
  const [completeOpen, setCompleteOpen] = useState(false);
  const [completeSel, setCompleteSel] = useState([]);
  const [completing, setCompleting] = useState(false);

  const [printReceipt, setPrintReceipt] = useState(null);

  // Combined Multi-Invoice Payment Modal
  const [isCombinedModalOpen, setIsCombinedModalOpen] = useState(false);
  const [mergeReceipt, setMergeReceipt] = useState(null);
  const [customerOutstandingOrders, setCustomerOutstandingOrders] = useState([]);
  const [unpaidCount, setUnpaidCount] = useState(0);

  // Payment modal
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [paymentDetail, setPaymentDetail] = useState(null);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [mainCategory, setMainCategory] = useState('Tunai');
  const [edcCardType, setEdcCardType] = useState('Debit Card');
  const [isCrossTransfer, setIsCrossTransfer] = useState(false);
  const [crossBankOutletId, setCrossBankOutletId] = useState(1);
  const [paymentForm, setPaymentForm] = useState({
    paymentMethod: 'Tunai',
    notes: ''
  });
  const [paidDate, setPaidDate] = useState('');
  // Lunas (dikunci = sisa) atau Bayar Sebagian (DP susulan)
  const [payMode, setPayMode] = useState(PAY_MODE_FULL);
  const [payAmountText, setPayAmountText] = useState('');
  // Split payment (lebih dari 1 metode): metode 1 = pilihan utama, baris tambahan di splitLines
  const [splitLines, setSplitLines] = useState([]);
  const [splitMainAmount, setSplitMainAmount] = useState(0);
  const splitMain = () => ({ mainCategory, edcCardType, isCrossTransfer, crossBankOutletId, proofFile });
  const splitTotalNow = () => resolvePayAmount(payMode, payAmountText, lockedPayAmount()).amount;
  const [proofFile, setProofFile] = useState(null);
  const [proofBusy, setProofBusy] = useState(false);
  // Pratinjau bukti (foto/PDF) dalam modal, bukan tab baru: { url, title }
  const [proofView, setProofView] = useState(null);
  const [cashProof, setCashProof] = useState(null);
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const [isLoadingPayment, setIsLoadingPayment] = useState(false);
  const [sendingNotaWa, setSendingNotaWa] = useState(false);
  const [fulfillmentModalOpen, setFulfillmentModalOpen] = useState(false);
  const [showPayPinModal, setShowPayPinModal] = useState(false);

  const showToast = (title, message, type = 'success') => {
    showAlert({ title, message, type });
  };

  const mapOrder = (raw) => ({
    dbId: raw.id,
    id: raw.order_no,
    customerId: raw.customer_id,
    customerCode: raw.customer_code,
    customerName: raw.customer_name || 'Pelanggan',
    customerPhone: raw.customer_phone || '-',
    customerTier: raw.customer_tier || 'Reguler',
    customerAddress: raw.customer_address || '-',
    memberBalance: parseFloat(raw.member_balance || raw.customer_deposit_balance || raw.deposit_balance || 0),
    customerBalance: parseFloat(raw.member_balance || raw.customer_deposit_balance || raw.deposit_balance || 0),
    branch: raw.outlet_name || raw.home_branch || activeOutletName,
    category: raw.order_category,
    serviceType: raw.speed_name ? `${raw.order_category} - ${raw.speed_name}` : raw.order_category,
    perfume: raw.parfume_name || 'Standar',
    speed: raw.speed_name || 'Reguler',
    // Estimasi asli dari server (durasi layanan per outlet), bukan statis 2 hari
    estimatedFinishedAt: raw.estimated_finished_at || null,
    estimatedAt: raw.estimated_finished_at || null,
    estimatedCompletion: raw.estimated_finished_at || null,
    isExpress: isExpressRow(raw),
    isDelivery: raw.is_delivery === 1,
    isSmartlink: raw.source === 'SMARTLINK',
    isCompliment: Number(raw.is_compliment) === 1,
    accessCode: raw.access_code ? String(raw.access_code) : '',
    deliveryAddress: raw.delivery_address || '',
    deliveryNotes: raw.delivery_notes || '',
    settledByEmployeeId: raw.settled_by_employee_id || null,
    settledByName: raw.settled_by_name || null,
    settledAt: raw.settled_at || null,
    paidAt: raw.paid_at || null,
    subtotal: parseFloat(raw.subtotal) || 0,
    speedSurcharge: parseFloat(raw.speed_surcharge) || 0,
    discountAmount: parseFloat(raw.discount_amount) || 0,
    promoName: raw.discount_notes || '',
    ...orderExtrasFromRow(raw),
    grandTotal: parseFloat(raw.grand_total) || 0,
    paidAmount: parseFloat(raw.paid_amount) || 0,
    changeAmount: parseFloat(raw.change_amount) || 0,
    paymentStatus: normalizePaymentStatus(raw.payment_status),
    paymentMethod: raw.payment_method || '-',
    paymentProofUrl: raw.payment_proof_url || null,
    paymentBatchNo: raw.payment_batch_no || null,
    workStatus: raw.work_status ?? 10,
    specialNotes: raw.special_notes || '-',
    cashierName: raw.cashier_name || raw.cashier_employee_name || (raw.cashier_employee_id ? `Kasir #${raw.cashier_employee_id}` : 'Kasir Waschen'),
    createdAt: formatDateId(raw.order_date),
    createdAtRaw: raw.order_date,
    rawDate: raw.order_date,
    generalNotes: raw.special_notes || ''
  });

  const mapItems = (rawItems, orderIsDelivery = false) => (rawItems || []).map((it) => ({
    id: it.id,
    serviceId: it.service_id,
    serviceCode: it.service_code || null,
    serviceName: it.service_name,
    qty: it.qty,
    unit: it.unit || 'Pcs',
    qtyDisplay: `${parseFloat(it.qty) || 0} ${it.unit || 'Pcs'}`,
    unitPrice: parseFloat(it.unit_price) || 0,
    subtotal: parseFloat(it.subtotal) || 0,
    status: it.item_work_status || 'Antrean',
    // 0 = biaya tambahan (tanpa status pengerjaan)
    isProduction: Number(it.is_production ?? 1) !== 0,
    brand: it.brand || '-',
    color: it.color || '-',
    material: it.material || '-',
    size: it.size || '-',
    note: it.condition_notes || '-',
    isCleanox: it.is_cleanox === 1,
    isDryClean: it.is_dry_clean === 1 || it.laundry_method_code === 'DC',
    laundryMethodName: it.laundry_method_name || (it.laundry_method_code === 'DC' ? 'Dry Clean' : 'Wet Clean'),
    laundryMethodCode: it.laundry_method_code || (it.is_dry_clean === 1 ? 'DC' : 'WC'),
    photoUrl: it.photo_url || null,
    // Semua foto kondisi item (tr_transaction_detail_photo); fallback foto tunggal lama
    photos: (Array.isArray(it.photos) && it.photos.length
      ? it.photos
      : (it.photo_url ? [{ id: `legacy-${it.id}`, photo_url: it.photo_url }] : [])
    ).map((p) => ({ id: p.id, url: p.photo_url })),
    workers: Array.isArray(it.workers) ? it.workers : [],
    bagHistory: Array.isArray(it.bag_history) ? it.bag_history : [],
    kgItems: Array.isArray(it.kg_items) ? it.kg_items : [],
    // Distribusi Nota: dikerjakan di outlet lain (NULL = outlet nota)
    productionOutletId: it.production_outlet_id ? Number(it.production_outlet_id) : null,
    productionOutletName: it.production_outlet_name || null,
    productionOutletCode: it.production_outlet_code || null,
    productionAssignedByName: it.production_assigned_by_name || null,
    productionAssignedAt: it.production_assigned_at || null,
    ...itemExtrasFromRow(it),
    fulfillmentType: it.fulfillment_type || (orderIsDelivery ? 'Delivery_Kurir' : 'Ambil_Di_Outlet')
  }));

  const handleTransferToCleanox = async (employeeId) => {
    const it = cleanoxTransferItem;
    setCleanoxTransferItem(null);
    if (!it || !order?.dbId) return;
    setCleanoxTransferringId(it.id);
    try {
      const res = await axios.patch(`/api/transactions/${order.dbId}/items/${it.id}/transfer-cleanox`, {
        cashierEmployeeId: employeeId
      });
      setCleanoxItems(res.data?.data?.cleanoxItems || []);
      setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, isCleanox: true } : x)));
      showToast('Dialihkan ke Cleanox', res.data?.message || 'Item masuk antrean Cleanox By Waschen', 'success');
    } catch (err) {
      showToast('Gagal', err.response?.data?.message || 'Gagal mengalihkan item ke Cleanox', 'error');
    } finally {
      setCleanoxTransferringId(null);
    }
  };

  const fetchDetail = useCallback(async () => {
    if (!orderNo) return;
    setIsLoading(true);
    try {
      const res = await axios.get(`/api/transactions/${orderNo}`);
      if (!res.data?.success || !res.data.data) {
        showToast('Nota Tidak Ditemukan', res.data?.message || `Nota ${orderNo} tidak ada`, 'error');
        setOrder(null);
        return;
      }
      const raw = res.data.data;
      const mapped = mapOrder(raw);
      setOrder(mapped);
      setItems(mapItems(raw.items, mapped.isDelivery));
      setCleanoxItems(raw.cleanoxItems || []);
      document.title = `Detail ${mapped.id} | Waschen Laundry`;

      axios.get(`/api/history/transactions/${raw.id}/payments`, { timeout: 20000 })
        .then((pRes) => {
          const logs = pRes.data?.data?.logs || [];
          setPayHistory(logs.filter((l) => ['DP', 'Lunas', 'Pelunasan', 'Dibatalkan'].includes(l.log_type)
            && (parseFloat(l.amount) || 0) > 0));
        })
        .catch(() => setPayHistory([]));

      // Fetch outstanding notes for the same customer (by customer_id, bukan nama/HP longgar)
      if (raw.customer_id) {
        axios.get('/api/transactions', {
          // Nota yang sudah diajukan hapus tidak ikut pelunasan gabungan
          params: { customer_id: raw.customer_id, lite: 1, delete_requested: 'exclude' },
          timeout: 20000
        }).then(tRes => {
          if (tRes.data?.data) {
            const mappedList = tRes.data.data.map(rawTx => ({
              dbId: rawTx.id,
              orderId: rawTx.order_no,
              orderNo: rawTx.order_no,
              amount: parseFloat(rawTx.grand_total) || 0,
              paidAmount: parseFloat(rawTx.paid_amount) || 0,
              paymentStatus: rawTx.payment_status,
              category: rawTx.order_category,
              date: rawTx.order_date
            }));
            setCustomerOutstandingOrders(mappedList);
            const unpaid = mappedList.filter(o => o.paymentStatus === 'Outstanding' || o.paymentStatus === 'DP' || (o.amount > o.paidAmount));
            setUnpaidCount(unpaid.length);
          }
        }).catch(() => {});
      }
    } catch (err) {
      console.error('Gagal memuat detail nota:', err);
      showToast('Gagal Memuat', err.response?.data?.message || 'Tidak dapat memuat detail nota', 'error');
      setOrder(null);
    } finally {
      setIsLoading(false);
    }
  }, [orderNo, activeOutletName]);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) {
      navigate('/login', { replace: true });
      return;
    }
    const isHq = localStorage.getItem('companyId') === '1';
    setUserProfile({
      fullName: localStorage.getItem('fullName') || 'Kasir Waschen',
      role: isHq ? 'Management Alora' : (localStorage.getItem('activeRole') || 'Staff Kasir')
    });

    axios.get('/api/masters/outlets')
      .then((res) => {
        if (res.data?.success) setOutlets(res.data.data || []);
      })
      .catch(() => {});

    axios.get('/api/masters/work-statuses')
      .then((res) => {
        if (res.data?.success && res.data.data?.length) {
          setWorkStatusOptions(res.data.data.map((s) => s.name || s.label).filter(Boolean));
        }
      })
      .catch(() => setWorkStatusOptions(DEFAULT_WORK_STATUSES));

    fetchDetail();
  }, [navigate, fetchDetail]);

  const handleUpdateItemStatus = async (item, nextStatus) => {
    if (!order?.dbId || !item?.id) return;
    if (item.status === nextStatus) return;

    setUpdatingItemId(item.id);
    try {
      const res = await axios.patch(
        `/api/transactions/${order.dbId}/items/${item.id}/status`,
        {
          workStatus: nextStatus,
          employeeId: parseInt(localStorage.getItem('employeeId'), 10) || 167,
          activeOutletId: parseInt(localStorage.getItem('activeOutletId'), 10) || undefined
        }
      );
      if (!res.data?.success) {
        showToast('Gagal Update', res.data?.message || 'Gagal mengubah status item', 'error');
        return;
      }
      const accumulated = res.data.data?.workStatus || nextStatus;
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: nextStatus } : it)));
      setOrder((prev) => (prev ? { ...prev, workStatus: accumulated } : prev));
      showToast('Status Item Diperbarui', `${item.serviceName} → ${nextStatus}`);
      fetchDetail();
    } catch (err) {
      showToast('Gagal Update', err.response?.data?.message || 'Koneksi server gagal', 'error');
    } finally {
      setUpdatingItemId(null);
    }
  };

  const pendingItems = items.filter((it) => it.isProduction && !['Selesai', 'Dibatalkan'].includes(it.status));
  const openCompleteModal = () => {
    setCompleteSel(pendingItems.map((it) => it.id));
    setCompleteOpen(true);
  };
  const toggleCompleteItem = (itemId) => setCompleteSel((prev) => (
    prev.includes(itemId) ? prev.filter((x) => x !== itemId) : [...prev, itemId]
  ));
  const submitCompleteItems = async () => {
    if (!order?.dbId || !completeSel.length || completing) return;
    setCompleting(true);
    try {
      const res = await axios.patch(`/api/transactions/${order.dbId}/complete-items`, {
        itemIds: completeSel,
        employeeId: parseInt(localStorage.getItem('employeeId'), 10) || undefined,
        activeOutletId: parseInt(localStorage.getItem('activeOutletId'), 10) || undefined
      }, { headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` } });
      if (!res.data?.success) {
        showToast('Gagal', res.data?.message || 'Gagal menyelesaikan item', 'error');
        return;
      }
      setCompleteOpen(false);
      showToast(res.data.data?.allDone ? 'Nota Selesai' : 'Item Diselesaikan', res.data.message);
      fetchDetail();
    } catch (err) {
      showToast('Gagal', err.response?.data?.message || 'Koneksi server gagal', 'error');
    } finally {
      setCompleting(false);
    }
  };

  const openCombinedPaymentModal = async () => {
    if (!order) return;
    setIsCombinedModalOpen(true);
    try {
      const res = await axios.get('/api/transactions', {
        // customer_id, bukan nama/HP: pencarian longgar bisa menarik puluhan ribu nota milik orang lain
        params: order.customerId
          ? { customer_id: order.customerId, lite: 1, delete_requested: 'exclude' }
          : { search: order.id, lite: 1, delete_requested: 'exclude' },
        timeout: 20000
      });
      if (res.data?.data && res.data.data.length > 0) {
        const mapped = res.data.data.map(raw => ({
          dbId: raw.id,
          orderId: raw.order_no,
          orderNo: raw.order_no,
          amount: parseFloat(raw.grand_total) || 0,
          paidAmount: parseFloat(raw.paid_amount) || 0,
          paymentStatus: raw.payment_status,
          category: raw.order_category,
          date: raw.order_date
        }));
        setCustomerOutstandingOrders(mapped);
      } else {
        setCustomerOutstandingOrders([
          {
            dbId: order.dbId,
            orderId: order.id,
            orderNo: order.id,
            amount: order.grandTotal,
            paidAmount: order.paidAmount,
            paymentStatus: order.paymentStatus,
            category: order.category,
            date: order.createdAt
          }
        ]);
      }
    } catch (err) {
      console.error('Error fetching customer transactions:', err);
      setCustomerOutstandingOrders([
        {
          dbId: order.dbId,
          orderId: order.id,
          orderNo: order.id,
          amount: order.grandTotal,
          paidAmount: order.paidAmount,
          paymentStatus: order.paymentStatus,
          category: order.category,
          date: order.createdAt
        }
      ]);
    }
  };

  const openPaymentModal = async () => {
    if (!order) return;
    setCashProof(null);
    setPaymentModalOpen(true);
    setPaymentForm({
      paymentMethod: order.paymentMethod && order.paymentMethod !== '-' ? order.paymentMethod : 'Tunai Kasir',
      notes: ''
    });
    setPaidDate('');
    setPayMode(PAY_MODE_FULL);
    setPayAmountText('');
    setSplitLines([]);
    setSplitMainAmount(0);
    setProofFile(null);
    setIsLoadingPayment(true);
    try {
      const [logsRes, methodsRes] = await Promise.all([
        axios.get(`/api/history/transactions/${order.dbId}/payments`),
        axios.get('/api/masters/payment-methods')
      ]);
      if (logsRes.data?.success) {
        const detail = logsRes.data.data;
        setPaymentDetail(detail);
        const freshBal = parseFloat(
          detail?.order?.member_balance ?? detail?.order?.customer_deposit_balance ?? order.memberBalance ?? 0
        ) || 0;
        setOrder((prev) => (prev ? {
          ...prev,
          memberBalance: freshBal,
          customerBalance: freshBal,
          walletBalances: detail?.order?.wallet_balances || null
        } : prev));
      }
      if (methodsRes.data?.success) {
        setPaymentMethods(methodsRes.data.data || []);
      }
    } catch (err) {
      showToast('Gagal Memuat', err.response?.data?.message || 'Tidak dapat memuat riwayat pembayaran', 'error');
    } finally {
      setIsLoadingPayment(false);
    }
  };

  // Nominal pelunasan dikunci = sisa tagihan (Phase 13)
  const lockedPayAmount = () => paymentDetail?.remaining
    ?? Math.max(0, (order?.grandTotal || 0) - (order?.paidAmount || 0));

  // Tutup modal; kalau pembayaran tunai sudah tersimpan (tahap unggah bukti), muat ulang nota
  const closePaymentModal = () => {
    const alreadyPaid = Boolean(cashProof);
    setPaymentModalOpen(false);
    setPaymentDetail(null);
    setCashProof(null);
    setProofFile(null);
    if (alreadyPaid) fetchDetail();
  };

  const requestSubmitPaymentUpdate = () => {
    if (!order) return;
    if (normalizePaymentStatus(order.paymentStatus) === 'Lunas') {
      showToast('Sudah Lunas', 'Nota ini sudah lunas.', 'error');
      return;
    }
    if (lockedPayAmount() <= 0) {
      showToast('Sudah Lunas', 'Tidak ada sisa tagihan.', 'error');
      return;
    }
    if (splitLines.length) {
      const splitCheck = resolvePayAmount(payMode, payAmountText, lockedPayAmount());
      const splitErr = splitCheck.error || validateSplitPayments(
        computeSplitPayments({ total: splitCheck.amount, main: splitMain(), mainAmount: splitMainAmount, lines: splitLines }),
        { total: splitCheck.amount, customer: order }
      );
      if (splitErr) {
        showToast('Split Belum Sesuai', splitErr, 'error');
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
    const payCheck = resolvePayAmount(payMode, payAmountText, lockedPayAmount());
    if (payCheck.error) {
      showToast('Nominal Belum Sesuai', payCheck.error, 'error');
      return;
    }
    setShowPayPinModal(true);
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
      setPaymentModalOpen(false);
      setPaymentDetail(null);
      fetchDetail();
    } catch (err) {
      showToast('Gagal Upload', err.response?.data?.message || 'Gagal upload bukti pembayaran', 'error');
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const handleSubmitPaymentUpdate = async (cashierEmployeeId) => {
    if (!order) return;
    const addAmount = lockedPayAmount();
    const payPlan = resolvePayAmount(payMode, payAmountText, addAmount);
    const resolvedCashierId = Number(cashierEmployeeId);
    if (!resolvedCashierId) {
      showToast('PIN Tidak Valid', 'Identitas kasir dari PIN tidak ditemukan.', 'error');
      return;
    }
    if (normalizePaymentStatus(order.paymentStatus) === 'Lunas') {
      showToast('Sudah Lunas', 'Nota ini sudah lunas.', 'error');
      return;
    }
    if (addAmount <= 0) {
      showToast('Sudah Lunas', 'Tidak ada sisa tagihan.', 'error');
      return;
    }

    setShowPayPinModal(false);
    setIsSubmittingPayment(true);
    try {
      let proofUrl = paymentDetail?.order?.payment_proof_url || order.paymentProofUrl || null;
      if (proofFile && mainCategory !== 'Tunai') {
        const fd = new FormData();
        fd.append('proof', proofFile);
        const up = await axios.post(`/api/history/transactions/${order.dbId}/payment-proof?stage=before_payment`, fd, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
        });
        proofUrl = up.data?.data?.paymentProofUrl || proofUrl;
      }

      const resolvedPaymentMethod = resolvePaymentMethodString({
        mainCategory,
        edcCardType,
        isCrossTransfer,
        crossBankOutletId,
        activeOutletId,
        activeOutletName
      });

      // Split: unggah bukti tiap metode lalu kirim rincian per metode
      const splitPays = splitLines.length
        ? await buildSplitPayload(
          computeSplitPayments({ total: payPlan.amount, main: { ...splitMain(), proofFile: null }, mainAmount: splitMainAmount, lines: splitLines }),
          {
            activeOutletId: activeOutletId,
            activeOutletName: activeOutletName,
            outlets,
            mainProofUrl: proofFile && mainCategory !== 'Tunai' ? proofUrl : null,
            mainPaidDate: paidDate
          }
        )
        : undefined;

      const res = await axios.patch(`/api/history/transactions/${order.dbId}/payment`, {
        payments: splitPays,
        additionalAmount: payPlan.amount,
        partial: payPlan.partial,
        paymentMethod: resolvedPaymentMethod,
        paymentProofUrl: proofUrl,
        notes: paymentForm.notes || (payPlan.partial ? null : `Pelunasan nota ${order.id}`),
        cashierEmployeeId: resolvedCashierId,
        paidDate: paidDatePayload(paidDate)
      });

      const updated = res.data?.data;
      if (mainCategory === 'Tunai' || splitLines.some((l) => l.mainCategory === 'Tunai')) {
        setCashProof({ txnId: order.dbId, orderNo: order.id });
        setProofFile(null);
        // Ringkasan modal (Sudah Bayar / Sisa / riwayat) ikut diperbarui
        axios.get(`/api/history/transactions/${order.dbId}/payments`)
          .then((r) => { if (r.data?.success) setPaymentDetail(r.data.data); })
          .catch(() => {});
        showToast('Pembayaran Tunai Tersimpan', 'Cetak nota, minta tanda tangan konsumen, lalu unggah fotonya.');
        return;
      }
      showToast('Pembayaran Diperbarui', `Nota ${order.id} — ${updated?.paymentStatus || 'OK'}`);
      setPaymentModalOpen(false);
      setPaymentDetail(null);
      fetchDetail();
    } catch (err) {
      showToast('Gagal Bayar', err.response?.data?.message || 'Terjadi kesalahan sistem', 'error');
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const saveDetailProof = async (file) => {
    if (!file || !order || proofBusy) return;
    setProofBusy(true);
    try {
      const fd = new FormData();
      fd.append('proof', file);
      const up = await axios.post(`/api/history/transactions/${order.dbId || order.id}/payment-proof`, fd, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
      });
      const url = up.data?.data?.paymentProofUrl || null;
      if (url) setOrder((prev) => (prev ? { ...prev, paymentProofUrl: url } : prev));
      // Bukti menempel ke pembayarannya → muat ulang riwayat pembayaran
      axios.get(`/api/history/transactions/${order.dbId || order.id}/payments`)
        .then((pRes) => {
          const logs = pRes.data?.data?.logs || [];
          setPayHistory(logs.filter((l) => ['DP', 'Lunas', 'Pelunasan', 'Dibatalkan'].includes(l.log_type)
            && (parseFloat(l.amount) || 0) > 0));
        })
        .catch(() => {});
    } catch (err) {
      showToast('Gagal Upload', err.response?.data?.message || 'Gagal upload bukti pembayaran', 'error');
    } finally {
      setProofBusy(false);
    }
  };

  const removeDetailProof = async (entry) => {
    if (!entry?.url || proofBusy) return;
    const ok = await showConfirm({
      title: 'Hapus Bukti Pembayaran',
      message: `Bukti ${entry.label} akan dihapus dari nota dan dari server.`,
      confirmLabel: 'Hapus',
      variant: 'danger'
    });
    if (!ok) return;
    setProofBusy(true);
    try {
      await axios.delete(`/api/history/transactions/${order.dbId || order.id}/payment-proof`, {
        params: entry.logId ? { logId: entry.logId } : undefined,
        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
      });
      fetchDetail();
    } catch (err) {
      showToast('Gagal Hapus', err.response?.data?.message || 'Gagal menghapus bukti pembayaran', 'error');
    } finally {
      setProofBusy(false);
    }
  };

  const handlePrint = async () => {
    if (!order) return;

    setPrintReceipt({
      id: order.id,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      customerAddress: order.customerAddress,
      cashierName: order.cashierName,
      branch: order.branch,
      createdAt: order.createdAt,
      createdAtRaw: order.createdAtRaw || order.rawDate || order.createdAt,
      perfume: order.perfume,
      isExpress: order.isExpress,
      isDelivery: order.isDelivery,
      subtotal: order.subtotal,
      speedSurcharge: order.speedSurcharge,
      discountAmount: order.discountAmount,
      promoName: order.promoName,
      memberDiscountAmount: order.memberDiscountAmount,
      grandTotal: order.grandTotal,
      paidAmount: order.paidAmount,
      changeAmount: order.changeAmount,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      paymentBatchNo: order.paymentBatchNo,
      generalNotes: order.generalNotes || order.notes || '',
      estimatedCompletion: order.estimatedCompletion,
      estimatedAt: order.estimatedAt,
      outletPhone: order.outletPhone,
      outletAddress: order.outletAddress || order.branch,
      queueNo: order.queueNo,
      items: items.map((it) => ({
        name: it.serviceName,
        qty: it.qty,
        qtyDisplay: it.qtyDisplay,
        unitPrice: it.unitPrice,
        effectiveSubtotal: it.subtotal,
        brand: it.brand,
        color: it.color,
        note: it.note,
        isDryClean: it.isDryClean,
        parfumeName: it.parfumeName,
        parfumePrice: it.parfumePrice,
        isGoGreen: it.isGoGreen,
        goGreenDiscount: it.goGreenDiscount,
        isCleanox: it.isCleanox
      }))
    });
  };

  const handleKirimNotaDigital = async () => {
    if (!order || sendingNotaWa) return;
    setSendingNotaWa(true);
    try {
      const result = await sendCustomerNotaWhatsAppFromOrder(order, {
        items: items.map((it) => ({
          name: it.serviceName,
          qty: it.qty,
          qtyDisplay: it.qtyDisplay,
          unitPrice: it.unitPrice,
          subtotal: it.subtotal,
          brand: it.brand,
          color: it.color,
          note: it.note,
          isCleanox: it.isCleanox
        })),
        fetchDetail: false
      });
      const info = describeCustomerNotaWaResult(result);
      if (info) showToast(info.title, info.message, info.type);
    } catch (err) {
      showToast(
        'Gagal Kirim Nota',
        err?.code === 'NO_PHONE'
          ? 'Nomor WhatsApp pelanggan kosong.'
          : (err?.message || 'Tidak bisa membuka WhatsApp'),
        'error'
      );
    } finally {
      setSendingNotaWa(false);
    }
  };

  const paymentStatus = normalizePaymentStatus(order?.paymentStatus);
  // Galeri bukti: satu bukti per pembayaran (tr_payment_log) + bukti nota lama yang belum tertaut ke log
  const proofGallery = (() => {
    const fmtRp = (v) => `Rp ${(parseFloat(v) || 0).toLocaleString('id-ID')}`;
    const list = payHistory
      .filter((l) => l.payment_proof_url)
      .map((l) => ({
        key: `log-${l.id}`,
        logId: l.id,
        url: l.payment_proof_url,
        label: l.batch_no ? `${l.log_type} · Gabungan` : l.log_type,
        voided: l.log_type === 'Dibatalkan',
        amount: fmtRp(l.amount),
        date: l.created_at ? formatDateId(l.created_at) : ''
      }));
    if (order?.paymentProofUrl && !list.some((p) => p.url === order.paymentProofUrl)) {
      const lastActive = [...payHistory].reverse().find((l) => l.log_type !== 'Dibatalkan');
      list.push({
        key: 'nota',
        logId: null,
        url: order.paymentProofUrl,
        label: lastActive?.log_type || 'Pembayaran',
        voided: false,
        amount: lastActive ? fmtRp(lastActive.amount) : '',
        date: lastActive?.created_at ? formatDateId(lastActive.created_at) : ''
      });
    }
    return list;
  })();
  // Sama dengan kunci di backend (getProofLock): nota sudah dibayar + semua pembayaran sudah berbukti
  // → bukti tidak bisa ditambah / ditimpa.
  const proofLocked = (() => {
    const active = payHistory.filter((l) => l.log_type !== 'Dibatalkan');
    const notaProof = order?.paymentProofUrl || null;
    if (!active.length) return !!notaProof && ['Lunas', 'DP'].includes(order?.paymentStatus);
    if (active.every((l) => l.payment_proof_url)) return true;
    return !!notaProof && !active.some((l) => l.payment_proof_url === notaProof);
  })();
  // Pembayaran lewat Pelunasan Gabungan (satu kartu per batch, yang tidak dibatalkan)
  const combinedPayments = payHistory.filter(
    (l, i, arr) => l.batch_no && l.log_type !== 'Dibatalkan' && arr.findIndex((x) => x.batch_no === l.batch_no) === i
  );
  const remaining = Math.max(0, (order?.grandTotal || 0) - (order?.paidAmount || 0));
  const pricing = getNotaPricing({ ...order, items });

  return (
    <div className="min-h-screen bg-[#f8f8f8] text-[#313030] flex flex-col font-sans">
      <HeaderNav
        activeOutletName={activeOutletName}
        setActiveOutletName={setActiveOutletName}
        activeOutletId={activeOutletId}
        setActiveOutletId={setActiveOutletId}
        outlets={outlets}
        userProfile={userProfile}
      />

      <main className="max-w-[1500px] w-full min-w-0 mx-auto p-4 sm:p-6 flex-grow flex flex-col gap-5">
        {isLoading ? (
          <div className="bg-white border border-[#e0e0e0] rounded-3xl p-12 text-center text-slate-400 font-bold text-sm">
            Memuat rincian transaksi...
          </div>
        ) : !order ? (
          <div className="bg-white border border-[#e0e0e0] rounded-3xl p-12 text-center">
            <span className="font-black text-[#313030] block mb-2">Nota tidak ditemukan</span>
            <button
              type="button"
              onClick={() => navigate(location.state?.from || '/riwayat')}
              className="mt-3 px-4 py-2 bg-[#5f1340] text-white text-xs font-bold rounded-xl cursor-pointer"
            >
              Kembali ke Riwayat
            </button>
          </div>
        ) : (
          <>
            {/* Header card */}
            <div className="bg-white border border-[#e0e0e0] rounded-3xl p-5 shadow-2xs">
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Receipt className="h-5 w-5 text-[#5f1340]" />
                    <h1 className="text-lg sm:text-xl font-black text-[#313030]">Rincian Nota {order.id}</h1>
                    <span
                      title={order.workStatus}
                      className={`inline-flex items-center justify-center min-w-[52px] px-2.5 py-0.5 rounded-full border text-[10px] font-black ${percentageTone(getWorkPercentage(order.workStatus)).bg} ${percentageTone(getWorkPercentage(order.workStatus)).text}`}
                    >
                      {formatWorkPercentage(order.workStatus)}
                    </span>
                    {order.accessCode && (
                      <span
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-[#5f1340]/20 bg-[#5f1340]/5 text-[#5f1340] text-[10px] font-black"
                        title="PIN nota digital pelanggan"
                      >
                        PIN <span className="font-mono text-xs tracking-[0.2em]">{order.accessCode}</span>
                      </span>
                    )}
                    {order.isSmartlink && (
                      <span
                        className="px-2.5 py-0.5 rounded-full border border-amber-200 bg-amber-50 text-amber-700 text-[10px] font-black"
                        title="Nota lama yang dipindahkan dari Smartlink"
                      >
                        Backdate (Smartlink)
                      </span>
                    )}
                    {order.isCompliment && (
                      <span
                        className="px-2.5 py-0.5 rounded-full border border-cyan-200 bg-cyan-50 text-cyan-800 text-[10px] font-black"
                        title="Dibayar dengan Potong Saldo Kompensasi/Partnership/KOL — tidak masuk revenue"
                      >
                        Compliment
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">{order.createdAt} · {order.branch}</p>
                  <ProductionOutletSummary items={items} />
                </div>

                {/* Mobile: grid 2 kolom (tombol ganjil terakhir melebar penuh). sm+: baris rata kanan yang bisa wrap. */}
                <div className="w-full lg:w-auto lg:max-w-[60%] grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end [&>*:last-child:nth-child(odd)]:col-span-2">
                  {!viewOnly && paymentStatus !== 'Lunas' && (
                    <button
                      type="button"
                      onClick={openPaymentModal}
                      className={`${ACTION_BTN} bg-gradient-to-br from-rose-500 to-rose-700 text-white shadow-sm shadow-rose-600/25 hover:shadow-rose-600/30 focus-visible:ring-rose-400`}
                      title="Catat pembayaran / pelunasan nota ini"
                    >
                      <span className={`${ACTION_ICON} bg-white/20`}>
                        <Wallet className="h-4 w-4" />
                      </span>
                      <span className="text-left leading-tight">Update Pembayaran</span>
                    </button>
                  )}
                  {!viewOnly && unpaidCount >= 2 && (
                    <button
                      type="button"
                      onClick={openCombinedPaymentModal}
                      className={`${ACTION_BTN} bg-gradient-to-br from-[#7a1a52] to-[#4d0f33] text-amber-100 shadow-sm shadow-[#5f1340]/25 hover:shadow-[#5f1340]/30 focus-visible:ring-[#5f1340]`}
                      title="Gabungkan pelunasan beberapa nota tertunggak milik pelanggan ini"
                    >
                      <span className={`${ACTION_ICON} relative bg-amber-300/20 text-amber-200`}>
                        <Receipt className="h-4 w-4" />
                        <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-[#4d0f33] text-[10px] font-black leading-[18px] text-center ring-2 ring-[#5f1340]">
                          {unpaidCount}
                        </span>
                      </span>
                      <span className="text-left leading-tight">Pelunasan Gabungan</span>
                    </button>
                  )}
                  {!viewOnly && pendingItems.length > 0 && (
                    <button
                      type="button"
                      onClick={openCompleteModal}
                      className={`${ACTION_BTN} border border-emerald-200 bg-emerald-50 text-emerald-800 hover:border-emerald-600 hover:bg-emerald-600 hover:text-white focus-visible:ring-emerald-400`}
                      title="Tandai item nota ini Selesai sekaligus"
                    >
                      <span className={`${ACTION_ICON} bg-emerald-100 text-emerald-700 group-hover:bg-white/15 group-hover:text-white`}>
                        <CheckCircle2 className="h-4 w-4" />
                      </span>
                      <span className="text-left leading-tight">Selesaikan Nota Ini</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handlePrint}
                    className={`${ACTION_BTN} border border-[#e0e0e0] bg-white text-slate-700 hover:border-slate-800 hover:bg-slate-800 hover:text-white focus-visible:ring-slate-400`}
                    title="Cetak nota thermal"
                  >
                    <span className={`${ACTION_ICON} bg-slate-100 text-slate-600 group-hover:bg-white/15 group-hover:text-white`}>
                      <Printer className="h-4 w-4" />
                    </span>
                    <span className="text-left leading-tight">Cetak Nota</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleKirimNotaDigital}
                    disabled={sendingNotaWa || !order.customerPhone || order.customerPhone === '-'}
                    className={`${ACTION_BTN} bg-gradient-to-br from-emerald-500 to-emerald-700 text-white shadow-sm shadow-emerald-600/25 hover:shadow-emerald-600/30 focus-visible:ring-emerald-400`}
                    title="Kirim nota digital + QR ke WhatsApp pelanggan"
                  >
                    <span className={`${ACTION_ICON} bg-white/20`}>
                      {sendingNotaWa
                        ? <Loader2 className="h-4 w-4 animate-spin" />
                        : <MessageCircle className="h-4 w-4" />}
                    </span>
                    <span className="text-left leading-tight">{sendingNotaWa ? 'Menyiapkan…' : 'Kirim Nota Digital'}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 mt-5">
                <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 min-w-0">
                  <div className="sm:col-span-2 md:col-span-3 p-4 sm:p-5 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl min-w-0">
                    <span className="text-[11px] font-bold text-slate-400 uppercase block">Pelanggan</span>
                    <span className="font-black text-base sm:text-lg text-[#313030] block mt-1 break-words">{formatName(order.customerName)}</span>
                    <span className="text-xs sm:text-sm font-mono font-bold text-emerald-700 block mt-0.5">
                      {order.customerPhone && order.customerPhone !== '-' ? <WhatsAppPhoneLink phone={order.customerPhone} /> : order.customerPhone}
                    </span>
                    <span className="text-xs text-slate-500 block mt-1.5 break-words">{order.customerAddress}</span>
                  </div>
                  <div className="p-3.5 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Layanan</span>
                    <span className="font-black text-sm text-[#313030] block mt-0.5">{order.serviceType}</span>
                    <span className="text-[11px] text-pink-700 font-bold">
                      Aroma: {hasItemParfume(items) ? 'per item (lihat rincian item)' : order.perfume}
                    </span>
                    <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                      {pricing.isExpress && (
                        <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full border bg-amber-50 text-amber-800 border-amber-300">
                          ⚡ Express
                        </span>
                      )}
                      <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${
                        order.isDelivery
                          ? 'bg-orange-50 text-orange-700 border-orange-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}>
                        {order.isDelivery ? 'Diantar' : 'Ambil di outlet'}
                      </span>
                      {!viewOnly && (
                        <button
                          type="button"
                          onClick={() => setFulfillmentModalOpen(true)}
                          className="text-[10px] font-black text-[#5f1340] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Truck className="h-3 w-3" />
                          Ubah pengambilan
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="p-3.5 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Tagihan</span>
                    {pricing.showBreakdown && (
                      <div className="mt-1 mb-1 space-y-0.5 text-[11px]">
                        {(pricing.hasSurcharge || pricing.hasParfume || pricing.hasGoGreen) && (
                          <div className="flex justify-between gap-2 text-slate-500">
                            <span>Subtotal</span>
                            <span className="font-bold tabular-nums">Rp {pricing.subtotal.toLocaleString('id-ID')}</span>
                          </div>
                        )}
                        {pricing.hasSurcharge && (
                          <div className="flex justify-between gap-2 text-amber-700">
                            <span>Biaya Express</span>
                            <span className="font-bold tabular-nums">+Rp {pricing.surcharge.toLocaleString('id-ID')}</span>
                          </div>
                        )}
                        {pricing.hasParfume && (
                          <div className="flex justify-between gap-2 text-pink-700">
                            <span>Parfum</span>
                            <span className="font-bold tabular-nums">+Rp {pricing.parfumeTotal.toLocaleString('id-ID')}</span>
                          </div>
                        )}
                        {pricing.hasGoGreen && (
                          <div className="flex justify-between gap-2 text-emerald-700">
                            <span>Kemasan Go-Green</span>
                            <span className="font-bold tabular-nums">-Rp {pricing.goGreenTotal.toLocaleString('id-ID')}</span>
                          </div>
                        )}
                        <div className="flex justify-between gap-2 text-slate-500">
                          <span>Harga normal</span>
                          <span className={`font-bold tabular-nums ${pricing.hasPromo ? 'line-through' : ''}`}>
                            Rp {pricing.original.toLocaleString('id-ID')}
                          </span>
                        </div>
                        {pricing.hasManualPromo && (
                          <div className="flex justify-between gap-2 text-emerald-700">
                            <span className="min-w-0 truncate" title={pricing.promoName}>
                              Promo {pricing.promoName}
                            </span>
                            <span className="font-bold tabular-nums shrink-0">-Rp {pricing.manualDiscount.toLocaleString('id-ID')}</span>
                          </div>
                        )}
                        {pricing.hasMemberPromo && (
                          <div className="flex justify-between gap-2 text-emerald-700">
                            <span className="min-w-0 truncate" title={pricing.memberPromoName}>
                              Promo Member {pricing.memberPromoName}
                            </span>
                            <span className="font-bold tabular-nums shrink-0">-Rp {pricing.memberDiscount.toLocaleString('id-ID')}</span>
                          </div>
                        )}
                        <div className="border-t border-dashed border-slate-300 pt-0.5" />
                      </div>
                    )}
                    <span className="font-black text-sm text-[#5f1340] block mt-0.5">Rp {order.grandTotal.toLocaleString('id-ID')}</span>
                    <span className={`text-[11px] font-extrabold ${
                      paymentStatus === 'Lunas' ? 'text-emerald-600' : paymentStatus === 'DP' ? 'text-amber-700' : 'text-rose-600'
                    }`}>
                      {paymentStatus} ({order.paymentMethod})
                    </span>
                    {paymentStatus !== 'Lunas' && (
                      <span className="text-[10px] text-slate-500 block">Sisa: Rp {remaining.toLocaleString('id-ID')}</span>
                    )}
                  </div>
                  <div className="sm:col-span-2 md:col-span-1 p-3.5 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl min-w-0">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Kasir / Pelunasan</span>
                    <span className="font-black text-sm text-[#313030] block mt-0.5">
                      Dibuat: {formatEmployeeName(order.cashierName)}
                    </span>
                    {payHistory.length > 0 ? (
                      <div className="mt-1.5 space-y-1">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">Riwayat Pembayaran</span>
                        {payHistory.map((log, idx) => {
                          const voided = log.log_type === 'Dibatalkan';
                          // Data lama: bukti hanya di nota → tampilkan di pembayaran aktif terakhir
                          const isLastActive = !voided && payHistory.slice(idx + 1).every((l) => l.log_type === 'Dibatalkan');
                          const proofUrl = log.payment_proof_url
                            || (isLastActive && order.paymentProofUrl
                              && !payHistory.some((l) => l.payment_proof_url === order.paymentProofUrl)
                              ? order.paymentProofUrl : null);
                          const label = log.log_type === 'DP' ? 'DP' : voided ? 'Dibatalkan' : log.log_type;
                          return (
                            <div key={log.id} className="flex items-start justify-between gap-2 text-[10px] leading-snug">
                              <div className="min-w-0">
                                <span className={`inline-block px-1.5 py-px rounded-md font-black mr-1 ${
                                  voided ? 'bg-slate-200 text-slate-500'
                                    : log.log_type === 'DP' ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-700'
                                }`}>{label}</span>
                                {log.batch_no && (
                                  <span className="inline-block px-1.5 py-px rounded-md font-black mr-1 bg-[#5f1340]/10 text-[#5f1340]">Gabungan</span>
                                )}
                                <span className="text-slate-500">
                                  {formatEmployeeName(log.cashier_name)}{log.payment_method ? ` · ${log.payment_method}` : ''}
                                  {log.created_at ? ` · ${formatDateId(log.created_at)}` : ''}
                                </span>
                                {proofUrl && (
                                  <button
                                    type="button"
                                    onClick={() => setProofView({ url: proofUrl, title: `Bukti ${label} · Rp ${(parseFloat(log.amount) || 0).toLocaleString('id-ID')}` })}
                                    className="ml-1 font-bold text-[#5f1340] underline underline-offset-2 whitespace-nowrap cursor-pointer"
                                  >
                                    Lihat bukti
                                  </button>
                                )}
                              </div>
                              <span className={`font-black tabular-nums shrink-0 ${voided ? 'text-slate-400 line-through' : 'text-[#5f1340]'}`}>
                                Rp {(parseFloat(log.amount) || 0).toLocaleString('id-ID')}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="text-[10px] text-slate-500 block mt-0.5">
                        {order.settledByName
                          ? `Dilunasi: ${formatEmployeeName(order.settledByName)}${order.settledAt ? ` · ${formatDateId(order.settledAt)}` : ''}`
                          : 'Belum ada data pembayaran'}
                      </span>
                    )}
                    <span className="text-[10px] text-slate-500 block mt-1">Catatan: {order.specialNotes}</span>
                  </div>
                </div>

                <div className="lg:col-span-4">
                  <TransactionBarcodeCard
                    orderNo={order.id}
                    barcodeValue={order.barcode || order.id}
                    variant="aside"
                    onPrint={handlePrint}
                    meta={{
                      statusLabel: `${paymentStatus}${order.paymentMethod && order.paymentMethod !== '-' ? ` · ${order.paymentMethod}` : ''}`,
                      statusClass:
                        paymentStatus === 'Lunas'
                          ? 'text-emerald-600'
                          : paymentStatus === 'DP'
                            ? 'text-amber-700'
                            : 'text-rose-600',
                      progressLabel: formatWorkPercentage(order.workStatus)
                    }}
                    className="h-full"
                  />
                </div>
              </div>

              {combinedPayments.map((log) => {
                const others = (log.batch_notas || []).filter((n) => !n.is_self);
                const fmt = (v) => `Rp ${(parseFloat(v) || 0).toLocaleString('id-ID')}`;
                // Joinan: nota milik pelanggan selain pembayar batch
                const isJoinan = (log.batch_notas || []).some((n) => log.batch_payer_id && Number(n.customer_id) !== Number(log.batch_payer_id));
                return (
                  <div key={`batch-${log.id}`} className="mt-3 p-3.5 rounded-2xl border border-[#5f1340]/25 bg-[#5f1340]/[0.04]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-black uppercase tracking-wide text-[#5f1340]">Pelunasan Gabungan</span>
                      <span className="text-[10px] font-bold text-slate-500">#{log.batch_no}</span>
                    </div>
                    <p className="mt-1 text-sm font-bold leading-snug text-[#313030]">
                      Nota ini {log.log_type === 'DP' ? 'dibayar' : 'Lunas'} dengan Pelunasan Gabungan bersama{' '}
                      {others.length ? others.map((n, i) => (
                        <span key={n.transaction_id}>
                          {i > 0 && (i === others.length - 1 ? ' dan ' : ', ')}
                          <span className="font-black text-[#5f1340]">{n.order_no}</span>
                        </span>
                      )) : 'nota lain'}
                      .
                    </p>
                    {isJoinan && log.batch_payer_name && (
                      <p className="mt-1.5 inline-flex rounded-lg bg-amber-100 px-2 py-1 text-[11px] font-black text-amber-800">
                        {log.batch_paid_by_other ? `Dibayarkan oleh ${log.batch_payer_name}` : `Pembayar: ${log.batch_payer_name} (joinan)`}
                      </p>
                    )}
                    <div className="mt-2 space-y-0.5 text-[11px] text-slate-600">
                      {(log.batch_notas || []).map((n) => (
                        <div key={n.transaction_id} className="flex justify-between gap-2">
                          <span className={n.is_self ? 'font-black text-[#313030]' : ''}>
                            {n.order_no}{n.is_self ? ' (nota ini)' : ''}
                            {isJoinan && n.customer_name ? <span className="font-medium text-slate-400"> · {n.customer_name}</span> : null}
                          </span>
                          <span className="tabular-nums font-bold">{fmt(n.allocated_amount)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between gap-2 border-t border-[#5f1340]/15 pt-1 font-black text-[#5f1340]">
                        <span>Total dibayar{log.payment_method ? ` · ${log.payment_method}` : ''}</span>
                        <span className="tabular-nums">{fmt(log.batch_total)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}

              <div className={`mt-3 p-3.5 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl ${proofBusy ? 'opacity-60 pointer-events-none' : ''}`}>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[10px] font-bold text-slate-400 uppercase">Bukti Pembayaran</span>
                  {proofGallery.length > 0 && (
                    <span className="text-[10px] font-bold text-slate-400">{proofGallery.length} bukti</span>
                  )}
                </div>
                {proofGallery.length > 0 && (
                  <div className="flex flex-wrap gap-3 mb-3">
                    {proofGallery.map((p) => {
                      const pdf = /\.pdf($|\?)/i.test(p.url);
                      return (
                        <div key={p.key} className="w-36 sm:w-40">
                          <button
                            type="button"
                            onClick={() => setProofView({ url: p.url, title: `Bukti ${p.label}${p.amount ? ` · ${p.amount}` : ''}` })}
                            className="block w-full h-28 rounded-xl overflow-hidden border border-[#e0e0e0] bg-white cursor-pointer"
                            title="Lihat bukti"
                          >
                            {pdf ? (
                              <span className="h-full w-full flex flex-col items-center justify-center text-rose-600">
                                <FileText className="h-7 w-7" />
                                <span className="text-[10px] font-black mt-1">PDF</span>
                              </span>
                            ) : (
                              <img src={p.url} alt={`Bukti ${p.label}`} loading="lazy" className={`h-full w-full object-cover ${p.voided ? 'opacity-50 grayscale' : ''}`} />
                            )}
                          </button>
                          <div className="mt-1 flex items-start justify-between gap-1">
                            <div className="min-w-0 text-[10px] leading-snug">
                              <span className={`inline-block px-1.5 py-px rounded-md font-black ${
                                p.voided ? 'bg-slate-200 text-slate-500'
                                  : p.label === 'DP' ? 'bg-amber-100 text-amber-800'
                                    : 'bg-emerald-100 text-emerald-700'
                              }`}>{p.label}</span>
                              {p.amount && <span className="font-black text-[#5f1340] ml-1">{p.amount}</span>}
                              {p.date && <span className="block text-slate-400">{p.date}</span>}
                            </div>
                            {!viewOnly && (
                              <button
                                type="button"
                                onClick={() => removeDetailProof(p)}
                                title="Hapus bukti ini"
                                className="shrink-0 p-1 rounded-md text-rose-600 hover:bg-rose-50 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {viewOnly ? (
                  proofGallery.length === 0 && <span className="text-xs text-slate-400">Belum ada bukti pembayaran</span>
                ) : proofLocked ? (
                  <div className="px-3 py-2.5 rounded-xl border border-emerald-200 bg-emerald-50 text-[11px] font-bold text-emerald-800 leading-snug">
                    Bukti pembayaran sudah lengkap dan terkunci, tidak bisa ditimpa. Bila buktinya salah, hapus dulu bukti tersebut.
                  </div>
                ) : (
                  <PaymentProofFields
                    orderNo={order.id}
                    file={null}
                    onFile={(file) => { if (file) saveDetailProof(file); }}
                    label={proofGallery.length ? 'Tambah bukti (foto / PDF)' : 'Tambah foto / PDF'}
                  />
                )}
              </div>
            </div>

            {/* Item Transaksi — referensi UI card expandable (HP: padding tipis supaya kartu item lebar) */}
            <div className="bg-white border border-[#e0e0e0] rounded-3xl p-3 sm:p-5 shadow-2xs">
              <div className="mb-4">
                <h2 className="text-base font-black text-[#313030]">Item Transaksi</h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {items.length} item · klik baris untuk lihat rincian
                </p>
              </div>

              <div className="space-y-3">
                {items.map((it, idx) => {
                  const meta = STATUS_STEPS[it.status] || STATUS_STEPS.Antrean;
                  const options = workStatusOptions.includes(it.status)
                    ? workStatusOptions
                    : [it.status, ...workStatusOptions];
                  const isOpen = expandedItemId === it.id;
                  const isDone = getWorkPercentage(it.status) >= 100;
                  const methodLabel = it.isDryClean
                    ? `${it.laundryMethodName || 'Dry Clean'} (DC)`
                    : `${it.laundryMethodName || 'Wet Clean'} (WC)`;
                  const codeBadge = it.serviceCode || (it.serviceId ? `SRV-${it.serviceId}` : null);
                  const noteText = it.note && it.note !== '-' ? it.note : 'Tidak ada catatan kondisi';
                  const pickupLabel = it.fulfillmentType === 'Delivery_Kurir' ? 'Diantar' : 'Ambil di outlet';

                  return (
                    <div
                      key={it.id}
                      className={`border rounded-2xl overflow-hidden transition-all ${
                        isOpen ? 'border-[#5f1340]/25 shadow-xs' : 'border-[#e0e0e0]'
                      }`}
                    >
                      {/* Row header */}
                      <div className="p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-3 bg-white">
                        <button
                          type="button"
                          onClick={() => setExpandedItemId(isOpen ? null : it.id)}
                          className="flex items-start sm:items-center gap-3 min-w-0 flex-1 text-left cursor-pointer group"
                        >
                          <span className="shrink-0 h-8 w-8 rounded-full bg-[#5f1340] text-white text-xs font-black flex items-center justify-center shadow-xs">
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start gap-1.5">
                              <span className="font-black text-sm text-[#313030] group-hover:text-[#5f1340] transition-colors break-words leading-snug min-w-0">
                                {it.serviceName}
                              </span>
                              {isOpen
                                ? <ChevronUp className="h-3.5 w-3.5 text-slate-400 shrink-0 mt-0.5" />
                                : <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0 mt-0.5" />}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                              {codeBadge && (
                                <span className="text-[9px] font-extrabold text-[#5f1340] bg-[#5f1340]/8 border border-[#5f1340]/20 px-1.5 py-0.5 rounded-md">
                                  {codeBadge}
                                </span>
                              )}
                              <span className={`text-[9px] font-extrabold px-1.5 py-0.5 rounded-md border ${meta.bg} ${meta.text}`}>
                                {it.status}
                              </span>
                              {it.isCleanox && (
                                <span className="text-[9px] font-extrabold text-sky-800 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded-md">
                                  Cleanox
                                </span>
                              )}
                              <ProductionOutletBadge it={it} />
                              {it.parfumeName && (
                                <span className="text-[9px] font-extrabold text-pink-800 bg-pink-50 border border-pink-200 px-1.5 py-0.5 rounded-md">
                                  🌸 {itemParfumeLabel(it)}
                                </span>
                              )}
                              {it.isGoGreen && (
                                <span className="text-[9px] font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md">
                                  🌱 Go-Green{it.goGreenDiscount > 0 ? ` -Rp ${it.goGreenDiscount.toLocaleString('id-ID')}` : ''}
                                </span>
                              )}
                              <span className="text-[11px] font-bold text-slate-500">
                                {it.qtyDisplay} · Rp {it.subtotal.toLocaleString('id-ID')}
                              </span>
                            </div>
                          </div>
                        </button>

                        <div
                          className="sm:shrink-0 sm:ml-auto"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <select
                            value={it.status}
                            disabled={viewOnly || updatingItemId === it.id}
                            onChange={(e) => handleUpdateItemStatus(it, e.target.value)}
                            className={`w-full sm:w-auto min-w-[130px] px-3 py-1.5 rounded-full border text-[11px] font-black outline-none cursor-pointer disabled:opacity-60 ${meta.bg} ${meta.text}`}
                          >
                            {options.map((s) => (
                              <option key={s} value={s}>{s}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Expanded detail */}
                      {isOpen && (
                        <div className="px-3 sm:px-4 pb-4 pt-1 border-t border-[#e0e0e0]/80 bg-[#fafafa]">
                          <div className="flex flex-col lg:flex-row gap-3">
                            {/* Photo */}
                            <div className="shrink-0 w-full lg:w-[260px] min-w-0">
                              <ItemPhotosField
                                photos={it.photos}
                                uploadUrl={`/api/transactions/${order.dbId}/items/${it.id}/photo`}
                                orderLabel={order.id}
                                onUploaded={(url, data) => setItems((prev) => prev.map((x) => (x.id === it.id
                                  ? {
                                      ...x,
                                      photoUrl: x.photoUrl || url,
                                      photos: Array.isArray(data?.photos)
                                        ? data.photos.map((p) => ({ id: p.id, url: p.photo_url }))
                                        : [...x.photos, { url }]
                                    }
                                  : x)))}
                                onRemove={async (p) => {
                                  const res = await axios.delete(
                                    `/api/transactions/${order.dbId}/items/${it.id}/photos/${encodeURIComponent(p.id)}`,
                                    { headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` } }
                                  );
                                  const next = (res.data?.data?.photos || []).map((x) => ({ id: x.id, url: x.photo_url }));
                                  setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, photos: next, photoUrl: next[0]?.url || null } : x)));
                                }}
                              />
                            </div>

                            {/* Detail item: satu kartu ringkas (HP tidak penuh kotak-kotak) */}
                            <div className="flex-1 min-w-0 bg-white border border-[#e0e0e0] rounded-2xl p-3">
                              <div className="flex items-center justify-between gap-2 mb-2">
                                <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider">Detail Item</span>
                                <span className={`text-[9px] font-black px-2 py-0.5 rounded-full border ${
                                  isDone ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-500 border-slate-200'
                                }`}>
                                  {isDone ? 'Selesai' : 'Belum selesai'}
                                </span>
                              </div>
                              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-2.5 text-[11px]">
                                {[
                                  { label: 'Merk / Brand', value: it.brand },
                                  { label: 'Warna', value: it.color },
                                  { label: 'Material', value: it.material },
                                  { label: 'Ukuran', value: it.size },
                                  { label: 'Metode Cuci', value: methodLabel },
                                  { label: 'Pengambilan', value: pickupLabel }
                                ].map((field) => {
                                  const empty = !field.value || field.value === '-';
                                  return (
                                    <div key={field.label} className="min-w-0">
                                      <dt className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">{field.label}</dt>
                                      <dd className={`mt-0.5 break-words leading-snug ${empty ? 'font-semibold text-slate-300' : 'font-bold text-[#313030]'}`}>
                                        {empty ? '—' : field.value}
                                      </dd>
                                    </div>
                                  );
                                })}
                              </dl>
                            </div>
                          </div>

                          {/* Harga: satu baris Qty x Harga = Subtotal */}
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-[#5f1340]/[0.05] border border-[#5f1340]/15 rounded-2xl px-3.5 py-2.5">
                            <div className="min-w-0">
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">Qty × Harga Satuan</span>
                              <span className="text-xs font-bold text-[#313030] whitespace-nowrap">
                                {it.qtyDisplay} × Rp {it.unitPrice.toLocaleString('id-ID')}
                              </span>
                            </div>
                            <div className="text-right ml-auto">
                              <span className="text-[9px] font-bold text-[#5f1340]/70 uppercase tracking-wider block">Subtotal</span>
                              <span className="text-base font-black text-[#5f1340] whitespace-nowrap">
                                Rp {it.subtotal.toLocaleString('id-ID')}
                              </span>
                            </div>
                          </div>

                          {/* Kondisi / catatan */}
                          {it.note && it.note !== '-' ? (
                            <div className="mt-3 bg-amber-50 border border-amber-200 rounded-2xl px-3.5 py-2.5">
                              <span className="text-[9px] font-bold text-amber-800/70 uppercase tracking-wider block">Kondisi / Catatan</span>
                              <span className="text-[11px] font-bold text-amber-950 mt-0.5 block break-words">{noteText}</span>
                            </div>
                          ) : (
                            <p className="mt-3 px-1 text-[11px] font-semibold text-slate-400">{noteText}</p>
                          )}

                          {/* Alihkan ke Cleanox: item produksi yang belum Cleanox & belum siap diambil */}
                          {!it.isCleanox && it.isProduction && !viewOnly && !CLEANOX_TRANSFER_BLOCKED.has(it.status) && (
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 bg-sky-50/70 border border-sky-200 rounded-2xl px-3.5 py-2.5">
                              <span className="text-[11px] font-semibold text-sky-900 min-w-0">
                                Harusnya dikerjakan tim Cleanox? Alihkan item ini ke antrean Cleanox By Waschen.
                              </span>
                              <button
                                type="button"
                                disabled={cleanoxTransferringId === it.id}
                                onClick={() => setCleanoxTransferItem(it)}
                                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-black disabled:opacity-60 cursor-pointer"
                              >
                                {cleanoxTransferringId === it.id
                                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  : <Sparkles className="h-3.5 w-3.5" />}
                                Transfer ke Cleanox
                              </button>
                            </div>
                          )}

                          {/* Outlet pengerja (Distribusi Nota): siapa & kapan mendistribusikan */}
                          <ProductionOutletNote it={it} notaOutletName={order.branch} />

                          {/* Rincian kiloan: jumlah per plastik tiap tahap + jenis pakaian per plastik */}
                          <KiloanRincian bagHistory={it.bagHistory} kgItems={it.kgItems} />

                          {/* Alur pengerjaan: QC produksi + riwayat Smartlink */}
                          <div className="mt-3">
                            <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1.5">
                              Alur Pengerjaan
                            </span>
                            {it.workers.length === 0 ? (
                              <div className="flex items-center gap-2 rounded-xl border border-dashed border-[#e0e0e0] bg-white px-3 py-2.5 text-[11px] text-slate-400">
                                <Clock className="h-3.5 w-3.5" />
                                Belum ada tahap produksi yang dikerjakan
                              </div>
                            ) : (
                              <ol className="relative ml-1.5 space-y-2.5 border-l-2 border-slate-200 pl-3.5">
                                {it.workers.map((w, wi) => {
                                  const last = wi === it.workers.length - 1;
                                  return (
                                    <li key={w.id || wi} className="relative">
                                      <span className={`absolute -left-[21px] top-1 h-3 w-3 rounded-full border-2 bg-white ${last ? 'border-[#5f1340]' : 'border-emerald-400'}`} />
                                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]">
                                        <span className="font-black text-[#313030]">{w.stage_label || w.stage}</span>
                                        {w.employee_name && (
                                          <span className="text-slate-600">· {formatEmployeeName(w.employee_name)}</span>
                                        )}
                                        {w.source === 'smartlink' && (
                                          <span className="rounded border border-slate-200 bg-slate-50 px-1 py-px text-[9px] font-bold text-slate-500">Smartlink</span>
                                        )}
                                        {w.source === 'smartlink' && w.qty != null && (
                                          <span className="text-[10px] text-slate-400">{Number(w.qty).toLocaleString('id-ID')} {String(w.unit || '').toLowerCase()}</span>
                                        )}
                                        {w.status === 'skipped' && (
                                          <span className="rounded border border-amber-200 bg-amber-50 px-1 py-px text-[9px] font-bold text-amber-800" title="Tahap ini dilewati — item langsung di-QC tahap berikutnya">
                                            Dilewati
                                          </span>
                                        )}
                                        {w.qc_status && w.status !== 'skipped' && (
                                          <span className={`rounded border px-1 py-px text-[9px] font-bold ${w.qc_status === 'aman' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                                            QC {w.qc_status}
                                          </span>
                                        )}
                                        <span className="ml-auto text-[10px] text-slate-400 tabular-nums">
                                          {w.completed_at ? formatDateId(w.completed_at) : '-'}
                                        </span>
                                      </div>
                                      {w.notes && <p className="mt-0.5 text-[10px] text-slate-500">{w.notes}</p>}
                                      <KgCheckList checks={w.kg_checks} />
                                    </li>
                                  );
                                })}
                              </ol>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {items.length === 0 && (
                  <div className="py-10 text-center text-slate-400 text-xs font-bold border border-dashed border-[#e0e0e0] rounded-2xl">
                    Tidak ada item pada nota ini
                  </div>
                )}
              </div>
            </div>

            <CleanoxItemsPanel
              cleanoxItems={cleanoxItems}
              orderDbId={order.dbId}
              outletId={activeOutletId || order?.outletId}
              onChanged={setCleanoxItems}
              showToast={showToast}
            />
          </>
        )}
      </main>

      {printReceipt && (
        <ThermalNota
          createdOrderReceipt={printReceipt}
          onClose={() => setPrintReceipt(null)}
        />
      )}

      {/* Payment modal */}
      {paymentModalOpen && order && (
        <div className="fixed inset-0 z-50 bg-[#313030]/75 backdrop-blur-xs flex justify-center items-end sm:items-center p-0 sm:p-6 overflow-y-auto">
          <div className="bg-white rounded-t-3xl sm:rounded-3xl border border-[#e0e0e0] w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[92vh] sm:max-h-[85vh] sm:my-auto">
            <div className="p-4 sm:p-5 border-b border-[#e0e0e0] flex justify-between items-center bg-[#5f1340]/5 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <CreditCard className="h-5 w-5 text-[#5f1340]" />
                <div>
                  <h3 className="text-sm font-black text-[#313030] leading-tight">Update Pembayaran<span className="hidden sm:inline"> — </span><span className="block sm:inline font-mono text-[12px] sm:text-sm text-[#5f1340] sm:text-[#313030] break-all">{order.id}</span></h3>
                  <span className="text-[10px] text-slate-400">{formatName(order.customerName)}</span>
                </div>
              </div>
              <button type="button" onClick={closePaymentModal} className="p-1 text-slate-400 hover:text-[#313030]">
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
                        Rp {(paymentDetail?.grandTotal || order.grandTotal || 0).toLocaleString('id-ID')}
                      </span>
                    </div>
                    <div className="px-1.5 py-2.5 sm:p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
                      <span className="text-[9px] sm:text-[10px] font-bold text-emerald-600 block uppercase leading-tight">Sudah Bayar</span>
                      <span className="font-black text-emerald-800 text-[13px] sm:text-sm block whitespace-nowrap mt-0.5">
                        Rp {(paymentDetail?.paidAmount ?? order.paidAmount ?? 0).toLocaleString('id-ID')}
                      </span>
                    </div>
                    <div className="px-1.5 py-2.5 sm:p-3 bg-rose-50 border border-rose-200 rounded-xl text-center">
                      <span className="text-[9px] sm:text-[10px] font-bold text-rose-600 block uppercase leading-tight">Sisa</span>
                      <span className="font-black text-rose-800 text-[13px] sm:text-sm block whitespace-nowrap mt-0.5">
                        Rp {(paymentDetail?.remaining ?? remaining).toLocaleString('id-ID')}
                      </span>
                    </div>
                  </div>

                  {(paymentDetail?.logs || []).length > 0 && (
                    <div className="rounded-2xl border border-[#e0e0e0] bg-[#fafafa] p-3 space-y-2">
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                        Riwayat Pembayaran
                      </span>
                      {(paymentDetail.logs || []).map((log) => (
                        <div
                          key={log.id || `${log.log_type}-${log.created_at}`}
                          className="rounded-xl border border-[#e0e0e0] bg-white px-3 py-2 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <span className={`text-[11px] font-black ${log.log_type === 'Dibatalkan' ? 'text-slate-400 line-through' : 'text-[#313030]'}`}>
                              {log.log_type || 'Bayar'} · Rp {Number(log.amount || 0).toLocaleString('id-ID')}
                            </span>
                            {log.log_type === 'Dibatalkan' && (
                              <span className="text-[10px] text-rose-600 font-bold block">Pembayaran dibatalkan (hapus pelunasan)</span>
                            )}
                            <span className="text-[10px] text-slate-500 font-medium block mt-0.5">
                              {log.payment_method || '-'}
                              {log.cashier_name ? ` · oleh ${formatEmployeeName(log.cashier_name)}` : ''}
                            </span>
                          </div>
                          <span className="text-[10px] text-slate-400 shrink-0">
                            {log.created_at ? formatDateId(log.created_at) : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 font-medium">
                    <span className="font-bold text-slate-500 uppercase text-[9px] tracking-wider block mb-0.5">Petugas</span>
                    Dibuat: <strong>{formatEmployeeName(order.cashierName)}</strong>
                    {paymentDetail?.order?.settled_by_name || order.settledByName ? (
                      <>
                        {' '}· Dilunasi: <strong>{formatEmployeeName(paymentDetail?.order?.settled_by_name || order.settledByName)}</strong>
                        {(paymentDetail?.order?.settled_at || order.settledAt) ? (
                          <span className="text-slate-400"> ({formatDateId(paymentDetail?.order?.settled_at || order.settledAt)})</span>
                        ) : null}
                      </>
                    ) : null}
                  </div>

                  {paymentStatus !== 'Lunas' && (
                    <>
                      {unpaidCount >= 2 && (
                        <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <Receipt className="h-4 w-4 text-amber-700 shrink-0" />
                            <span className="text-[11px] font-bold text-amber-900">
                              Ingin melunasi beberapa nota sekaligus dalam 1 kali bayar?
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setPaymentModalOpen(false);
                              openCombinedPaymentModal();
                            }}
                            className="px-2.5 py-1 bg-[#5f1340] text-amber-200 rounded-lg text-[10px] font-black shrink-0 hover:bg-[#4d0f33] cursor-pointer shadow-xs"
                          >
                            Gabung Bayar Nota
                          </button>
                        </div>
                      )}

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
                        activeOutletId={activeOutletId}
                        activeOutletName={activeOutletName}
                        outlets={outlets}
                        paymentMethods={paymentMethods}
                        selectedCustomer={order}
                        grandTotal={splitLines.length ? splitMainAmount : payMode === 'partial' ? (Number(payAmountText) || 0) : paymentDetail?.remaining || remaining || order.grandTotal}
                      />
                      <BackdatePaymentField value={paidDate} onChange={setPaidDate} paymentMethod={mainCategory} minDate={order.rawDate} label={splitLines.length ? 'Tanggal Bayar Metode 1' : undefined} />
                      <PaymentAmountField
                        remaining={lockedPayAmount()}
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
                        backdateMinDate={order.rawDate}
                        mainPaidDate={paidDate}
                        selectedCustomer={order}
                        activeOutletId={activeOutletId}
                        activeOutletName={activeOutletName}
                        outlets={outlets}
                        paymentMethods={paymentMethods}
                        proofLabelPrefix={order.id}
                        mainProof={mainCategory !== 'Tunai' && !isWalletPaymentMethod(mainCategory)
                          ? <PaymentProofFields orderNo={`${order.id} (Metode 1)`} file={proofFile} onFile={setProofFile} />
                          : null}
                      />
                      <div>
                        <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">Catatan</label>
                        <input
                          type="text"
                          value={paymentForm.notes}
                          onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
                          placeholder="Contoh : Transfer BCA a/n pelanggan"
                          className="w-full px-4 py-2.5 bg-white border border-[#e0e0e0] rounded-xl text-xs outline-none focus:border-[#5f1340]"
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
                        <PaymentProofFields orderNo={order.id} file={proofFile} onFile={setProofFile} />
                      )}
                    </>
                  )}
                </>
              )}
            </div>

            {(paymentStatus !== 'Lunas' || cashProof) && !isLoadingPayment && (
              <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-4 border-t border-[#e0e0e0] bg-[#f8f8f8] flex gap-2 shrink-0">
                <button type="button" onClick={closePaymentModal} className="px-4 py-2.5 bg-white border border-[#e0e0e0] text-slate-700 font-bold rounded-xl text-xs cursor-pointer">Batal</button>
                <button type="button" disabled={isSubmittingPayment || (cashProof && !proofFile)} onClick={cashProof ? saveCashProof : requestSubmitPaymentUpdate} className="flex-1 py-2.5 bg-[#5f1340] hover:bg-[#4d0f33] disabled:opacity-50 text-white font-black rounded-xl text-xs cursor-pointer flex items-center justify-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4" />
                  {isSubmittingPayment ? 'Menyimpan...' : cashProof ? 'Simpan Bukti' : 'Simpan Pembayaran'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {cleanoxTransferItem && (
        <PinVerifyModal
          outletId={activeOutletId || order?.outletId}
          mode="pin"
          title="Transfer ke Cleanox"
          description={`${cleanoxTransferItem.serviceName} (${cleanoxTransferItem.qtyDisplay}) akan masuk antrean Cleanox By Waschen. Masukkan PIN frontliner.`}
          submitLabel="Transfer ke Cleanox"
          onCancel={() => setCleanoxTransferItem(null)}
          onVerified={({ employeeId }) => handleTransferToCleanox(employeeId)}
        />
      )}
      {showPayPinModal && (
        <PinVerifyModal
          outletId={activeOutletId || order?.outletId}
          mode="pin"
          title="PIN Pelunasan Nota"
          description="Masukkan PIN frontliner yang menerima pelunasan (jumlah digit bebas)."
          submitLabel="Lanjut Simpan Pembayaran"
          onCancel={() => setShowPayPinModal(false)}
          onVerified={({ employeeId }) => handleSubmitPaymentUpdate(employeeId)}
        />
      )}
      {/* Combined Multi-Invoice Payment Modal */}
      <CombinedReceiptModal
        isOpen={isCombinedModalOpen}
        onClose={() => setIsCombinedModalOpen(false)}
        customer={{
          dbId: order?.customerId,
          id: order?.customerCode || order?.customerId,
          name: order?.customerName,
          phone: order?.customerPhone,
          address: order?.customerAddress
        }}
        outstandingOrders={customerOutstandingOrders}
        activeOutletId={activeOutletId}
        activeOutletName={activeOutletName}
        paymentMethods={paymentMethods}
        onSuccess={(data) => {
          setMergeReceipt(data || null);
          fetchDetail();
        }}
      />

      <ThermalNotaMerge
        batchData={mergeReceipt}
        onClose={() => setMergeReceipt(null)}
        outletName={mergeReceipt?.outletName || mergeReceipt?.outlet_name || activeOutletName}
        customerName={mergeReceipt?.customerName || mergeReceipt?.customer_name || order?.customerName}
        customerPhone={mergeReceipt?.customerPhone || mergeReceipt?.customer_phone || order?.customerPhone}
      />

      {completeOpen && order && (
        <div className="fixed inset-0 z-[300] bg-black/60 flex overflow-y-auto p-4" onClick={() => !completing && setCompleteOpen(false)}>
          <div className="m-auto w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-[#e0e0e0] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-black text-[#313030]">Selesaikan Nota Ini</h3>
                <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                  {order.id} · item yang dicentang menjadi <b className="text-emerald-700">Selesai</b>
                </p>
              </div>
              <button type="button" onClick={() => setCompleteOpen(false)} disabled={completing} aria-label="Tutup"
                className="h-8 w-8 rounded-xl border border-[#e0e0e0] grid place-items-center text-slate-500 shrink-0 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-3">
              {paymentStatus !== 'Lunas' && remaining > 0 && (
                <div className="px-3 py-2.5 rounded-xl border border-amber-200 bg-amber-50 text-[11px] font-bold text-amber-800 leading-snug">
                  Nota belum lunas · sisa Rp {remaining.toLocaleString('id-ID')}. Pastikan pembayaran sebelum cucian diserahkan.
                </div>
              )}

              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                  {completeSel.length} dari {pendingItems.length} item dipilih
                </span>
                <button
                  type="button"
                  onClick={() => setCompleteSel(completeSel.length === pendingItems.length ? [] : pendingItems.map((it) => it.id))}
                  className="text-[11px] font-black text-[#5f1340] cursor-pointer"
                >
                  {completeSel.length === pendingItems.length ? 'Kosongkan' : 'Pilih semua'}
                </button>
              </div>

              <div className="space-y-2 max-h-[50vh] overflow-y-auto">
                {pendingItems.map((it) => {
                  const on = completeSel.includes(it.id);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => toggleCompleteItem(it.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                        on ? 'border-emerald-300 bg-emerald-50/70' : 'border-[#e0e0e0] bg-white'
                      }`}
                    >
                      <span className={`h-5 w-5 rounded-md border-2 grid place-items-center shrink-0 ${
                        on ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-300 bg-white'
                      }`}>
                        {on && <CheckCircle2 className="h-3.5 w-3.5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-black text-[#313030] truncate">{it.serviceName}</span>
                        <span className="block text-[11px] text-slate-500 font-medium">{it.qtyDisplay} · sekarang: {it.status}</span>
                      </span>
                    </button>
                  );
                })}
                {items.filter((it) => it.isProduction && it.status === 'Selesai').map((it) => (
                  <div key={it.id} className="flex items-center gap-3 px-3 py-2 rounded-2xl border border-dashed border-[#e0e0e0] text-slate-400">
                    <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                    <span className="text-[12px] font-bold truncate">{it.serviceName} · sudah Selesai</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[#e0e0e0] grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setCompleteOpen(false)} disabled={completing}
                className="py-2.5 rounded-xl border border-[#e0e0e0] text-xs font-black text-slate-600 cursor-pointer disabled:opacity-50">
                Batal
              </button>
              <button type="button" onClick={submitCompleteItems} disabled={completing || !completeSel.length}
                className="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5">
                {completing ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                {completeSel.length === pendingItems.length ? 'Selesaikan Semua' : `Selesaikan ${completeSel.length} Item`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Gambar langsung bisa di-zoom; PDF tetap di iframe */}
      {proofView?.url && !/\.pdf($|\?)/i.test(proofView.url) && (
        <ImageLightbox
          src={proofView.url}
          alt="Bukti pembayaran"
          title={proofView.title || 'Bukti pembayaran'}
          onClose={() => setProofView(null)}
        />
      )}

      {proofView?.url && /\.pdf($|\?)/i.test(proofView.url) && (
        <div className="fixed inset-0 z-[300] bg-black/75 flex items-center justify-center p-4" onClick={() => setProofView(null)}>
          <div className="relative max-w-[min(94vw,720px)] flex flex-col items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <div className="w-full flex items-center justify-between gap-3 text-white">
              <span className="text-sm font-black truncate">{proofView.title || 'Bukti pembayaran'}</span>
              <button type="button" onClick={() => setProofView(null)} aria-label="Tutup" className="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 text-white grid place-items-center cursor-pointer shrink-0">
                <X className="h-4 w-4" />
              </button>
            </div>
            <iframe title="Bukti pembayaran" src={proofView.url} className="w-[min(94vw,720px)] h-[78vh] bg-white rounded-2xl" />
          </div>
        </div>
      )}

      <ChangeFulfillmentModal
        open={fulfillmentModalOpen}
        onClose={() => setFulfillmentModalOpen(false)}
        order={order}
        items={items}
        showAlert={showAlert}
        onSuccess={() => {
          fetchDetail();
        }}
      />
    </div>
  );
}
