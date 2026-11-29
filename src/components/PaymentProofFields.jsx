import React, { useState } from 'react';
import { Upload, Camera } from 'lucide-react';
import ProofFilePreview from './ProofFilePreview.jsx';
import QcCameraModal from './QcCameraModal.jsx';
import { buildQcPhotoLines, burnQcPhoto } from '../utils/qcPhotoStamp.js';
import { useAppDialog } from '../context/AppDialogContext.jsx';
import { paymentProofOptional } from '../utils/authSession.js';

const allowed = (file) => file?.type === 'application/pdf' || /^image\/(jpeg|png|webp)$/.test(file?.type || '');

/** Pilih file atau foto kamera untuk bukti bayar non-tunai (atau lampiran lain lewat `stage`). */
export default function PaymentProofFields({
  orderNo = 'Bukti Bayar',
  file,
  onFile,
  label: labelProp,
  stage = 'payment',
  cameraTitle = 'Ambil Foto Bukti Bayar'
}) {
  const { showAlert } = useAppDialog();
  const [open, setOpen] = useState(false);
  // Outlet Event: bukti bayar boleh menyusul
  const label = labelProp || `Upload Bukti Pembayaran ${paymentProofOptional() ? '(Boleh menyusul)' : '(Wajib)'}`;

  const accept = async (raw, stamped) => {
    if (!raw) return;
    if (!stamped && !allowed(raw)) {
      showAlert({
        title: 'File Tidak Didukung',
        message: 'Gunakan foto JPG, PNG, WEBP, atau PDF.',
        type: 'warning'
      });
      return;
    }
    try {
      onFile(stamped || raw.type === 'application/pdf'
        ? raw
        : await burnQcPhoto(raw, { orderNo, stage }));
    } catch {
      showAlert({ title: 'Foto tidak valid', message: 'Pilih foto jpeg, png, atau webp.', type: 'error' });
    }
  };

  return (
    <div>
      <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
        {label}
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col items-center justify-center w-full p-4 border-2 border-dashed border-[#e0e0e0] rounded-xl cursor-pointer hover:border-[#5f1340]/40">
          <Upload className="h-4 w-4 text-slate-400 mb-1" />
          <span className="text-[10px] font-bold text-slate-500 text-center">Pilih file foto/PDF</span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="hidden"
            onChange={(e) => {
              const next = e.target.files?.[0] || null;
              e.target.value = '';
              accept(next, false);
            }}
          />
        </label>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex flex-col items-center justify-center w-full p-4 border-2 border-dashed border-[#e0e0e0] rounded-xl cursor-pointer hover:border-[#5f1340]/40"
        >
          <Camera className="h-4 w-4 text-slate-400 mb-1" />
          <span className="text-[10px] font-bold text-slate-500 text-center">Ambil foto kamera</span>
        </button>
      </div>
      <ProofFilePreview file={file} onRemove={() => onFile(null)} />
      <QcCameraModal
        open={open}
        title={cameraTitle}
        buildOverlayLines={(date) => buildQcPhotoLines({ orderNo, stage, date })}
        onCapture={(next) => { setOpen(false); accept(next, true); }}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
