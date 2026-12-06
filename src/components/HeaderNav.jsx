import React, { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import axios from 'axios';
import waschenLogo from '../assets/images/waschen.webp';
import { formatEmployeeName } from '../utils/FormatName.js';
import { logoutSession, getActiveEventOutlets, getOutletFlags } from '../utils/authSession.js';
import OutletSwitchModal from './OutletSwitchModal.jsx';
import { useShiftOptional } from '../context/ShiftContext.jsx';
import { usePWA } from '../context/PWAContext.jsx';
import {
  ChevronDown,
  LogOut,
  ArrowLeft,
  FileText,
  Download,
  Printer,
  RefreshCw
} from 'lucide-react';

export default function HeaderNav({
  activeOutletName,
  setActiveOutletName,
  activeOutletId,
  setActiveOutletId,
  outlets,
  userProfile,
  activeShift: activeShiftProp,
  onRequestCloseShift: onCloseProp,
  onBack
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [isProfileDropdownOpen, setIsProfileDropdownOpen] = useState(false);
  const shiftCtx = useShiftOptional();
  const activeShift = activeShiftProp ?? shiftCtx?.activeShift ?? shiftCtx?.outletShift;
  const onRequestCloseShift = onCloseProp ?? shiftCtx?.openCloseModal;
  const { promptInstall, isInstalled } = usePWA();

  // Outlet diubah admin (realtime): gambar ulang pilihan outlet. Staf yang sedang di outlet lain
  // (karyawan backup) yang sudah dinonaktifkan dikembalikan ke outlet asalnya.
  const [, setOutletEpoch] = useState(0);
  useEffect(() => {
    const onFlags = () => {
      setOutletEpoch((n) => n + 1);
      if (localStorage.getItem('companyId') === '1') return;
      const homeId = localStorage.getItem('homeOutletId');
      const activeId = localStorage.getItem('activeOutletId');
      if (!homeId || !activeId || String(activeId) === String(homeId)) return;
      if (getOutletFlags(activeId)?.is_active !== 0) return;
      const homeName = localStorage.getItem('homeOutletName') || 'Outlet Saya';
      localStorage.setItem('activeOutletId', homeId);
      localStorage.setItem('activeOutletName', homeName);
      if (setActiveOutletId) setActiveOutletId(homeId);
      if (setActiveOutletName) setActiveOutletName(homeName);
      if (shiftCtx?.setOutletId) shiftCtx.setOutletId(homeId);
      window.dispatchEvent(new Event('waschen:outlet-changed'));
      window.dispatchEvent(new Event('waschen:auth-changed'));
    };
    window.addEventListener('waschen:outlet-flags-changed', onFlags);
    return () => window.removeEventListener('waschen:outlet-flags-changed', onFlags);
  }, [setActiveOutletId, setActiveOutletName, shiftCtx]);

  // Pindah outlet wajib diverifikasi lewat modal dulu
  const [pendingOutlet, setPendingOutlet] = useState(null);
  const currentOutletId = String(activeOutletId || localStorage.getItem('activeOutletId') || '');
  const currentOutletName = activeOutletName || localStorage.getItem('activeOutletName') || 'Outlet saat ini';

  const applyOutletSwitch = (outlet) => {
    const selectedId = String(outlet.id);
    const outletName = outlet.full_name || outlet.name || 'Waschen Laundry Citra Gran';
    localStorage.setItem('activeOutletId', selectedId);
    localStorage.setItem('activeOutletName', outletName);
    if (setActiveOutletId) setActiveOutletId(selectedId);
    if (setActiveOutletName) setActiveOutletName(outletName);
    if (shiftCtx?.setOutletId) shiftCtx.setOutletId(selectedId);
    if (shiftCtx?.refreshShift) shiftCtx.refreshShift();
    window.dispatchEvent(new Event('waschen:outlet-changed'));
    // Hitung ulang gate shift (flag requires_shift outlet baru, dari localStorage 'outletFlags')
    window.dispatchEvent(new Event('waschen:auth-changed'));
  };

  const handleLogout = () => {
    logoutSession();
    window.dispatchEvent(new Event('waschen:auth-changed'));
    navigate('/login', { replace: true });
  };

  const isSubPage = location.pathname !== '/dashboard' && location.pathname !== '/';

  /** Parent page yang pasti — utamakan state.from (asal navigasi), hindari loncat history salah */
  const resolveBackPath = () => {
    const from = location.state?.from;
    if (typeof from === 'string' && from.startsWith('/') && from !== location.pathname) {
      return from;
    }

    const path = location.pathname;
    if (/^\/(riwayat|history)\/[^/]+/.test(path)) return '/riwayat';
    if (path === '/riwayat' || path === '/history') return '/dashboard';
    if (path.startsWith('/transaction')) return '/dashboard';
    if (
      path === '/customer' ||
      path === '/membership' ||
      path === '/services' ||
      path === '/petty-cash' ||
      path === '/daily-report' ||
      path === '/deposit-report' ||
      path === '/settings/printer'
    ) {
      return '/dashboard';
    }
    return null;
  };

  const handleBack = () => {
    // Halaman bertahap (mis. buat nota) mundur satu langkah dulu; return true = sudah ditangani
    if (typeof onBack === 'function' && onBack() === true) return;
    // Dibuka dari modal (mis. rincian kartu Dashboard): mundur lewat history agar modal & filternya
    // kembali seperti semula, bukan membuka halaman asal sebagai halaman baru.
    // Dibuka dari halaman lain di aplikasi (state.from, mis. Riwayat / Estimasi → rincian nota):
    // juga mundur lewat history supaya filter & posisi scroll halaman asal pulih (bukan halaman baru).
    const cameFrom = location.state?.from;
    if (
      (location.state?.backWithHistory || (typeof cameFrom === 'string' && cameFrom.startsWith('/') && cameFrom !== location.pathname))
      && location.key && location.key !== 'default'
      && (window.history.state?.idx ?? 1) > 0
    ) {
      navigate(-1);
      return;
    }
    const backPath = resolveBackPath();
    if (backPath) {
      navigate(backPath);
      return;
    }
    // Fallback: history browser hanya jika ada entry SPA sebelumnya
    if (location.key && location.key !== 'default') {
      navigate(-1);
      return;
    }
    navigate('/dashboard');
  };

  const [shiftTimes, setShiftTimes] = useState({
    1: { name: 'Shift Pagi', open: '08.00', close: '17.00' },
    2: { name: 'Shift Siang', open: '10.30', close: '20.00' }
  });

  useEffect(() => {
    let cancelled = false;
    axios.get('/api/masters/time-config', { timeout: 10000 })
      .then((res) => {
        const list = res.data?.data?.shifts || [];
        if (cancelled || !list.length) return;
        const map = {};
        list.forEach((s) => {
          const sn = Number(s.shift_number);
          const ot = String(s.open_time || '').slice(0, 5).replace(':', '.');
          const ct = String(s.close_time || '').slice(0, 5).replace(':', '.');
          map[sn] = { name: s.name || `Shift ${sn}`, open: ot, close: ct };
        });
        setShiftTimes((prev) => ({ ...prev, ...map }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Handover dihapus: satu shift per hari → jam buka Shift Pagi s/d jam tutup paling akhir
  const dayShiftLabel = (() => {
    const closes = Object.values(shiftTimes).map((t) => t.close).filter(Boolean).sort();
    return `Shift Hari Ini (${shiftTimes[1].open} - ${closes[closes.length - 1] || shiftTimes[1].close})`;
  })();

  const isManagement = localStorage.getItem('companyId') === '1';
  let outletOptions = Array.isArray(outlets) ? outlets : [];
  if (outletOptions.length === 0) {
    try {
      const saved = JSON.parse(localStorage.getItem('outlets') || '[]');
      if (Array.isArray(saved)) outletOptions = saved;
    } catch {
      outletOptions = [];
    }
  }

  // Staf (sejak 2026-12-06) bisa pilih outlet mana pun yang aktif, seperti Management — untuk karyawan backup.
  // Default tetap outlet asal (mst_role.outlet_id); outlet asal selalu di urutan pertama.
  const homeOutletId = localStorage.getItem('homeOutletId');
  if (!isManagement && homeOutletId) {
    const homeName = localStorage.getItem('homeOutletName') || 'Outlet Saya';
    const isActive = (o) => {
      const flag = o?.is_active !== undefined ? Number(o.is_active) : getOutletFlags(o?.id)?.is_active;
      return flag === undefined || flag === null || Number(flag) === 1;
    };
    const others = [...outletOptions, ...getActiveEventOutlets()]
      .filter((o) => String(o?.id) !== String(homeOutletId) && isActive(o));
    outletOptions = [{ id: homeOutletId, name: homeName, full_name: homeName }, ...others];
  }
  const isStaffSwitchable = !isManagement && Boolean(homeOutletId);
  // Satu outlet satu pilihan: outlet asal yang juga drop point (atau data login ganda) tidak tampil dobel
  {
    const seen = new Set();
    outletOptions = outletOptions.filter((o) => {
      const key = String(o?.id ?? '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  const shiftLabel = (() => {
    if (!activeShift) {
      if (shiftCtx?.mustGateShift && shiftCtx?.shiftChecked === false) {
        return 'Cek shift…';
      }
      const sn = localStorage.getItem('shiftNumber');
      if (sn === '2') {
        const t = shiftTimes[2];
        return `${t.name} (${t.open} - ${t.close})`;
      }
      if (sn === '1') return dayShiftLabel;
      return 'Belum Open Shift';
    }
    if (Number(activeShift.shift_number) === 2) {
      const t = shiftTimes[2];
      return `${t.name} (${t.open} - ${t.close})`;
    }
    return dayShiftLabel;
  })();

  return (
    // Jarak area status bar / poni HP (mis. Samsung): tanpa ini header bisa tertutup bagian atas layar
    <header className="relative z-30 bg-white border-b border-[#e0e0e0]/60 shadow-xs" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      {/* Top Bar */}
      <div className="px-3 sm:px-6 py-2.5 flex items-center justify-between gap-2 sm:gap-4">
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 flex-1">
          {isSubPage && (
            <button
              type="button"
              onClick={handleBack}
              className="flex items-center gap-1 px-2.5 py-1 sm:px-3 sm:py-1.5 bg-[#5f1340]/5 hover:bg-[#5f1340]/10 border border-[#5f1340]/20 rounded-xl text-[#5f1340] text-[11px] sm:text-xs font-black transition-all cursor-pointer shrink-0"
              title="Kembali"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden xs:inline">Kembali</span>
            </button>
          )}

          <img
            src={waschenLogo}
            alt="Waschen Laundry Logo"
            className="h-7 sm:h-9 md:h-10 w-auto object-contain transition-transform hover:scale-105 cursor-pointer shrink-0"
            onClick={() => navigate('/dashboard')}
          />
          <div className="h-4 sm:h-5 w-[1px] bg-[#e0e0e0] shrink-0 hidden xs:block" />

          {/* Management: pilih outlet yang diaudit. Staf: pilih outlet kerja (karyawan backup), default outlet asal. */}
          {(isManagement && outletOptions.length > 0) || (isStaffSwitchable && outletOptions.length > 1) ? (
            <div className="relative min-w-0 flex-1 max-w-[220px] sm:max-w-[280px]">
              <select
                aria-label={isStaffSwitchable ? 'Pilih outlet kerja' : 'Pilih outlet untuk diaudit'}
                title={isStaffSwitchable ? 'Pilih outlet kerja' : 'Pilih outlet untuk diaudit'}
                value={String(activeOutletId || localStorage.getItem('activeOutletId') || '')}
                onChange={(e) => {
                  // Select terkontrol: nilai belum berubah sampai pindah outlet dikonfirmasi di modal
                  const selectedId = e.target.value;
                  const outlet = outletOptions.find(o => String(o.id) === String(selectedId));
                  if (!outlet || String(selectedId) === String(currentOutletId)) return;
                  setPendingOutlet(outlet);
                }}
                className="w-full bg-[#f8f8f8] hover:bg-white border border-[#e0e0e0] hover:border-[#5f1340]/40 rounded-xl pl-2.5 pr-7 py-1.5 text-xs md:text-sm font-extrabold text-[#313030] outline-none cursor-pointer appearance-none transition-colors truncate"
              >
                {outletOptions.map(o => (
                  <option key={o.id} value={String(o.id)}>
                    {o.full_name || o.name}
                  </option>
                ))}
              </select>
              <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-[#5f1340]">
                <ChevronDown className="h-3.5 w-3.5" />
              </div>
            </div>
          ) : (
            <span className="text-xs md:text-sm font-extrabold text-[#313030] tracking-tight truncate block max-w-[7.5rem] sm:max-w-[11rem] xl:max-w-none min-w-0">
              {(activeOutletName && activeOutletName !== 'Outlet Waschen')
                ? activeOutletName
                : (localStorage.getItem('activeOutletName') && localStorage.getItem('activeOutletName') !== 'Outlet Waschen')
                  ? localStorage.getItem('activeOutletName')
                  : 'Waschen Laundry Citra Gran'}
            </span>
          )}
        </div>

        {/* Shift Details & Profile Dropdown */}
        <div className="flex items-center gap-2 sm:gap-4 text-xs font-bold text-slate-600 shrink-0">
          <button
            type="button"
            onClick={() => window.location.reload()}
            title="Muat ulang halaman"
            className="px-2.5 py-1.5 sm:px-3 sm:py-2 bg-white border border-[#e0e0e0] hover:border-[#5f1340]/40 text-[#313030] font-bold text-[11px] sm:text-xs rounded-xl transition-all flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#5f1340]" />
            <span>Refresh</span>
          </button>

          <div className="text-left leading-tight hidden md:block pr-2">
            <span className="text-[11px] font-bold text-[#313030] block">{shiftLabel}</span>
          </div>

          {userProfile && (
            <div className="relative pl-2 sm:pl-3 border-l border-[#e0e0e0]">
              <button
                onClick={() => setIsProfileDropdownOpen(!isProfileDropdownOpen)}
                className="flex items-center gap-1.5 sm:gap-2 text-left focus:outline-none cursor-pointer group"
              >
                <div className="relative">
                  <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-gradient-to-tr from-[#5f1340]/10 to-[#5f1340]/30 border border-[#5f1340]/20 flex items-center justify-center text-[#5f1340] text-xs font-bold overflow-hidden shadow-xs group-hover:scale-105 transition-all duration-200">
                    <img
                      src={`https://ui-avatars.com/api/?name=${encodeURIComponent(formatEmployeeName(userProfile.fullName))}&background=5f1340&color=fff`}
                      alt={formatEmployeeName(userProfile.fullName)}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <span className="absolute bottom-0 right-0 w-2 h-2 bg-emerald-500 rounded-full border border-white" />
                </div>
                <div className="hidden md:block leading-tight">
                  <span className="text-[11px] font-extrabold text-[#313030] block">{formatEmployeeName(userProfile.fullName)}</span>
                  <span className="text-[9px] text-[#5f1340] font-black uppercase tracking-wider block mt-0.5">{userProfile.role || 'Staff Kasir'}</span>
                </div>
                <ChevronDown className={`h-3 w-3 text-slate-400 transition-transform duration-200 ${isProfileDropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {isProfileDropdownOpen && (
                <>
                  <div className="fixed inset-0 z-20 cursor-default" onClick={() => setIsProfileDropdownOpen(false)} />
                  <div className="absolute right-0 mt-2 w-48 bg-white border border-[#e0e0e0] rounded-2xl shadow-xl py-2 z-30 animate-fade-in text-xs font-semibold text-slate-700">
                    <div className="px-4 py-2 border-b border-slate-100 md:hidden">
                      <span className="block font-black text-slate-700">{formatEmployeeName(userProfile.fullName)}</span>
                      <span className="block text-[9px] text-[#5f1340] font-black uppercase tracking-wider mt-0.5">{userProfile.role || 'Staff Kasir'}</span>
                    </div>
                    <div className="px-4 py-1.5 text-[9px] text-slate-400 uppercase font-black tracking-wider">
                      Opsi Akun
                    </div>
                    <button
                      onClick={() => {
                        setIsProfileDropdownOpen(false);
                        navigate('/daily-report');
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-[#5f1340]/5 text-[#313030] flex items-center gap-2 font-bold cursor-pointer transition-colors"
                    >
                      <FileText className="h-4 w-4 text-[#5f1340]" />
                      <span>Daily Report</span>
                    </button>
                    <button
                      onClick={() => {
                        setIsProfileDropdownOpen(false);
                        promptInstall();
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-[#5f1340]/5 text-[#313030] flex items-center justify-between font-bold cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-2">
                        <Download className="h-4 w-4 text-[#5f1340]" />
                        <span>{isInstalled ? 'Aplikasi Terinstall' : 'Download Aplikasi'}</span>
                      </div>
                      {isInstalled && (
                        <span className="text-[9px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full font-black">
                          Aktif
                        </span>
                      )}
                    </button>
                    <button
                      onClick={() => {
                        setIsProfileDropdownOpen(false);
                        navigate('/settings/printer');
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-[#5f1340]/5 text-[#313030] flex items-center gap-2 font-bold cursor-pointer transition-colors"
                    >
                      <Printer className="h-4 w-4 text-[#5f1340]" />
                      <span>Setting Printer</span>
                    </button>
                    <button
                      onClick={handleLogout}
                      className="w-full text-left px-4 py-2 hover:bg-rose-50 text-rose-600 flex items-center gap-2 font-bold cursor-pointer transition-colors"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>Keluar Aplikasi</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {pendingOutlet && (() => {
        const flags = getOutletFlags(pendingOutlet.id);
        return (
          <OutletSwitchModal
            from={{ name: currentOutletName }}
            to={{
              name: pendingOutlet.full_name || pendingOutlet.name,
              requiresShift: flags ? flags.requires_shift === 1 : Number(pendingOutlet.requires_shift ?? 1) === 1,
              isEvent: (flags ? flags.is_event : Number(pendingOutlet.is_event)) === 1
            }}
            hasOpenShift={Boolean(shiftCtx?.activeShift)}
            onCancel={() => setPendingOutlet(null)}
            onConfirm={() => {
              const target = pendingOutlet;
              setPendingOutlet(null);
              applyOutletSwitch(target);
            }}
          />
        );
      })()}
    </header>
  );
}
