import React, { useState } from 'react';
import { Receipt, ArrowLeft, CreditCard, Save, Upload, Camera, Loader2, Lock } from 'lucide-react';
import { formatEmployeeName } from '../../../utils/FormatName.js';
import { formatRupiah, parseRupiah } from '../../../utils/FormatRupiah.js';
import CascadingPaymentSelector, { isWalletPaymentMethod, walletOfMethod, customerWalletBalances } from '../../../components/CascadingPaymentSelector.jsx';
import SplitPaymentLines from '../../../components/SplitPaymentLines.jsx';
import QcCameraModal from '../../../components/QcCameraModal.jsx';
import { buildQcPhotoLines, burnQcPhoto } from '../../../utils/qcPhotoStamp.js';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import ProofFilePreview from '../../../components/ProofFilePreview.jsx';
import { hasCustomerAddress } from '../../../utils/NormalizePhone.js';
import { paymentProofOptional } from '../../../utils/authSession.js';

/** Merk / warna / material / ukuran yang benar-benar diisi (kosong atau "-" disembunyikan). */
const itemSpecs = (item) => [item.brand, item.color, item.material, item.size]
  .map((v) => String(v ?? '').trim())
  .filter((v) => v && v !== '-');

export default function Payment({
  setCurrentStep,
  selectedCustomer,
  formatName,
  renderTierBadge,
  activeOutletName,
  activeOutletId,
  outlets = [],
  userProfile,
  cartItems,
  selectedPerfume,
  isExpress,
  isDelivery,
  generalOrderNotes,
  calculations,
  activePromo,
  paymentStatus,
  setPaymentStatus,
  mainCategory = 'Tunai',
  setMainCategory,
  edcCardType = 'Debit Card',
  setEdcCardType,
  paymentMethods = [],
  paidAmountInput,
  setPaidAmountInput,
  isOutstandingDropOff,
  setIsOutstandingDropOff,
  paymentProofFile,
  setPaymentProofFile,
  handleCreateOrder,
  isSaving = false,
  isCrossTransfer = false,
  setIsCrossTransfer,
  crossBankOutletId = 1,
  setCrossBankOutletId,
  splitLines = [],
  setSplitLines,
  splitMainAmount = 0,
  setSplitMainAmount
}) {
  const { showAlert } = useAppDialog();
  const [isCameraOpen, setIsCameraOpen] = useState(false);

  // Nota belum terbit saat bayar, jadi baris kedua = label bukti + metode bayar.
  const proofLines = (date) => buildQcPhotoLines({
    orderNo: 'Bukti Bayar',
    stage: mainCategory || 'Pembayaran',
    date
  });

  const pickProofFile = async (file) => {
    if (!file) return;
    if (file.type === 'application/pdf') {
      setPaymentProofFile(file);
      return;
    }
    try {
      setPaymentProofFile(await burnQcPhoto(file, { orderNo: 'Bukti Bayar', stage: mainCategory || 'Pembayaran' }));
    } catch {
      showAlert({
        title: 'Foto tidak valid',
        message: 'Pilih foto jpeg, png, atau webp.',
        type: 'error'
      });
    }
  };

  // Potong Saldo Member / Deposit / Kompensasi / Partnership / KOL → tanpa bukti bayar
  const isMemberBalanceMethod = isWalletPaymentMethod(mainCategory);

  // Nominal bayar dikunci (Phase 13): Lunas = grand total, tidak bisa diubah.
  // Kurang bayar → catat sebagai DP. Kelebihan bayar → aksi Refund di Riwayat.
  const paidAmountNum = parseRupiah(paidAmountInput);
  const isOutstanding = paymentStatus === 'Outstanding';
  const isLunas = paymentStatus === 'Lunas';
  const isDP = paymentStatus === 'DP';
  const showPaymentFields = !isOutstanding;

  // Potong saldo: DP tidak boleh melebihi saldo kategori itu
  const walletName = walletOfMethod(mainCategory);
  const walletBal = walletName ? (customerWalletBalances(selectedCustomer)[walletName] || 0) : null;
  const isSplit = !isOutstanding && splitLines.length > 0;
  // Split: saldo kurang boleh Lunas (sisanya metode lain); cek saldo per metode saat simpan
  const walletShort = !isSplit && walletBal != null && walletBal < calculations.grandTotal;
  const overWallet = !isSplit && isDP && walletBal != null && paidAmountNum > walletBal;
  const isValidDP = isDP && paidAmountNum > 0 && paidAmountNum < calculations.grandTotal && !overWallet;
  const isInvalidDP = isDP && !isValidDP;

  const isCash = mainCategory === 'Tunai';
  const hasProof = Boolean(paymentProofFile);
  const amountOk = isLunas || isValidDP;
  // Potong saldo member tercatat otomatis di mutasi saldo → tanpa bukti bayar
  const canSubmit = isOutstanding || ((isSplit || isCash || isMemberBalanceMethod || hasProof) && amountOk);
  // Nominal yang dibagi ke beberapa metode: Lunas = grand total, DP = nominal DP
  const splitTotal = isDP ? paidAmountNum : calculations.grandTotal;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 w-full animate-fade-in">
      
      {/* Left 7 Columns: Detailed Order & Item Receipt Recap */}
      <div className="lg:col-span-7 flex flex-col gap-5">
        <div className="bg-white border border-[#e0e0e0] rounded-3xl p-5 sm:p-6 shadow-xs flex flex-col gap-5">
          
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#e0e0e0]">
            <h2 className="text-sm font-black text-[#5f1340] uppercase tracking-wider flex items-center gap-2 min-w-0">
              <Receipt className="h-4 w-4 shrink-0" />
              <span>Langkah 4 : Rincian Nota</span>
            </h2>
            <button
              type="button"
              onClick={() => setCurrentStep(3)}
              className="shrink-0 whitespace-nowrap px-3 py-1.5 bg-[#f8f8f8] hover:bg-[#e0e0e0] border border-[#e0e0e0] text-slate-700 font-bold rounded-xl text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
              <span>Ubah</span>
            </button>
          </div>

          {/* Customer & Branch Overview Card */}
          <div className="p-4 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl flex flex-col gap-3 text-xs">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-black text-sm text-[#313030]">{formatName(selectedCustomer?.name)}</span>
                {renderTierBadge(selectedCustomer?.tier)}
              </div>
              <p className="text-[11px] text-slate-500 font-medium mt-0.5 break-words">
                {[selectedCustomer?.phone, hasCustomerAddress(selectedCustomer) ? selectedCustomer.address : null].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className="pt-3 border-t border-[#e0e0e0] grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
              <span className="text-slate-400 font-semibold">Outlet</span>
              <span className="font-bold text-[#313030] text-right truncate">{activeOutletName}</span>
              <span className="text-slate-400 font-semibold">Kasir</span>
              <span className="font-bold text-[#313030] text-right truncate">{formatEmployeeName(userProfile?.fullName, 'Staff Kasir')}</span>
              <span className="text-slate-400 font-semibold">Saldo Member</span>
              <span className="font-black text-emerald-700 text-right">Rp {(selectedCustomer?.memberBalance || 0).toLocaleString('id-ID')}</span>
            </div>
          </div>

          {/* Ordered Items Detailed List */}
          <div>
            <h3 className="text-xs font-black uppercase tracking-wider text-[#5f1340] mb-3">
              Item ({cartItems.length})
            </h3>

            <div className="space-y-2.5 max-h-[320px] overflow-y-auto pr-1">
              {cartItems.map((item, idx) => (
                <div
                  key={item.cartId}
                  className="p-3.5 bg-white border border-[#e0e0e0] rounded-2xl flex flex-col gap-2 shadow-2xs"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-5 h-5 rounded-lg bg-[#5f1340]/10 text-[#5f1340] font-black text-xs flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <span className="font-extrabold text-xs text-[#313030] block truncate">{item.name}</span>
                        <span className="text-[10px] text-slate-400 font-semibold">
                          {item.qtyDisplay} &bull; Rp {item.unitPrice.toLocaleString('id-ID')} / {item.unit}
                          {item.isCleanox && (
                            <span className="ml-1.5 text-sky-700 font-black">• Cleanox</span>
                          )}
                        </span>
                      </div>
                    </div>
                    <span className="font-black text-xs text-[#5f1340]">
                      Rp {item.effectiveSubtotal.toLocaleString('id-ID')}
                    </span>
                  </div>

                  {/* Spesifikasi hanya ditampilkan yang diisi */}
                  {itemSpecs(item).length > 0 && (
                    <p className="text-[10px] text-slate-500 font-medium">{itemSpecs(item).join(' · ')}</p>
                  )}

                  {item.note && item.note !== '-' && (
                    <div className="text-[10px] text-amber-900 bg-amber-50 p-1.5 rounded-lg font-semibold border border-amber-200">
                      Catatan: {item.note}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Global Order Specs Recap */}
          <div className="p-3 bg-[#f8f8f8] border border-[#e0e0e0] rounded-2xl grid grid-cols-3 gap-2 text-[11px]">
            <div className="min-w-0">
              <span className="text-[10px] font-semibold text-slate-400 block">Parfum</span>
              <span className="font-bold text-[#313030] break-words">{selectedPerfume}</span>
            </div>
            <div className="min-w-0">
              <span className="text-[10px] font-semibold text-slate-400 block">Kecepatan</span>
              <span className={`font-bold ${isExpress ? 'text-amber-800' : 'text-[#313030]'}`}>
                {isExpress ? 'Express' : 'Reguler'}
              </span>
            </div>
            <div className="min-w-0">
              <span className="text-[10px] font-semibold text-slate-400 block">Pengambilan</span>
              <span className={`font-bold ${isDelivery ? 'text-indigo-700' : 'text-[#313030]'}`}>
                {isDelivery ? 'Diantar' : 'Ambil di Toko'}
              </span>
            </div>

            {generalOrderNotes && (
              <div className="col-span-full pt-2 border-t border-[#e0e0e0] text-slate-600">
                <span className="text-[10px] font-semibold text-slate-400 block mb-0.5">Catatan Nota</span>
                <p className="text-xs bg-white p-2.5 rounded-xl border border-[#e0e0e0] font-medium">{generalOrderNotes}</p>
              </div>
            )}
          </div>

        </div>
      </div>

      {/* Right 5 Columns: Financial Summary & Payment Checkout */}
      <div className="lg:col-span-5 flex flex-col gap-5">
        <div className="bg-gradient-to-b from-[#5f1340]/[0.03] via-white to-[#5f1340]/[0.05] border border-[#5f1340]/20 rounded-3xl p-6 shadow-md relative overflow-hidden flex flex-col gap-5">
          <div className="h-1.5 w-full bg-gradient-to-r from-[#5f1340] via-[#8e1f62] to-amber-400 absolute top-0 left-0" />

          <div>
            <h2 className="text-base font-black text-[#5f1340] uppercase tracking-wider flex items-center gap-2">
              <CreditCard className="h-5 w-5" />
              <span>Konfirmasi Pembayaran</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">Pilih status dan metode pembayaran nota</p>
          </div>

          {/* Calculation breakdown */}
          <div className="space-y-2.5 text-xs text-slate-600 font-medium p-4 bg-white border border-[#e0e0e0] rounded-2xl">
            <div className="flex justify-between items-center">
              <span>Subtotal ({cartItems.length} Item)</span>
              <span className="font-bold text-[#313030]">Rp {calculations.rawSubtotal.toLocaleString('id-ID')}</span>
            </div>

            {isExpress && (
              <div className="flex justify-between items-center text-amber-800">
                <span>Surcharge Express 1x24 Jam (x2)</span>
                <span className="font-bold">+ Rp {calculations.rawSubtotal.toLocaleString('id-ID')}</span>
              </div>
            )}

            {calculations.parfumeTotal > 0 && (
              <div className="flex justify-between items-center text-pink-700">
                <span>Parfum (per item)</span>
                <span className="font-bold">+ Rp {calculations.parfumeTotal.toLocaleString('id-ID')}</span>
              </div>
            )}

            {calculations.goGreenTotal > 0 && (
              <div className="flex justify-between items-center text-emerald-700">
                <span>Kemasan Go-Green</span>
                <span className="font-bold">- Rp {calculations.goGreenTotal.toLocaleString('id-ID')}</span>
              </div>
            )}

            {calculations.discountAmount > 0 && (
              <div className="flex justify-between items-center text-emerald-700">
                <span>Diskon Promo ({activePromo?.name})</span>
                <span className="font-bold">- Rp {calculations.discountAmount.toLocaleString('id-ID')}</span>
              </div>
            )}

            {calculations.memberDiscount > 0 && (
              <div className="flex justify-between items-center text-emerald-700">
                <span>Promo Member ({calculations.memberPromo?.name})</span>
                <span className="font-bold">- Rp {calculations.memberDiscount.toLocaleString('id-ID')}</span>
              </div>
            )}

            {calculations.memberPromoHint && !calculations.memberPromo && (
              <p className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5">
                {calculations.memberPromoHint.promo.name} (-Rp {calculations.memberPromoHint.amount.toLocaleString('id-ID')}) otomatis aktif bila Lunas dengan Potong Saldo Member.
              </p>
            )}

            <div className="p-4 bg-gradient-to-r from-[#5f1340]/10 via-[#5f1340]/5 to-transparent border border-[#5f1340]/20 rounded-2xl flex flex-wrap justify-between items-center gap-x-3 gap-y-1 mt-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-[#5f1340]">Grand Total</span>
              <span className="ml-auto whitespace-nowrap text-xl sm:text-2xl font-black text-[#5f1340] tracking-tight tabular-nums">
                Rp {calculations.grandTotal.toLocaleString('id-ID')}
              </span>
            </div>
          </div>

          {/* Payment status selector */}
          <div className="space-y-4">
            {!isOutstanding && (
              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-2">
                  Status Pembayaran Nota
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={walletBal != null && walletShort}
                    title={walletBal != null && walletShort ? `Saldo ${walletName} kurang — otomatis DP sebesar saldo` : undefined}
                    onClick={() => {
                      setPaymentStatus('Lunas');
                      setIsOutstandingDropOff(false);
                    }}
                    className={`py-3 rounded-2xl text-xs font-black transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      isLunas
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'bg-white text-slate-600 border border-[#e0e0e0] hover:bg-slate-50'
                    }`}
                  >
                    Lunas (Sudah Bayar)
                  </button>
                  <button
                    type="button"
                    disabled={!isSplit && walletBal != null && walletBal > 0 && !walletShort}
                    title={walletBal != null && walletBal > 0 && !walletShort ? `Saldo ${walletName} cukup — otomatis Lunas` : undefined}
                    onClick={() => {
                      setPaymentStatus('DP');
                      setIsOutstandingDropOff(false);
                    }}
                    className={`py-3 rounded-2xl text-xs font-black transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      isDP
                        ? 'bg-amber-600 text-white shadow-sm'
                        : 'bg-white text-slate-600 border border-[#e0e0e0] hover:bg-slate-50'
                    }`}
                  >
                    DP (Bayar Sebagian)
                  </button>
                </div>
              </div>
            )}

            {isOutstanding && (
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900">
                <span className="font-black block mb-1">Outstanding — Belum Ada Pembayaran</span>
                <p className="text-[11px] text-rose-800 font-medium">
                  Nota tetap akan diproses. Pelunasan dilakukan di halaman Riwayat Transaksi.
                </p>
              </div>
            )}

            {showPaymentFields && (
              <>
                <CascadingPaymentSelector
                  mainCategory={mainCategory}
                  setMainCategory={setMainCategory}
                  edcCardType={edcCardType}
                  setEdcCardType={setEdcCardType}
                  isCrossTransfer={isCrossTransfer}
                  setIsCrossTransfer={setIsCrossTransfer}
                  crossBankOutletId={crossBankOutletId}
                  setCrossBankOutletId={setCrossBankOutletId}
                  activeOutletId={activeOutletId}
                  activeOutletName={activeOutletName}
                  outlets={outlets}
                  paymentMethods={paymentMethods}
                  selectedCustomer={selectedCustomer}
                  grandTotal={isSplit ? splitMainAmount : isDP && isMemberBalanceMethod ? paidAmountNum : calculations.grandTotal}
                  allowPartialWallet
                />

                {walletShort && isDP && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] font-bold text-amber-900 leading-relaxed">
                    Saldo {walletName} (Rp {walletBal.toLocaleString('id-ID')}) kurang dari tagihan, jadi dicatat sebagai DP.
                    Sisa Rp {Math.max(0, calculations.grandTotal - paidAmountNum).toLocaleString('id-ID')} jadi piutang, dilunasi nanti di Riwayat.
                  </div>
                )}

                {/* Potong saldo + DP tetap perlu nominal DP (yang dipotong dari saldo) */}
                {(!isMemberBalanceMethod || isDP || isSplit) && (
                  <>
                    {isLunas ? (
                      <div>
                        <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                          Nominal Bayar (Rp)
                        </label>
                        <div className="w-full px-4 py-3 bg-slate-50 border border-[#e0e0e0] rounded-2xl text-sm font-black text-[#313030] flex items-center justify-between gap-2">
                          <span>Rp {calculations.grandTotal.toLocaleString('id-ID')}</span>
                          <Lock className="h-4 w-4 text-slate-400 shrink-0" />
                        </div>
                        <p className="text-[10px] text-slate-500 font-medium mt-1.5 leading-relaxed">
                          Nominal terkunci sesuai total tagihan. Uang kurang? Pilih DP. Kelebihan bayar diajukan lewat aksi Refund di Riwayat.
                        </p>
                      </div>
                    ) : (
                      <div>
                        <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                          Nominal DP (Rp)
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={paidAmountInput}
                          onChange={(e) => setPaidAmountInput(formatRupiah(e.target.value))}
                          placeholder={`Contoh : ${formatRupiah(Math.floor(calculations.grandTotal / 2))}`}
                          className="w-full px-4 py-3 bg-white border border-[#e0e0e0] rounded-2xl text-sm font-black text-[#313030] outline-none focus:border-[#5f1340]"
                        />
                        <div className="flex flex-wrap gap-2 mt-2">
                          {[50000, 100000, 200000, Math.floor(calculations.grandTotal / 2)]
                            .filter((v, i, arr) => v > 0 && arr.indexOf(v) === i && v < calculations.grandTotal)
                            .map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setPaidAmountInput(formatRupiah(preset))}
                              className="px-3 py-1.5 rounded-lg bg-[#f8f8f8] border border-[#e0e0e0] text-[10px] font-bold text-slate-600 hover:border-[#5f1340] cursor-pointer"
                            >
                              {formatRupiah(preset, true)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {isValidDP && (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs font-bold text-amber-900">
                        Sisa tagihan: Rp {Math.max(0, calculations.grandTotal - paidAmountNum).toLocaleString('id-ID')}
                      </div>
                    )}

                    {isInvalidDP && paidAmountNum > 0 && (
                      <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-700">
                        {overWallet
                          ? `Nominal DP melebihi saldo ${walletName} (Rp ${walletBal.toLocaleString('id-ID')}).`
                          : paidAmountNum >= calculations.grandTotal
                            ? 'Nominal DP sama dengan / melebihi total tagihan. Bayar penuh? Pilih Lunas.'
                            : 'Nominal DP harus lebih dari 0 dan kurang dari total tagihan.'}
                      </div>
                    )}
                  </>
                )}

                {isMemberBalanceMethod ? (
                  <p className="text-[11px] font-bold text-slate-500 leading-relaxed">
                    {mainCategory}: tidak perlu upload bukti pembayaran.
                  </p>
                ) : isCash ? (
                  <p className="text-[11px] font-bold text-slate-500 leading-relaxed">
                    Pembayaran tunai: bukti diunggah di halaman selesai, setelah nota dicetak dan ditandatangani customer.
                  </p>
                ) : (
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                    Upload Bukti Pembayaran {paymentProofOptional() ? '(Boleh menyusul)' : '(Wajib)'}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="flex flex-col items-center justify-center w-full p-4 border-2 border-dashed border-[#e0e0e0] rounded-2xl cursor-pointer hover:border-[#5f1340]/40 hover:bg-[#5f1340]/[0.02] transition-all">
                      <Upload className="h-5 w-5 text-slate-400 mb-1.5" />
                      <span className="text-[11px] font-bold text-slate-500 text-center">
                        Pilih file foto/PDF
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0] || null;
                          e.target.value = '';
                          pickProofFile(file);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsCameraOpen(true)}
                      className="flex flex-col items-center justify-center w-full p-4 border-2 border-dashed border-[#e0e0e0] rounded-2xl cursor-pointer hover:border-[#5f1340]/40 hover:bg-[#5f1340]/[0.02] transition-all"
                    >
                      <Camera className="h-5 w-5 text-slate-400 mb-1.5" />
                      <span className="text-[11px] font-bold text-slate-500 text-center">
                        Ambil foto kamera
                      </span>
                    </button>
                  </div>
                  <ProofFilePreview file={paymentProofFile} onRemove={() => setPaymentProofFile(null)} />
                </div>
                )}

                {setSplitLines && (isLunas || isValidDP) && (
                  <SplitPaymentLines
                    total={splitTotal}
                    main={{ mainCategory, edcCardType, isCrossTransfer, crossBankOutletId }}
                    mainAmount={splitMainAmount}
                    setMainAmount={setSplitMainAmount}
                    lines={splitLines}
                    setLines={setSplitLines}
                    selectedCustomer={selectedCustomer}
                    activeOutletId={activeOutletId}
                    activeOutletName={activeOutletName}
                    outlets={outlets}
                    paymentMethods={paymentMethods}
                    proofLabelPrefix="Bukti Bayar"
                    startTotal={walletBal != null && walletBal < calculations.grandTotal ? calculations.grandTotal : splitTotal}
                    onStart={() => {
                      // Saldo kurang tadinya otomatis DP → dengan split bisa Lunas (sisanya metode lain)
                      if (isDP && walletBal != null && walletBal < calculations.grandTotal) setPaymentStatus('Lunas');
                    }}
                  />
                )}
              </>
            )}

            <label className={`flex items-start gap-3 p-3.5 rounded-2xl border cursor-pointer transition-all ${
              isOutstanding
                ? 'bg-rose-50 border-rose-300'
                : 'bg-slate-50 border-[#e0e0e0] hover:border-amber-300'
            }`}>
              <input
                type="checkbox"
                checked={paymentStatus === 'Outstanding'}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setIsOutstandingDropOff(checked);
                  setPaymentStatus(checked ? 'Outstanding' : 'Lunas');
                  if (checked) setPaymentProofFile(null);
                }}
                className="mt-0.5 accent-rose-600"
              />
              <div>
                <span className="text-xs font-black text-[#313030] block">
                  Pelanggan taruh cucian & pergi (Outstanding)
                </span>
                <span className="text-[10px] text-slate-500 font-medium">
                  Customer belum sempat bayar — nota tetap diproses, pembayaran nanti di Riwayat.
                </span>
              </div>
            </label>

            <button
              type="button"
              onClick={handleCreateOrder}
              disabled={!canSubmit || isSaving}
              className="w-full py-4 mt-2 rounded-2xl bg-gradient-to-r from-[#5f1340] to-[#7d1956] hover:from-[#4d0f33] hover:to-[#6a1549] disabled:opacity-50 disabled:cursor-not-allowed text-white font-black text-sm shadow-lg shadow-[#5f1340]/25 active:scale-98 transition-all flex items-center justify-center gap-2.5 cursor-pointer"
            >
              {isSaving ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Menyimpan...</span>
                </>
              ) : (
                <>
                  <Save className="h-5 w-5" />
                  <span>Simpan Nota</span>
                </>
              )}
            </button>
          </div>

        </div>
      </div>

      <QcCameraModal
        open={isCameraOpen}
        title="Ambil Foto Bukti Bayar"
        buildOverlayLines={proofLines}
        onCapture={(file) => {
          setPaymentProofFile(file);
          setIsCameraOpen(false);
        }}
        onClose={() => setIsCameraOpen(false)}
      />
    </div>
  );
}
