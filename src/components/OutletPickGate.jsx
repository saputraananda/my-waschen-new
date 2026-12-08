import React, { useEffect, useState } from 'react';
import { Check, LogOut, Store } from 'lucide-react';
import { getOutletFlags, logoutSession } from '../utils/authSession.js';
import { formatEmployeeName } from '../utils/FormatName.js';

const mustPick = () =>
  Boolean(localStorage.getItem('token')) && localStorage.getItem('needsOutletPick') === '1';

function activeOutlets() {
  try {
    const list = JSON.parse(localStorage.getItem('outlets') || '[]');
    return (Array.isArray(list) ? list : []).filter((o) => {
      if (!o?.id) return false;
      const flags = getOutletFlags(o.id);
      return (flags ? flags.is_active : Number(o.is_active ?? 1)) === 1;
    });
  } catch {
    return [];
  }
}

/** "Waschen Laundry Raffles Hills" → "Raffles Hills" supaya nama besar & tidak patah di HP. */
const shortName = (o) => String(o?.full_name || o?.name || '').replace(/^waschen\s+laundry\s+/i, '').trim();

/** Layar wajib pilih outlet — tidak bisa ditutup / dilewati. */
function OutletPicker() {
  const [selectedId, setSelectedId] = useState('');
  const outlets = activeOutlets();
  const selected = outlets.find((o) => String(o.id) === selectedId);
  const name = formatEmployeeName(localStorage.getItem('fullName') || localStorage.getItem('username') || '');

  const confirm = () => {
    if (!selected) return;
    const outletName = selected.full_name || selected.name;
    localStorage.setItem('activeOutletId', String(selected.id));
    localStorage.setItem('activeOutletName', outletName);
    // Bukan Manajemen & tanpa role: outlet pilihan jadi outlet asal selama sesi ini
    if (localStorage.getItem('companyId') !== '1') {
      localStorage.setItem('homeOutletId', String(selected.id));
      localStorage.setItem('homeOutletName', outletName);
    }
    localStorage.removeItem('needsOutletPick');
    // Muat penuh supaya seluruh halaman & gerbang shift membaca outlet yang dipilih
    window.location.replace('/');
  };

  const logout = () => {
    logoutSession();
    window.location.replace('/login');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="outlet-pick-title"
      className="fixed inset-0 z-[300] flex flex-col bg-gradient-to-br from-[#6d1749] via-[#5f1340] to-[#2a0a1d] sm:items-center sm:justify-center sm:bg-slate-200 sm:bg-none sm:p-6 [@media(max-height:500px)]:!p-2"
    >
      {/* HP: layar penuh (kepala burgundy + lembar putih). Tablet/desktop: kartu di tengah. */}
      <div className="flex min-h-0 w-full flex-1 flex-col sm:max-h-full sm:max-w-xl sm:flex-none sm:overflow-hidden sm:rounded-3xl sm:bg-gradient-to-br sm:from-[#6d1749] sm:to-[#4a0f32] sm:shadow-2xl sm:ring-1 sm:ring-black/5">
        <header
          className="shrink-0 px-5 pb-5 text-white sm:px-6 sm:pb-5 [@media(max-height:620px)]:pb-3 [@media(max-height:500px)]:!pb-2"
          style={{ paddingTop: 'calc(min(1.1rem, 2.5vh) + env(safe-area-inset-top))' }}
        >
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-[13px] font-bold text-white/70">{name ? `Halo, ${name}` : 'Selamat datang'}</p>
            <button
              type="button"
              onClick={logout}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-black text-white/85 hover:bg-white/20"
            >
              <LogOut className="h-3.5 w-3.5" /> Keluar
            </button>
          </div>
          <h2 id="outlet-pick-title" className="mt-2 text-[22px] font-black leading-tight sm:text-2xl [@media(max-height:620px)]:mt-1.5 [@media(max-height:620px)]:text-lg">
            Kamu bertugas di outlet mana?
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-white/65 [@media(max-height:620px)]:hidden">
            Nota, shift, dan kas akan tercatat di outlet ini.
          </p>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-[28px] bg-[#f7f5f6] sm:rounded-none">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3.5 sm:px-5 [@media(max-height:620px)]:py-2.5">
            {outlets.length === 0 && (
              <p className="py-10 text-center text-sm text-slate-500">Daftar outlet tidak tersedia. Keluar lalu login ulang.</p>
            )}
            <div className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-2">
              {outlets.map((o) => {
                const on = String(o.id) === selectedId;
                const flags = getOutletFlags(o.id) || o;
                const tag = Number(flags.is_event) === 1 ? 'Event' : Number(flags.is_drop_point) === 1 ? 'Drop Point' : '';
                return (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setSelectedId(String(o.id))}
                    className={`flex min-h-[56px] w-full cursor-pointer items-center gap-3 rounded-2xl border-2 px-3 py-2.5 text-left transition active:scale-[0.99] [@media(max-height:620px)]:min-h-[48px] [@media(max-height:620px)]:py-1.5 ${
                      on
                        ? 'border-[#5f1340] bg-[#5f1340] text-white shadow-lg shadow-[#5f1340]/25'
                        : 'border-transparent bg-white text-[#313030] shadow-sm hover:border-[#5f1340]/30'
                    }`}
                  >
                    <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl [@media(max-height:620px)]:h-8 [@media(max-height:620px)]:w-8 ${on ? 'bg-white/15 text-white' : 'bg-[#5f1340]/[0.07] text-[#5f1340]'}`}>
                      <Store className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-base font-black leading-snug">{shortName(o)}</span>
                      {tag && (
                        <span className={`mt-0.5 inline-block rounded-full px-2 py-px text-[10px] font-black ${on ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-800'}`}>{tag}</span>
                      )}
                    </span>
                    <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${on ? 'border-white bg-white text-[#5f1340]' : 'border-slate-200'}`}>
                      {on && <Check className="h-4 w-4" strokeWidth={3.5} />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className="shrink-0 border-t border-slate-200/70 bg-white px-3.5 pt-3 sm:px-5"
            style={{ paddingBottom: 'calc(min(0.75rem, 1.6vh) + env(safe-area-inset-bottom))' }}
          >
            <button
              type="button"
              onClick={confirm}
              disabled={!selected}
              className="w-full cursor-pointer rounded-2xl bg-[#5f1340] px-4 py-3.5 text-[15px] font-black leading-snug text-white transition-colors hover:bg-[#4c0f33] disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 [@media(max-height:620px)]:py-2.5"
            >
              {selected ? `Masuk ke ${shortName(selected)}` : 'Pilih salah satu outlet'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Akun tanpa baris di mst_role My Waschen (mis. Manajemen) wajib memilih outlet setiap login.
 * Selama belum memilih, halaman POS tidak dimuat.
 */
export default function OutletPickGate({ children }) {
  const [pick, setPick] = useState(mustPick);

  useEffect(() => {
    const sync = () => setPick(mustPick());
    window.addEventListener('waschen:auth-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('waschen:auth-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return pick ? <OutletPicker /> : children;
}
