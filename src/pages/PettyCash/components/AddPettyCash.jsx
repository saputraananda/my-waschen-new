import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { formatRupiah, parseRupiah } from '../../../utils/FormatRupiah.js';
import { formatEmployeeName } from '../../../utils/FormatName.js';
import { RotateCcw, Save, Paperclip, X } from 'lucide-react';

/** Tanggal hari ini (zona waktu perangkat) dalam format YYYY-MM-DD untuk <input type="date">. */
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const getDefaultForm = (categoryId = '') => ({
  type: 'Keluar',
  categoryId,
  // Item turunan kategori (Warehouse Management System) — wajib bila kategori punya item
  itemId: '',
  amount: '',
  // Uang Keluar: harga satuan × qty = total
  unitPrice: '',
  qty: '1',
  desc: '',
  isPettyCash: true,
  transactionDate: todayStr()
});

export default function AddPettyCash({
  activeOutletId,
  userProfile,
  showToast,
  onCashLogCreated,
  onSwitchToDashboard
}) {
  const [categories, setCategories] = useState([]);
  const [logForm, setLogForm] = useState(getDefaultForm);
  const [evidenceFile, setEvidenceFile] = useState(null);
  const [evidencePreview, setEvidencePreview] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isKeluar = logForm.type !== 'Masuk';
  // Qty: bilangan bulat, boleh koma (mis. 1,5 liter)
  const qtyNum = Number(String(logForm.qty || '').replace(',', '.'));
  const unitPriceNum = parseRupiah(logForm.unitPrice);
  const qtyValid = Number.isFinite(qtyNum) && qtyNum > 0;
  const numAmount = isKeluar
    ? (qtyValid && unitPriceNum > 0 ? Math.round(Math.round(qtyNum * 100) / 100 * unitPriceNum) : 0)
    : parseRupiah(logForm.amount);
  const selectedCategory = categories.find(c => String(c.id) === String(logForm.categoryId));
  const categoryItems = isKeluar ? (selectedCategory?.items || []) : [];
  const selectedItem = categoryItems.find((it) => String(it.id) === String(logForm.itemId));

  useEffect(() => {
    axios.get('/api/masters/petty-cash-categories')
      .then((res) => {
        if (res.data?.success && res.data.data?.length) {
          const list = res.data.data;
          setCategories(list);
          const firstOut = list.find((c) => c.flow_type === 'Keluar') || list[0];
          setLogForm((prev) => ({ ...prev, categoryId: firstOut?.id || '' }));
        }
      })
      .catch((err) => console.error('Gagal memuat kategori petty cash:', err));
  }, []);

  // Kas Masuk tanpa pilihan kategori (Modal Kembalian dihapus dari form); kembali ke Kas Keluar
  // pastikan kategori yang terpilih memang kategori pengeluaran.
  useEffect(() => {
    if (!categories.length || logForm.type === 'Masuk') return;
    const current = categories.find(c => String(c.id) === String(logForm.categoryId));
    const keluar = categories.find(c => c.flow_type === 'Keluar');
    if ((!current || current.flow_type === 'Masuk') && keluar) {
      setLogForm(prev => ({ ...prev, categoryId: keluar.id }));
    }
  }, [logForm.type, categories]);

  const isKasMasuk = logForm.type === 'Masuk';

  useEffect(() => () => {
    if (evidencePreview) URL.revokeObjectURL(evidencePreview);
  }, [evidencePreview]);

  const visibleCategories = categories.filter((cat) => {
    if (logForm.type === 'Masuk') return cat.flow_type === 'Masuk';
    return cat.flow_type === 'Keluar';
  });

  const handleEvidenceChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (evidencePreview) URL.revokeObjectURL(evidencePreview);
    setEvidenceFile(file);
    setEvidencePreview(file.type.startsWith('image/') ? URL.createObjectURL(file) : null);
  };

  const clearEvidence = () => {
    if (evidencePreview) URL.revokeObjectURL(evidencePreview);
    setEvidenceFile(null);
    setEvidencePreview(null);
  };

  const handleSaveCashLog = async (e) => {
    e.preventDefault();
    if (!isKasMasuk && !logForm.categoryId) {
      showToast('Kategori Belum Dipilih', 'Pilih kategori pengeluaran.', 'error');
      return;
    }
    if (categoryItems.length && !selectedItem) {
      showToast('Item Belum Dipilih', 'Pilih barang yang dibeli.', 'error');
      return;
    }
    if (isKeluar && (!unitPriceNum || unitPriceNum <= 0)) {
      showToast('Harga Satuan Belum Diisi', 'Isi harga satuan dengan benar.', 'error');
      return;
    }
    if (isKeluar && !qtyValid) {
      showToast('Qty Tidak Valid', 'Qty harus lebih dari 0 (boleh koma, mis. 1,5).', 'error');
      return;
    }
    if (numAmount <= 0) {
      showToast('Nominal Tidak Valid', 'Nominal harus diisi dengan benar!', 'error');
      return;
    }
    if (logForm.transactionDate && logForm.transactionDate > todayStr()) {
      showToast('Tanggal Tidak Valid', 'Tanggal transaksi tidak boleh melebihi hari ini.', 'error');
      return;
    }

    setIsSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('outletId', String(parseInt(activeOutletId, 10) || 2));
      fd.append('cashierEmployeeId', String(parseInt(localStorage.getItem('employeeId'), 10) || 167));
      const shiftId = localStorage.getItem('activeShiftId');
      if (shiftId) fd.append('shiftId', shiftId);
      fd.append('type', logForm.type);
      fd.append('category', isKasMasuk ? 'Kas Masuk' : (selectedCategory?.label || selectedCategory?.name || ''));
      if (!isKasMasuk && selectedCategory?.id) fd.append('categoryId', String(selectedCategory.id));
      if (selectedItem) fd.append('itemId', String(selectedItem.id));
      fd.append('amount', String(numAmount));
      if (isKeluar) {
        fd.append('unitPrice', String(unitPriceNum));
        fd.append('qty', String(Math.round(qtyNum * 100) / 100));
      }
      fd.append('description', logForm.desc || 'Pengajuan kas outlet');
      fd.append('isPettyCash', logForm.isPettyCash ? '1' : '0');
      fd.append('transactionDate', logForm.transactionDate || todayStr());
      if (evidenceFile) fd.append('evidence', evidenceFile);

      const res = await axios.post('/api/petty-cash', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      if (res.data?.success) {
        const created = res.data.data;
        onCashLogCreated({
          id: created.id,
          type: created.type,
          category: created.category,
          amount: parseFloat(created.amount) || numAmount,
          desc: created.description || 'Pengajuan kas outlet',
          status: created.status || 'Pengajuan',
          isPettyCash: Number(created.is_petty_cash ?? created.isPettyCash ?? 1) !== 0,
          receiptPhotoUrl: created.receipt_photo_url || null,
          date: logForm.transactionDate && logForm.transactionDate !== todayStr() && created.transaction_date
            ? new Date(created.transaction_date).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })
            : 'Baru saja',
          createdBy: formatEmployeeName(userProfile?.fullName, 'Staff Kasir')
        });
        showToast('Pengajuan Terkirim', res.data.message || 'Menunggu persetujuan.');
        const firstOut = categories.find((c) => c.flow_type === 'Keluar');
        setLogForm(getDefaultForm(firstOut?.id || ''));
        clearEvidence();
        setTimeout(() => onSwitchToDashboard(), 800);
      }
    } catch (err) {
      console.error('Gagal mengajukan kas kecil:', err);
      showToast('Gagal Ajukan', err.response?.data?.message || err.message, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSaveCashLog} className="flex flex-col gap-6 bg-white border border-[#e0e0e0] rounded-3xl p-6 shadow-xs w-full">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[#e0e0e0] pb-4 gap-3">
        <div>
          <h2 className="text-lg font-black text-[#313030]">Ajukan Transaksi Kas Laci</h2>
          <p className="text-xs text-slate-400">Saldo kas laci langsung berubah saat dicatat; jika ditolak admin, saldo kembali</p>
        </div>

        <button
          type="button"
          onClick={() => onSwitchToDashboard()}
          className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold rounded-xl text-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          Kembali ke Dashboard
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="flex flex-col gap-5">
          <div className="p-5 border border-[#e0e0e0] rounded-2xl bg-[#f8f8f8]/50 flex flex-col gap-4">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">1. Tipe Transaksi</span>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setLogForm({ ...logForm, type: 'Keluar' })}
                className={`py-3 px-3 rounded-2xl text-xs font-black transition-all cursor-pointer border-2 ${
                  logForm.type === 'Keluar'
                    ? 'border-rose-500 bg-rose-50 text-rose-700 shadow-xs'
                    : 'border-[#e0e0e0] bg-white text-slate-500 hover:border-rose-200'
                }`}
              >
                Uang Keluar
              </button>
              <button
                type="button"
                onClick={() => setLogForm({ ...logForm, type: 'Masuk' })}
                className={`py-3 px-3 rounded-2xl text-xs font-black transition-all cursor-pointer border-2 ${
                  logForm.type === 'Masuk'
                    ? 'border-emerald-500 bg-emerald-50 text-emerald-700 shadow-xs'
                    : 'border-[#e0e0e0] bg-white text-slate-500 hover:border-emerald-200'
                }`}
              >
                Uang Masuk
              </button>
            </div>
          </div>

          <div className="p-5 border border-[#e0e0e0] rounded-2xl bg-[#f8f8f8]/50 flex flex-col gap-4">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">
              2. {logForm.type === 'Masuk' ? 'Asal Dana' : 'Sumber Dana'}
            </span>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setLogForm({ ...logForm, isPettyCash: true })}
                className={`py-3 px-3 rounded-2xl text-xs font-black transition-all cursor-pointer border-2 ${
                  logForm.isPettyCash
                    ? 'border-[#5f1340] bg-[#5f1340]/5 text-[#5f1340] shadow-xs'
                    : 'border-[#e0e0e0] bg-white text-slate-500 hover:border-[#5f1340]/30'
                }`}
              >
                Petty Cash
              </button>
              <button
                type="button"
                onClick={() => setLogForm({ ...logForm, isPettyCash: false })}
                className={`py-3 px-3 rounded-2xl text-xs font-black transition-all cursor-pointer border-2 ${
                  !logForm.isPettyCash
                    ? 'border-amber-500 bg-amber-50 text-amber-800 shadow-xs'
                    : 'border-[#e0e0e0] bg-white text-slate-500 hover:border-amber-200'
                }`}
              >
                Central Cash
              </button>
            </div>
            <p className="text-[11px] text-slate-500 font-medium leading-relaxed">
              {logForm.type === 'Masuk'
                ? (logForm.isPettyCash
                  ? 'Uang masuk dari petty cash. Saldo kas laci langsung bertambah (kembali jika ditolak).'
                  : 'Uang masuk dari Central Cash (Tim Management). Saldo kas laci langsung bertambah (kembali jika ditolak).')
                : (logForm.isPettyCash
                  ? 'Pakai uang kas laci. Saldo kas laci langsung berkurang (kembali jika ditolak).'
                  : 'Pakai uang Central Cash, bukan kas laci. Tetap butuh approval admin, saldo kas laci tidak berubah.')}
            </p>
          </div>

          {!isKasMasuk && (
          <div className="p-5 border border-[#e0e0e0] rounded-2xl bg-[#f8f8f8]/50 flex flex-col gap-4">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">3. Kategori</span>
            {visibleCategories.length === 0 ? (
              <p className="text-xs text-slate-400 font-medium">Tidak ada kategori untuk tipe ini.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[280px] overflow-y-auto pr-1">
                {visibleCategories.map(cat => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setLogForm({ ...logForm, categoryId: cat.id, itemId: '' })}
                    className={`p-3 rounded-xl text-left transition-all cursor-pointer border ${
                      String(logForm.categoryId) === String(cat.id)
                        ? 'border-[#5f1340] bg-[#5f1340]/5 shadow-xs'
                        : 'border-[#e0e0e0] bg-white hover:border-[#5f1340]/30'
                    }`}
                  >
                    <span className="text-xs font-black text-[#313030] block leading-snug">{cat.label}</span>
                    {cat.items?.length > 0 && (
                      <span className="text-[10px] font-bold text-slate-400">{cat.items.length} item barang</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {categoryItems.length > 0 && (
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-bold text-slate-500">Item yang dibeli *</span>
                <select
                  value={logForm.itemId}
                  onChange={(e) => setLogForm({ ...logForm, itemId: e.target.value })}
                  className="w-full px-3 py-3 border border-[#e0e0e0] rounded-xl bg-white text-sm font-bold text-[#313030] outline-none focus:border-[#5f1340]"
                >
                  <option value="">Pilih item</option>
                  {categoryItems.map((it) => (
                    <option key={it.id} value={it.id}>{it.name}{it.unit ? ` (${it.unit})` : ''}</option>
                  ))}
                </select>
                <span className="text-[10px] font-semibold text-slate-400">
                  Qty diisi dalam satuan item. Setelah disetujui, barang masuk ke Inventory → Barang Masuk untuk dikonfirmasi.
                </span>
              </label>
            )}
          </div>
          )}

          <div className="p-5 border border-[#e0e0e0] rounded-2xl bg-[#f8f8f8]/50 flex flex-col gap-4">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">
              {4 - (isKasMasuk ? 1 : 0)}. {isKeluar ? 'Harga & Qty' : 'Nominal'}
            </span>
            {isKeluar ? (
              <>
                <div className="grid grid-cols-[1fr_96px] gap-2">
                  <label className="min-w-0">
                    <span className="text-[10px] font-bold text-slate-500 block mb-1">Harga Satuan</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      placeholder="Contoh : 23.000"
                      value={logForm.unitPrice}
                      onChange={(e) => setLogForm({ ...logForm, unitPrice: formatRupiah(e.target.value) })}
                      className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white font-black text-lg text-[#5f1340] outline-none focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340]"
                    />
                  </label>
                  <label className="min-w-0">
                    <span className="text-[10px] font-bold text-slate-500 block mb-1">Qty{selectedItem?.unit ? ` (${selectedItem.unit})` : ''}</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      placeholder="1"
                      value={logForm.qty}
                      onChange={(e) => setLogForm({ ...logForm, qty: e.target.value.replace(/[^0-9.,]/g, '').slice(0, 7) })}
                      className="w-full px-3 py-3 border border-[#e0e0e0] rounded-xl bg-white font-black text-lg text-[#5f1340] text-center outline-none focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340]"
                    />
                  </label>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#5f1340]/15 bg-white px-4 py-3">
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Harga Total</span>
                    <span className="text-[11px] font-semibold text-slate-400 tabular-nums">
                      {qtyValid ? String(Math.round(qtyNum * 100) / 100).replace('.', ',') : '–'} × Rp {unitPriceNum ? unitPriceNum.toLocaleString('id-ID') : '0'}
                    </span>
                  </div>
                  <span className="text-xl font-black text-[#5f1340] tabular-nums whitespace-nowrap">
                    Rp {numAmount.toLocaleString('id-ID')}
                  </span>
                </div>
              </>
            ) : (
              <>
                <input
                  type="text"
                  required
                  placeholder="Contoh : 25.000"
                  value={logForm.amount}
                  onChange={(e) => setLogForm({ ...logForm, amount: formatRupiah(e.target.value) })}
                  className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white font-black text-lg text-[#5f1340] outline-none focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340]"
                />
              </>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-5">
          <div className="p-5 border border-[#e0e0e0] rounded-2xl bg-[#f8f8f8]/50 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">{5 - (isKasMasuk ? 1 : 0)}. Tanggal Transaksi</span>
              {logForm.transactionDate !== todayStr() && (
                <button
                  type="button"
                  onClick={() => setLogForm({ ...logForm, transactionDate: todayStr() })}
                  className="text-[10px] font-black text-[#5f1340] hover:underline cursor-pointer"
                >
                  Kembali ke hari ini
                </button>
              )}
            </div>
            <input
              type="date"
              required
              max={todayStr()}
              value={logForm.transactionDate}
              onChange={(e) => setLogForm({ ...logForm, transactionDate: e.target.value })}
              className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white text-sm font-bold text-[#313030] outline-none focus:border-[#5f1340] focus:ring-1 focus:ring-[#5f1340] cursor-pointer"
            />
            <p className="text-[11px] text-slate-500 font-medium leading-relaxed">
              {logForm.transactionDate === todayStr()
                ? 'Default hari ini. Ubah bila transaksi terjadi di tanggal sebelumnya.'
                : 'Pengajuan dicatat untuk tanggal yang dipilih (bukan hari ini).'}
            </p>
          </div>

          <div className="p-5 border border-[#e0e0e0] rounded-2xl bg-[#f8f8f8]/50 flex flex-col gap-4 flex-1">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">{6 - (isKasMasuk ? 1 : 0)}. Keterangan</span>
            <textarea
              rows={5}
              required
              placeholder="Contoh : Beli tabung gas 12 kg"
              value={logForm.desc}
              onChange={(e) => setLogForm({ ...logForm, desc: e.target.value })}
              className="w-full px-4 py-3 border border-[#e0e0e0] rounded-xl bg-white text-xs font-bold outline-none focus:border-[#5f1340] resize-none flex-1 min-h-[120px]"
            />
          </div>

          <div className="p-5 border border-[#e0e0e0] rounded-2xl bg-[#f8f8f8]/50 flex flex-col gap-3">
            <span className="text-[10px] font-black text-[#5f1340] uppercase tracking-wider">{7 - (isKasMasuk ? 1 : 0)}. Bukti Pengajuan</span>
            {evidenceFile ? (
              <div className="flex items-center gap-3 p-3 bg-white border border-[#e0e0e0] rounded-xl">
                {evidencePreview ? (
                  <img src={evidencePreview} alt="Bukti" className="h-14 w-14 object-cover rounded-lg border" />
                ) : (
                  <div className="h-14 w-14 rounded-lg bg-slate-100 flex items-center justify-center">
                    <Paperclip className="h-5 w-5 text-slate-400" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-black text-[#313030] truncate">{evidenceFile.name}</p>
                  <p className="text-[10px] text-slate-400">{(evidenceFile.size / 1024).toFixed(0)} KB</p>
                </div>
                <button type="button" onClick={clearEvidence} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer">
                  <X className="h-4 w-4 text-slate-500" />
                </button>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center gap-2 p-6 border-2 border-dashed border-[#e0e0e0] rounded-xl bg-white cursor-pointer hover:border-[#5f1340]/40 transition-colors">
                <Paperclip className="h-6 w-6 text-slate-400" />
                <span className="text-xs font-bold text-slate-500">Upload foto / PDF bukti</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  className="hidden"
                  onChange={handleEvidenceChange}
                />
              </label>
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={isSubmitting}
              className="flex-1 py-3.5 bg-gradient-to-r from-[#5f1340] to-[#7d1956] hover:opacity-95 text-white font-black rounded-2xl text-xs shadow-lg shadow-[#5f1340]/25 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              <span>{isSubmitting ? 'Mengajukan...' : 'Ajukan'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const firstOut = categories.find((c) => c.flow_type === 'Keluar');
                setLogForm(getDefaultForm(firstOut?.id || ''));
                clearEvidence();
              }}
              className="px-4 py-3.5 bg-white border border-[#e0e0e0] hover:bg-slate-50 text-slate-600 font-extrabold rounded-2xl text-xs transition-all cursor-pointer"
              title="Reset Form"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
