import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/**
 * State halaman yang DIINGAT per entri riwayat browser (location.key) di sessionStorage.
 * Buka rincian nota lalu tekan kembali → entri yang sama → filter / tab / halaman pulih.
 * Membuka halaman lewat menu (entri baru) → nilai awal biasa.
 */
const PREFIX = 'pageMemory:';

function readMemory(key) {
  try {
    const raw = sessionStorage.getItem(PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeMemory(key, data) {
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify(data));
  } catch {
    // penuh / diblokir: abaikan (halaman tetap jalan tanpa memori)
  }
}

/** Satu nilai yang diingat. `name` unik per halaman/komponen. */
export function useRememberedState(name, initialValue) {
  const { key } = useLocation();
  const memKey = `${key}:${name}`;
  const [value, setValue] = useState(() => {
    const saved = readMemory(memKey);
    if (saved && Object.prototype.hasOwnProperty.call(saved, 'v')) return saved.v;
    return typeof initialValue === 'function' ? initialValue() : initialValue;
  });
  useEffect(() => { writeMemory(memKey, { v: value }); }, [memKey, value]);
  return [value, setValue];
}

/** True bila halaman ini dibuka lewat tombol kembali/maju (bukan navigasi baru). */
export function useIsHistoryReturn() {
  const type = useNavigationType();
  const ref = useRef(type === 'POP');
  return ref.current;
}

/* ───────────── posisi scroll per entri riwayat (dipakai ScrollToTop) ───────────── */

const SCROLL_PREFIX = 'pageScroll:';

export function saveScroll(key, top) {
  try { sessionStorage.setItem(SCROLL_PREFIX + key, String(Math.max(0, Math.round(top)))); } catch { /* abaikan */ }
}

export function readScroll(key) {
  try { return Number(sessionStorage.getItem(SCROLL_PREFIX + key)) || 0; } catch { return 0; }
}
