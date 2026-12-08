import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { parfumeLinePrice } from '../../utils/parfumePricing.js';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useNetworkRestored } from '../../hooks/useNetworkRestored.js';
import HeaderNav from '../../components/HeaderNav';
import { formatName, formatEmployeeName } from '../../utils/FormatName.js';
import { getBankAccountForOutlet, OUTLET_BANK_ACCOUNTS } from '../../utils/bankAccounts.js';
import { resolvePaymentMethodString, isWalletPaymentMethod, walletOfMethod, customerWalletBalances } from '../../components/CascadingPaymentSelector.jsx';
import { computeSplitPayments, validateSplitPayments, buildSplitPayload } from '../../components/SplitPaymentLines.jsx';
import {
  ShoppingBag as IconBag,
  Users as IconUsers,
  Plus as IconPlus,
  Search as IconSearch,
  CheckCircle2 as IconCheckCircle,
  Printer as IconPrinter,
  X as IconX,
  Sparkles as IconSparkles,
  ChevronRight as IconChevronRight,
  ChevronLeft as IconChevronLeft,
  MapPin as IconMapPin,
  Truck as IconTruck,
  Zap as IconZap,
  Tag as IconTag,
  Edit3 as IconEdit,
  Trash2 as IconTrash,
  Clock as IconClock,
  Check as IconCheck,
  ArrowRight as IconArrowRight,
  ArrowLeft as IconArrowLeft,
  CreditCard as IconCreditCard,
  Receipt as IconReceipt
} from 'lucide-react';

// Subcomponents
import SelectCustomer from './components/SelectCustomer.jsx';
import SelectServices from './components/SelectServices.jsx';
import Cart from './components/Cart.jsx';
import Payment from './components/Payment.jsx';
import PinVerifyModal from '../Shift/PinVerifyModal.jsx';
import { formatRupiah, parseRupiah } from '../../utils/FormatRupiah.js';
import { hasCustomerAddress } from '../../utils/NormalizePhone.js';
import { useAppDialog } from '../../context/AppDialogContext.jsx';
import { useShift } from '../../context/ShiftContext.jsx';
import { paymentProofOptional } from '../../utils/authSession.js';

// Promo List (mst_promo)
const PROMO_FALLBACK = [
  { code: 'NONE', name: 'Tanpa Promo', type: 'none', value: 0, desc: 'Harga reguler normal' }
];

const mapPromoFromApi = (p) => ({
  id: p.code,
  code: p.code,
  name: p.name,
  type: p.discount_type === 'none' ? 'nominal' : p.discount_type,
  value: Number(p.discount_value) || 0,
  // Batas maksimal potongan (Rp); null = tanpa batas
  maxDiscount: Number(p.max_discount) > 0 ? Number(p.max_discount) : null,
  desc: p.description || '',
  // Phase 20: promo member otomatis (tidak dipilih kasir)
  dbId: p.id,
  isAuto: Number(p.is_auto) === 1,
  memberTiers: String(p.member_tiers || '').split(',').map((t) => t.trim()).filter(Boolean),
  requiresMemberBalance: Number(p.requires_member_balance) === 1,
  serviceIds: Array.isArray(p.service_ids) ? p.service_ids.map(Number) : []
});

/** Tier member aktif customer (KOL/Gold/Platinum/Diamond) bila masa aktif belum lewat. */
const activeMemberTier = (c) => {
  if (!c?.membershipTier) return null;
  if (c.membershipEndDate) {
    // end_date dikirim sebagai ISO UTC (mis. 2027-05-07T17:00Z = 8 Mei WIB): bandingkan dalam WIB
    const raw = String(c.membershipEndDate);
    const end = raw.includes('T')
      ? new Date(raw).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })
      : raw.slice(0, 10);
    if (end < new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })) return null;
  }
  return c.membershipTier;
};

const mapCustomer = (c) => ({
  id: c.customer_code || `CUST-${String(c.id).padStart(3, '0')}`,
  dbId: c.id,
  name: c.name || '',
  phone: c.phone || '',
  address: c.full_address || c.address || '-',
  street: c.address || '',
  fullAddress: c.full_address || '',
  block: c.block || '',
  houseNumber: c.house_number || '',
  notes: c.notes || '',
  city: c.city || 'Bekasi',
  landmark: c.landmark || '-',
  homeBranch: c.home_branch || 'Waschen Laundry Citra Gran',
  branch: c.home_branch || 'Waschen Laundry Citra Gran',
  tier: c.tier || c.tier_label || 'Reguler',
  totalSpending: parseFloat(c.total_spent) || 0,
  periodSpending: parseFloat(c.monthly_spending) || 0,
  yearSpending: parseFloat(c.spending_value_year) || 0,
  totalTrx: parseInt(c.total_orders, 10) || 0,
  memberBalance: parseFloat(c.deposit_balance) || 0,
  membershipTier: c.membership_tier || null,
  membershipEndDate: c.membership_end_date || null
});

const FAVORITE_LIMIT = 3;

/**
 * Draf order: isi transaksi yang sedang dibuat disimpan di browser supaya tidak hilang saat
 * halaman ter-refresh. Per kasir + outlet, kedaluwarsa 12 jam, dihapus setelah order tersimpan.
 * Bukti bayar (file) tidak ikut disimpan.
 */
const DRAFT_TTL_MS = 12 * 60 * 60 * 1000;
const draftKey = () => `posOrderDraft:${localStorage.getItem('employeeId') || localStorage.getItem('fullName') || 'anon'}`;

function readOrderDraft() {
  try {
    if (localStorage.getItem('autoSelectCustId')) return null; // pelanggan dipilih dari menu lain → mulai baru
    const raw = localStorage.getItem(draftKey());
    if (!raw) return null;
    const d = JSON.parse(raw);
    const fresh = Date.now() - Number(d.savedAt || 0) < DRAFT_TTL_MS;
    const sameOutlet = String(d.outletId) === String(localStorage.getItem('activeOutletId') || '2');
    if (!fresh || !sameOutlet || !d.selectedCustId) {
      localStorage.removeItem(draftKey());
      return null;
    }
    return d;
  } catch {
    return null;
  }
}

function clearOrderDraft() {
  try { localStorage.removeItem(draftKey()); } catch { /* abaikan */ }
}

