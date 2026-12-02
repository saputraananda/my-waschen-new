import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import axios from 'axios';
import { useNetworkRestored } from '../../hooks/useNetworkRestored.js';
import HeaderNav from '../../components/HeaderNav';
import ListMember from './components/ListMember';
import AddMember from './components/AddMember';
import DepositRequest from './components/DepositRequest';
import DepositHistory from './components/DepositHistory';
import { useAppDialog } from '../../context/AppDialogContext.jsx';
import {
  CreditCard,
  Users,
  Plus,
  Wallet,
  History
} from 'lucide-react';

export const mapMemberFromApi = (c, kind = 'member') => {
  // Pelanggan deposit (bukan member): tanpa tier & masa berlaku
  if (kind === 'deposit') {
    const totalIn = parseFloat(c.deposit_total_in) || 0;
    const bal = parseFloat(c.deposit_balance) || 0;
    return {
      id: c.customer_code || `CUS-${c.id}`,
      cardNumber: c.customer_code || `CUS-${c.id}`,
      dbId: c.id,
      kind: 'deposit',
      name: c.name,
      phone: c.phone,
      street: c.address || '',
      block: c.block || '',
      houseNumber: c.house_number || '',
      homeBranch: c.home_branch || '',
      spendingTier: c.tier || 'Reguler',
      tier: 'Deposit',
      membershipTier: null,
      depositCategory: c.deposit_category || 'Saldo lama',
      balance: bal,
      totalTopUp: totalIn,
      totalUsage: Math.max(0, totalIn - bal),
      registeredAt: c.deposit_last_at
        ? new Date(c.deposit_last_at).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
        : '-',
      expiryDate: 'Tanpa batas',
      status: 'Deposit'
    };
  }
  const expiry = c.membership_end_date
    ? new Date(c.membership_end_date)
    : (() => {
        const d = new Date(c.created_at || Date.now());
        d.setDate(d.getDate() + 180);
        return d;
      })();

  return {
    id: c.customer_code || `MBR-${String(c.id).padStart(3, '0')}`,
    cardNumber: c.customer_code || `MBR-${String(c.id).padStart(3, '0')}`,
    dbId: c.id,
    name: c.name,
    phone: c.phone,
    street: c.address || '',
    block: c.block || '',
    houseNumber: c.house_number || '',
    homeBranch: c.home_branch || 'Waschen Laundry Citra Gran',
    spendingTier: c.tier || 'Reguler',
    tier: c.membership_tier || 'Gold',
    membershipTier: c.membership_tier || null,
    balance: parseFloat(c.deposit_balance) || 0,
    totalTopUp: parseFloat(c.membership_top_up_amount) || parseFloat(c.deposit_balance) || 0,
    totalUsage: Math.max(0, (parseFloat(c.membership_top_up_amount) || parseFloat(c.deposit_balance) || 0) - (parseFloat(c.deposit_balance) || 0)),
    registeredAt: c.membership_start_date
      ? new Date(c.membership_start_date).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
      : new Date(c.created_at || Date.now()).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
    expiryDate: expiry.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
    status: c.membership_status === 'Active' ? 'Aktif' : (c.membership_status || 'Aktif'),
    kind: 'member'
  };
};

