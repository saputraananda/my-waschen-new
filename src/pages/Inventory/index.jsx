import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import HeaderNav from '../../components/HeaderNav';
import { useAppDialog } from '../../context/AppDialogContext.jsx';
import StockDashboard from './components/StockDashboard';
import InventoryLogs from './components/InventoryLogs';
import ServiceBomEditor from './components/ServiceBomEditor';
import IncomingGoods from './components/IncomingGoods';
import { Package, ClipboardList, Link2, Truck } from 'lucide-react';
import { getSocket } from '../../utils/socket.js';

export default function InventoryPage() {
  const navigate = useNavigate();
  const { showAlert } = useAppDialog();
  const [userProfile, setUserProfile] = useState(null);
  const [activeOutletName, setActiveOutletName] = useState(
    localStorage.getItem('activeOutletName') || 'Waschen Laundry'
  );
  const [activeOutletId, setActiveOutletId] = useState(
    localStorage.getItem('activeOutletId') || ''
  );
  const [outlets, setOutlets] = useState([]);
  const [activeTab, setActiveTab] = useState('stock');
  const [stockRows, setStockRows] = useState([]);
  const [stockMeta, setStockMeta] = useState({ total: 0, lowStockCount: 0 });
  const [logs, setLogs] = useState([]);
  const [items, setItems] = useState([]);
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [incomingPending, setIncomingPending] = useState(0);
  const ensuredOutletsRef = useRef(new Set()); // sinkronisasi baris stok cukup sekali per outlet per sesi halaman
  const stockSeqRef = useRef(0); // hanya respons stok terbaru yang boleh mengisi tabel

  useEffect(() => {
    document.title = 'Manajemen Inventory | Waschen Laundry';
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

    axios.get('/api/services')
      .then((res) => {
        if (res.data?.success) setServices(res.data.data || []);
      })
      .catch(() => {});
  }, [navigate]);

  const fetchStock = useCallback(async (outletId = activeOutletId, opts = {}) => {
    if (!outletId || outletId === 'Semua') {
      setStockRows([]);
      setStockMeta({ total: 0, lowStockCount: 0 });
      return;
    }
    const silent = opts?.silent === true;
    const seq = ++stockSeqRef.current;
    if (!silent) setLoading(true);
    try {
      if (!ensuredOutletsRef.current.has(String(outletId))) {
        await axios.post('/api/inventory/stock/ensure', { outletId: Number(outletId) })
          .then(() => ensuredOutletsRef.current.add(String(outletId)))
          .catch(() => {});
      }
      const res = await axios.get('/api/inventory/stock', {
        params: { outlet_id: outletId }
      });
      // Respons lama (outlet/tanggal sudah diganti) tidak boleh menimpa data yang lebih baru
      if (seq !== stockSeqRef.current) return;
      if (res.data?.success) {
        setStockRows(res.data.data || []);
        setStockMeta(res.data.meta || { total: 0, lowStockCount: 0 });
      }
    } catch (err) {
      if (seq !== stockSeqRef.current) return;
      console.error(err);
      if (!silent) {
        await showAlert({
          title: 'Gagal Muat Stok',
          message: err?.response?.data?.message || err.message,
          type: 'error'
        });
      }
    } finally {
      if (!silent && seq === stockSeqRef.current) setLoading(false);
    }
  }, [activeOutletId, showAlert]);

  const fetchLogs = useCallback(async (outletId = activeOutletId) => {
    try {
      const res = await axios.get('/api/inventory/logs', {
        params: {
          outlet_id: outletId && outletId !== 'Semua' ? outletId : undefined,
          limit: 150
        }
      });
      if (res.data?.success) setLogs(res.data.data || []);
    } catch (err) {
      console.error(err);
    }
  }, [activeOutletId]);

  const refreshStockQuiet = useCallback(async () => {
    const y = window.scrollY;
    await Promise.all([
      fetchStock(activeOutletId, { silent: true }),
      fetchLogs(activeOutletId)
    ]);
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [fetchStock, fetchLogs, activeOutletId]);

  const fetchItems = useCallback(async () => {
    try {
      const res = await axios.get('/api/inventory/items');
      if (res.data?.success) setItems(res.data.data || []);
    } catch (err) {
      console.error(err);
    }
  }, []);

  useEffect(() => {
    if (!activeOutletId) return;
    fetchStock(activeOutletId);
    fetchLogs(activeOutletId);
  }, [activeOutletId, fetchStock, fetchLogs]);

  // Badge Barang Masuk (kiriman Warehouse / petty cash yang belum di-Approve)
  const fetchPending = useCallback(() => {
    if (!activeOutletId || activeOutletId === 'Semua') { setIncomingPending(0); return; }
    axios.get('/api/inventory/incoming', { params: { outlet_id: activeOutletId, status: 'Dikirim' } })
      .then((res) => setIncomingPending(res.data?.pending || 0))
      .catch(() => {});
  }, [activeOutletId]);
  useEffect(() => { fetchPending(); }, [fetchPending]);

  // Realtime: stok / Barang Masuk berubah dari SuperApp, Waschen Mobile, atau layar POS lain
  useEffect(() => {
    if (!activeOutletId || activeOutletId === 'Semua') return undefined;
    const socket = getSocket();
    let timer = null;
    const onChange = (p) => {
      if (p?.outletId && String(p.outletId) !== String(activeOutletId)) return;
      clearTimeout(timer);
      timer = setTimeout(() => { refreshStockQuiet(); fetchPending(); }, 300);
    };
    socket.on('stock:updated', onChange);
    socket.on('petty-cash:updated', onChange);
    return () => {
      clearTimeout(timer);
      socket.off('stock:updated', onChange);
      socket.off('petty-cash:updated', onChange);
    };
  }, [activeOutletId, refreshStockQuiet, fetchPending]);

  useEffect(() => {
    if (activeTab === 'bom') fetchItems();
    if (activeTab === 'logs') fetchLogs(activeOutletId);
  }, [activeTab, fetchItems, fetchLogs, activeOutletId]);

  const tabs = [
    { id: 'stock', label: 'Stok Outlet', icon: Package },
    { id: 'incoming', label: 'Barang Masuk', icon: Truck, badge: incomingPending },
    { id: 'logs', label: 'Riwayat Mutasi', icon: ClipboardList },
    { id: 'bom', label: 'BOM Layanan', icon: Link2 }
  ];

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
        <div className="flex flex-col xl:flex-row xl:justify-between xl:items-center gap-4 bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-5 shadow-xs min-w-0">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-2xl font-black text-[#313030] tracking-tight flex items-center gap-2.5">
              <Package className="h-6 w-6 shrink-0 text-[#5f1340]" />
              <span>Manajemen Inventory</span>
            </h1>
          </div>

          <div className="flex items-center gap-1.5 bg-[#f8f8f8] border border-[#e0e0e0] p-1.5 rounded-2xl w-full xl:w-auto min-w-0">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex-1 xl:flex-none min-w-0 flex items-center justify-center gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-xl text-[11px] font-black transition-all cursor-pointer ${
                    activeTab === tab.id
                      ? 'bg-[#5f1340] text-white shadow-xs'
                      : 'text-slate-500 hover:text-[#313030]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                  {tab.badge > 0 && (
                    <span className={`shrink-0 rounded-full px-1.5 text-[10px] font-black ${
                      activeTab === tab.id ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-700'}`}>
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {activeTab === 'stock' && (
          <StockDashboard
            stockRows={stockRows}
            stockMeta={stockMeta}
            loading={loading}
            activeOutletId={activeOutletId}
            activeOutletName={activeOutletName}
            onRefresh={refreshStockQuiet}
          />
        )}

        {activeTab === 'incoming' && (
          <IncomingGoods
            activeOutletId={activeOutletId}
            activeOutletName={activeOutletName}
            onPendingChange={setIncomingPending}
            onReceived={refreshStockQuiet}
          />
        )}

        {activeTab === 'logs' && (
          <InventoryLogs logs={logs} onRefresh={() => fetchLogs(activeOutletId)} />
        )}

        {activeTab === 'bom' && (
          <ServiceBomEditor
            services={services}
            items={items}
          />
        )}
      </main>
    </div>
  );
}
