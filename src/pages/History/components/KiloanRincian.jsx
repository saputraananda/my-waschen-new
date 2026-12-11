import React from 'react';
import { ChevronDown } from 'lucide-react';
import { formatEmployeeName } from '../../../utils/FormatName.js';
import { formatDateId } from '../../../utils/FilterDate.js';

// Nama tahap kiloan sama dengan Waschen Mobile & SuperApp
const STAGE_LABELS = { frontliner: 'Frontliner', washing: 'Tim Cuci', ironing: 'Tim Setrika', packing: 'Tim Packing' };

/**
 * Rincian kiloan satu item (sama dengan SuperApp): jumlah pakaian per plastik tiap tahap
 * + rincian jenis pakaian per plastik.
 */
export function KiloanRincian({ bagHistory = [], kgItems = [] }) {
  if (!bagHistory.length && !kgItems.length) return null;
  const bagNos = [...new Set([
    ...bagHistory.flatMap((h) => h.bags.map((b) => Number(b.bag_no))),
    ...kgItems.map((k) => Number(k.bag_no))
  ])].sort((a, b) => a - b);
  const qtyOf = (h, no) => h.bags.find((b) => Number(b.bag_no) === no)?.qty_pcs;
  const stageTotal = (h) => h.bags.reduce((s, b) => s + Number(b.qty_pcs || 0), 0);
  const fl = bagHistory.find((h) => h.stage === 'frontliner');
  const src = kgItems[0];

  return (
    <div className="mt-3 space-y-2">
      <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">Rincian Kiloan</span>

      {bagHistory.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-[#e0e0e0] bg-white">
          <table className="w-full text-[11px]">
            <thead>
              <tr className="bg-slate-50 text-slate-500">
                <th className="px-2.5 py-1.5 text-left font-bold">Tahap</th>
                {bagNos.map((no) => (
                  <th key={no} className="px-2 py-1.5 text-center font-bold">P{no}</th>
                ))}
                <th className="px-2 py-1.5 text-center font-bold">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bagHistory.map((h) => {
                const total = stageTotal(h);
                const mismatch = fl && h !== fl && total !== stageTotal(fl);
                return (
                  <tr key={h.stage}>
                    <td className="px-2.5 py-1.5">
                      <p className="font-bold text-[#313030]">{STAGE_LABELS[h.stage] || h.stage_label || h.stage}</p>
                      <p className="text-[10px] text-slate-400">
                        {h.employee_name ? formatEmployeeName(h.employee_name) : '-'}
                        {h.completed_at ? ` · ${formatDateId(h.completed_at)}` : ''}
                      </p>
                    </td>
                    {/* Hanya Frontliner menghitung per plastik; tahap lain total saja */}
                    {bagNos.map((no) => (
                      <td key={no} className="px-2 py-1.5 text-center font-bold tabular-nums text-[#313030]">
                        {h.stage === 'frontliner' ? (qtyOf(h, no) ?? '—') : '—'}
                      </td>
                    ))}
                    <td
                      className={`px-2 py-1.5 text-center font-black tabular-nums ${mismatch ? 'text-amber-600' : 'text-[#5f1340]'}`}
                      title={mismatch ? `Beda dengan Frontliner (${stageTotal(fl)})` : undefined}
                    >
                      {total}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {kgItems.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold text-slate-500">
            Jenis pakaian
            {src?.source_stage
              ? ` — dirinci ${STAGE_LABELS[src.source_stage] || src.source_stage}${src.source_employee_name ? ` (${formatEmployeeName(src.source_employee_name)})` : ''}`
              : ''}
          </p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {bagNos
              .filter((no) => kgItems.some((k) => Number(k.bag_no) === no))
              .map((no) => {
                const rows = kgItems.filter((k) => Number(k.bag_no) === no);
                return (
                  <details key={no} className="group overflow-hidden rounded-lg border border-[#5f1340]/20 bg-[#5f1340]/5" open>
                    <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-1.5 text-[11px] font-black text-[#5f1340]">
                      <span>Plastik {no}</span>
                      <span className="flex items-center gap-1.5">
                        {rows.reduce((s, k) => s + Number(k.qty_pcs || 0), 0)} pcs
                        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                      </span>
                    </summary>
                    <div className="divide-y divide-slate-100 border-t border-[#5f1340]/10 bg-white">
                      {rows.map((k, i) => (
                        <div key={i} className="flex justify-between px-3 py-1 text-[11px]">
                          <span className="text-slate-700">{k.item_name}</span>
                          <span className="font-bold tabular-nums text-[#313030]">{k.qty_pcs} pcs</span>
                        </div>
                      ))}
                    </div>
                  </details>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}

/** Ceklis jenis pakaian kiloan Tim Setrika / Packing: ✓ sesuai, ✗ tidak sesuai (jumlah ditemukan). */
export function KgCheckList({ checks }) {
  if (!checks?.length) return null;
  const wrong = checks.filter((c) => !c.is_match);
  // Ringkasan jelas: jumlah JENIS pakaian vs total PCS (bukan "5 ✓" yang terbaca seperti pcs)
  const expectedPcs = checks.reduce((s, c) => s + (Number(c.expected_qty) || 0), 0);
  const actualPcs = checks.reduce((s, c) => s + (Number(c.is_match ? c.expected_qty : c.actual_qty) || 0), 0);
  return (
    <details className="group mt-1.5 overflow-hidden rounded-lg border border-slate-200 bg-white" open={wrong.length > 0}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] font-bold text-slate-700">
        <span>Ceklis jenis pakaian</span>
        <span className="flex flex-wrap items-center justify-end gap-1.5 tabular-nums">
          {wrong.length === 0 ? (
            <span className="text-emerald-600">✓ Semua sesuai · {checks.length} jenis · {expectedPcs} pcs</span>
          ) : (
            <>
              <span className="text-emerald-600">{checks.length - wrong.length} jenis ✓</span>
              <span className="text-red-600">{wrong.length} jenis ✗</span>
              <span className="text-red-700">· ditemukan {actualPcs} dari {expectedPcs} pcs</span>
            </>
          )}
          <ChevronDown className="h-3.5 w-3.5 text-slate-400 transition-transform group-open:rotate-180" />
        </span>
      </summary>
      <div className="divide-y divide-slate-100 border-t border-slate-100">
        {checks.map((c, i) => (
          <div key={i} className={`flex items-center justify-between gap-2 px-2.5 py-1 text-[11px] ${c.is_match ? '' : 'bg-red-50'}`}>
            <span className={`flex items-center gap-1.5 ${c.is_match ? 'text-slate-700' : 'font-semibold text-red-800'}`}>
              <span className={`font-black ${c.is_match ? 'text-emerald-600' : 'text-red-600'}`}>{c.is_match ? '✓' : '✗'}</span>
              {c.item_name}
            </span>
            <span className={`tabular-nums font-bold ${c.is_match ? 'text-slate-600' : 'text-red-700'}`}>
              {c.is_match ? `${c.expected_qty} pcs` : `ditemukan ${c.actual_qty} dari ${c.expected_qty} pcs`}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}
