import React from 'react';
import axios from 'axios';
import { Plus, X } from 'lucide-react';
import CascadingPaymentSelector, {
  resolvePaymentMethodString,
  isWalletPaymentMethod,
  walletOfMethod,
  customerWalletBalances
} from './CascadingPaymentSelector.jsx';
import PaymentProofFields from './PaymentProofFields.jsx';
import BackdatePaymentField, { paidDatePayload } from './BackdatePaymentField.jsx';
import { paymentProofOptional } from '../utils/authSession.js';
import { formatRupiah } from '../utils/FormatRupiah.js';

/**
 * Split payment: satu pembayaran dibagi ke beberapa metode (mis. Potong Saldo Deposit + QRIS).
 * Metode 1 = pilihan metode utama milik parent (mainCategory dst) dengan nominal `mainAmount`.
 * Metode 2 dst = `lines`. Baris terakhir selalu otomatis = sisa (total − baris lain).
 * Backend menerima `payments: [{ method, amount, proofUrl }]`.
 */

/**
 * Input nominal rupiah standar: "Rp 23.775" (titik ribuan, angka saja).
 * Parsing hanya digit supaya hapus satu digit ("23.77") tidak terbaca desimal.
 */
export function RupiahAmountInput({ value, onChange, disabled = false, className = '' }) {
  return (
    <div className={`relative w-40 ${className}`}>
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">Rp</span>
      <input
        type="text"
        inputMode="numeric"
        value={value ? formatRupiah(value) : ''}
        placeholder="0"
        disabled={disabled}
        onChange={(e) => onChange(Number(String(e.target.value).replace(/\D/g, '')) || 0)}
        onFocus={(e) => e.target.select()}
        className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-black text-right text-[#313030] outline-none focus:border-[#5f1340] disabled:bg-slate-100"
      />
    </div>
  );
}

export const MAX_SPLIT_LINES = 3; // + metode utama = maks 4 metode

export const newSplitLine = (amount = 0, paidDate = '') => ({
  key: `${Date.now()}-${Math.random()}`,
  mainCategory: 'Tunai',
  edcCardType: 'Debit Card',
  isCrossTransfer: false,
  crossBankOutletId: 1,
  amount,
  proofFile: null,
  // Tanggal bayar metode ini (backdate per metode); '' = hari ini
  paidDate
});

/** Daftar baris lengkap (metode utama + tambahan) dengan nominal final; baris terakhir = sisa. */
export function computeSplitPayments({ total, main, mainAmount, lines }) {
  if (!lines?.length) return [];
  const all = [
    { key: 'main', ...main, amount: Number(mainAmount) || 0 },
    ...lines.map((l) => ({ ...l, amount: Number(l.amount) || 0 }))
  ];
  const others = all.slice(0, -1).reduce((s, l) => s + l.amount, 0);
  all[all.length - 1] = { ...all[all.length - 1], amount: Math.max(0, Math.round((Number(total) || 0) - others)) };
  return all;
}

const needsProof = (cat) => cat !== 'Tunai' && !isWalletPaymentMethod(cat);

/** Pesan error validasi split (null = valid). `hasMainProof` = metode utama sudah punya bukti. */
export function validateSplitPayments(payments, { total, customer, hasMainProof = false } = {}) {
  if (!payments.length) return null;
  const allocated = payments.slice(0, -1).reduce((s, l) => s + l.amount, 0);
  if (payments.some((l) => !(l.amount > 0)) || allocated >= total) {
    return 'Nominal tiap metode harus lebih dari 0 dan totalnya sama dengan nominal yang dibayar.';
  }
  const balances = customerWalletBalances(customer);
  const need = {};
  for (const l of payments) {
    const w = walletOfMethod(l.mainCategory);
    if (w) need[w] = (need[w] || 0) + l.amount;
  }
  for (const [w, amt] of Object.entries(need)) {
    const bal = Number(balances[w]) || 0;
    if (bal < amt) return `Saldo ${w} tidak cukup (Rp ${bal.toLocaleString('id-ID')}) untuk Rp ${amt.toLocaleString('id-ID')}.`;
  }
  if (!paymentProofOptional()) {
    const missing = payments.find((l) => needsProof(l.mainCategory) && !l.proofFile && !(l.key === 'main' && hasMainProof));
    if (missing) return `Bukti bayar ${missing.mainCategory} wajib diunggah.`;
  }
  return null;
}

/**
 * Unggah bukti tiap metode non-tunai (POST /api/upload) lalu bentuk `payments` untuk backend.
 * `mainProofUrl` = URL bukti metode utama yang sudah diunggah parent (opsional).
 */
export async function buildSplitPayload(payments, { activeOutletId, activeOutletName, outlets = [], mainProofUrl = null, mainPaidDate = '' } = {}) {
  const out = [];
  for (const l of payments) {
    const method = resolvePaymentMethodString({
      mainCategory: l.mainCategory,
      edcCardType: l.edcCardType,
      isCrossTransfer: l.isCrossTransfer,
      crossBankOutletId: l.crossBankOutletId,
      activeOutletId,
      activeOutletName,
      outlets
    });
    let proofUrl = null;
    if (needsProof(l.mainCategory)) {
      if (l.proofFile) {
        const fd = new FormData();
        fd.append('proof', l.proofFile);
        const up = await axios.post('/api/upload', fd, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
        });
        proofUrl = up.data?.url || null;
        if (!proofUrl) throw new Error(`Gagal mengunggah bukti ${l.mainCategory}.`);
      } else if (l.key === 'main') {
        proofUrl = mainProofUrl || null;
      }
    }
    out.push({ method, amount: l.amount, proofUrl, paidDate: paidDatePayload(l.key === 'main' ? mainPaidDate : l.paidDate) });
  }
  return out;
}

