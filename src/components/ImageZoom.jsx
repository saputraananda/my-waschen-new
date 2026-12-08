import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';

const MIN = 1;
const MAX = 8;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Isi penampil gambar yang bisa di-zoom: roda mouse / pinch dua jari / klik ganda / tombol + −,
 * geser saat diperbesar, putar 90°. Dipakai ImageLightbox dan ImageZoomRoot (global).
 */
export function ZoomStage({ src, alt = 'Gambar', onError, className = '' }) {
  const stageRef = useRef(null);
  const [view, setView] = useState({ s: 1, x: 0, y: 0, r: 0 });
  const pointers = useRef(new Map());
  const gesture = useRef(null);

  useEffect(() => { setView({ s: 1, x: 0, y: 0, r: 0 }); }, [src]);

  // Zoom ke skala s2 dengan titik layar (px, py) tetap di tempat
  const zoomAt = useCallback((s2, px, py) => {
    setView((v) => {
      const ns = clamp(s2, MIN, MAX);
      if (ns === MIN) return { ...v, s: 1, x: 0, y: 0 };
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || px == null) return { ...v, s: ns };
      const cx = px - (rect.left + rect.width / 2);
      const cy = py - (rect.top + rect.height / 2);
      const qx = (cx - v.x) / v.s;
      const qy = (cy - v.y) / v.s;
      return { ...v, s: ns, x: cx - qx * ns, y: cy - qy * ns };
    });
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    // Wheel non-passive supaya halaman di belakang tidak ikut menggulir
    const onWheel = (e) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0018);
      setView((v) => {
        const ns = clamp(v.s * factor, MIN, MAX);
        if (ns === MIN) return { ...v, s: 1, x: 0, y: 0 };
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - (rect.left + rect.width / 2);
        const cy = e.clientY - (rect.top + rect.height / 2);
        const qx = (cx - v.x) / v.s;
        const qy = (cy - v.y) / v.s;
        return { ...v, s: ns, x: cx - qx * ns, y: cy - qy * ns };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      gesture.current = {
        type: 'pinch',
        dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        start: view
      };
    } else if (pts.length === 1) {
      gesture.current = { type: 'pan', px: e.clientX, py: e.clientY, start: view };
    }
  };

  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (g.type === 'pinch' && pts.length >= 2) {
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const mx = (pts[0].x + pts[1].x) / 2;
      const my = (pts[0].y + pts[1].y) / 2;
      const rect = stageRef.current.getBoundingClientRect();
      const cx = mx - (rect.left + rect.width / 2);
      const cy = my - (rect.top + rect.height / 2);
      const st = g.start;
      const ns = clamp(st.s * (dist / (g.dist || 1)), MIN, MAX);
      const qx = (cx - st.x) / st.s;
      const qy = (cy - st.y) / st.s;
      setView(ns === MIN ? { ...st, s: 1, x: 0, y: 0 } : { ...st, s: ns, x: cx - qx * ns, y: cy - qy * ns });
    } else if (g.type === 'pan' && g.start.s > 1) {
      setView({ ...g.start, x: g.start.x + (e.clientX - g.px), y: g.start.y + (e.clientY - g.py) });
    }
  };

  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId);
    const pts = [...pointers.current.values()];
    // Sisa satu jari setelah pinch → lanjut geser dari posisi sekarang
    gesture.current = pts.length === 1 ? { type: 'pan', px: pts[0].x, py: pts[0].y, start: view } : null;
  };

  const onDoubleClick = (e) => {
    if (view.s > 1) setView((v) => ({ ...v, s: 1, x: 0, y: 0 }));
    else zoomAt(2.5, e.clientX, e.clientY);
  };

  const center = () => {
    const rect = stageRef.current?.getBoundingClientRect();
    return rect ? [rect.left + rect.width / 2, rect.top + rect.height / 2] : [null, null];
  };
  const btn = 'w-9 h-9 grid place-items-center rounded-xl text-white hover:bg-white/20 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-default';

  return (
    <div className={`relative flex min-h-0 w-full flex-1 flex-col ${className}`}>
      <div
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden select-none ${view.s > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
        style={{ touchAction: 'none' }}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          data-no-zoom
          onError={onError}
          className="max-h-full max-w-full object-contain rounded-xl bg-white shadow-2xl"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.s}) rotate(${view.r}deg)`,
            transition: gesture.current ? 'none' : 'transform 120ms ease-out',
            willChange: 'transform'
          }}
        />
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
        <div className="pointer-events-auto flex items-center gap-0.5 rounded-2xl bg-black/60 px-1.5 py-1 backdrop-blur">
          <button type="button" className={btn} aria-label="Perkecil" disabled={view.s <= MIN} onClick={() => zoomAt(view.s / 1.5, ...center())}>
            <ZoomOut className="h-5 w-5" />
          </button>
          <span className="w-12 text-center text-xs font-black tabular-nums text-white">{Math.round(view.s * 100)}%</span>
          <button type="button" className={btn} aria-label="Perbesar" disabled={view.s >= MAX} onClick={() => zoomAt(view.s * 1.5, ...center())}>
            <ZoomIn className="h-5 w-5" />
          </button>
          <span className="mx-1 h-5 w-px bg-white/25" />
          <button type="button" className={btn} aria-label="Putar" onClick={() => setView((v) => ({ ...v, r: (v.r + 90) % 360 }))}>
            <RotateCw className="h-5 w-5" />
          </button>
          <button type="button" className={btn} aria-label="Ukuran awal" disabled={view.s === 1 && view.r === 0} onClick={() => setView({ s: 1, x: 0, y: 0, r: 0 })}>
            <Maximize2 className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Penampil zoom layar penuh (di atas modal apa pun). */
export function ZoomViewer({ src, alt, title, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div
      data-zoom-viewer
      className="fixed inset-0 z-[10000] flex flex-col bg-black/90 px-2 sm:px-4"
      // iPhone PWA (status bar transparan): tombol Tutup jangan tertutup notch
      style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))', paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 pb-2 text-white">
        <span className="min-w-0 truncate text-sm font-black">{title || alt || 'Gambar'}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Tutup"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/20 hover:bg-white/30 cursor-pointer transition-colors"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <ZoomStage src={src} alt={alt} />
    </div>,
    document.body
  );
}

/** Gambar yang boleh dibuka zoom: cukup besar, berada di modal/pratinjau layar penuh, bukan logo/ikon. */
function isZoomable(img) {
  if (!(img instanceof HTMLImageElement)) return false;
  if (img.closest('[data-no-zoom],[data-zoom-viewer],header,nav,aside')) return false;
  const src = img.currentSrc || img.src || '';
  if (!src || /logo|icon|favicon|avatar/i.test(src)) return false;
  const r = img.getBoundingClientRect();
  if (r.width < 120 || r.height < 80) return false;
  // Harus di dalam lapisan fixed yang menutupi layar (modal / lightbox)
  for (let el = img.parentElement, i = 0; el && el !== document.body && i < 25; el = el.parentElement, i += 1) {
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') {
      const fr = el.getBoundingClientRect();
      return fr.width >= window.innerWidth * 0.85 && fr.height >= window.innerHeight * 0.85;
    }
  }
  return false;
}

/**
 * Pasang sekali di App: klik gambar besar di modal / pratinjau mana pun → penampil zoom.
 */
export default function ImageZoomRoot() {
  const [img, setImg] = useState(null);

  useEffect(() => {
    const onClick = (e) => {
      const t = e.target;
      if (!isZoomable(t)) return;
      e.preventDefault();
      e.stopPropagation();
      setImg({ src: t.currentSrc || t.src, alt: t.alt || '' });
    };
    const onOver = (e) => {
      const t = e.target;
      if (t instanceof HTMLImageElement && !t.dataset.zoomChecked) {
        t.dataset.zoomChecked = '1';
        if (isZoomable(t)) t.style.cursor = 'zoom-in';
      }
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('mouseover', onOver, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('mouseover', onOver, true);
    };
  }, []);

  if (!img) return null;
  return <ZoomViewer src={img.src} alt={img.alt} onClose={() => setImg(null)} />;
}
