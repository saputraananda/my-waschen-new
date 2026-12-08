import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  CheckCircle2,
  Printer,
  Home,
  Plus,
  Receipt,
  User,
  CreditCard,
  Clock,
  MessageCircle,
  ClipboardCheck,
  Camera,
  Upload,
  Loader2
} from 'lucide-react';
import HeaderNav from '../../../components/HeaderNav';
import ThermalNota from '../../../components/ThermalNota.jsx';
import QcCameraModal from '../../../components/QcCameraModal.jsx';
import { buildQcPhotoLines, burnQcPhoto } from '../../../utils/qcPhotoStamp.js';
import { formatName, formatEmployeeName } from '../../../utils/FormatName.js';
import { useShift } from '../../../context/ShiftContext.jsx';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import { sendCustomerNotaWhatsApp, describeCustomerNotaWaResult } from '../../../utils/customerNotaWhatsApp.js';
import { paymentProofOptional } from '../../../utils/authSession.js';

const paymentBadge = (status) => {
  if (status === 'Lunas') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (status === 'DP') return 'bg-amber-50 text-amber-800 border-amber-200';
  return 'bg-rose-50 text-rose-700 border-rose-200';
};

export default function Complete() {
  const navigate = useNavigate();
  const location = useLocation();
  const { startOrderFlow } = useShift();
  const { showAlert } = useAppDialog();
  const receipt = location.state?.receipt;

  const [userProfile, setUserProfile] = useState(null);
  const [activeOutletName, setActiveOutletName] = useState(localStorage.getItem('activeOutletName') || 'Waschen Laundry Citra Gran');
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '2');
  const [outlets, setOutlets] = useState([]);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [sendingWa, setSendingWa] = useState(false);
  const [proofOpen, setProofOpen] = useState(false);
  const [proofBusy, setProofBusy] = useState(false);
  const [proofDone, setProofDone] = useState(false);

  useEffect(() => {
    document.title = 'Transaksi Berhasil | Waschen Laundry';
    const token = localStorage.getItem('token');
    if (!token) {
      navigate('/login', { replace: true });
      return;
    }
    if (!receipt) {
      navigate('/transaction', { replace: true });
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
  }, [receipt, navigate]);

  if (!receipt) return null;

  const ps = receipt.paymentStatus || 'Lunas';
  const cashierDisplay = formatEmployeeName(receipt.cashierFullName || receipt.cashierName, 'Frontliner');
  const isUnpaid = ps === 'Outstanding';
  const isDP = ps === 'DP';
  // Tunai (atau split yang ada bagian Tunai) → unggah foto nota bertanda tangan
  const isCash = !isUnpaid && (/^tunai$/i.test(String(receipt.paymentMethod || '').trim())
    || (Array.isArray(receipt.payments) && receipt.payments.some((p) => /^tunai$/i.test(String(p?.method || '').trim()))));

  const sendProof = async (file) => {
    if (!file || proofBusy) return;
    setProofBusy(true);
    try {
      const fd = new FormData();
      fd.append('proof', file);
      await axios.post(`/api/transactions/${encodeURIComponent(receipt.id)}/payment-proof`, fd, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
      });
      setProofDone(true);
    } catch (err) {
      showAlert({
        title: 'Gagal Upload',
        message: err.response?.data?.message || 'Gagal upload bukti pembayaran',
        type: 'error'
      });
    } finally {
      setProofBusy(false);
    }
  };

  const pickProof = async (file) => {
    if (!file) return;
    const ok = file.type === 'application/pdf' || /^image\/(jpeg|png|webp)$/.test(file.type);
    if (!ok) {
      showAlert({
        title: 'File Tidak Didukung',
        message: 'Gunakan foto JPG, PNG, WEBP, atau PDF.',
        type: 'warning'
      });
      return;
    }
    try {
      const stamped = file.type === 'application/pdf'
        ? file
        : await burnQcPhoto(file, { orderNo: receipt.id || 'Bukti Bayar', stage: 'payment' });
      await sendProof(stamped);
    } catch {
      showAlert({ title: 'Gagal Memproses Foto', message: 'Foto tidak bisa diproses.', type: 'error' });
    }
  };

  const handleKirimNotaWa = async () => {
    if (sendingWa) return;
    setSendingWa(true);
    try {
      const result = await sendCustomerNotaWhatsApp(receipt);
      const info = describeCustomerNotaWaResult(result);
      if (info) showAlert(info);
    } catch (err) {
      showAlert({
        title: 'Gagal Kirim Nota',
        message: err?.code === 'NO_PHONE'
          ? 'Nomor WhatsApp pelanggan kosong. Lengkapi data pelanggan dulu.'
          : (err?.message || 'Tidak bisa membuka WhatsApp'),
        type: 'error'
      });
    } finally {
      setSendingWa(false);
    }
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

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-2xl animate-fade-in">
          {/* Success hero */}
          <div className="text-center mb-6">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 shadow-inner">
              <CheckCircle2 className="h-9 w-9" />
            </div>
            <h1 className="text-xl font-black text-[#5f1340] uppercase tracking-wide">Transaksi Berhasil!</h1>
            <p className="text-sm text-slate-600 mt-2 font-medium whitespace-nowrap overflow-x-auto px-1">
              Terima Kasih <span className="font-black text-[#5f1340]">{cashierDisplay}</span>, tetap semangat gapai target yaa!
            </p>
            <p className="text-xs text-slate-400 mt-1.5 font-medium">
              Nota telah disimpan dan siap diproses.
            </p>
          </div>

          {/* Summary card */}
          <div className="bg-white border border-[#e0e0e0] rounded-3xl shadow-md overflow-hidden mb-5">
            <div className="h-1.5 w-full bg-gradient-to-r from-emerald-500 via-[#5f1340] to-emerald-400" />
            <div className="p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Receipt className="h-5 w-5 text-[#5f1340]" />
                  <span className="font-mono font-black text-lg text-[#5f1340]">{receipt.id}</span>
                </div>
                <span className={`px-3 py-1 rounded-xl border text-[10px] font-black ${
                  isUnpaid ? 'bg-rose-50 text-rose-700 border-rose-200' : paymentBadge(ps)
                }`}>
                  {isUnpaid ? 'Belum' : ps}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 bg-[#f8f8f8] rounded-xl border border-[#e0e0e0]">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <User className="h-3 w-3" /> Pelanggan
                  </span>
                  <p className="font-extrabold text-[#313030] mt-1">{formatName(receipt.customerName)}</p>
                  <p className="text-slate-500 font-medium">{receipt.customerPhone}</p>
                </div>
                <div className="p-3 bg-[#f8f8f8] rounded-xl border border-[#e0e0e0]">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <CreditCard className="h-3 w-3" /> Pembayaran
                  </span>
                  <p className="font-extrabold text-[#313030] mt-1">
                    Rp {(receipt.grandTotal || 0).toLocaleString('id-ID')}
                  </p>
                  <p className={`font-medium ${isUnpaid ? 'text-rose-600 font-black' : 'text-slate-500'}`}>
                    {isUnpaid
                      ? 'Belum'
                      : isDP
                        ? `DP • Rp ${(receipt.paidAmount || 0).toLocaleString('id-ID')}`
                        : `${receipt.paymentMethod}${receipt.paidAmount ? ` • Rp ${receipt.paidAmount.toLocaleString('id-ID')}` : ''}`}
                  </p>
                </div>
              </div>

              <div className="p-3 bg-[#5f1340]/5 border border-[#5f1340]/15 rounded-xl flex items-center gap-2 text-xs">
                <Clock className="h-4 w-4 text-[#5f1340] shrink-0" />
                <span className="text-slate-600 font-medium">
                  Estimasi selesai: <b className="text-[#313030]">{(() => {
                    const raw = receipt.estimatedCompletion;
                    if (!raw) return '-';
                    const d = new Date(raw);
                    return Number.isNaN(d.getTime())
                      ? raw
                      : d.toLocaleString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                  })()}</b>
                </span>
              </div>

              <div className="text-[10px] text-slate-400 font-medium text-center">
                {receipt.items?.length || 0} item • {receipt.branch} • {receipt.createdAt}
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setShowPrintModal(true)}
              className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-[#5f1340] to-[#7d1956] hover:from-[#4d0f33] hover:to-[#6a1549] text-white font-black text-sm shadow-lg shadow-[#5f1340]/25 flex items-center justify-center gap-2.5 cursor-pointer transition-all active:scale-98"
            >
              <Printer className="h-5 w-5" />
              <span>Cetak Struk Nota POS</span>
            </button>

            {isCash && (
              <div className="rounded-2xl border border-[#e0e0e0] bg-white p-4">
                <p className="text-[11px] font-black uppercase tracking-wider text-slate-500 mb-2">
                  Bukti Pembayaran Tunai {proofDone ? '' : paymentProofOptional() ? '(Boleh menyusul)' : '(Wajib)'}
                </p>
                {!proofDone && (
                  <p className="mb-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold leading-snug text-amber-800">
                    Yang difoto adalah <b>nota yang sudah ditandatangani oleh customer</b> sebagai bukti pembayaran tunai.
                  </p>
                )}
                {proofDone ? (
                  <p className="text-xs font-bold text-emerald-700 flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4" /> Bukti pembayaran tersimpan.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <label className={`flex flex-col items-center justify-center p-3 border-2 border-dashed border-[#e0e0e0] rounded-2xl cursor-pointer hover:border-[#5f1340]/40 ${proofBusy ? 'opacity-50 pointer-events-none' : ''}`}>
                      <Upload className="h-4 w-4 text-slate-400 mb-1" />
                      <span className="text-[11px] font-bold text-slate-500">Pilih file foto/PDF</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0] || null;
                          e.target.value = '';
                          pickProof(file);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={proofBusy}
                      onClick={() => setProofOpen(true)}
                      className="flex flex-col items-center justify-center p-3 border-2 border-dashed border-[#e0e0e0] rounded-2xl cursor-pointer hover:border-[#5f1340]/40 disabled:opacity-50"
                    >
                      {proofBusy ? <Loader2 className="h-4 w-4 text-slate-400 mb-1 animate-spin" /> : <Camera className="h-4 w-4 text-slate-400 mb-1" />}
                      <span className="text-[11px] font-bold text-slate-500">{proofBusy ? 'Mengunggah…' : 'Ambil foto kamera'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={handleKirimNotaWa}
              disabled={sendingWa || !receipt.customerPhone}
              className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-black text-sm shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2.5 cursor-pointer transition-all active:scale-98"
            >
              <MessageCircle className="h-5 w-5" />
              <span>{sendingWa ? 'Menyiapkan…' : 'Kirim Nota Ke Customer'}</span>
            </button>

            <button
              type="button"
              onClick={() => navigate(`/qc?order=${encodeURIComponent(receipt.id || '')}&tab=frontliner`)}
              className="w-full py-3.5 rounded-2xl bg-white border border-[#5f1340]/30 text-[#5f1340] font-black text-sm flex items-center justify-center gap-2.5 cursor-pointer"
            >
              <ClipboardCheck className="h-5 w-5" />
              <span>QC Item Ini</span>
            </button>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => startOrderFlow()}
                className="py-3 rounded-2xl bg-white border border-[#e0e0e0] hover:border-[#5f1340]/40 text-[#313030] font-black text-xs flex items-center justify-center gap-2 cursor-pointer transition-all"
              >
                <Plus className="h-4 w-4 text-[#5f1340]" />
                <span>Transaksi Baru</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/dashboard', { replace: true })}
                className="py-3 rounded-2xl bg-white border border-[#e0e0e0] hover:border-[#5f1340]/40 text-[#313030] font-black text-xs flex items-center justify-center gap-2 cursor-pointer transition-all"
              >
                <Home className="h-4 w-4 text-[#5f1340]" />
                <span>Beranda</span>
              </button>
            </div>
          </div>
        </div>
      </main>

      {showPrintModal && (
        <ThermalNota
          createdOrderReceipt={receipt}
          onClose={() => setShowPrintModal(false)}
        />
      )}

      {isCash && (
        <QcCameraModal
          open={proofOpen}
          title="Ambil Foto Bukti Bayar"
          buildOverlayLines={(date) => buildQcPhotoLines({
            orderNo: receipt.id || 'Bukti Bayar',
            stage: 'payment',
            date
          })}
          onCapture={(file) => {
            setProofOpen(false);
            sendProof(file);
          }}
          onClose={() => setProofOpen(false)}
        />
      )}
    </div>
  );
}