/** Ringkas untuk tampilan: "Potong Saldo Deposit Rp 32.500 + QRIS Rp 34.450". */
export const splitSummary = (payments) =>
  payments.map((p) => `${p.method || p.mainCategory} Rp ${(Number(p.amount) || 0).toLocaleString('id-ID')}`).join(' + ');

/**
 * UI baris split. Diletakkan SETELAH selector metode utama milik parent.
 * Tanpa split: hanya tombol "Split Pembayaran".
 */
export default function SplitPaymentLines({
  total,
  main,
  mainAmount,
  setMainAmount,
  lines,
  setLines,
  selectedCustomer,
  activeOutletId,
  activeOutletName,
  outlets = [],
  paymentMethods = [],
  proofLabelPrefix = 'Bukti Bayar',
  /** Bukti metode utama ditangani parent? false → komponen ini menampilkan upload bukti metode 1. */
  mainProof = null,
  disabled = false,
  /** Dipanggil saat tombol Split ditekan (mis. Order Baru: DP otomatis saldo → kembali Lunas). */
  onStart,
  /** Total acuan saat mulai split (default = total). */
  startTotal,
  /** Pelunasan: tampilkan pilihan tanggal bayar per metode bila Bayar Backdate aktif. */
  showPaidDate = false,
  /** Tanggal nota (batas bawah tanggal bayar). */
  backdateMinDate,
  /** Tanggal bayar metode 1 — default tanggal untuk metode baru. */
  mainPaidDate = ''
}) {
  const isSplit = lines.length > 0;
  const payments = computeSplitPayments({ total, main, mainAmount, lines });
  const allocated = payments.slice(0, -1).reduce((s, l) => s + l.amount, 0);

  const update = (key, patch) => setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key) => setLines((prev) => prev.filter((l) => l.key !== key));

  const start = () => {
    const base = Number(startTotal ?? total) || 0;
    const w = walletOfMethod(main.mainCategory);
    const bal = w ? Number(customerWalletBalances(selectedCustomer)[w]) || 0 : 0;
    onStart?.();
    // Metode 1 Potong Saldo kurang → pakai seluruh saldo, sisanya metode 2
    setMainAmount(bal > 0 && bal < base ? bal : Math.floor(base / 2));
    setLines([newSplitLine(0, mainPaidDate)]);
  };

  // Tambah metode: sisa saat ini dibagi dua antara baris terakhir lama & baris baru
  const add = () => {
    if (lines.length >= MAX_SPLIT_LINES) return;
    const half = Math.floor((payments[payments.length - 1]?.amount || 0) / 2);
    setLines((prev) => [
      ...prev.map((l, i) => (i === prev.length - 1 ? { ...l, amount: half } : l)),
      newSplitLine(0, lines[lines.length - 1]?.paidDate ?? mainPaidDate)
    ]);
  };

  const amountInput = (value, onChange) => (
    <RupiahAmountInput value={value} onChange={onChange} disabled={disabled} />
  );

  if (!isSplit) {
    return (
      <button
        type="button"
        onClick={start}
        disabled={disabled || !(total > 1)}
        className="px-3.5 py-2 rounded-xl border border-[#5f1340]/40 text-[#5f1340] text-xs font-bold hover:bg-[#5f1340]/5 disabled:opacity-40 cursor-pointer flex items-center gap-1.5"
      >
        <Plus className="h-3.5 w-3.5" /> Split Pembayaran (lebih dari 1 metode)
      </button>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 p-3 rounded-2xl bg-[#5f1340]/5 border border-[#5f1340]/20">
        <span className="text-[11px] font-black text-[#5f1340] uppercase tracking-wider">
          Nominal Metode 1 ({main.mainCategory})
        </span>
        {amountInput(mainAmount, setMainAmount)}
      </div>
      {mainProof}

      {payments.slice(1).map((l, idx) => {
        const isLast = idx === lines.length - 1;
        return (
          <div key={l.key} className="p-4 border border-dashed border-[#5f1340]/30 rounded-2xl bg-[#fdf7fa] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-black text-[#5f1340] uppercase tracking-wider">Metode {idx + 2}</span>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold text-slate-500">{isLast ? 'Sisa' : 'Nominal'}</span>
                {isLast ? (
                  <span className="w-40 px-3 py-2 bg-slate-100 border border-slate-200 rounded-xl text-sm font-black text-right text-[#313030]">
                    Rp {formatRupiah(l.amount) || '0'}
                  </span>
                ) : (
                  amountInput(l.amount, (v) => update(l.key, { amount: v }))
                )}
                <button
                  type="button"
                  onClick={() => remove(l.key)}
                  disabled={disabled}
                  className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                  title="Hapus metode ini"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <CascadingPaymentSelector
              allowPartialWallet
              partialWalletLabel="sisanya metode lain"
              mainCategory={l.mainCategory}
              setMainCategory={(v) => update(l.key, { mainCategory: v })}
              edcCardType={l.edcCardType}
              setEdcCardType={(v) => update(l.key, { edcCardType: v })}
              isCrossTransfer={l.isCrossTransfer}
              setIsCrossTransfer={(v) => update(l.key, { isCrossTransfer: v })}
              crossBankOutletId={l.crossBankOutletId}
              setCrossBankOutletId={(v) => update(l.key, { crossBankOutletId: v })}
              activeOutletId={activeOutletId}
              activeOutletName={activeOutletName}
              outlets={outlets}
              paymentMethods={paymentMethods}
              selectedCustomer={selectedCustomer}
              grandTotal={l.amount}
            />
            {showPaidDate && (
              <BackdatePaymentField
                compact
                label={`Tanggal Bayar Metode ${idx + 2}`}
                value={l.paidDate || ''}
                onChange={(v) => update(l.key, { paidDate: v })}
                minDate={backdateMinDate}
                paymentMethod={l.mainCategory}
              />
            )}
            {needsProof(l.mainCategory) ? (
              <PaymentProofFields
                orderNo={`${proofLabelPrefix} (Metode ${idx + 2})`}
                file={l.proofFile}
                onFile={(f) => update(l.key, { proofFile: f })}
              />
            ) : (
              <p className="text-[11px] font-bold text-slate-500">
                {l.mainCategory === 'Tunai' ? 'Tunai: bukti diunggah setelah nota dicetak & ditandatangani.' : 'Potong saldo: tanpa bukti bayar.'}
              </p>
            )}
          </div>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        {lines.length < MAX_SPLIT_LINES && (
          <button
            type="button"
            onClick={add}
            disabled={disabled}
            className="px-3.5 py-2 rounded-xl border border-[#5f1340]/40 text-[#5f1340] text-xs font-bold hover:bg-[#5f1340]/5 cursor-pointer flex items-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" /> Tambah Metode
          </button>
        )}
        <button
          type="button"
          onClick={() => setLines([])}
          disabled={disabled}
          className="px-3.5 py-2 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold hover:bg-slate-200 cursor-pointer"
        >
          Batalkan Split
        </button>
        {allocated >= total && (
          <span className="text-[11px] font-bold text-rose-600">Nominal metode sebelumnya melebihi total.</span>
        )}
      </div>
    </div>
  );
}
