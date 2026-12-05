import React, { useState, useEffect, useRef, useMemo } from 'react';
import DateModeFilter from '../../components/DateModeFilter.jsx';
import { getCutoffMonthKey, getCutoffRangeForMonth, formatDateKeyId } from '../../utils/dateCutoffFilter.js';
import { useRememberedState } from '../../hooks/usePageMemory.js';
import { getSocket } from '../../utils/socket.js';
import { useNavigate, useLocation } from 'react-router-dom';
import axios from 'axios';
import { useNetworkRestored } from '../../hooks/useNetworkRestored.js';
import HeaderNav from '../../components/HeaderNav';
import DashboardPettyCash from './components/DashboardPettyCash';
import AddPettyCash from './components/AddPettyCash';
import { useAppDialog } from '../../context/AppDialogContext.jsx';
import { isHqUser } from '../../utils/authSession.js';
import {
  Wallet,
  Plus,
  BarChart3
} from 'lucide-react';

export const mapCashLogFromApi = (p) => ({
  id: p.id,
  type: p.type,
  category: p.category,
  amount: parseFloat(p.amount) || 0,
  // Uang Keluar: qty × harga satuan = amount (data lama: qty 1)
  qty: parseFloat(p.qty ?? 1) || 1,
  unitPrice: p.unit_price != null ? parseFloat(p.unit_price) || 0 : (parseFloat(p.amount) || 0),
  desc: p.description || 'Pencatatan kas',
  status: p.status || 'Disetujui',
  isPettyCash: Number(p.is_petty_cash ?? p.isPettyCash ?? 1) !== 0,
  receiptPhotoUrl: p.receipt_photo_url || null,
  rejectedReason: p.rejected_reason || null,
  requesterName: p.cashier_name || null,
  reviewerName: p.reviewer_name || null,
  date: new Date(p.transaction_date).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }),
  ts: new Date(p.transaction_date).getTime() || 0,
  createdBy: 'Staff Kasir'
});

