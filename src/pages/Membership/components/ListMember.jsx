import React, { useState, useEffect, useMemo } from 'react';
import axios from 'axios';
import { formatName } from '../../../utils/FormatName';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import CascadingPaymentSelector, { resolvePaymentMethodString } from '../../../components/CascadingPaymentSelector.jsx';
import WaschenMemberCard from '../../../components/WaschenMemberCard.jsx';
import PaymentProofFields from '../../../components/PaymentProofFields.jsx';
import { ProofLink } from '../../../components/ImageLightbox.jsx';
import {
  CreditCard,
  Users,
  Search,
  Plus,
  ArrowUpRight,
  ArrowDownLeft,
  Award,
  X,
  Sparkles,
  Wallet,
  History,
  Gem,
  Crown,
  CheckCircle2,
  AlertCircle,
  Coins,
  ChevronLeft,
  ChevronRight,
  FileText,
  Loader2
} from 'lucide-react';
import { formatRupiah, parseRupiah } from '../../../utils/FormatRupiah.js';
import { packageBonus } from '../../../utils/membershipPackage.js';
import { customerPickLabel } from '../../../utils/customerPickLabel.js';

const PAGE_SIZE = 10;

/** Mutasi yang menambah saldo. Refund = refund nota jadi deposit (disetujui admin Alsa). */
const isCreditMutation = (type) => /^(topup|bonus|refund)$/i.test(String(type || ''));

const waHref = (rawPhone) => {
  let digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith('8')) digits = `62${digits}`;
  return `https://wa.me/${digits}`;
};

const WhatsAppIcon = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.435 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
  </svg>
);

const formatMutationDate = (value) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('id-ID', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
};

function pageWindow(current, total, siblings = 1) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const set = new Set([1, total]);
  for (let i = current - siblings; i <= current + siblings; i++) {
    if (i >= 1 && i <= total) set.add(i);
  }
  const sorted = [...set].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push('…');
    out.push(sorted[i]);
  }
  return out;
}

