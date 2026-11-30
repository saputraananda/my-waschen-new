import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { readScroll, saveScroll } from '../hooks/usePageMemory.js';

/**
 * Posisi scroll antar halaman:
 * - Navigasi baru (klik menu / buka nota) → mulai dari atas.
 * - Tombol kembali / maju (POP) → kembali ke posisi scroll terakhir di halaman itu.
 *   Data halaman dimuat async, jadi pemulihan dicoba ulang sampai isi cukup tinggi (maks ±6 detik)
 *   dan dibatalkan begitu pengguna menggulir sendiri.
 */
export default function ScrollToTop() {
  const { pathname, search, hash, key } = useLocation();
  const navType = useNavigationType();
  const keyRef = useRef(key);
  keyRef.current = key;
  const prevPathRef = useRef(pathname);

  // Catat posisi scroll halaman yang sedang tampil (per entri riwayat)
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        saveScroll(keyRef.current, window.scrollY || document.documentElement.scrollTop || 0);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    const samePath = prevPathRef.current === pathname;
    prevPathRef.current = pathname;
    // Kembali / maju → pulihkan posisi sebelumnya
    if (navType === 'POP') {
      const target = readScroll(key);
      if (target <= 0) return undefined;
      let cancelled = false;
      let tries = 0;
      let timer = 0;
      const stop = () => { cancelled = true; };
      const tick = () => {
        if (cancelled) return;
        const max = document.documentElement.scrollHeight - window.innerHeight;
        window.scrollTo({ top: Math.min(target, Math.max(0, max)), left: 0, behavior: 'instant' });
        tries += 1;
        if (max >= target || tries > 60) return;
        timer = setTimeout(tick, 100);
      };
      timer = setTimeout(tick, 0);
      const opts = { passive: true };
      window.addEventListener('wheel', stop, opts);
      window.addEventListener('touchstart', stop, opts);
      window.addEventListener('keydown', stop);
      return () => {
        cancelled = true;
        clearTimeout(timer);
        window.removeEventListener('wheel', stop, opts);
        window.removeEventListener('touchstart', stop, opts);
        window.removeEventListener('keydown', stop);
      };
    }

    // REPLACE = halaman yang sama memperbarui state-nya (mis. simpan modal sebelum buka nota):
    // jangan geser apa pun, cukup bawa posisi scroll ke key entri yang baru.
    if (navType === 'REPLACE' && samePath) {
      saveScroll(key, window.scrollY || document.documentElement.scrollTop || 0);
      return undefined;
    }

    // Navigasi baru → ke atas (window + kontainer scroll halaman, bukan isi modal)
    const doScrollTop = () => {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      if (document.documentElement) {
        document.documentElement.scrollTop = 0;
        document.documentElement.scrollLeft = 0;
      }
      if (document.body) {
        document.body.scrollTop = 0;
        document.body.scrollLeft = 0;
      }
      const scrollables = document.querySelectorAll('.overflow-y-auto, .overflow-auto, main, #root');
      scrollables.forEach((el) => {
        if (el.closest('[data-stat-modal-scroll]')) return;
        if (el.scrollTop > 0 || el.scrollLeft > 0) {
          el.scrollTop = 0;
          el.scrollLeft = 0;
        }
      });
    };

    doScrollTop();
    const timer1 = setTimeout(doScrollTop, 0);
    const timer2 = setTimeout(doScrollTop, 50);
    const timer3 = setTimeout(doScrollTop, 150);
    return () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
      clearTimeout(timer3);
    };
  }, [pathname, search, hash, key, navType]);

  return null;
}