export default function Membership() {
  const navigate = useNavigate();
  const location = useLocation();
  const { showAlert } = useAppDialog();
  const [userProfile, setUserProfile] = useState(null);
  const [activeOutletName, setActiveOutletName] = useState(localStorage.getItem('activeOutletName') || 'Waschen Laundry Raffles Hills');
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '');
  const [outlets, setOutlets] = useState([]);
  const [activeTab, setActiveTab] = useState('catalog');
  const [members, setMembers] = useState([]);

  const showToast = (title, message, type = 'success') => {
    showAlert({ title, message, type });
  };

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('tab') === 'add' || location.state?.tab === 'add') {
      setActiveTab('add');
    } else if (params.get('tab') === 'deposit' || location.state?.tab === 'deposit') {
      setActiveTab('deposit');
    } else if (params.get('tab') === 'history' || location.state?.tab === 'history') {
      setActiveTab('history');
    }
  }, [location]);

  useEffect(() => {
    document.title = 'Data Membership & Kartu Saldo | Waschen Laundry';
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
    if (savedOutlet) {
      setActiveOutletName(savedOutlet);
    }

    axios.get('/api/masters/outlets')
      .then(res => {
        if (res.data && res.data.success && res.data.data.length > 0) {
          setOutlets(res.data.data);
        }
      })
      .catch(err => console.error('Gagal mengambil data outlet:', err));

    fetchMembers();
  }, [navigate]);

  useNetworkRestored(() => fetchMembers());

  const fetchMembers = async () => {
    try {
      // Member + pelanggan deposit (bukan member) — dipisah lewat filter Member / Deposit
      const [res, dep] = await Promise.all([
        axios.get('/api/customers', { params: { has_membership: '1' } }),
        axios.get('/api/customers', { params: { deposit_only: '1' } }).catch(() => null)
      ]);
      if (res.data && res.data.success) {
        setMembers([
          ...(res.data.data || []).map((c) => mapMemberFromApi(c, 'member')),
          ...((dep?.data?.success && dep.data.data) || []).map((c) => mapMemberFromApi(c, 'deposit'))
        ]);
      }
    } catch (err) {
      console.error('Gagal mengambil data member:', err);
    }
  };

  const scrollToTop = () => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
  };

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

      <main className="max-w-[1500px] w-full min-w-0 mx-auto p-4 sm:p-6 flex-grow flex flex-col gap-6">
        <div className="flex flex-col xl:flex-row xl:justify-between xl:items-center gap-4 bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-5 shadow-xs min-w-0">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-2xl font-black text-[#313030] tracking-tight flex items-center gap-2.5">
              <CreditCard className="h-6 w-6 shrink-0 text-[#5f1340]" />
              <span className="min-w-0">Member Waschen</span>
            </h1>
          </div>

          <div className="grid grid-cols-4 gap-1 sm:gap-1.5 bg-[#f8f8f8] border border-[#e0e0e0] p-1 sm:p-1.5 rounded-2xl w-full xl:w-auto min-w-0">
            {[
              ['catalog', Users, 'Daftar Member', 'Daftar'],
              ['add', Plus, 'Tambah Member', 'Member'],
              ['deposit', Wallet, 'Ajukan Deposit', 'Deposit'],
              ['history', History, 'Riwayat Pengajuan', 'Riwayat']
            ].map(([key, Icon, label, short]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  scrollToTop();
                  setActiveTab(key);
                }}
                className={`min-w-0 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 px-2 sm:px-5 py-2 sm:py-2.5 rounded-xl text-[11px] sm:text-xs font-black transition-all cursor-pointer ${
                  activeTab === key
                    ? 'bg-[#5f1340] text-white shadow-xs'
                    : 'text-slate-500 hover:text-[#313030] hover:bg-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="sm:hidden leading-none">{short}</span>
                <span className="hidden sm:inline whitespace-nowrap">{label}</span>
              </button>
            ))}
          </div>
        </div>

        {activeTab === 'catalog' && (
          <ListMember
            members={members}
            setMembers={setMembers}
            outlets={outlets}
            activeOutletName={activeOutletName}
            showToast={showToast}
          />
        )}

        {activeTab === 'add' && (
          <AddMember
            outlets={outlets}
            activeOutletName={activeOutletName}
            showToast={showToast}
            onMemberRegistered={fetchMembers}
            onSwitchToCatalog={() => setActiveTab('catalog')}
          />
        )}

        {activeTab === 'deposit' && <DepositRequest showToast={showToast} />}

        {activeTab === 'history' && <DepositHistory />}
      </main>
    </div>
  );
}
