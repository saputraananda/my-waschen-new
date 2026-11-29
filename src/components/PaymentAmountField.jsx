import React from 'react';

/**
 * Nominal pembayaran susulan (Riwayat / Detail Transaksi / Tracking).
 * - Lunas: nominal dikunci = sisa tagihan (Phase 13).
 * - Bayar Sebagian: kasir isi nominal > 0 dan < sisa → status nota jadi DP.
 * Kelebihan bayar tetap lewat aksi Refund.
 */
export const PAY_MODE_FULL = 'full';
export const PAY_MODE_PARTIAL = 'partial';

const digitsOnly = (v) => String(v ?? '').replace(/\D/g, '');

/** Nominal yang akan dibayar + pesan error (null bila valid). */
export function resolvePayAmount(mode, amountText, remaining) {
  const rem = Math.max(0, Number(remaining) || 0);
  if (mode !== PAY_MODE_PARTIAL) return { amount: rem, partial: false, error: null };
  const amount = Number(digitsOnly(amountText)) || 0;
  if (amount <= 0) return { amount, partial: true, error: 'Isi nominal bayar sebagian.' };
  if (amount >= rem) {
    return {
      amount,
      partial: true,
      error: `Nominal harus kurang dari sisa tagihan Rp ${rem.toLocaleString('id-ID')}. Untuk bayar penuh pilih Lunas.`
    };
  }
  return { amount, partial: true, error: null };
}

export default function PaymentAmountField({ remaining, mode, onModeChange, amount, onAmountChange }) {
  const rem = Math.max(0, Number(remaining) || 0);
  const isPartial = mode === PAY_MODE_PARTIAL;
  const { amount: num, error } = resolvePayAmount(mode, amount, rem);
  const typed = digitsOnly(amount);
  const after = Math.max(0, rem - (Number(typed) || 0));

  const tabCls = (active) => `flex-1 px-3 py-2 rounded-lg text-xs font-black transition-colors ${
    active ? 'bg-[#5f1340] text-white shadow-xs' : 'text-slate-500 hover:bg-white'
  }`;

  return (
    <div>
      <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
        Nominal Pembayaran (Rp)
      </label>
      <div className="flex gap-1 p-1 mb-2 bg-slate-100 border border-[#e0e0e0] rounded-xl">
        <button type="button" className={tabCls(!isPartial)} onClick={() => onModeChange(PAY_MODE_FULL)}>
          Lunas
        </button>
        <button type="button" className={tabCls(isPartial)} onClick={() => onModeChange(PAY_MODE_PARTIAL)}>
          Bayar Sebagian (DP)
        </button>
      </div>

      {!isPartial ? (
        <>
          <div className="w-full px-4 py-2.5 bg-slate-50 border border-[#e0e0e0] rounded-xl text-sm font-black text-[#313030]">
            Rp {rem.toLocaleString('id-ID')}
          </div>
          <p className="text-[10px] text-slate-500 font-medium mt-1">
            Terkunci sesuai sisa tagihan. Kelebihan bayar diajukan lewat aksi Refund.
          </p>
        </>
      ) : (
        <>
          <div className={`flex items-center w-full px-4 py-2.5 bg-white border rounded-xl focus-within:ring-2 focus-within:ring-[#5f1340]/20 ${
            typed && error ? 'border-rose-300' : 'border-[#e0e0e0] focus-within:border-[#5f1340]'
          }`}>
            <span className="text-sm font-black text-slate-400 mr-1.5">Rp</span>
            <input
              type="text"
              inputMode="numeric"
              autoFocus
              value={typed ? Number(typed).toLocaleString('id-ID') : ''}
              onChange={(e) => onAmountChange(digitsOnly(e.target.value).slice(0, 12))}
              placeholder="0"
              className="flex-1 min-w-0 bg-transparent outline-none text-sm font-black text-[#313030]"
            />
          </div>
          {typed && error ? (
            <p className="text-[10px] text-rose-600 font-bold mt-1">{error}</p>
          ) : (
            <p className="text-[10px] text-slate-500 font-medium mt-1">
              {num > 0
                ? <>Sisa setelah bayar: <b className="text-[#5f1340]">Rp {after.toLocaleString('id-ID')}</b> · status nota jadi DP</>
                : `Isi nominal yang dibayar sekarang (kurang dari Rp ${rem.toLocaleString('id-ID')}).`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
