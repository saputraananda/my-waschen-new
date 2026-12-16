import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, ImageOff, X } from 'lucide-react';
import { ZoomStage } from './ImageZoom.jsx';

const isPdfUrl = (url) => /\.pdf(\?|#|$)/i.test(String(url || ''));

/**
 * Pengganti <a target="_blank"> untuk bukti/lampiran: gambar → lightbox (zoom), PDF → modal PDF.
 */
export function ProofLink({ url, title, className, children }) {
  const [open, setOpen] = useState(false);
  if (!url) return null;
  const pdf = isPdfUrl(url);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className} title={title}>
        {children}
      </button>
      {open && (pdf
        ? <PdfViewerModal src={url} title={title} onClose={() => setOpen(false)} />
        : <ImageLightbox src={url} alt={title} title={title} onClose={() => setOpen(false)} />)}
    </>
  );
}

/**
 * Pratinjau PDF dalam modal (iframe). Tombol "Buka di tab baru" sebagai cadangan —
 * beberapa browser HP hanya menampilkan halaman pertama PDF di iframe.
 */
export function PdfViewerModal({ src, title = 'Dokumen PDF', onClose }) {
  useEffect(() => {
    if (!src) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [src, onClose]);

  if (!src) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[300] bg-[#313030]/85 backdrop-blur-sm flex items-center justify-center px-3 sm:px-6"
      style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))', paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="relative max-w-5xl w-full h-full flex flex-col gap-2">
        <div className="w-full flex items-center justify-between gap-3 text-white">
          <span className="text-sm font-black truncate">{title}</span>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="h-11 px-3 rounded-xl bg-white/20 hover:bg-white/30 inline-flex items-center gap-1.5 text-xs font-black transition-colors"
            >
              <ExternalLink className="h-4 w-4" />
              <span className="hidden sm:inline">Buka di tab baru</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup"
              className="w-11 h-11 rounded-xl bg-white/20 hover:bg-white/30 grid place-items-center cursor-pointer transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <iframe title={title} src={src} className="w-full flex-1 min-h-0 bg-white rounded-2xl" />
      </div>
    </div>,
    document.body
  );
}

/**
 * Pratinjau gambar dalam modal (bukan tab baru). Portal ke body supaya tidak
 * terpotong modal induk; Esc / klik latar untuk menutup.
 */
export default function ImageLightbox({ src, alt = 'Gambar', title, onClose }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  useEffect(() => {
    if (!src) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [src, onClose]);

  if (!src) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[300] bg-[#313030]/85 backdrop-blur-sm flex items-center justify-center px-3 sm:px-6"
      // iPhone PWA (status bar transparan): tombol Tutup jangan tertutup notch
      style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))', paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="relative max-w-5xl w-full h-full flex flex-col items-center gap-2" data-zoom-viewer>
        <div className="w-full flex items-center justify-between gap-3 text-white">
          <span className="text-sm font-black truncate">{title || alt}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="w-11 h-11 rounded-xl bg-white/20 hover:bg-white/30 grid place-items-center shrink-0 cursor-pointer transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {failed ? (
          <div className="w-full max-w-sm rounded-2xl bg-white shadow-2xl px-6 py-10 flex flex-col items-center gap-2 text-center">
            <ImageOff className="h-8 w-8 text-slate-300" />
            <p className="text-sm font-black text-[#313030]">Gambar tidak dapat dimuat</p>
            <p className="text-xs font-medium text-slate-400">File bukti tidak ditemukan di server.</p>
          </div>
        ) : (
          // Bisa di-zoom: roda mouse / pinch / klik ganda / tombol + −
          <ZoomStage src={src} alt={alt} onError={() => setFailed(true)} />
        )}
      </div>
    </div>,
    document.body
  );
}