export default function TransactionPage() {
  const navigate = useNavigate();
  const { showAlert } = useAppDialog();
  const { shiftChecked, ensureShiftForOrder, isShiftReady } = useShift();
  const [shiftGateOk, setShiftGateOk] = useState(false);
  const [userProfile, setUserProfile] = useState(null);
  const getInitialOutlet = () => {
    const saved = localStorage.getItem('activeOutletName');
    if (!saved || saved === 'Outlet Waschen') {
      localStorage.setItem('activeOutletName', 'Waschen Laundry Citra Gran');
      localStorage.setItem('activeOutletId', '2');
      return 'Waschen Laundry Citra Gran';
    }
    return saved;
  };

  const [activeOutletName, setActiveOutletName] = useState(getInitialOutlet);
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '2');
  const [outlets, setOutlets] = useState([]);
  const [parfumes, setParfumes] = useState([]);
  // Outlet dengan parfum khusus (mis. Transyogi) → parfum dipilih per item, berharga
  const [parfumePerItem, setParfumePerItem] = useState(false);
  const [promoList, setPromoList] = useState(PROMO_FALLBACK);
  const [autoPromos, setAutoPromos] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [customerTiers, setCustomerTiers] = useState([]);

  // Draf order sebelumnya (dibaca sekali saat halaman dibuka, mis. setelah refresh)
  const draftRef = useRef(undefined);
  if (draftRef.current === undefined) draftRef.current = readOrderDraft();
  const draft = draftRef.current;
  const [draftRestored, setDraftRestored] = useState(Boolean(draft));

  // STEP WIZARD STATE: 1: Customer -> 2: Layanan -> 3: Keranjang -> 4: Pembayaran
  const [currentStep, setCurrentStep] = useState(draft?.currentStep || 1);

  // Step 1: Customer State (Pure live from database)
  const [customers, setCustomers] = useState([]);
  const [customersLoading, setCustomersLoading] = useState(true);
  const [customersError, setCustomersError] = useState('');
  const [customersTotal, setCustomersTotal] = useState(0);
  const [selectedCustId, setSelectedCustId] = useState(draft?.selectedCustId || '');
  // Daftar hanya berisi satu halaman, jadi pelanggan terpilih disimpan terpisah
  const [pickedCustomer, setPickedCustomer] = useState(draft?.pickedCustomer || null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [debouncedCustSearch, setDebouncedCustSearch] = useState('');
  const [selectedTierFilter, setSelectedTierFilter] = useState('Semua');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState(getInitialOutlet);
  const [custCurrentPage, setCustCurrentPage] = useState(1);
  const custItemsPerPage = 9;
  const customersReqRef = useRef(0);
  const customersAbortRef = useRef(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedCustSearch(customerSearch.trim()), 300);
    return () => clearTimeout(timer);
  }, [customerSearch]);

  const loadCustomers = useCallback(async () => {
    const reqId = ++customersReqRef.current;
    customersAbortRef.current?.abort();
    const ctrl = new AbortController();
    customersAbortRef.current = ctrl;
    setCustomersLoading(true);
    setCustomersError('');
    try {
      const params = {
        lite: 1,
        page: custCurrentPage,
        limit: custItemsPerPage,
        sort: 'picker',
        search: debouncedCustSearch || undefined,
        tier: selectedTierFilter !== 'Semua' ? selectedTierFilter : undefined
      };
      const branch = String(selectedBranchFilter || '').trim();
      if (branch && branch.toLowerCase() !== 'semua') params.home_branch = branch;
      const res = await axios.get('/api/customers', { params, signal: ctrl.signal });
      // Abaikan response lama jika ada request lebih baru (hindari race double-fetch)
      if (reqId !== customersReqRef.current) return;
      if (res.data?.success && Array.isArray(res.data.data)) {
        setCustomers(res.data.data.map(mapCustomer));
        setCustomersTotal(Number(res.data.meta?.total) || 0);
      } else {
        setCustomers([]);
        setCustomersTotal(0);
        setCustomersError(res.data?.message || 'Respons pelanggan tidak valid');
      }
    } catch (err) {
      if (reqId !== customersReqRef.current || axios.isCancel(err)) return;
      console.error('Gagal mengambil data pelanggan dari API:', err);
      setCustomersError(err.response?.data?.message || err.message || 'Gagal memuat pelanggan');
    } finally {
      if (reqId === customersReqRef.current) {
        setCustomersLoading(false);
      }
    }
  }, [selectedBranchFilter, selectedTierFilter, debouncedCustSearch, custCurrentPage]);

  useNetworkRestored(() => {
    if (currentStep === 1) loadCustomers();
  });

  // Fetch pelanggan hanya saat Step 1 (hindari double-call di mount + auth effect)
  useEffect(() => {
    if (currentStep === 1) {
      loadCustomers();
    }
  }, [currentStep, loadCustomers]);

  // Step 2: Layanan State (Pure live from database)
  const [servicesList, setServicesList] = useState([]);
  const [serviceSearch, setServiceSearch] = useState('');
  const [serviceCurrentPage, setServiceCurrentPage] = useState(1);
  const serviceItemsPerPage = 12;

  // Step 3: Keranjang State
  const [cartItems, setCartItems] = useState(draft?.cartItems ?? []);
  const [selectedPerfume, setSelectedPerfume] = useState(draft?.selectedPerfume ?? '');
  const [selectedPerfumeId, setSelectedPerfumeId] = useState(draft?.selectedPerfumeId ?? null);
  const [isExpress, setIsExpress] = useState(draft?.isExpress ?? false);
  const [selectedPromoCode, setSelectedPromoCode] = useState(draft?.selectedPromoCode ?? 'NONE');
  const [isDelivery, setIsDelivery] = useState(draft?.isDelivery ?? false);
  const [generalOrderNotes, setGeneralOrderNotes] = useState(draft?.generalOrderNotes ?? '');

  // Step 4: Pembayaran State
  const [paymentStatus, setPaymentStatus] = useState(draft?.paymentStatus ?? 'Lunas');
  const [isOutstandingDropOff, setIsOutstandingDropOff] = useState(draft?.isOutstandingDropOff ?? false);
  const [mainCategory, setMainCategory] = useState(draft?.mainCategory ?? 'Tunai');
  const [edcCardType, setEdcCardType] = useState(draft?.edcCardType ?? 'Debit Card');
  const [isCrossTransfer, setIsCrossTransfer] = useState(draft?.isCrossTransfer ?? false);
  const [crossBankOutletId, setCrossBankOutletId] = useState(draft?.crossBankOutletId ?? 1);
  const [paidAmountInput, setPaidAmountInput] = useState(draft?.paidAmountInput ?? '');
  const [paymentProofFile, setPaymentProofFile] = useState(null);
  // Split payment (lebih dari 1 metode): metode 1 = pilihan utama, baris tambahan di splitLines
  const [splitLines, setSplitLines] = useState([]);
  const [splitMainAmount, setSplitMainAmount] = useState(0);

  // Item Config Modal
  const [configuringItem, setConfiguringItem] = useState(null);
  const [itemSpecs, setItemSpecs] = useState({
    qty: 1,
    weight: 4,
    brand: '',
    color: '',
    material: '',
    size: '',
    note: '',
    isCleanox: false,
    isDryClean: false,
    parfumeId: null,
    isGoGreen: false,
    length: 1,
    width: 1
  });

  const [showPinModal, setShowPinModal] = useState(false);
  const [pendingOrderPayload, setPendingOrderPayload] = useState(null);
  const [isSavingOrder, setIsSavingOrder] = useState(false);

  const loadServices = useCallback(() => {
    // Katalog layanan mengikuti outlet aktif (layanan per outlet dari mst_service_outlet, termasuk Drop Point)
    axios.get('/api/services', { params: { outlet_id: activeOutletId } })
      .then(res => {
        // Daftar kosong tetap dipakai (ganti outlet tidak boleh menyisakan layanan outlet sebelumnya)
        if (res.data && res.data.success && Array.isArray(res.data.data)) {
          const mapped = res.data.data.map(s => ({
            id: s.code || `s-${s.id}`,
            dbId: s.id,
            name: s.name,
            // category = jenis proses (Kiloan/Satuan/Biaya); categoryName = kategori master untuk tampilan & filter
            category: Number(s.category_is_production) === 0 ? 'Biaya' : (s.category_code === 'KILOAN' || s.unit === 'Kg' ? 'Kiloan' : 'Satuan'),
            categoryName: s.category_name || 'Lainnya',
            price: parseFloat(s.price) || 0,
            isDcRequired: Number(s.is_dc_required) === 1,
            dcPriceAdd: parseFloat(s.dc_price_add) > 0 ? parseFloat(s.dc_price_add) : 0,
            unit: s.unit || 'Kg',
            duration: s.regular_duration_days ? `${s.regular_duration_days} Hari` : '2 Hari (48 Jam)',
            description: String(s.description || '').trim(),
            // Minimal order murni dari master layanan (min_order_qty); kosong/0 = tanpa minimal
            minWeight: parseFloat(s.min_order_qty) > 0 ? parseFloat(s.min_order_qty) : 1,
            minPrice: (parseFloat(s.min_order_qty) > 0 ? parseFloat(s.min_order_qty) : 1) * (parseFloat(s.price) || 0),
            isCleanox: s.is_cleanox === 1 || s.is_cleanox === true,
            isSpecialParfume: Number(s.is_special_parfume) === 1,
            goGreenDiscount: parseFloat(s.go_green_discount) > 0 ? parseFloat(s.go_green_discount) : 0
          }));
          setServicesList(mapped);
        }
      })
      .catch(err => console.error('Gagal mengambil layanan dari API:', err));
  }, [activeOutletId]);

  useEffect(() => {
    loadServices();
  }, [loadServices]);

  // Ganti outlet (mis. ke Drop Point): keranjang lama berisi layanan outlet sebelumnya, kosongkan
  const prevOutletRef = useRef(activeOutletId);
  useEffect(() => {
    if (prevOutletRef.current !== activeOutletId) {
      prevOutletRef.current = activeOutletId;
      setCartItems([]);
    }
  }, [activeOutletId]);

  // Authenticate session & sync branch
  useEffect(() => {
    document.title = 'Order Transaksi POS | Waschen Laundry';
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

    const savedOutlet = localStorage.getItem('activeOutletName');
    if (savedOutlet && savedOutlet !== 'Outlet Waschen') {
      setActiveOutletName(savedOutlet);
    } else {
      setActiveOutletName('Waschen Laundry Citra Gran');
      localStorage.setItem('activeOutletName', 'Waschen Laundry Citra Gran');
      localStorage.setItem('activeOutletId', '2');
    }
    const autoId = localStorage.getItem('autoSelectCustId');
    if (autoId) {
      setSelectedCustId(autoId);
      setCurrentStep(2); // Auto proceed to Step 2
      localStorage.removeItem('autoSelectCustId');
    }

    axios.get('/api/masters/outlets')
      .then(res => {
        if (res.data && res.data.success && res.data.data.length > 0) {
          setOutlets(res.data.data);
        }
      })
      .catch(err => console.error('Gagal mengambil data outlet:', err));

  }, [navigate]);

  // Parfum & promo mengikuti outlet aktif (Phase 20: parfum/promo khusus outlet)
  useEffect(() => {
    axios.get('/api/services/parfumes', { params: { outlet_id: activeOutletId } })
      .then(res => {
        if (res.data?.success && res.data.data?.length > 0) {
          const list = res.data.data;
          setParfumes(list);
          setParfumePerItem(res.data.meta?.perItem === true);
          const first = list[0];
          // Jangan timpa parfum dari draf yang dipulihkan (kecuali tidak tersedia di outlet ini)
          setSelectedPerfume((prev) => (prev && list.some((p) => p.name === prev) ? prev : first.name));
          setSelectedPerfumeId((prev) => (prev != null && list.some((p) => Number(p.id) === Number(prev)) ? prev : first.id));
        }
      })
      .catch(err => console.error('Gagal mengambil data parfum:', err));

    axios.get('/api/masters', { params: { outlet_id: activeOutletId } })
      .then(res => {
        if (!res.data?.success || !res.data.data) return;
        const { promos, paymentMethods: methods, customerTiers: tiers } = res.data.data;
        const all = (promos || []).map(mapPromoFromApi).filter((p) => p.code !== 'NONE');
        // "Tanpa Promo" selalu ada di urutan pertama & jadi pilihan awal: promo harus dipilih kasir secara sadar.
        // Promo member otomatis tidak masuk pilihan kasir.
        const mapped = [PROMO_FALLBACK[0], ...all.filter((p) => !p.isAuto)];
        setPromoList(mapped);
        setAutoPromos(all.filter((p) => p.isAuto));
        setSelectedPromoCode((prev) => (mapped.some((p) => p.code === prev) ? prev : 'NONE'));
        if (methods?.length) {
          setPaymentMethods(methods);
        }
        if (tiers?.length) setCustomerTiers(tiers);
      })
      .catch(err => console.error('Gagal mengambil data master:', err));
  }, [activeOutletId]);

  /** Parfum default item: pilihan nota saat ini, bila tidak ada parfum pertama. */
  const defaultItemParfumeId = () => {
    if (!parfumePerItem) return null;
    const cur = parfumes.find((p) => Number(p.id) === Number(selectedPerfumeId));
    return (cur || parfumes[0])?.id ?? null;
  };

  // Guard: Order Baru wajib punya shift aktif di sesi ini
  useEffect(() => {
    if (!shiftChecked) return;
    const ok = ensureShiftForOrder();
    setShiftGateOk(ok);
  }, [shiftChecked, ensureShiftForOrder, isShiftReady]);

  // Auto scroll to top when moving between step wizard steps
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [currentStep]);

  // Selected Customer details
  const selectedCustomer = useMemo(() => {
    if (pickedCustomer?.id === selectedCustId) return pickedCustomer;
    return customers.find(c => c.id === selectedCustId);
  }, [customers, pickedCustomer, selectedCustId]);

  // Pelanggan pilihan otomatis (dari menu Pelanggan / modal nomor ganda) bisa di luar halaman daftar
  useEffect(() => {
    if (!selectedCustId || selectedCustomer) return undefined;
    let cancelled = false;
    axios.get(`/api/customers/${encodeURIComponent(selectedCustId)}`)
      .then((r) => { if (!cancelled && r.data?.success && r.data.data) setPickedCustomer(mapCustomer(r.data.data)); })
      .catch((err) => console.error('Gagal memuat pelanggan terpilih:', err));
    return () => { cancelled = true; };
  }, [selectedCustId, selectedCustomer]);

  const handlePickCustomer = (customer) => {
    setPickedCustomer(customer);
    setSelectedCustId(customer.id);
    // Alamat tidak wajib: langsung lanjut pilih layanan
    setCurrentStep(2);
  };

  // Filter cabang mengikuti outlet aktif saat kasir ganti outlet di header
  useEffect(() => {
    if (activeOutletName) setSelectedBranchFilter(activeOutletName);
  }, [activeOutletName]);

  // Pencarian, filter, urutan tier, dan paging dikerjakan server
  const totalCustPages = Math.ceil(customersTotal / custItemsPerPage) || 1;

  useEffect(() => {
    if (custCurrentPage > totalCustPages) {
      setCustCurrentPage(1);
    }
  }, [custCurrentPage, totalCustPages]);

  useEffect(() => {
    setCustCurrentPage(1);
  }, [debouncedCustSearch, selectedTierFilter, selectedBranchFilter]);

  // Layanan favorit pelanggan terpilih (dari riwayat nota). Belum ada riwayat = kotak tidak tampil.
  const [favoriteServiceIds, setFavoriteServiceIds] = useState([]);
  const selectedCustomerDbId = selectedCustomer?.dbId;

  // Saldo per kategori (Member / Deposit / Kompensasi / Partnership / KOL) untuk metode Potong Saldo
  const [customerWallets, setCustomerWallets] = useState(null);
  useEffect(() => {
    setCustomerWallets(null);
    if (!selectedCustomerDbId) return undefined;
    let cancelled = false;
    axios.get(`/api/customers/${selectedCustomerDbId}/wallets`)
      .then((r) => { if (!cancelled && r.data?.success) setCustomerWallets(r.data.data || null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedCustomerDbId]);
  const paymentCustomer = useMemo(
    () => (selectedCustomer && customerWallets ? { ...selectedCustomer, walletBalances: customerWallets } : selectedCustomer),
    [selectedCustomer, customerWallets]
  );
  useEffect(() => {
    setFavoriteServiceIds([]);
    if (!selectedCustomerDbId) return undefined;
    let cancelled = false;
    axios.get(`/api/customers/${encodeURIComponent(selectedCustomerDbId)}/favorite-services`, { params: { limit: 10 } })
      .then((r) => {
        if (!cancelled && r.data?.success) setFavoriteServiceIds((r.data.data || []).map((f) => Number(f.service_id)));
      })
      .catch((err) => console.error('Gagal memuat layanan favorit pelanggan:', err));
    return () => { cancelled = true; };
  }, [selectedCustomerDbId]);

  // Ambil 10 dari server lalu saring yang tersedia di outlet aktif, tampilkan 3 teratas
  const topRecommendedServices = useMemo(() => (
    favoriteServiceIds
      .map((id) => servicesList.find((s) => Number(s.dbId) === id))
      .filter(Boolean)
      .slice(0, FAVORITE_LIMIT)
  ), [favoriteServiceIds, servicesList]);

  // Filtered Services List & Pagination
  const filteredServices = useMemo(() => {
    return servicesList.filter(s => {
      const matchesSearch = s.name.toLowerCase().includes(serviceSearch.toLowerCase()) ||
        s.categoryName.toLowerCase().includes(serviceSearch.toLowerCase());
      return matchesSearch;
    });
  }, [servicesList, serviceSearch]);

  const totalServicePages = Math.ceil(filteredServices.length / serviceItemsPerPage) || 1;
  const paginatedServices = useMemo(() => {
    const start = (serviceCurrentPage - 1) * serviceItemsPerPage;
    return filteredServices.slice(start, start + serviceItemsPerPage);
  }, [filteredServices, serviceCurrentPage]);

  useEffect(() => {
    setServiceCurrentPage(1);
  }, [serviceSearch]);

  // Open item configuration modal before adding to cart
  const handleOpenItemConfig = (service) => {
    setConfiguringItem(service);
    if (service.category === 'Kiloan') {
      setItemSpecs({
        qty: 1,
        weight: service.minWeight || 1, // Default = minimal order layanan
        brand: '',
        color: '',
        material: '',
        size: '',
        note: '',
        isCleanox: service.isCleanox === true,
        isDryClean: service.isDcRequired === true,
        parfumeId: defaultItemParfumeId(),
        isGoGreen: false,
        length: 1,
        width: 1
      });
    } else {
      setItemSpecs({
        qty: 1,
        weight: 1,
        brand: '',
        color: '',
        material: '',
        size: '',
        note: '',
        isCleanox: service.isCleanox === true,
        isDryClean: service.isDcRequired === true,
        parfumeId: defaultItemParfumeId(),
        isGoGreen: false,
        length: 1,
        width: 1
      });
    }
  };

  // Edit existing cart item — buka modal rincian sama seperti Pilih Layanan
  const handleEditCartItem = (cartItem) => {
    setConfiguringItem({
      id: cartItem.serviceId,
      dbId: cartItem.serviceDbId,
      name: cartItem.name,
      category: cartItem.category,
      categoryName: cartItem.categoryName,
      unit: cartItem.unit,
      price: cartItem.basePrice ?? cartItem.unitPrice,
      duration: cartItem.duration,
      isCleanox: cartItem.serviceIsCleanox === true,
      isDcRequired: cartItem.isDcRequired === true,
      dcPriceAdd: cartItem.dcPriceAdd || 0,
      isSpecialParfume: cartItem.isSpecialParfume === true,
      goGreenDiscount: cartItem.goGreenRate || 0,
      minWeight: cartItem.minWeight || 1,
      editingCartId: cartItem.cartId
    });
    setItemSpecs({
      qty: cartItem.qty || 1,
      weight: cartItem.weight || (cartItem.category === 'Kiloan' ? (cartItem.minWeight || 1) : 1),
      brand: cartItem.brand === '-' ? '' : (cartItem.brand || ''),
      color: cartItem.color === '-' ? '' : (cartItem.color || ''),
      material: cartItem.material === '-' ? '' : (cartItem.material || ''),
      size: cartItem.size === '-' ? '' : (cartItem.size || ''),
      note: cartItem.note === '-' ? '' : (cartItem.note || ''),
      isCleanox: cartItem.isCleanox === true,
      isDryClean: cartItem.isDcRequired === true || cartItem.isDryClean === true,
      parfumeId: cartItem.parfumeId ?? defaultItemParfumeId(),
      isGoGreen: cartItem.isGoGreen === true,
      length: cartItem.length || 1,
      width: cartItem.width || 1
    });
  };

  // Add configured item to Cart (atau update jika sedang edit)
  const handleAddToCart = (e) => {
    e.preventDefault();
    if (!configuringItem) return;

    let effectivePrice = 0;
    let qtyDisplay = '';

    const isMeter = configuringItem.unit_id === 4 || configuringItem.unit === 'm²' || configuringItem.unit === 'm2' || configuringItem.unit === 'Meter';
    const isKiloan = String(configuringItem.category || '').toLowerCase().includes('kiloan');
    const isAddon = configuringItem.category === 'Biaya';
    const addonQty = Math.max(0.1, parseFloat(itemSpecs.qty) || 1);
    // Item satuan/meter qty > 1 dipecah jadi N baris qty 1 agar di-QC per potong. Biaya tambahan tidak di-QC → 1 baris.
    const splitCount = isKiloan || isAddon ? 1 : Math.max(1, parseInt(itemSpecs.qty, 10) || 1);

    const dcChosen = configuringItem.isDcRequired === true || itemSpecs.isDryClean === true;
    const dcAdd = !configuringItem.isDcRequired && dcChosen && Number(configuringItem.dcPriceAdd) > 0
      ? Number(configuringItem.dcPriceAdd)
      : 0;
    const unitRate = (Number(configuringItem.price) || 0) + dcAdd;
    const minWeight = Number(configuringItem.minWeight) > 0 ? Number(configuringItem.minWeight) : 1;

    if (isAddon) {
      effectivePrice = addonQty * unitRate;
      qtyDisplay = `${addonQty} ${configuringItem.unit}`;
    } else if (isKiloan) {
      const weight = Math.max(0.5, parseFloat(itemSpecs.weight) || minWeight);
      // Di bawah minimal order layanan → ditagih sebesar minimal order
      effectivePrice = Math.max(weight, minWeight) * unitRate;
      qtyDisplay = `${weight.toFixed(1)} Kg`;
    } else if (isMeter) {
      const len = parseFloat(itemSpecs.length) || 1;
      const wid = parseFloat(itemSpecs.width) || 1;
      const areaPerPcs = len * wid;
      effectivePrice = areaPerPcs * unitRate;
      qtyDisplay = `1 Pcs (${areaPerPcs.toFixed(2)} m²)`;
    } else {
      effectivePrice = unitRate;
      qtyDisplay = `1 ${configuringItem.unit}`;
    }

    const editingCartId = configuringItem.editingCartId;
    const specsForCart = isKiloan || isAddon
      ? {
          isCleanox: false,
          isDryClean: configuringItem.isDcRequired === true,
          brand: '-',
          color: '-',
          material: '-',
          size: '-',
          note: itemSpecs.note || '-'
        }
      : {
          isCleanox: itemSpecs.isCleanox === true,
          isDryClean: configuringItem.isDcRequired === true || itemSpecs.isDryClean === true,
          brand: itemSpecs.brand || '-',
          color: itemSpecs.color || '-',
          material: itemSpecs.material || '-',
          size: isMeter
            ? `${parseFloat(itemSpecs.length) || 1}m x ${parseFloat(itemSpecs.width) || 1}m (${((parseFloat(itemSpecs.length) || 1) * (parseFloat(itemSpecs.width) || 1)).toFixed(2)} m²)`
            : (itemSpecs.size || '-'),
          note: itemSpecs.note || '-'
        };

    // Phase 20: parfum = harga × qty tertagih baris item (Special Parfum = gratis) & Go-Green flat per item
    const goGreenRate = isAddon ? 0 : Number(configuringItem.goGreenDiscount) || 0;
    const itemParfume = parfumePerItem && !isAddon
      ? parfumes.find((p) => Number(p.id) === Number(itemSpecs.parfumeId)) || null
      : null;
    const extraFields = {
      parfumeId: itemParfume ? itemParfume.id : null,
      parfumeName: itemParfume ? itemParfume.name : null,
      parfumePrice: itemParfume && configuringItem.isSpecialParfume !== true
        ? parfumeLinePrice(itemParfume.price, effectivePrice, unitRate)
        : 0,
      isGoGreen: goGreenRate > 0 && itemSpecs.isGoGreen === true,
      goGreenDiscount: goGreenRate > 0 && itemSpecs.isGoGreen === true ? goGreenRate : 0
    };

    const lineFields = {
      ...specsForCart,
      ...extraFields,
      qty: isAddon ? addonQty : isKiloan ? (parseFloat(itemSpecs.weight) || minWeight) : 1,
      weight: parseFloat(itemSpecs.weight) || (isKiloan ? minWeight : 1),
      minWeight,
      qtyDisplay,
      effectiveSubtotal: effectivePrice,
      basePrice: Number(configuringItem.price) || 0,
      unitPrice: unitRate,
      length: parseFloat(itemSpecs.length) || 1,
      width: parseFloat(itemSpecs.width) || 1,
      isExpanded: false
    };
    const newId = (i) => `ITEM-${Date.now()}-${i}-${Math.floor(Math.random() * 1000)}`;

    if (editingCartId) {
      // Edit dengan qty > 1 → baris ini dipecah di tempat (baris pertama tetap cartId lama).
      setCartItems((prev) => prev.flatMap((item) => (
        item.cartId === editingCartId
          ? Array.from({ length: splitCount }, (_, i) => ({ ...item, ...lineFields, cartId: i === 0 ? item.cartId : newId(i) }))
          : [item]
      )));
      setConfiguringItem(null);
      return;
    }

    const baseItem = {
      serviceId: configuringItem.id,
      serviceDbId: configuringItem.dbId,
      serviceIsCleanox: configuringItem.isCleanox === true,
      isDcRequired: configuringItem.isDcRequired === true,
      dcPriceAdd: configuringItem.dcPriceAdd || 0,
      isSpecialParfume: configuringItem.isSpecialParfume === true,
      goGreenRate: Number(configuringItem.goGreenDiscount) || 0,
      name: configuringItem.name,
      category: configuringItem.category,
      categoryName: configuringItem.categoryName,
      unit: configuringItem.unit,
      duration: configuringItem.duration,
      ...lineFields
    };

    setCartItems([...cartItems, ...Array.from({ length: splitCount }, (_, i) => ({ ...baseItem, cartId: newId(i) }))]);
    setConfiguringItem(null);
  };

  // Remove item from cart
  const handleRemoveFromCart = (cartId) => {
    setCartItems(cartItems.filter(item => item.cartId !== cartId));
  };

  // Toggle item detail expansion in cart
  const handleToggleItemExpand = (cartId) => {
    setCartItems(cartItems.map(item => {
      if (item.cartId === cartId) {
        return { ...item, isExpanded: !item.isExpanded };
      }
      return item;
    }));
  };

  const handleToggleItemCleanox = (cartId) => {
    setCartItems(cartItems.map(item => (
      item.cartId === cartId ? { ...item, isCleanox: !item.isCleanox } : item
    )));
  };

  // Foto kondisi item: opsional, boleh lebih dari 1
  const itemPhotoUrls = (item) => (Array.isArray(item.photoUrls) ? item.photoUrls : (item.photoUrl ? [item.photoUrl] : []));
  const handleAddItemPhoto = (cartId, photoUrl) => {
    setCartItems((prev) => prev.map((item) => (
      item.cartId === cartId
        ? { ...item, photoUrls: [...itemPhotoUrls(item).filter((u) => u !== photoUrl), photoUrl], photoUrl: undefined }
        : item
    )));
  };
  const handleRemoveItemPhoto = (cartId, photoUrl) => {
    setCartItems((prev) => prev.map((item) => (
      item.cartId === cartId
        ? { ...item, photoUrls: itemPhotoUrls(item).filter((u) => u !== photoUrl), photoUrl: undefined }
        : item
    )));
  };


  const handleToggleItemDryClean = (cartId) => {
    setCartItems(cartItems.map((item) => {
      if (item.cartId !== cartId || item.isDcRequired === true) return item;
      const isDryClean = item.isDryClean !== true;
      const base = Number(item.basePrice ?? item.unitPrice) || 0;
      const add = isDryClean && Number(item.dcPriceAdd) > 0 ? Number(item.dcPriceAdd) : 0;
      const unitPrice = base + add;
      const oldUnit = Number(item.unitPrice) || base;
      // Subtotal = qty tertagih × tarif (termasuk minimal order kiloan), jadi cukup diskalakan
      const effectiveSubtotal = oldUnit > 0
        ? (Number(item.effectiveSubtotal) || 0) / oldUnit * unitPrice
        : item.effectiveSubtotal;
      return { ...item, isDryClean, basePrice: base, unitPrice, effectiveSubtotal };
    }));
  };

  // Selected promo details
  const activePromo = promoList.find(p => p.code === selectedPromoCode) || promoList[0] || PROMO_FALLBACK[0];

  // Financial Calculations
  // Rumus sama dengan server (api/utils/orderExtras.js):
  //   base  = subtotal × express + parfum − Go-Green
  //   grand = base − promo manual − promo member (member dari sisa setelah promo manual)
  const calculations = useMemo(() => {
    const rawSubtotal = cartItems.reduce((sum, item) => sum + item.effectiveSubtotal, 0);
    const expressMultiplier = isExpress ? 2 : 1;
    const subtotalAfterExpress = rawSubtotal * expressMultiplier;
    const parfumeTotal = cartItems.reduce((s, it) => s + (Number(it.parfumePrice) || 0), 0);
    const goGreenTotal = cartItems.reduce((s, it) => s + (it.isGoGreen ? Number(it.goGreenDiscount) || 0 : 0), 0);
    const baseTotal = subtotalAfterExpress + parfumeTotal - goGreenTotal;

    let discountAmount = 0;
    if (activePromo.type === 'percentage') {
      discountAmount = Math.round((baseTotal * activePromo.value) / 100);
      if (activePromo.maxDiscount) discountAmount = Math.min(discountAmount, activePromo.maxDiscount);
    } else if (activePromo.type === 'nominal') {
      discountAmount = Math.min(baseTotal, activePromo.value);
    }
    const remaining = Math.max(0, baseTotal - discountAmount);

    // Promo member otomatis: tier cocok, Lunas, (bila disyaratkan) bayar Potong Saldo Member
    const tier = activeMemberTier(selectedCustomer);
    // Split: tidak dibayar penuh dengan saldo → promo khusus Saldo Member tidak berlaku
    const payBalance = mainCategory === 'Potong Saldo Member' && splitLines.length === 0;
    let memberPromo = null;
    let memberDiscount = 0;
    // Promo member yang bisa didapat customer ini (untuk info sebelum pilih metode bayar)
    let memberPromoHint = null;
    if (tier && remaining > 0) {
      for (const p of autoPromos) {
        if (p.memberTiers.length && !p.memberTiers.includes(tier)) continue;
        const scope = p.serviceIds.length ? new Set(p.serviceIds) : null;
        const eligible = cartItems.reduce((s, it) => {
          if (scope && !scope.has(Number(it.serviceDbId))) return s;
          return s + (Number(it.effectiveSubtotal) || 0) * expressMultiplier
            + (Number(it.parfumePrice) || 0) - (it.isGoGreen ? Number(it.goGreenDiscount) || 0 : 0);
        }, 0);
        const basis = Math.max(0, Math.min(eligible, remaining));
        if (basis <= 0) continue;
        let amount = p.type === 'percentage' ? Math.round((basis * p.value) / 100) : Math.min(basis, p.value);
        if (p.maxDiscount) amount = Math.min(amount, p.maxDiscount);
        if (!memberPromoHint || amount > memberPromoHint.amount) memberPromoHint = { promo: p, amount };
        const applies = paymentStatus === 'Lunas' && (!p.requiresMemberBalance || payBalance);
        if (applies && amount > memberDiscount) {
          memberDiscount = amount;
          memberPromo = p;
        }
      }
    }

    const grandTotal = Math.max(0, remaining - memberDiscount);

    return {
      rawSubtotal,
      subtotalAfterExpress,
      // Tambahan biaya express (disimpan ke tr_transaction.speed_surcharge)
      expressSurcharge: subtotalAfterExpress - rawSubtotal,
      parfumeTotal,
      goGreenTotal,
      baseTotal,
      // discountAmount = promo manual (dikirim ke server); promo member dihitung ulang server
      discountAmount,
      memberPromo,
      memberDiscount,
      memberPromoHint,
      grandTotal
    };
  }, [cartItems, isExpress, activePromo, autoPromos, selectedCustomer, mainCategory, paymentStatus, splitLines.length]);

  const isMemberBalanceMethod = isWalletPaymentMethod(mainCategory);
  // Saldo kategori yang dipilih (Potong Saldo ...). null = bukan metode saldo.
  const walletBal = isMemberBalanceMethod
    ? (customerWalletBalances(paymentCustomer)[walletOfMethod(mainCategory)] || 0)
    : null;

  useEffect(() => {
    // Split aktif: status & nominal diatur kasir (saldo kurang tidak otomatis jadi DP)
    if (isOutstandingDropOff || splitLines.length) return;
    const total = calculations.grandTotal;
    const paid = parseRupiah(paidAmountInput);
    // Potong saldo = pakai saldo semaksimal mungkin:
    // - saldo kurang dari tagihan → DP sebesar seluruh saldo (saldo habis sampai 0), sisanya piutang
    // - saldo cukup → Lunas penuh
    if (isMemberBalanceMethod && walletBal > 0) {
      if (walletBal < total) {
        if (paymentStatus !== 'DP') setPaymentStatus('DP');
        if (paid !== walletBal) setPaidAmountInput(formatRupiah(walletBal));
      } else if (paymentStatus === 'DP') {
        setPaymentStatus('Lunas');
      }
      return;
    }
    if (paymentStatus === 'Lunas' && !isMemberBalanceMethod) {
      setPaidAmountInput(formatRupiah(total));
    } else if (paymentStatus === 'DP' && (!paid || paid >= total)) {
      // Isian awal DP harus < total (dulu bisa = total → tidak bisa simpan)
      const half = Math.floor(total / 2);
      setPaidAmountInput(formatRupiah(total > 100000 ? Math.max(50000, half) : half));
    }
  }, [paymentStatus, calculations.grandTotal, isMemberBalanceMethod, isOutstandingDropOff, walletBal, splitLines.length]);

  // Simpan draf setiap ada perubahan (hanya jika pelanggan sudah dipilih)
  const orderDoneRef = useRef(false);
  useEffect(() => {
    if (isSavingOrder || orderDoneRef.current) return;
    try {
      if (!selectedCustId) {
        clearOrderDraft();
        return;
      }
      localStorage.setItem(draftKey(), JSON.stringify({
        savedAt: Date.now(),
        outletId: activeOutletId,
        currentStep,
        selectedCustId,
        pickedCustomer: selectedCustomer || pickedCustomer,
        cartItems,
        selectedPerfume,
        selectedPerfumeId,
        isExpress,
        selectedPromoCode,
        isDelivery,
        generalOrderNotes,
        paymentStatus,
        isOutstandingDropOff,
        mainCategory,
        edcCardType,
        isCrossTransfer,
        crossBankOutletId,
        paidAmountInput
      }));
    } catch { /* storage penuh / diblokir: abaikan, transaksi tetap jalan */ }
  }, [
    isSavingOrder, activeOutletId, currentStep, selectedCustId, selectedCustomer, pickedCustomer, cartItems,
    selectedPerfume, selectedPerfumeId, isExpress, selectedPromoCode, isDelivery, generalOrderNotes,
    paymentStatus, isOutstandingDropOff, mainCategory, edcCardType, isCrossTransfer, crossBankOutletId, paidAmountInput
  ]);

  /** Buang draf & kembali ke awal (pilih pelanggan). */
  const resetOrderDraft = () => {
    clearOrderDraft();
    setDraftRestored(false);
    setCartItems([]);
    setSelectedCustId('');
    setPickedCustomer(null);
    setIsExpress(false);
    setSelectedPromoCode('NONE');
    setIsDelivery(false);
    setGeneralOrderNotes('');
    setPaymentStatus('Lunas');
    setIsOutstandingDropOff(false);
    setMainCategory('Tunai');
    setPaidAmountInput('');
    setPaymentProofFile(null);
    setCurrentStep(1);
  };

  // Hanya untuk label & alamat antar; Delivery tetap boleh tanpa alamat (alamat sering ada di nama customer)
  const hasValidAddress = Boolean(selectedCustomer && hasCustomerAddress(selectedCustomer));

  // Handle Order Submit & Receipt Generation via Backend API
  const handleCreateOrder = async (e) => {
    e.preventDefault();
    if (!selectedCustomer) {
      showAlert({
        title: 'Pelanggan Belum Dipilih',
        message: 'Silakan pilih pelanggan terlebih dahulu sebelum melanjutkan ke pembayaran.',
        type: 'warning'
      });
      return;
    }
    if (!selectedCustomer.dbId) {
      showAlert({
        title: 'Data Pelanggan Tidak Lengkap',
        message: 'ID pelanggan tidak valid. Kembali ke langkah 1 lalu pilih ulang pelanggan.',
        type: 'error'
      });
      return;
    }
    if (cartItems.length === 0) {
      showAlert({
        title: 'Keranjang Kosong',
        message: 'Keranjang belanja masih kosong. Silakan pilih minimal 1 layanan.',
        type: 'warning'
      });
      return;
    }

    const paidAmountNum = parseRupiah(paidAmountInput);
    const isOutstanding = paymentStatus === 'Outstanding';
    const isCash = mainCategory === 'Tunai';
    // Split payment: nominal per metode = Lunas (grand total) atau nominal DP
    const splitActive = !isOutstanding && splitLines.length > 0;
    const splitPayments = splitActive
      ? computeSplitPayments({
        total: paymentStatus === 'DP' ? paidAmountNum : calculations.grandTotal,
        main: { mainCategory, edcCardType, isCrossTransfer, crossBankOutletId, proofFile: paymentProofFile },
        mainAmount: splitMainAmount,
        lines: splitLines
      })
      : null;
    if (splitActive) {
      const splitErr = validateSplitPayments(splitPayments, {
        total: paymentStatus === 'DP' ? paidAmountNum : calculations.grandTotal,
        customer: paymentCustomer
      });
      if (splitErr) {
        showAlert({ title: 'Split Belum Sesuai', message: splitErr, type: 'warning' });
        return;
      }
    }
    // Outlet Event: bukti bayar boleh menyusul (diunggah dari Detail Transaksi)
    if (!splitActive && !isOutstanding && !isCash && !isMemberBalanceMethod && !paymentProofFile && !paymentProofOptional()) {
      showAlert({
        title: 'Bukti Pembayaran Wajib',
        message: 'Foto atau PDF bukti bayar wajib dilampirkan, kecuali nota outstanding.',
        type: 'warning'
      });
      return;
    }

    if (paymentStatus === 'DP') {
      if (paidAmountNum <= 0 || paidAmountNum >= calculations.grandTotal) {
        showAlert({
          title: 'Nominal DP Tidak Valid',
          message: 'Nominal DP harus lebih dari 0 dan kurang dari total tagihan.',
          type: 'warning'
        });
        return;
      }
    }

    // Nominal Lunas dikunci = grand total (Phase 13)
    const resolvedStatus = isOutstanding ? 'Outstanding' : paymentStatus;
    const resolvedPaidAmount = isOutstanding
      ? 0
      : paymentStatus === 'Lunas'
        ? calculations.grandTotal
        : paidAmountNum;

    if (!cartItems.some(i => i.category !== 'Biaya')) {
      showAlert({ title: 'Layanan Belum Dipilih', message: 'Biaya tambahan harus disertai minimal 1 layanan cucian.', type: 'error' });
      return;
    }
    // Biaya tambahan tidak dihitung ke kategori nota, berat, maupun jumlah pcs
    const hasKiloan = cartItems.some(i => i.category === 'Kiloan');
    const hasSatuan = cartItems.some(i => i.category === 'Satuan');
    const orderCategory = hasKiloan && hasSatuan ? 'Campuran' : (hasKiloan ? 'Kiloan' : 'Satuan');

    const totalWeightKg = cartItems
      .filter(i => i.category === 'Kiloan')
      .reduce((sum, i) => sum + (parseFloat(i.qty) || 0), 0);

    const totalPcs = cartItems
      .filter(i => i.category === 'Satuan')
      .reduce((sum, i) => sum + (parseInt(i.qty) || 1), 0);

    const resolvedPaymentMethod = resolvePaymentMethodString({
      mainCategory,
      edcCardType,
      isCrossTransfer,
      crossBankOutletId,
      activeOutletId,
      activeOutletName,
      outlets
    });

    const payload = {
      customerId: selectedCustomer.dbId,
      outletId: parseInt(activeOutletId) || 2,
      shiftId: localStorage.getItem('activeShiftId')
        ? parseInt(localStorage.getItem('activeShiftId'))
        : null,
      orderCategory,
      totalWeightKg,
      totalPcs,
      speedId: isExpress ? 2 : 1,
      speedName: isExpress ? 'Express (1x24 Jam)' : 'Reguler (2 Hari)',
      // Mode parfum per item: parfum nota kosong (tersimpan di tiap item)
      parfumeId: parfumePerItem ? null : (selectedPerfumeId || parfumes.find(p => p.name === selectedPerfume)?.id || null),
      parfumeName: parfumePerItem ? null : selectedPerfume,
      subtotal: calculations.rawSubtotal,
      speedSurcharge: calculations.expressSurcharge,
      discountAmount: calculations.discountAmount,
      discountNotes: activePromo.name !== 'NONE' ? activePromo.name : null,
      grandTotal: calculations.grandTotal,
      paymentStatus: resolvedStatus,
      paymentMethod: isOutstanding ? '-' : resolvedPaymentMethod,
      paidAmount: resolvedPaidAmount,
      // Split: rincian per metode (bukti diunggah setelah PIN, lihat submitOrderWithCashier)
      _split: splitPayments,
      isDelivery,
      // Alamat kosong → NULL (bukan '-') supaya tampilan antar tetap jatuh ke alamat customer bila nanti diisi
      deliveryAddress: isDelivery
        ? ([selectedCustomer.address, selectedCustomer.fullAddress, selectedCustomer.full_address]
          .map((v) => String(v || '').trim())
          .find((v) => v && v !== '-') || null)
        : null,
      deliveryNotes: isDelivery ? generalOrderNotes : null,
      specialNotes: generalOrderNotes,
      items: cartItems.map(item => ({
        serviceId: item.serviceDbId || 1,
        serviceName: item.name,
        qty: item.category === 'Kiloan' ? item.weight : item.qty,
        unit: item.unit,
        unitPrice: item.unitPrice,
        subtotal: item.effectiveSubtotal,
        isCleanox: item.isCleanox === true,
        isDryClean: item.isDryClean === true,
        laundryMethodId: item.isDryClean === true ? 2 : 1,
        brand: item.brand,
        color: item.color,
        material: item.material,
        size: item.size,
        conditionNotes: item.note,
        photoUrls: itemPhotoUrls(item),
        parfumeId: item.parfumeId || null,
        isGoGreen: item.isGoGreen === true
      }))
    };

    setPendingOrderPayload(payload);
    setShowPinModal(true);
  };

  const submitOrderWithCashier = async (cashierEmployeeId, cashierFullName, orderPayload = null) => {
    const payload = orderPayload || pendingOrderPayload;
    if (!payload) return;
    const resolvedCashierId = Number(cashierEmployeeId);
    if (!resolvedCashierId) {
      showAlert({
        title: 'PIN Tidak Valid',
        message: 'Identitas kasir dari PIN tidak ditemukan. Coba masukkan ulang PIN frontliner.',
        type: 'error'
      });
      return;
    }

    setShowPinModal(false);
    setIsSavingOrder(true);
    const proofFile = paymentProofFile;

    try {
      const { _split: splitPlan, ...orderBody } = payload;
      const payments = splitPlan
        ? await buildSplitPayload(splitPlan, { activeOutletId, activeOutletName, outlets })
        : undefined;
      const res = await axios.post('/api/transactions', {
        ...orderBody,
        payments,
        cashierEmployeeId: resolvedCashierId
      });

      const orderResult = res.data?.data;
      const txnDbId = orderResult?.id;
      const orderId = orderResult?.order_no || `WS-${Date.now().toString().slice(-6)}`;

      if (!payments && proofFile && txnDbId && !/^tunai$/i.test(String(payload.paymentMethod || ''))) {
        const fd = new FormData();
        fd.append('proof', proofFile);
        await axios.post(`/api/transactions/${txnDbId}/payment-proof`, fd, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
        });
      }

      const depositDelta = orderResult?.deposit_delta ?? 0;
      const payloadPaid = payload.paidAmount || 0;
      const newMemberBalance = Math.max(0, (selectedCustomer.memberBalance || 0) + depositDelta);

      if (depositDelta !== 0) {
        setCustomers((prev) => prev.map((c) => (
          c.id === selectedCustId
            ? { ...c, memberBalance: newMemberBalance }
            : c
        )));
        setPickedCustomer((prev) => (prev?.id === selectedCustId ? { ...prev, memberBalance: newMemberBalance } : prev));
      }

      // Nama kasir dari user login / response API
      const cashierNameResolved =
        orderResult?.cashier_name ||
        cashierFullName ||
        null;

      let estimatedIso = orderResult?.estimated_finished_at || null;
      if (!estimatedIso) {
        const maxDays = Math.max(0, ...cartItems.map((it) => parseFloat(String(it.duration || '').match(/[\d.]+/)?.[0]) || 0));
        const hours = maxDays > 0 ? Math.max(24, Math.round(maxDays * 24 * (isExpress ? 0.5 : 1))) : (isExpress ? 24 : 48);
        estimatedIso = new Date(Date.now() + hours * 3600 * 1000).toISOString();
      }

      const receiptData = {
        id: orderId,
        customerId: orderResult?.customer_id || selectedCustomer.dbId,
        customerCode: orderResult?.customer_code || selectedCustomer.id,
        customerName: orderResult?.customer_name || selectedCustomer.name,
        customerPhone: orderResult?.customer_phone || selectedCustomer.phone,
        customerAddress: orderResult?.customer_address || selectedCustomer.fullAddress || selectedCustomer.address || '-',
        customerTier: orderResult?.customer_tier || selectedCustomer.tier,
        customerBalance: newMemberBalance,
        branch: orderResult?.outlet_name || activeOutletName,
        cashierEmployeeId: orderResult?.cashier_employee_id || resolvedCashierId,
        cashierName: formatEmployeeName(cashierNameResolved, 'Frontliner'),
        cashierFullName: cashierNameResolved || `Karyawan #${resolvedCashierId}`,
        items: cartItems,
        perfume: parfumePerItem ? '' : selectedPerfume,
        isExpress,
        promoName: [activePromo.code !== 'NONE' ? activePromo.name : null, calculations.memberPromo?.name].filter(Boolean).join(' + '),
        speedSurcharge: calculations.expressSurcharge,
        discountAmount: calculations.discountAmount + calculations.memberDiscount,
        memberDiscountAmount: calculations.memberDiscount,
        memberPromoName: calculations.memberPromo?.name || '',
        parfumeTotal: calculations.parfumeTotal,
        goGreenTotal: calculations.goGreenTotal,
        isDelivery,
        generalNotes: generalOrderNotes || '-',
        subtotal: calculations.rawSubtotal,
        subtotalAfterExpress: calculations.subtotalAfterExpress,
        grandTotal: calculations.grandTotal,
        paymentStatus: orderResult?.payment_status || payload.paymentStatus,
        paymentMethod: orderResult?.payment_method || payload.paymentMethod,
        paidAmount: parseFloat(orderResult?.paid_amount) || payloadPaid,
        payments: orderResult?.payments || null,
        changeAmount: 0,
        depositAdded: 0,
        createdAt: new Date().toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }),
        createdAtRaw: new Date().toISOString(),
        // Estimasi dari server (durasi layanan terlama); fallback hitung lokal dari durasi item di keranjang
        estimatedCompletion: estimatedIso,
        estimatedAt: estimatedIso,
        estimatedFinishedAt: estimatedIso,
        outletAddress: orderResult?.outlet_name || activeOutletName,
        outletPhone: localStorage.getItem('activeOutletPhone') || '',
        queueNo: orderResult?.queue_no ?? null
      };

      setPendingOrderPayload(null);
      setPaymentProofFile(null);
      setSplitLines([]);
      setSplitMainAmount(0);
      setIsOutstandingDropOff(false);
      setPaymentStatus('Lunas');
      orderDoneRef.current = true;
      clearOrderDraft(); // order tersimpan → draf tidak dipakai lagi

      navigate('/transaction/complete', { state: { receipt: receiptData }, replace: true });
    } catch (err) {
      console.error('Gagal menyimpan transaksi ke database:', err);
      showAlert({
        title: 'Transaksi Gagal',
        message: err.response?.data?.message || err.message || 'Gagal memproses transaksi. Silakan coba lagi.',
        type: 'error'
      });
    } finally {
      setIsSavingOrder(false);
    }
  };

  // Helper for Tier Badge
  const renderTierBadge = (tier) => {
    switch (tier) {
      case 'VIP':
        return <span className="bg-gradient-to-r from-amber-400 to-amber-500 text-slate-950 font-black text-[9px] px-2.5 py-0.5 rounded-full border border-amber-300 shadow-xs uppercase tracking-wider inline-block">VIP</span>;
      case 'Gold':
        return <span className="bg-amber-50 text-amber-900 border border-amber-200 font-extrabold text-[9px] px-2.5 py-0.5 rounded-full inline-block">Gold</span>;
      case 'Reguler':
        return <span className="bg-slate-100 text-slate-700 border border-slate-200 font-bold text-[9px] px-2.5 py-0.5 rounded-full inline-block">Reguler</span>;
      default:
        return <span className="bg-rose-50 text-rose-700 border border-rose-200 font-semibold text-[9px] px-2.5 py-0.5 rounded-full inline-block">One-Time</span>;
    }
  };

  // Wizard Steps Configuration
  const stepsConfig = [
    { num: 1, title: 'Customer', desc: 'Pilih Pelanggan', icon: IconUsers },
    { num: 2, title: 'Layanan', desc: 'Pilih Layanan', icon: IconBag },
    { num: 3, title: 'Keranjang', desc: `Rincian Item (${cartItems.length})`, icon: IconReceipt },
    { num: 4, title: 'Pembayaran', desc: 'Bayar & Simpan', icon: IconCreditCard }
  ];

  if (!shiftGateOk) {
    return (
      <div className="min-h-screen bg-[#f8f8f8] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <p className="text-sm font-black text-[#5f1340]">Menyiapkan sesi kas...</p>
          <p className="text-xs text-slate-400 font-medium">Buka / lanjutkan shift untuk membuat order baru</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8f8f8] text-[#313030] flex flex-col font-sans">
      <HeaderNav
        activeOutletName={activeOutletName}
        setActiveOutletName={setActiveOutletName}
        activeOutletId={activeOutletId}
        setActiveOutletId={setActiveOutletId}
        outlets={outlets}
        userProfile={userProfile}
        onBack={() => {
          if (currentStep > 1) {
            setCurrentStep(currentStep - 1);
            return true;
          }
          return false;
        }}
      />

      {/* Main Workspace Layout */}
      <main className="max-w-[1600px] w-full mx-auto p-3 sm:p-5 lg:p-6 flex-grow flex flex-col gap-6">

        {draftRestored && selectedCustId && (
          <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2.5">
            <span className="flex-1 min-w-0 text-xs font-bold text-emerald-800">Draf transaksi sebelumnya dipulihkan</span>
            <button
              type="button"
              onClick={resetOrderDraft}
              className="shrink-0 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-[11px] font-black text-emerald-800 hover:bg-emerald-100 cursor-pointer"
            >
              Mulai Baru
            </button>
            <button
              type="button"
              onClick={() => setDraftRestored(false)}
              aria-label="Tutup"
              className="shrink-0 text-emerald-700 hover:text-emerald-900 text-lg leading-none px-1 cursor-pointer"
            >
              ×
            </button>
          </div>
        )}

        {/* STEP PROGRESS BAR HEADER */}
        <div className="bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2 sm:gap-4 overflow-x-auto no-scrollbar w-full sm:w-auto">
            {stepsConfig.map((step, idx) => {
              const StepIcon = step.icon;
              const isActive = currentStep === step.num;
              const isPassed = currentStep > step.num;

              return (
                <React.Fragment key={step.num}>
                  <button
                    type="button"
                    onClick={() => {
                      if (step.num === 1) setCurrentStep(1);
                      else if (step.num === 2 && selectedCustomer) setCurrentStep(2);
                      else if (step.num === 3 && selectedCustomer && cartItems.length > 0) setCurrentStep(3);
                      else if (step.num === 4 && selectedCustomer && cartItems.length > 0) setCurrentStep(4);
                    }}
                    disabled={
                      (step.num === 2 && !selectedCustomer) ||
                      ((step.num === 3 || step.num === 4) && cartItems.length === 0)
                    }
                    className={`flex items-center gap-2.5 px-3.5 py-2 rounded-2xl transition-all cursor-pointer text-left shrink-0 ${
                      isActive
                        ? 'bg-[#5f1340] text-white shadow-sm'
                        : isPassed
                        ? 'bg-[#5f1340]/10 text-[#5f1340] hover:bg-[#5f1340]/20'
                        : 'bg-[#f8f8f8] text-slate-400 opacity-60 cursor-not-allowed'
                    }`}
                  >
                    <div className={`w-7 h-7 rounded-xl flex items-center justify-center font-black text-xs ${
                      isActive ? 'bg-white/20 text-white' : isPassed ? 'bg-[#5f1340] text-white' : 'bg-slate-200 text-slate-500'
                    }`}>
                      {isPassed ? <IconCheck className="h-4 w-4 stroke-[3px]" /> : step.num}
                    </div>
                    <div className="min-w-0">
                      <span className="font-black text-xs block leading-tight">{step.title}</span>
                      <span className="text-[10px] opacity-80 block truncate">{step.desc}</span>
                    </div>
                  </button>

                  {idx < stepsConfig.length - 1 && (
                    <IconChevronRight className="h-4 w-4 text-slate-300 shrink-0 hidden sm:block" />
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Quick Active Customer Info Indicator */}
          {selectedCustomer && (
            <div className="flex items-center gap-3 bg-[#f8f8f8] border border-[#e0e0e0] px-3.5 py-2 rounded-2xl self-stretch sm:self-auto justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-[#5f1340] text-white font-black text-xs flex items-center justify-center shrink-0">
                  {selectedCustomer.name.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <span className="font-extrabold text-xs text-[#313030] block truncate">{formatName(selectedCustomer.name)}</span>
                  <span className="text-[10px] text-emerald-700 font-bold block">Saldo: Rp {(selectedCustomer.memberBalance || 0).toLocaleString('id-ID')}</span>
                  {selectedCustomer.fullAddress ? (
                    <span className="text-[10px] text-slate-500 font-bold block truncate">{selectedCustomer.fullAddress}</span>
                  ) : null}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedCustId('');
                  setCurrentStep(1);
                }}
                className="text-[10px] font-bold text-[#5f1340] hover:underline whitespace-nowrap pl-2 border-l border-slate-200"
              >
                Ganti
              </button>
            </div>
          )}
        </div>

        {/* STEP 1: CUSTOMER SELECTION */}
        {currentStep === 1 && (
          <SelectCustomer
            customerSearch={customerSearch}
            setCustomerSearch={setCustomerSearch}
            selectedBranchFilter={selectedBranchFilter}
            setSelectedBranchFilter={setSelectedBranchFilter}
            outlets={outlets}
            customerTiers={customerTiers}
            selectedTierFilter={selectedTierFilter}
            setSelectedTierFilter={setSelectedTierFilter}
            paginatedCustomers={customers}
            activeOutletName={activeOutletName}
            setSelectedCustId={setSelectedCustId}
            onPickCustomer={handlePickCustomer}
            setCurrentStep={setCurrentStep}
            formatName={formatName}
            renderTierBadge={renderTierBadge}
            totalCustPages={totalCustPages}
            custCurrentPage={custCurrentPage}
            setCustCurrentPage={setCustCurrentPage}
            customersTotal={customersTotal}
            customersCount={customers.length}
            customersLoading={customersLoading}
            customersError={customersError}
            onReloadCustomers={loadCustomers}
            navigate={navigate}
          />
        )}

        {/* STEP 2: LAYANAN SELECTION */}
        {currentStep === 2 && (
          <SelectServices
            topRecommendedServices={topRecommendedServices}
            selectedCustomer={selectedCustomer}
            cartItems={cartItems}
            handleOpenItemConfig={handleOpenItemConfig}
            configuringItem={configuringItem}
            setConfiguringItem={setConfiguringItem}
            itemSpecs={itemSpecs}
            setItemSpecs={setItemSpecs}
            handleAddToCart={handleAddToCart}
            serviceSearch={serviceSearch}
            setServiceSearch={setServiceSearch}
            paginatedServices={paginatedServices}
            totalServicePages={totalServicePages}
            serviceCurrentPage={serviceCurrentPage}
            setServiceCurrentPage={setServiceCurrentPage}
            setCurrentStep={setCurrentStep}
            calculations={calculations}
            parfumePerItem={parfumePerItem}
            parfumeOptions={parfumes}
          />
        )}

        {/* STEP 3: KERANJANG BELANJA & OPTIONS */}
        {currentStep === 3 && (
          <Cart
            cartItems={cartItems}
            setCurrentStep={setCurrentStep}
            handleRemoveFromCart={handleRemoveFromCart}
            handleEditCartItem={handleEditCartItem}
            handleToggleItemCleanox={handleToggleItemCleanox}
            handleToggleItemDryClean={handleToggleItemDryClean}
            handleAddItemPhoto={handleAddItemPhoto}
            handleRemoveItemPhoto={handleRemoveItemPhoto}
            configuringItem={configuringItem}
            setConfiguringItem={setConfiguringItem}
            itemSpecs={itemSpecs}
            setItemSpecs={setItemSpecs}
            handleAddToCart={handleAddToCart}
            selectedCustomer={selectedCustomer}
            renderTierBadge={renderTierBadge}
            formatName={formatName}
            isExpress={isExpress}
            setIsExpress={setIsExpress}
            selectedPromoCode={selectedPromoCode}
            setSelectedPromoCode={setSelectedPromoCode}
            PROMO_LIST={promoList}
            hasValidAddress={hasValidAddress}
            isDelivery={isDelivery}
            setIsDelivery={setIsDelivery}
            selectedPerfume={selectedPerfume}
            setSelectedPerfume={(name) => {
              setSelectedPerfume(name);
              const match = parfumes.find(p => p.name === name);
              setSelectedPerfumeId(match?.id || null);
            }}
            parfumes={parfumes}
            parfumePerItem={parfumePerItem}
            generalOrderNotes={generalOrderNotes}
            setGeneralOrderNotes={setGeneralOrderNotes}
            calculations={calculations}
          />
        )}

        {/* STEP 4: PEMBAYARAN & STRUK NOTA */}
        {currentStep === 4 && (
          <Payment
            setCurrentStep={setCurrentStep}
            selectedCustomer={paymentCustomer}
            formatName={formatName}
            renderTierBadge={renderTierBadge}
            activeOutletName={activeOutletName}
            activeOutletId={activeOutletId}
            outlets={outlets}
            userProfile={userProfile}
            cartItems={cartItems}
            selectedPerfume={selectedPerfume}
            isExpress={isExpress}
            isDelivery={isDelivery}
            generalOrderNotes={generalOrderNotes}
            calculations={calculations}
            activePromo={activePromo}
            paymentStatus={paymentStatus}
            setPaymentStatus={setPaymentStatus}
            mainCategory={mainCategory}
            setMainCategory={setMainCategory}
            edcCardType={edcCardType}
            setEdcCardType={setEdcCardType}
            paymentMethods={paymentMethods}
            paidAmountInput={paidAmountInput}
            setPaidAmountInput={setPaidAmountInput}
            isOutstandingDropOff={isOutstandingDropOff}
            setIsOutstandingDropOff={setIsOutstandingDropOff}
            paymentProofFile={paymentProofFile}
            setPaymentProofFile={setPaymentProofFile}
            handleCreateOrder={handleCreateOrder}
            isSaving={isSavingOrder}
            isCrossTransfer={isCrossTransfer}
            setIsCrossTransfer={setIsCrossTransfer}
            crossBankOutletId={crossBankOutletId}
            setCrossBankOutletId={setCrossBankOutletId}
            splitLines={splitLines}
            setSplitLines={setSplitLines}
            splitMainAmount={splitMainAmount}
            setSplitMainAmount={setSplitMainAmount}
          />
        )}

      </main>


      {showPinModal && (
        <PinVerifyModal
          outletId={activeOutletId}
          mode="pin"
          title="Konfirmasi PIN Kasir"
          description="Masukkan PIN frontliner yang membuat nota ini (jumlah digit bebas)."
          submitLabel="Lanjut Simpan Nota"
          onCancel={() => {
            setShowPinModal(false);
            setPendingOrderPayload(null);
          }}
          onVerified={({ employeeId, fullName }) => submitOrderWithCashier(employeeId, fullName)}
        />
      )}

    </div>
  );
}