export default function PettyCash() {
  const navigate = useNavigate();
  const location = useLocation();
  const { showAlert } = useAppDialog();
  const [userProfile, setUserProfile] = useState(null);
  const [activeOutletName, setActiveOutletName] = useState(localStorage.getItem('activeOutletName') || 'Waschen Laundry Raffles Hills');
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '');
  const [outlets, setOutlets] = useState([]);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [cashLogs, setCashLogs] = useState([]);
  const [initialPettyCashFloat, setInitialPettyCashFloat] = useState(0);
  const [currentBalance, setCurrentBalance] = useState(0);
  const [drawerMeta, setDrawerMeta] = useState({ approvedIn: 0, approvedOut: 0, pendingOut: 0 });
  const [pendingCount, setPendingCount] = useState(0);
  const isApprover = isHqUser();

  // Filter periode daftar (default Cutoff 26 → 25, sama seperti halaman lain)
  const [dateMode, setDateMode] = useRememberedState('pettyCash.dateMode', 'cutoff');
  const [cutoffMonth, setCutoffMonth] = useRememberedState('pettyCash.cutoffMonth', getCutoffMonthKey());
  const [rangeStart, setRangeStart] = useRememberedState('pettyCash.rangeStart', '');
  const [rangeEnd, setRangeEnd] = useRememberedState('pettyCash.rangeEnd', '');
  const period = useMemo(() => (
    dateMode === 'cutoff'
      ? getCutoffRangeForMonth(cutoffMonth)
      : { start: rangeStart, end: rangeEnd }
  ), [dateMode, cutoffMonth, rangeStart, rangeEnd]);
  const periodLabel = period.start || period.end
    ? `${period.start ? formatDateKeyId(period.start) : 'Awal'} – ${period.end ? formatDateKeyId(period.end) : 'Sekarang'}`
    : 'Semua tanggal';

  const showToast = (title, message, type = 'success') => {
    showAlert({ title, message, type });
  };

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('tab') === 'add' || location.state?.tab === 'add') {
      setActiveTab('add');
    }
  }, [location]);

  useEffect(() => {
    document.title = 'Petty Cash Laci Outlet | Waschen Laundry';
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
      .then(res => {
        if (res.data?.success && res.data.data?.length) {
          setOutlets(res.data.data);
        }
      })
      .catch(err => console.error('Gagal mengambil data outlet:', err));

    fetchPettyCash();
  }, [navigate]);

  useNetworkRestored(() => fetchPettyCash());

  const fetchPettyCash = async () => {
    try {
      const outletId = localStorage.getItem('activeOutletId') || activeOutletId;
      const params = {};
      if (outletId) params.outlet_id = outletId;
      if (period.start) params.start_date = period.start;
      if (period.end) params.end_date = period.end;
      const res = await axios.get('/api/petty-cash', { params });
      if (res.data?.success) {
        const floatVal = res.data.initialPettyCash ?? res.data.initialFloat;
        if (typeof floatVal === 'number') setInitialPettyCashFloat(floatVal);
        const logs = (res.data.data || []).map(mapCashLogFromApi);
        // Saldo laci dihitung server: Masuk & Keluar yang masih Pengajuan ikut dihitung;
        // Ditolak tidak dihitung → saldo otomatis kembali.
        const meta = res.data.meta || {};
        setDrawerMeta({
          approvedIn: Number(meta.approvedIn) || 0,
          pendingIn: Number(meta.pendingIn) || 0,
          approvedOut: Number(meta.approvedOut) || 0,
          pendingOut: Number(meta.pendingOut) || 0
        });
        setCurrentBalance(Number(res.data.currentBalance) || 0);
        setPendingCount(res.data.pendingCount || logs.filter((l) => l.status === 'Pengajuan').length);
        setCashLogs(logs);
      }
    } catch (err) {
      console.error('Gagal mengambil data kas kecil:', err);
    }
  };

  useEffect(() => {
    if (activeOutletId) fetchPettyCash();
  }, [activeOutletId]);

  // Ganti periode → muat ulang daftar
  const periodMounted = useRef(false);
  useEffect(() => {
    if (!periodMounted.current) { periodMounted.current = true; return; }
    fetchPettyCash();
  }, [period.start, period.end]);

  // Update otomatis: approve / tolak / edit / hapus (dari POS atau Alora SuperApp) → hitung ulang saldo laci.
  const fetchRef = useRef(fetchPettyCash);
  fetchRef.current = fetchPettyCash;
  useEffect(() => {
    const socket = getSocket();
    const onUpdated = (payload = {}) => {
      const current = localStorage.getItem('activeOutletId') || activeOutletId;
      if (payload.outletId != null && current && String(payload.outletId) !== String(current)) return;
      fetchRef.current();
    };
    socket.on('petty-cash:updated', onUpdated);
    return () => socket.off('petty-cash:updated', onUpdated);
  }, [activeOutletId]);

  const handleCashLogCreated = (newLog) => {
    setCashLogs(prev => [newLog, ...prev]);
    setPendingCount((c) => c + 1);
  };

  const scrollToTop = () => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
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
              <Wallet className="h-6 w-6 shrink-0 text-[#5f1340]" />
              <span className="min-w-0">Petty Cash</span>
            </h1>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 bg-[#f8f8f8] border border-[#e0e0e0] p-1.5 rounded-2xl w-full xl:w-auto min-w-0">
            <button
              type="button"
              onClick={() => { scrollToTop(); setActiveTab('dashboard'); }}
              className={`flex-1 xl:flex-none min-w-0 flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-5 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                activeTab === 'dashboard' ? 'bg-[#5f1340] text-white shadow-xs' : 'text-slate-500 hover:text-[#313030]'
              }`}
            >
              <BarChart3 className="h-4 w-4 shrink-0" />
              <span className="truncate">Dashboard Kas Laci</span>
            </button>
            <button
              type="button"
              onClick={() => { scrollToTop(); setActiveTab('add'); }}
              className={`flex-1 xl:flex-none min-w-0 flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-5 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                activeTab === 'add' ? 'bg-[#5f1340] text-white shadow-xs' : 'text-slate-500 hover:text-[#313030]'
              }`}
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span className="truncate">Ajukan Kas</span>
            </button>
          </div>
        </div>

        {activeTab === 'dashboard' && (
          <DashboardPettyCash
            cashLogs={cashLogs}
            initialPettyCashFloat={initialPettyCashFloat}
            currentBalance={currentBalance}
            drawerMeta={drawerMeta}
            pendingCount={pendingCount}
            activeOutletName={activeOutletName}
            isApprover={isApprover}
            onRefresh={fetchPettyCash}
            periodLabel={periodLabel}
            dateFilter={(
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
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
            )}
          />
        )}

        {activeTab === 'add' && (
          <AddPettyCash
            activeOutletId={activeOutletId}
            userProfile={userProfile}
            showToast={showToast}
            onCashLogCreated={(newLog) => {
              handleCashLogCreated(newLog);
              fetchPettyCash();
            }}
            onSwitchToDashboard={() => {
              setActiveTab('dashboard');
              fetchPettyCash();
            }}
          />
        )}
      </main>
    </div>
  );
}
