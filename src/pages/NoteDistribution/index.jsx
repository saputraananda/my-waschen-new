import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Share2, Building2, Send, Inbox, PackageCheck } from 'lucide-react';
import HeaderNav from '../../components/HeaderNav';
import { useRememberedState } from '../../hooks/usePageMemory.js';
import { getSocket } from '../../utils/socket.js';
import { distCfg, DIST_API } from './api.js';
import DistributeTab from './DistributeTab.jsx';
import ReceiveTab from './ReceiveTab.jsx';
import ReturnPanel from './ReturnPanel.jsx';

/**
 * Distribusi Nota — semua outlet boleh membagi item notanya ke outlet lain (dua arah):
 * tab Distribusi (kirim, batal sebelum diterima, konfirmasi temuan, bawa kembali ke outlet nota) & tab Terima (terima + QC Penerimaan).
 */
export default function NoteDistribution() {
  const navigate = useNavigate();
  const [activeOutletName, setActiveOutletName] = useState(localStorage.getItem('activeOutletName') || '');
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '');
  const [userProfile] = useState(() => ({
    fullName: localStorage.getItem('fullName') || 'Kasir Waschen',
    role: localStorage.getItem('companyId') === '1' ? 'Management Alora' : (localStorage.getItem('activeRole') || 'Staff Kasir')
  }));
  const [tab, setTab] = useRememberedState('distribusiNota.tab', 'kirim');
  // Outlet kerja = outlet di header (staf & Manajemen). Ganti outlet header → seluruh halaman ikut.
  const outletId = String(activeOutletId || '');
  const [counts, setCounts] = useState({ incoming: 0, confirm: 0, ready_return: 0 });
  const [refreshKey, setRefreshKey] = useState(0);
  const timerRef = useRef(null);

  useEffect(() => {
    document.title = 'Distribusi Nota | Waschen Laundry';
    if (!localStorage.getItem('token')) navigate('/login', { replace: true });
  }, [navigate]);

  const loadCounts = useCallback(() => {
    if (!outletId) return;
    axios.get(`${DIST_API}/counts`, distCfg(outletId))
      .then((res) => setCounts(res.data?.data || { incoming: 0, confirm: 0, ready_return: 0 }))
      .catch(() => {});
  }, [outletId]);

  useEffect(() => { loadCounts(); }, [loadCounts, refreshKey]);

  // Realtime:
  //  - transaction:updated (aksi POS: kirim / terima / batal / nota berubah) untuk outlet ini;
  //  - distribution:updated (Waschen Mobile: QC / packing / hold item terdistribusi);
  //  - cadangan: muat ulang tiap 30 detik saat tab terlihat, dan saat tab / HP dibuka lagi.
  useEffect(() => {
    if (!outletId) return undefined;
    const socket = getSocket();
    const bump = (delay = 1000) => {
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setRefreshKey((k) => k + 1), delay);
    };
    const onTxn = (payload = {}) => {
      if (payload.outletId != null && String(payload.outletId) !== outletId) return;
      bump();
    };
    const onDist = (payload = {}) => {
      const ids = (payload.outletIds || []).map(String);
      if (ids.length && !ids.includes(outletId)) return;
      bump();
    };
    const onVisible = () => { if (document.visibilityState === 'visible') bump(0); };
    const onReconnect = () => bump(0);
    socket.on('transaction:updated', onTxn);
    socket.on('distribution:updated', onDist);
    socket.on('connect', onReconnect);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    const poll = setInterval(() => { if (document.visibilityState === 'visible') bump(0); }, 30000);
    return () => {
      socket.off('transaction:updated', onTxn);
      socket.off('distribution:updated', onDist);
      socket.off('connect', onReconnect);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      clearInterval(poll);
      clearTimeout(timerRef.current);
    };
  }, [outletId]);

  const onChanged = useCallback(() => setRefreshKey((k) => k + 1), []);

  const TABS = [
    { key: 'kirim', label: 'Distribusi', short: 'Distribusi', icon: Send, badge: counts.confirm, badgeTitle: 'temuan menunggu konfirmasi' },
    { key: 'kembali', label: 'Siap Kembali', short: 'Kembali', icon: PackageCheck, badge: counts.ready_return || 0, badgeTitle: 'item selesai packing, siap dibawa ke outlet nota' },
    { key: 'terima', label: 'Terima', short: 'Terima', icon: Inbox, badge: counts.incoming, badgeTitle: 'item menunggu diterima' }
  ];

  return (
    <div className="min-h-screen bg-[#f8f8f8] text-[#313030] overflow-x-clip flex flex-col">
      <HeaderNav
        activeOutletName={activeOutletName}
        setActiveOutletName={setActiveOutletName}
        activeOutletId={activeOutletId}
        setActiveOutletId={setActiveOutletId}
        userProfile={userProfile}
      />
      <main className="max-w-[1500px] w-full min-w-0 mx-auto p-3 sm:p-6 flex-grow flex flex-col gap-4 sm:gap-5">
        <section className="bg-white border border-[#e9e9e9] rounded-3xl p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h1 className="flex items-center gap-2.5 min-w-0 text-lg sm:text-xl font-black">
              <span className="h-9 w-9 shrink-0 rounded-xl bg-[#5f1340]/10 text-[#5f1340] flex items-center justify-center">
                <Share2 className="h-[18px] w-[18px]" />
              </span>
              Distribusi Nota
            </h1>
            {activeOutletName && (
              <span className="inline-flex items-center gap-1.5 self-start sm:self-auto text-sm font-extrabold text-[#5f1340]">
                <Building2 className="h-4 w-4" /> {activeOutletName}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 sm:inline-flex rounded-2xl bg-[#f4f4f5] p-1 self-stretch sm:self-start">
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  aria-pressed={active}
                  className={`min-w-0 px-1.5 sm:px-6 py-2.5 rounded-xl text-[13px] sm:text-sm font-black cursor-pointer transition-all inline-flex items-center justify-center gap-1 sm:gap-2 whitespace-nowrap ${
                    active ? 'bg-[#5f1340] text-white shadow-sm' : 'text-slate-500 hover:text-[#5f1340]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0 hidden sm:block" />
                  <span className="sm:hidden truncate">{t.short}</span>
                  <span className="hidden sm:inline">{t.label}</span>
                  {t.badge > 0 && (
                    <span
                      title={`${t.badge} ${t.badgeTitle}`}
                      className={`shrink-0 min-w-[1.15rem] h-[1.15rem] sm:min-w-[1.4rem] sm:h-[1.4rem] px-1 sm:px-1.5 rounded-full text-[10px] sm:text-[11px] font-black flex items-center justify-center tabular-nums ${
                        active ? 'bg-white text-[#5f1340]' : 'bg-rose-600 text-white'
                      }`}
                    >
                      {t.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {!outletId ? (
          <section className="bg-white border border-[#e9e9e9] rounded-3xl p-8 text-center text-sm font-bold text-slate-500">
            Pilih outlet di header terlebih dahulu.
          </section>
        ) : tab === 'kembali' ? (
          <ReturnPanel key={`kembali-${outletId}`} outletId={outletId} refreshKey={refreshKey} onChanged={onChanged} />
        ) : tab === 'terima' ? (
          <ReceiveTab key={`terima-${outletId}`} outletId={outletId} refreshKey={refreshKey} onChanged={onChanged} />
        ) : (
          <DistributeTab key={`kirim-${outletId}`} outletId={outletId} refreshKey={refreshKey} onChanged={onChanged} />
        )}
      </main>
    </div>
  );
}
