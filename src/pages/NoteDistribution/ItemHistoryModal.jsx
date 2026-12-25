import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { X, Loader2, ArrowRight } from 'lucide-react';
import { distCfg, DIST_API, fmtQty, fmtDateTime, RECEIVE_MODE_LABEL } from './api.js';

const STATUS_TONE = {
  Dikirim: 'bg-sky-50 text-sky-700 border-sky-100',
  Diterima: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  Dibatalkan: 'bg-slate-100 text-slate-500 border-slate-200',
  Ditarik: 'bg-rose-50 text-rose-700 border-rose-100'
};

const HOLD_LABEL = { menunggu: 'Menunggu konfirmasi', lanjut: 'Dilanjutkan', ditarik: 'Ditarik kembali' };

const titleName = (n) => String(n || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const shortOutlet = (n) => String(n || '-').replace(/^(waschen laundry|drop point)\s+/i, '');

/** Riwayat perpindahan satu item (kirim, terima + QC Penerimaan, batal, tarik kembali). */
export default function ItemHistoryModal({ item, outletId, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    axios.get(`${DIST_API}/history/${item.id}`, distCfg(outletId))
      .then((res) => setRows(res.data?.data || []))
      .catch((err) => { setRows([]); setError(err.response?.data?.message || 'Gagal memuat riwayat'); });
  }, [item.id, outletId]);

  return (
    <div className="fixed inset-0 z-[130] bg-[#313030]/60 flex items-center justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))]" onClick={onClose}>
      <div className="bg-white w-full max-w-md max-h-[80dvh] overflow-y-auto rounded-3xl border border-[#e0e0e0] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 bg-white border-b border-[#f0f0f0] px-4 py-3.5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-black uppercase tracking-wider text-slate-400">Riwayat Distribusi</p>
            <h2 className="mt-0.5 text-base font-black text-[#313030] break-words leading-snug">{item.service_name}</h2>
            <p className="text-xs text-slate-500 mt-0.5"><span className="font-mono font-bold text-[#5f1340]">{item.order_no}</span> · {fmtQty(item.qty)} {item.unit}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Tutup" className="w-8 h-8 rounded-xl border border-[#e0e0e0] grid place-items-center cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4">
          {rows == null ? (
            <div className="py-10 grid place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#5f1340]" /></div>
          ) : error ? (
            <p className="text-sm font-bold text-rose-700">{error}</p>
          ) : !rows.length ? (
            <p className="py-6 text-center text-sm text-slate-500">Belum ada riwayat distribusi.</p>
          ) : (
            <ol className="flex flex-col gap-2.5">
              {rows.map((r, i) => {
                const pcs = (r.bags || []).reduce((sum, b) => sum + (Number(b.qty_pcs) || 0), 0);
                return (
                  <li key={r.id} className="rounded-2xl border border-[#ececec] p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 text-[15px] font-black text-[#313030] leading-snug">
                        <span className="text-slate-400 font-bold mr-1">{i + 1}.</span>
                        {shortOutlet(r.from_outlet_name)} <ArrowRight className="inline h-3.5 w-3.5 text-slate-400 -mt-0.5" /> {shortOutlet(r.to_outlet_name)}
                      </p>
                      <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-black ${STATUS_TONE[r.status] || ''}`}>{r.status}</span>
                    </div>
                    <dl className="mt-2 grid grid-cols-[72px_1fr] gap-x-2 gap-y-1 text-xs">
                      {r.purpose === 'kembali' && !r.carried_by_name && r.receive_mode !== 'otomatis' ? (<>
                        <dt className="text-slate-400 font-bold">Diambil</dt>
                        <dd className="text-slate-700">
                          {fmtDateTime(r.sent_at)}{r.sent_by_name ? ` · ${titleName(r.sent_by_name)}` : ''}
                          <span className="block text-[11px] text-amber-700 font-bold">Langsung oleh outlet nota, belum diserahkan outlet pengerja</span>
                        </dd>
                      </>) : (<>
                        <dt className="text-slate-400 font-bold">Dikirim</dt>
                        <dd className="text-slate-700">{fmtDateTime(r.sent_at)}{r.sent_by_name ? ` · ${titleName(r.sent_by_name)}` : ''}</dd>
                      </>)}
                      {r.carried_by_name && (<>
                        <dt className="text-slate-400 font-bold">Diserahkan</dt>
                        <dd className="text-slate-700">{titleName(r.carried_by_name)}</dd>
                      </>)}
                      {r.status === 'Dibatalkan' && (<>
                        <dt className="text-slate-400 font-bold">Dibatalkan</dt>
                        <dd className="text-slate-700">{fmtDateTime(r.cancelled_at)}{r.cancelled_by_name ? ` · ${titleName(r.cancelled_by_name)}` : ''}</dd>
                      </>)}
                      {r.received_at && (<>
                        <dt className="text-slate-400 font-bold">Diterima</dt>
                        <dd className="text-slate-700">
                          {r.receive_mode === 'otomatis' ? 'Data lama' : `${fmtDateTime(r.received_at)}${r.received_by_name ? ` · ${titleName(r.received_by_name)}` : ''}`}
                          {r.receive_mode && !['otomatis', 'tanpa_qc'].includes(r.receive_mode) && (
                            <span className="block text-[11px] text-slate-500">{RECEIVE_MODE_LABEL[r.receive_mode]}</span>
                          )}
                        </dd>
                      </>)}
                      {r.kg_received != null && (<>
                        <dt className="text-slate-400 font-bold">Berat</dt>
                        <dd className="text-slate-700">{fmtQty(r.kg_received)} kg <span className="text-slate-400">(nota {fmtQty(r.qty)} kg)</span></dd>
                      </>)}
                      {pcs > 0 && (<>
                        <dt className="text-slate-400 font-bold">Jumlah</dt>
                        <dd className="text-slate-700">{pcs} pcs</dd>
                      </>)}
                      {r.qc_notes && (<>
                        <dt className={`font-bold ${r.qc_status === 'temuan' ? 'text-red-600' : 'text-slate-400'}`}>{r.qc_status === 'temuan' ? 'Temuan' : 'Catatan'}</dt>
                        <dd className={`whitespace-pre-wrap break-words ${r.qc_status === 'temuan' ? 'font-bold text-red-700' : 'text-slate-700'}`}>{r.qc_notes}</dd>
                      </>)}
                      {r.hold_status && (<>
                        <dt className="text-slate-400 font-bold">Hold</dt>
                        <dd className="font-bold text-amber-800">
                          {HOLD_LABEL[r.hold_status]}
                          {r.hold_resolved_at && <span className="block font-normal text-[11px] text-slate-500">{fmtDateTime(r.hold_resolved_at)}{r.hold_resolved_by_name ? ` · ${titleName(r.hold_resolved_by_name)}` : ''}</span>}
                        </dd>
                      </>)}
                    </dl>
                    {(r.photos || []).length > 0 && (
                      <div className="mt-2 flex gap-2 overflow-x-auto">
                        {r.photos.map((u) => (
                          <a key={u} href={u} target="_blank" rel="noreferrer" className="shrink-0">
                            <img src={u} alt="Foto QC Penerimaan" className="h-14 w-14 rounded-lg object-cover border border-[#e0e0e0]" />
                          </a>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