const renderMembershipBadge = (tier, depositCategory) => {
  if (tier === 'Deposit') {
    return (
      <span className="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-800 border border-emerald-200 font-extrabold text-[10px] px-3 py-1 rounded-full shadow-2xs uppercase tracking-wider whitespace-nowrap">
        <span>Deposit{depositCategory && depositCategory !== 'Deposit' ? ` · ${depositCategory}` : ''}</span>
      </span>
    );
  }
  if (!tier || tier === '-' || tier === 'Tidak' || tier === 'None') {
    return <span className="text-slate-400 font-bold">-</span>;
  }
  const clean = String(tier).replace(/^member\s*/i, '').trim();

  if (/diamond/i.test(clean)) {
    return (
      <span className="inline-flex items-center gap-1.5 bg-cyan-50 text-cyan-900 border border-cyan-200 font-extrabold text-[10px] px-3 py-1 rounded-full shadow-2xs uppercase tracking-wider whitespace-nowrap">
        <Gem className="h-3.5 w-3.5 text-cyan-600 shrink-0" />
        <span>Diamond</span>
      </span>
    );
  }

  if (/^kol$/i.test(clean)) {
    return (
      <span className="inline-flex items-center gap-1.5 bg-pink-50 text-pink-800 border border-pink-200 font-extrabold text-[10px] px-3 py-1 rounded-full shadow-2xs uppercase tracking-wider whitespace-nowrap">
        <Sparkles className="h-3.5 w-3.5 text-pink-500 shrink-0" />
        <span>KOL</span>
      </span>
    );
  }

  if (/platinum/i.test(clean)) {
    return (
      <span className="inline-flex items-center gap-1.5 bg-slate-100 text-slate-800 border border-slate-300 font-extrabold text-[10px] px-3 py-1 rounded-full shadow-2xs uppercase tracking-wider whitespace-nowrap">
        <Crown className="h-3.5 w-3.5 text-slate-500 shrink-0" />
        <span>Platinum</span>
      </span>
    );
  }

  if (/gold/i.test(clean)) {
    return (
      <span className="inline-flex items-center gap-1.5 bg-amber-50 text-amber-900 border border-amber-200 font-extrabold text-[10px] px-3 py-1 rounded-full shadow-2xs uppercase tracking-wider whitespace-nowrap">
        <Crown className="h-3.5 w-3.5 text-amber-600 shrink-0" />
        <span>Gold</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 bg-purple-50 text-purple-900 border border-purple-200 font-extrabold text-[10px] px-3 py-1 rounded-full shadow-2xs uppercase tracking-wider whitespace-nowrap">
      <span>{clean}</span>
    </span>
  );
};

export default function ListMember({
  members,
  setMembers,
  outlets,
  activeOutletName,
  showToast
}) {
  const { showPrompt } = useAppDialog();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTierFilter, setSelectedTierFilter] = useState('Semua');
  // Jenis: Semua / Member / Deposit (pelanggan deposit = punya saldo tapi bukan member)
  const [kindFilter, setKindFilter] = useState('Semua');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState(activeOutletName || 'Semua');
  const [membershipPackages, setMembershipPackages] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [memberPage, setMemberPage] = useState(1);

  const [isTopUpModalOpen, setIsTopUpModalOpen] = useState(false);
  const [isMutationModalOpen, setIsMutationModalOpen] = useState(false);
  const [selectedMember, setSelectedMember] = useState(null);

  const [selectedPackageId, setSelectedPackageId] = useState('');
  const [mainCategory, setMainCategory] = useState('Tunai');
  const [edcCardType, setEdcCardType] = useState('Debit Card');
  const [isCrossTransfer, setIsCrossTransfer] = useState(false);
  const [crossBankOutletId, setCrossBankOutletId] = useState(1);
  const [paidAmount, setPaidAmount] = useState('');
  const [overpaymentAction, setOverpaymentAction] = useState('change');
  const [isSubmittingTopUp, setIsSubmittingTopUp] = useState(false);
  const [paymentProofFile, setPaymentProofFile] = useState(null);
  const [mutations, setMutations] = useState([]);
  const [isLoadingMutations, setIsLoadingMutations] = useState(false);

  useEffect(() => {
    if (activeOutletName) {
      setSelectedBranchFilter(activeOutletName);
    }
  }, [activeOutletName]);

  useEffect(() => {
    Promise.all([
      axios.get('/api/memberships/packages', { params: { outlet_id: localStorage.getItem('activeOutletId') || undefined } }),
      axios.get('/api/masters/payment-methods')
    ])
      .then(([pkgRes, payRes]) => {
        if (pkgRes.data?.success && Array.isArray(pkgRes.data.data)) {
          // Paket Deposit (Kompensasi/Partnership/Deposit) tanpa tier → bukan paket member (top up / filter tier)
          const pkgs = pkgRes.data.data.filter((p) => p.package_kind !== 'Deposit' && p.tier);
          setMembershipPackages(pkgs);
          if (pkgs[0]) setSelectedPackageId(pkgs[0].id);
        }
        if (payRes.data?.success) {
          setPaymentMethods(payRes.data.data || []);
        }
      })
      .catch((err) => console.error('Gagal memuat master membership:', err));
  }, []);

  const selectedPackage = useMemo(() => {
    return membershipPackages.find((p) => String(p.id) === String(selectedPackageId)) || membershipPackages[0];
  }, [membershipPackages, selectedPackageId]);

  const packagePrice = Number(selectedPackage?.top_up_amount || 0);
  const paidAmountNum = parseRupiah(paidAmount);
  const excessAmount = Math.max(0, paidAmountNum - packagePrice);
  const isUnderpaid = paidAmountNum > 0 && paidAmountNum < packagePrice;

  useEffect(() => {
    if (isTopUpModalOpen && selectedPackage?.top_up_amount != null) {
      setPaidAmount(formatRupiah(selectedPackage.top_up_amount));
      setOverpaymentAction('change');
    }
  }, [isTopUpModalOpen, selectedPackage?.id, selectedPackage?.top_up_amount]);

  const openTopUpModal = (member) => {
    setSelectedMember(member);
    if (membershipPackages[0]) {
      setSelectedPackageId(membershipPackages[0].id);
      setPaidAmount(formatRupiah(membershipPackages[0].top_up_amount));
    }
    setMainCategory('Tunai');
    setEdcCardType('Debit Card');
    setIsCrossTransfer(false);
    setCrossBankOutletId(1);
    setOverpaymentAction('change');
    setPaymentProofFile(null);
    setIsTopUpModalOpen(true);
  };

  const openMutationModal = async (member) => {
    setSelectedMember(member);
    setMutations([]);
    setIsMutationModalOpen(true);
    setIsLoadingMutations(true);
    try {
      const res = await axios.get('/api/memberships/mutations', { params: { customer_id: member.dbId } });
      if (res.data?.success) setMutations(res.data.data || []);
    } catch (err) {
      console.error('Gagal memuat mutasi saldo:', err);
      showToast('Gagal Memuat Mutasi', err.response?.data?.message || 'Terjadi kesalahan sistem', 'error');
    } finally {
      setIsLoadingMutations(false);
    }
  };

  const handleTopUpSubmit = async (e) => {
    e.preventDefault();
    if (!selectedMember || !selectedPackage) return;

    const paid = parseRupiah(paidAmount);
    if (paid < packagePrice) {
      showToast(
        'Nominal Kurang',
        `Minimal bayar Rp ${packagePrice.toLocaleString('id-ID')} (harga paket).`,
        'error'
      );
      return;
    }

    if (!paymentProofFile) {
      showToast('Bukti Pembayaran Wajib', 'Foto atau PDF bukti bayar wajib dilampirkan untuk setiap pembayaran membership.', 'error');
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

    setIsSubmittingTopUp(true);
    try {
      const fd = new FormData();
      fd.append('customerId', selectedMember.dbId);
      fd.append('packageId', selectedPackage.id);
      fd.append('outletId', parseInt(localStorage.getItem('activeOutletId')) || 2);
      fd.append('paymentMethod', resolvedMethod);
      if (localStorage.getItem('employeeId')) fd.append('cashierEmployeeId', localStorage.getItem('employeeId'));
      fd.append('paidAmount', paid);
      fd.append('overpaymentAction', paid > packagePrice ? overpaymentAction : 'change');
      if (paymentProofFile) fd.append('proof', paymentProofFile);

      const res = await axios.post('/api/memberships', fd, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
      });

      if (res.data?.success) {
        const credit = Number(res.data.data?.totalCredit || selectedPackage.top_up_amount || 0);
        showToast('Top-Up Berhasil', res.data.message || `Saldo kartu ${selectedMember.name} bertambah Rp ${credit.toLocaleString('id-ID')}`);
        
        // Update local state
        setMembers(members.map(m => {
          if (m.id === selectedMember.id) {
            const updatedTier = res.data.data?.membershipTier || m.tier;
            return {
              ...m,
              tier: updatedTier,
              membershipTier: updatedTier,
              balance: res.data.data?.balanceAfter ?? ((m.balance || 0) + credit),
              totalTopUp: (m.totalTopUp || 0) + Number(res.data.data?.topUpAmount || packagePrice)
            };
          }
          return m;
        }));

        setIsTopUpModalOpen(false);
      } else {
        showToast('Gagal Top-Up', res.data?.message || 'Terjadi kesalahan sistem', 'error');
      }
    } catch (err) {
      console.error('Gagal topup deposit:', err);
      showToast('Gagal Top-Up', err.response?.data?.message || 'Terjadi kesalahan sistem', 'error');
    } finally {
      setIsSubmittingTopUp(false);
    }
  };

  const matchesBranch = (m) => selectedBranchFilter === 'Semua' ||
    m.homeBranch === selectedBranchFilter ||
    (m.homeBranch && selectedBranchFilter && (
      m.homeBranch.toLowerCase().includes(selectedBranchFilter.toLowerCase()) ||
      selectedBranchFilter.toLowerCase().includes(m.homeBranch.toLowerCase())
    ));
  // Member di outlet terpilih (filter outlet bawah; ikut berganti saat outlet header diganti)
  const branchMembers = members.filter((m) => matchesBranch(m)
    && (kindFilter === 'Semua' || (kindFilter === 'Deposit' ? m.kind === 'deposit' : m.kind !== 'deposit')));

  const filteredMembers = branchMembers.filter(m => {
    const q = searchQuery.toLowerCase();
    const matchesSearch = m.name.toLowerCase().includes(q) ||
      m.phone.includes(q) ||
      (m.cardNumber && m.cardNumber.toLowerCase().includes(q));
    const matchesTier = kindFilter === 'Deposit' || selectedTierFilter === 'Semua' || m.membershipTier === selectedTierFilter || m.tier === selectedTierFilter;
    return matchesSearch && matchesTier;
  });

  const totalMemberPages = Math.max(1, Math.ceil(filteredMembers.length / PAGE_SIZE));
  const safeMemberPage = Math.min(memberPage, totalMemberPages);
  const paginatedMembers = filteredMembers.slice(
    (safeMemberPage - 1) * PAGE_SIZE,
    safeMemberPage * PAGE_SIZE
  );

  // Reset page when filters change
  useEffect(() => {
    setMemberPage(1);
  }, [searchQuery, selectedTierFilter, selectedBranchFilter, kindFilter]);

  // Kartu ringkasan mengikuti filter outlet
  const totalMemberCount = branchMembers.length;
  const totalBalanceFloating = branchMembers.reduce((sum, m) => sum + m.balance, 0);
  const diamondCount = branchMembers.filter(m => m.membershipTier === 'Diamond' || m.tier === 'Diamond').length;
  const goldCount = branchMembers.filter(m => m.membershipTier === 'Gold' || m.tier === 'Gold').length;
  const totalTopUpAll = branchMembers.reduce((sum, m) => sum + m.totalTopUp, 0);
  const branchLabel = selectedBranchFilter === 'Semua' ? 'Semua outlet' : String(selectedBranchFilter).replace(/^Waschen Laundry\s+/i, '');

  return (
    <>
      {/* Metrics Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-gradient-to-tr from-[#420a2c] to-[#5f1340] text-white rounded-2xl p-4 sm:p-5 shadow-md flex flex-col justify-between">
          <span className="text-[10px] uppercase font-bold tracking-widest text-rose-200 block">{kindFilter === 'Deposit' ? 'Total Saldo Deposit' : 'Total Saldo Member'}</span>
          <span className="text-xl sm:text-2xl font-black block mt-2 text-amber-300">Rp {totalBalanceFloating.toLocaleString('id-ID')}</span>
          <span className="text-[10px] text-rose-100/80 block mt-2 font-medium">Saldo Mengendap di Kartu · {branchLabel}</span>
        </div>

        <div className="bg-white border border-[#e0e0e0] rounded-2xl p-4 sm:p-5 shadow-xs flex items-center gap-4">
          <div className="p-3 bg-[#5f1340]/10 text-[#5f1340] rounded-xl">
            <Users className="h-6 w-6" />
          </div>
          <div>
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">{kindFilter === 'Deposit' ? 'Pelanggan Deposit' : kindFilter === 'Semua' ? 'Member & Deposit' : 'Member Terdaftar'}</span>
            <span className="text-lg font-black text-[#313030] block mt-0.5">{totalMemberCount} {kindFilter === 'Member' ? 'Member' : 'Orang'}</span>
            <span className="text-[10px] text-slate-400 font-medium">{branchLabel}</span>
          </div>
        </div>

        <div className="bg-white border border-[#e0e0e0] rounded-2xl p-4 sm:p-5 shadow-xs flex items-center gap-4">
          <div className="p-3 bg-amber-50 text-amber-700 rounded-xl">
            <Award className="h-6 w-6" />
          </div>
          <div>
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Member Diamond / Gold</span>
            <span className="text-lg font-black text-amber-800 block mt-0.5">{diamondCount + goldCount} Orang</span>
            <span className="text-[10px] text-amber-600 font-bold">{diamondCount} Diamond · {goldCount} Gold</span>
          </div>
        </div>

        <div className="bg-white border border-[#e0e0e0] rounded-2xl p-4 sm:p-5 shadow-xs flex items-center gap-4">
          <div className="p-3 bg-emerald-50 text-emerald-700 rounded-xl">
            <ArrowUpRight className="h-6 w-6" />
          </div>
          <div>
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">{kindFilter === 'Deposit' ? 'Total Deposit Masuk' : 'Total Top-Up Masuk'}</span>
            <span className="text-lg font-black text-emerald-700 block mt-0.5">Rp {totalTopUpAll.toLocaleString('id-ID')}</span>
            <span className="text-[10px] text-emerald-600 font-bold">Akumulasi Deposit</span>
          </div>
        </div>
      </div>

      {/* Filter & Search + Table */}
      <div className="bg-white border border-[#e0e0e0] rounded-3xl p-5 shadow-xs flex flex-col gap-4">
        <div className="grid grid-cols-2 xl:grid-cols-12 gap-3 items-center">
          <div className="relative col-span-2 xl:col-span-4 flex items-center min-w-0">
            <Search className="absolute left-3.5 h-4 w-4 text-slate-400 pointer-events-none" />
            <input
              type="text"
              placeholder="Contoh : Budi / WS-0826001 / 087770597000"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-3.5 h-10 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl text-xs font-semibold text-[#313030] outline-none focus:bg-white focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340] transition-all"
            />
          </div>

          <div className="col-span-2 xl:col-span-4 min-w-0">
            <select
              value={selectedBranchFilter}
              onChange={(e) => setSelectedBranchFilter(e.target.value)}
              className="w-full h-10 px-3 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl text-xs font-semibold text-[#313030] outline-none focus:bg-white focus:border-[#5f1340] cursor-pointer"
            >
              <option value="Semua">Semua Cabang Outlet</option>
              {outlets.map(o => (
                <option key={o.id} value={o.full_name || o.name}>{o.full_name || o.name}</option>
              ))}
            </select>
          </div>

          <div className="xl:col-span-2 min-w-0">
            <select
              aria-label="Jenis pelanggan"
              value={kindFilter}
              onChange={(e) => { setKindFilter(e.target.value); if (e.target.value === 'Deposit') setSelectedTierFilter('Semua'); }}
              className="w-full h-10 pl-3 pr-8 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl text-xs font-semibold text-[#313030] outline-none focus:bg-white focus:border-[#5f1340] cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
            >
              <option value="Semua">Member & Deposit</option>
              <option value="Member">Member saja</option>
              <option value="Deposit">Deposit saja</option>
            </select>
          </div>

          <div className="xl:col-span-2 min-w-0">
            <select
              aria-label="Tier member"
              value={kindFilter === 'Deposit' ? 'Semua' : selectedTierFilter}
              onChange={(e) => setSelectedTierFilter(e.target.value)}
              disabled={kindFilter === 'Deposit'}
              className="w-full h-10 pl-3 pr-8 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl text-xs font-semibold text-[#313030] outline-none focus:bg-white focus:border-[#5f1340] cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
            >
              <option value="Semua">{kindFilter === 'Deposit' ? 'Tanpa tier' : 'Semua Tier'}</option>
              {membershipPackages.map((p) => p.tier).filter((v, i, a) => v && a.indexOf(v) === i).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
        </div>

        {/* HP / tablet: card seperti halaman Riwayat, tanpa scroll horizontal */}
        <div className="lg:hidden min-w-0">
          {paginatedMembers.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {paginatedMembers.map((m) => {
                const place = customerPickLabel(m);
                return (
                  <div key={m.id} className="bg-white border border-[#e0e0e0]/80 rounded-2xl p-4 shadow-2xs flex flex-col gap-3 min-w-0">
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-[#5f1340] to-[#7d1956] text-white font-black text-sm flex items-center justify-center shadow-xs shrink-0">
                          {m.name.charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="text-[15px] font-black text-[#313030] leading-tight break-words">{formatName(m.name)}</p>
                          {place && (
                            <p className="mt-1 text-[11px] font-bold text-[#5f1340] leading-snug line-clamp-2 break-words">{place}</p>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0">{renderMembershipBadge(m.membershipTier || m.tier, m.depositCategory)}</div>
                    </div>

                    <div className="flex flex-col gap-1 min-w-0 text-xs">
                      {waHref(m.phone) ? (
                        <a
                          href={waHref(m.phone)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="self-start inline-flex items-center gap-1.5 text-emerald-700 font-bold hover:underline"
                          title={`Chat WhatsApp ${m.phone}`}
                        >
                          <WhatsAppIcon />
                          <span className="font-mono">{m.phone}</span>
                        </a>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                      <span className="text-[11px] font-bold text-slate-500 break-words">{m.homeBranch} · Terdaftar {m.registeredAt}</span>
                    </div>

                    <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 px-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider mb-0.5">Saldo Kartu</p>
                        <p className="font-black text-sm text-emerald-700">Rp {m.balance.toLocaleString('id-ID')}</p>
                        <p className="text-[10px] text-slate-400 font-medium">Terpakai: Rp {m.totalUsage.toLocaleString('id-ID')}</p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider mb-0.5">Total Top-Up</p>
                        <p className="font-black text-[#5f1340]">Rp {m.totalTopUp.toLocaleString('id-ID')}</p>
                      </div>
                      <div className="col-span-2 flex items-center justify-between gap-2 border-t border-slate-200/70 pt-2">
                        <span className="text-[9px] uppercase font-extrabold text-slate-400 tracking-wider">Masa Berlaku</span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="text-slate-700 font-bold text-[11px]">{m.expiryDate}</span>
                          <span className="text-[9px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full">Aktif</span>
                        </span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-[#e0e0e0]/60 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openMutationModal(m)}
                        className="px-3 py-2 bg-[#f8f8f8] hover:bg-[#e0e0e0] border border-[#e0e0e0] text-slate-700 font-bold rounded-xl text-[11px] transition-all flex items-center gap-1.5 cursor-pointer"
                      >
                        <History className="h-3.5 w-3.5 text-slate-500" />
                        <span>Mutasi</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openTopUpModal(m)}
                        className="px-3 py-2 bg-[#5f1340] hover:bg-[#4d0f33] text-white font-bold rounded-xl text-[11px] transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Top-Up</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-12 text-center text-slate-400">
              <Users className="h-10 w-10 mx-auto text-slate-300 mb-2" />
              <p className="font-bold text-xs text-[#313030]">Tidak ada data member yang sesuai</p>
              <p className="text-[11px] mt-0.5">Silakan sesuaikan filter cabang atau kata kunci pencarian</p>
            </div>
          )}
        </div>

        <div className="hidden lg:block overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#f8f8f8] text-slate-400 font-extrabold uppercase text-[10px] border-b border-[#e0e0e0]">
                <th className="py-3 px-4">Kartu & Pelanggan</th>
                <th className="py-3 px-4">Cabang Outlet</th>
                <th className="py-3 px-4 text-center">Paket Member</th>
                <th className="py-3 px-4 text-right">Saldo Kartu Aktif</th>
                <th className="py-3 px-4 text-right">Total Top-Up</th>
                <th className="py-3 px-4 text-center">Masa Berlaku</th>
                <th className="py-3 px-4 text-center">Aksi Transaksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e0e0e0]/70 font-semibold">
              {paginatedMembers.length > 0 ? (
                paginatedMembers.map(m => {
                  const place = customerPickLabel(m);
                  return (
                  <tr key={m.id} className="hover:bg-[#f8f8f8]/60 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-[#5f1340] to-[#7d1956] text-white font-black text-sm flex items-center justify-center shadow-xs shrink-0">
                          {m.name.charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <span className="font-black text-[#313030] block text-lg leading-tight">{formatName(m.name)}</span>
                          {place && (
                            <span className="text-sm font-bold text-[#5f1340] leading-snug block line-clamp-2 mt-1 max-w-[280px]">{place}</span>
                          )}
                          {waHref(m.phone) ? (
                            <a
                              href={waHref(m.phone)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 mt-1 text-xs text-emerald-700 hover:text-emerald-800 font-bold hover:underline"
                              title={`Chat WhatsApp ${m.phone}`}
                            >
                              <WhatsAppIcon />
                              <span>{m.phone}</span>
                            </a>
                          ) : (
                            <span className="block mt-1 text-xs text-slate-300">—</span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="text-slate-600 font-bold block">{m.homeBranch}</span>
                      <span className="text-[10px] text-slate-400">Terdaftar: {m.registeredAt}</span>
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      {renderMembershipBadge(m.membershipTier || m.tier, m.depositCategory)}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <span className="font-black text-sm text-emerald-700 block">
                        Rp {m.balance.toLocaleString('id-ID')}
                      </span>
                      <span className="text-[10px] text-slate-400 font-medium">Terpakai: Rp {m.totalUsage.toLocaleString('id-ID')}</span>
                    </td>
                    <td className="py-3.5 px-4 text-right font-black text-[#5f1340]">
                      Rp {m.totalTopUp.toLocaleString('id-ID')}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <span className="text-slate-700 font-bold text-[11px] block">{m.expiryDate}</span>
                      <span className="text-[9px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full inline-block mt-0.5">Aktif</span>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openTopUpModal(m)}
                          className="px-3 py-1.5 bg-[#5f1340] hover:bg-[#4d0f33] text-white font-bold rounded-xl text-[11px] transition-all flex items-center gap-1 cursor-pointer shadow-xs"
                          title="Isi Saldo Kartu Member"
                        >
                          <Plus className="h-3 w-3" />
                          <span>Top-Up</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openMutationModal(m)}
                          className="px-2.5 py-1.5 bg-[#f8f8f8] hover:bg-[#e0e0e0] border border-[#e0e0e0] text-slate-700 font-bold rounded-xl text-[11px] transition-all flex items-center gap-1 cursor-pointer"
                          title="Lihat Riwayat Mutasi Saldo"
                        >
                          <History className="h-3 w-3 text-slate-500" />
                          <span>Mutasi</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    <Users className="h-10 w-10 mx-auto text-slate-300 mb-2" />
                    <p className="font-bold text-xs text-[#313030]">Tidak ada data member yang sesuai</p>
                    <p className="text-[11px] mt-0.5">Silakan sesuaikan filter cabang atau kata kunci pencarian</p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {totalMemberPages > 1 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1 border-t border-[#e0e0e0] text-xs">
            <span className="text-slate-400 font-medium">
              Menampilkan <span className="text-[#313030] font-bold">{paginatedMembers.length}</span> dari{' '}
              <span className="text-[#313030] font-bold">{filteredMembers.length}</span> member
              <span className="text-slate-300 mx-1.5">·</span>
              Hal. {safeMemberPage}/{totalMemberPages}
            </span>
            <div className="flex items-center gap-1 justify-end flex-wrap">
              <button
                type="button"
                disabled={safeMemberPage === 1}
                onClick={() => setMemberPage((p) => Math.max(1, p - 1))}
                className="p-2 rounded-xl border border-[#e0e0e0] disabled:opacity-40 hover:bg-slate-100 transition-colors cursor-pointer"
                aria-label="Halaman sebelumnya"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              {pageWindow(safeMemberPage, totalMemberPages).map((pageNum, idx) =>
                pageNum === '…' ? (
                  <span key={`e${idx}`} className="w-8 h-8 flex items-center justify-center text-slate-400 font-bold select-none">
                    …
                  </span>
                ) : (
                  <button
                    key={pageNum}
                    type="button"
                    onClick={() => setMemberPage(pageNum)}
                    className={`min-w-8 h-8 px-2 rounded-xl font-bold text-xs transition-all cursor-pointer ${
                      safeMemberPage === pageNum
                        ? 'bg-[#5f1340] text-white shadow-xs'
                        : 'bg-[#f8f8f8] border border-[#e0e0e0] text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {pageNum}
                  </button>
                )
              )}
              <button
                type="button"
                disabled={safeMemberPage === totalMemberPages}
                onClick={() => setMemberPage((p) => Math.min(totalMemberPages, p + 1))}
                className="p-2 rounded-xl border border-[#e0e0e0] disabled:opacity-40 hover:bg-slate-100 transition-colors cursor-pointer"
                aria-label="Halaman berikutnya"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* MODAL: TOP-UP SALDO KARTU MEMBER */}
      {isTopUpModalOpen && selectedMember && (
        <div className="fixed inset-0 z-50 bg-[#313030]/75 backdrop-blur-xs flex justify-center items-center p-3 sm:p-6 overflow-y-auto">
          <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[calc(100vh-4rem)] sm:max-h-[85vh] my-auto animate-fade-in">
            <div className="p-4 sm:p-5 border-b border-[#e0e0e0] flex justify-between items-center bg-[#f8f8f8] shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-[#5f1340]/10 text-[#5f1340] rounded-xl">
                  <Wallet className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-[#313030]">Top-Up Saldo Kartu Member</h3>
                  <p className="text-[10px] text-slate-400">{selectedMember.cardNumber} &bull; {selectedMember.name}</p>
                </div>
              </div>
              <button type="button" onClick={() => setIsTopUpModalOpen(false)} className="p-1 text-slate-400 hover:text-[#313030]">
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleTopUpSubmit} className="p-5 flex flex-col gap-4 text-xs overflow-y-auto flex-1 custom-scrollbar">
              <div className="p-4 bg-gradient-to-r from-[#5f1340]/10 via-[#5f1340]/5 to-transparent border border-[#5f1340]/20 rounded-2xl flex justify-between items-center">
                <div>
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Saldo Saat Ini & Tier</span>
                  <span className="text-xs font-extrabold text-[#313030]">{selectedMember.name}</span>
                </div>
                <div className="text-right">
                  <span className="text-lg font-black text-[#5f1340] block">Rp {selectedMember.balance.toLocaleString('id-ID')}</span>
                  {renderMembershipBadge(selectedMember.membershipTier || selectedMember.tier, selectedMember.depositCategory)}
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">Pilih Paket Top-Up Membership</label>
                <select
                  value={selectedPackageId}
                  onChange={(e) => setSelectedPackageId(e.target.value)}
                  className="w-full px-3 py-2.5 bg-white border border-[#e0e0e0] rounded-xl text-xs font-bold text-[#313030] outline-none focus:border-[#5f1340] cursor-pointer"
                >
                  {membershipPackages.map((pkg) => (
                    <option key={pkg.id} value={pkg.id}>
                      {pkg.name} ({pkg.tier} — Rp {Number(pkg.top_up_amount).toLocaleString('id-ID')})
                    </option>
                  ))}
                </select>
              </div>

              {selectedPackage && (
                <div className="my-1">
                  <WaschenMemberCard
                    tier={selectedPackage.tier || 'Gold'}
                    memberName={selectedMember?.name ? formatName(selectedMember.name) : 'NAMA PELANGGAN'}
                    customerCode={selectedMember?.cardNumber || selectedMember?.customerCode || '2600604'}
                    topUpAmount={Number(selectedPackage.top_up_amount || 500000)}
                    validityDays={selectedPackage.validity_days || 180}
                  />
                </div>
              )}

              {selectedMember?.tier === 'Diamond' && selectedPackage?.tier === 'Gold' && (
                <div className="p-3 bg-cyan-50 border border-cyan-200 rounded-xl text-[11px] text-cyan-900 font-bold flex items-start gap-2">
                  <Gem className="h-4 w-4 text-cyan-600 shrink-0 mt-0.5" />
                  <span>Top-up Paket Gold Rp 500.000 akan menambah saldo deposit +Rp 500.000 & memperpanjang masa aktif. Status Tier pelanggan dipertahankan <strong>DIAMOND</strong> (Retensi Tier Tertinggi).</span>
                </div>
              )}

              {/* Cascading Payment Selector */}
              <div>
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
                  activeOutletName={activeOutletName}
                  outlets={outlets}
                  paymentMethods={paymentMethods}
                  selectedCustomer={selectedMember}
                  grandTotal={packagePrice || 500000}
                  hideMemberBalance
                />
              </div>

              <PaymentProofFields
                orderNo={`Top-Up ${selectedMember.cardNumber}`}
                file={paymentProofFile}
                onFile={setPaymentProofFile}
              />

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Nominal Dibayar *</label>
                  <span className="text-[10px] font-bold text-slate-400">
                    Tagihan: Rp {packagePrice.toLocaleString('id-ID')}
                  </span>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  value={paidAmount}
                  onChange={(e) => setPaidAmount(formatRupiah(e.target.value))}
                  placeholder="Contoh : 500.000"
                  className="w-full px-3 py-2.5 bg-white border border-[#e0e0e0] rounded-xl text-sm font-black outline-none focus:border-[#5f1340]"
                />
                <div className="flex flex-wrap gap-1.5">
                  {[packagePrice, packagePrice + 50000, packagePrice + 100000]
                    .filter((n, i, arr) => n > 0 && arr.indexOf(n) === i)
                    .map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setPaidAmount(formatRupiah(preset))}
                        className="px-2.5 py-1 rounded-lg text-[10px] font-black bg-white border border-[#e0e0e0] text-slate-600 hover:border-[#5f1340] hover:text-[#5f1340] cursor-pointer"
                      >
                        Rp {preset.toLocaleString('id-ID')}
                      </button>
                    ))}
                </div>

                {isUnderpaid && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-[11px] font-bold text-rose-700">
                    Nominal kurang Rp {(packagePrice - paidAmountNum).toLocaleString('id-ID')} dari harga paket.
                  </div>
                )}

                {excessAmount > 0 && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-2xl space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-amber-900 flex items-center gap-1.5">
                        <Coins className="h-3.5 w-3.5" />
                        Kelebihan Bayar
                      </span>
                      <span className="font-black text-amber-900">Rp {excessAmount.toLocaleString('id-ID')}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setOverpaymentAction('change')}
                        className={`py-2 rounded-xl text-[10px] font-black cursor-pointer ${
                          overpaymentAction === 'change' ? 'bg-amber-600 text-white' : 'bg-white text-amber-900 border border-amber-300'
                        }`}
                      >
                        Kembalian
                      </button>
                      <button
                        type="button"
                        onClick={() => setOverpaymentAction('deposit')}
                        className={`py-2 rounded-xl text-[10px] font-black cursor-pointer ${
                          overpaymentAction === 'deposit' ? 'bg-emerald-600 text-white' : 'bg-white text-emerald-800 border border-emerald-300'
                        }`}
                      >
                        Ke Saldo
                      </button>
                      <button
                        type="button"
                        onClick={() => setOverpaymentAction('refund')}
                        className={`py-2 rounded-xl text-[10px] font-black cursor-pointer ${
                          overpaymentAction === 'refund' ? 'bg-sky-600 text-white' : 'bg-white text-sky-800 border border-sky-300'
                        }`}
                      >
                        Refund
                      </button>
                    </div>
                    {overpaymentAction === 'deposit' && (
                      <p className="text-[10px] text-emerald-800 font-medium">
                        Kelebihan masuk saldo. Estimasi saldo baru: Rp {(
                          (selectedMember?.balance || 0)
                          + packagePrice
                          + packageBonus(selectedPackage)
                          + excessAmount
                        ).toLocaleString('id-ID')}
                      </p>
                    )}
                    {overpaymentAction === 'change' && (
                      <p className="text-[10px] text-amber-900 font-medium">
                        Kembalikan tunai Rp {excessAmount.toLocaleString('id-ID')}.
                      </p>
                    )}
                    {overpaymentAction === 'refund' && (
                      <p className="text-[10px] text-sky-800 font-medium">
                        Kelebihan dicatat menunggu refund (tidak masuk saldo).
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="p-4 border-t border-[#e0e0e0] bg-[#f8f8f8] flex gap-2 shrink-0 -mx-5 -mb-5 mt-2">
                <button
                  type="button"
                  onClick={() => setIsTopUpModalOpen(false)}
                  className="px-4 py-2.5 bg-white border border-[#e0e0e0] text-slate-700 font-bold rounded-xl text-xs cursor-pointer hover:bg-slate-100"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingTopUp || isUnderpaid || paidAmountNum <= 0 || !paymentProofFile}
                  className="flex-1 py-2.5 bg-[#5f1340] hover:bg-[#4d0f33] disabled:opacity-50 text-white font-black rounded-xl text-xs cursor-pointer flex items-center justify-center gap-1.5 shadow-md shadow-[#5f1340]/20"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{isSubmittingTopUp ? 'Memproses...' : 'Simpan & Tambah Saldo Member'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RIWAYAT MUTASI SALDO */}
      {isMutationModalOpen && selectedMember && (
        <div className="fixed inset-0 z-50 bg-[#313030]/60 backdrop-blur-xs flex justify-center items-center p-4">
          <div className="bg-white rounded-3xl border border-[#e0e0e0] w-full max-w-lg shadow-2xl overflow-hidden animate-fade-in">
            <div className="p-5 border-b border-[#e0e0e0] flex justify-between items-center bg-[#f8f8f8]">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-[#5f1340]/10 text-[#5f1340] rounded-xl">
                  <History className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-[#313030]">Riwayat Mutasi Saldo Kartu</h3>
                  <p className="text-[10px] text-slate-400">{selectedMember.cardNumber} &bull; {selectedMember.name}</p>
                </div>
              </div>
              <button type="button" onClick={() => setIsMutationModalOpen(false)} className="p-1 text-slate-400 hover:text-[#313030]">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 flex flex-col gap-4">
              <div className="p-4 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl flex justify-between items-center">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Saldo Aktif Saat Ini</span>
                  <span className="text-base font-black text-[#5f1340]">Rp {selectedMember.balance.toLocaleString('id-ID')}</span>
                </div>
                {renderMembershipBadge(selectedMember.membershipTier || selectedMember.tier, selectedMember.depositCategory)}
              </div>

              <div className="space-y-2.5 max-h-[50vh] overflow-y-auto pr-1">
                {isLoadingMutations ? (
                  <p className="text-center text-xs text-slate-400 py-6 flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" /> Memuat mutasi...
                  </p>
                ) : mutations.length > 0 ? (
                  mutations.map((mut) => {
                    const isCredit = isCreditMutation(mut.type);
                    const amount = Math.abs(parseFloat(mut.amount) || 0);
                    const proofUrl = mut.payment_proof_url;
                    const isPdfProof = /\.pdf($|\?)/i.test(proofUrl || '');
                    return (
                      <div key={mut.id} className="p-3 border border-[#e0e0e0] rounded-xl flex flex-col gap-2.5 text-xs hover:bg-[#f8f8f8] transition-colors">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <div className={`w-8 h-8 rounded-lg flex items-center justify-center font-black shrink-0 ${
                              isCredit ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                            }`}>
                              {isCredit ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownLeft className="h-4 w-4" />}
                            </div>
                            <div className="min-w-0">
                              <span className="font-bold text-[#313030] block break-words">{mut.notes || mut.type}</span>
                              <span className="text-[10px] text-slate-400 block">
                                {formatMutationDate(mut.created_at)}
                                {mut.payment_method ? ` · ${mut.payment_method}` : ''}
                              </span>
                            </div>
                          </div>
                          <span className={`font-black whitespace-nowrap ${isCredit ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {isCredit ? '+' : '-'} Rp {amount.toLocaleString('id-ID')}
                          </span>
                        </div>
                        {proofUrl && (
                          <ProofLink
                            url={proofUrl}
                            title="Bukti pembayaran"
                            className="ml-11 flex items-center gap-2.5 p-1.5 pr-3 bg-white border border-[#e0e0e0] rounded-lg hover:border-[#5f1340]/40 self-start cursor-pointer text-left"
                          >
                            {isPdfProof ? (
                              <div className="w-10 h-10 rounded-md bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                                <FileText className="h-5 w-5" />
                              </div>
                            ) : (
                              <img src={proofUrl} alt="Bukti pembayaran" className="w-10 h-10 rounded-md object-cover shrink-0" />
                            )}
                            <span className="text-[10px] font-bold text-[#5f1340]">Lihat Bukti Pembayaran</span>
                          </ProofLink>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <p className="text-center text-xs text-slate-400 py-6">Belum ada catatan mutasi transaksi</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
