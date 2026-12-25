import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { PackageCheck, Loader2, ArrowRight, ExternalLink, Truck } from 'lucide-react';
import PinVerifyModal from '../Shift/PinVerifyModal.jsx';
import { distCfg, DIST_API, fmtQty } from './api.js';

const ITEM_CHECK_CLS = 'h-4 w-4 shrink-0 rounded border-slate-300 accent-[#5f1340] cursor-pointer';
const CHECK_CLS = 'h-[18px] w-[18px] shrink-0 rounded border-slate-300 accent-[#5f1340] cursor-pointer';
const shortOutlet = (n) => String(n || '-').replace(/^(waschen laundry|drop point)\s+/i, '');

/**
 * Item Ambil di Outlet yang selesai packing di outlet ini (bukan outlet nota) → menunggu dibawa
 * kembali ke outlet nota. Frontliner outlet ini memasukkan PIN saat menyerahkan, baru tercatat Dikirim.
 * Customer yang datang langsung ke sini: buka nota, frontliner menyelesaikannya di halaman detail.
 */
export default function ReturnPanel({ outletId, refreshKey, onChanged }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [selected, setSelected] = useState(() => new Set());
  const [pinOpen, setPinOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(() => {
    axios.get(`${DIST_API}/items`, distCfg(outletId, { filter: 'ready' }))
      .then((res) => {
        const list = (res.data?.data || []).filter((r) => r.ready_return);
        setRows(list);
        // Default semua tercentang; item yang hilang dari daftar ikut terlepas
        setSelected((prev) => {
          const ids = new Set(list.map((r) => r.id));
          const keep = [...prev].filter((id) => ids.has(id));
          return new Set(keep.length ? keep : list.map((r) => r.id));
        });
      })
      .catch(() => setRows([]))
      .finally(() => setLoaded(true));
  }, [outletId]);
  useEffect(() => { load(); }, [load, refreshKey]);

  // Kelompok per outlet tujuan → per nota
  const dests = useMemo(() => {
    const byDest = new Map();
    rows.forEach((r) => {
      const dk = String(r.nota_outlet_id);
      if (!byDest.has(dk)) byDest.set(dk, { id: dk, name: shortOutlet(r.nota_outlet_name), notas: new Map(), count: 0 });
      const d = byDest.get(dk);
      if (!d.notas.has(r.transaction_id)) d.notas.set(r.transaction_id, { head: r, items: [] });
      d.notas.get(r.transaction_id).items.push(r);
      d.count += 1;
    });
    return [...byDest.values()].map((d) => ({ ...d, notas: [...d.notas.values()] }));
  }, [rows]);

  const setMany = (items, on) => setSelected((prev) => {
    const next = new Set(prev);
    items.forEach((it) => (on ? next.add(it.id) : next.delete(it.id)));
    return next;
  });
  const allOn = (items) => items.length > 0 && items.every((it) => selected.has(it.id));
  /** ref checkbox: setengah tercentang bila baru sebagian item terpilih */
  const partial = (items) => (el) => {
    if (el) el.indeterminate = !allOn(items) && items.some((it) => selected.has(it.id));
  };

  const chosen = rows.filter((r) => selected.has(r.id));
  const chosenDests = [...new Set(chosen.map((r) => shortOutlet(r.nota_outlet_name)))];

  const submit = async ({ pin }) => {
    setSaving(true);
    setError('');
    try {
      const res = await axios.post(`${DIST_API}/return`, { itemIds: chosen.map((r) => r.id), pin }, distCfg(outletId));
      setPinOpen(false);
      setNotice(res.data?.message || 'Item dibawa.');
      setSelected(new Set());
      load();
      onChanged();
    } catch (err) {
      setPinOpen(false);
      setError(err.response?.data?.message || 'Gagal mencatat item dibawa');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 sm:gap-4">
      {notice && <p className="text-sm font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-2.5">{notice}</p>}
      {error && <p className="text-sm font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-2.5">{error}</p>}

      {loaded && !rows.length && (
        <div className="bg-white border border-[#e9e9e9] rounded-3xl py-12 flex flex-col items-center gap-2 text-center">
          <PackageCheck className="h-9 w-9 text-slate-300" />
          <p className="text-sm font-bold text-slate-500">Belum ada item yang siap kembali.</p>
        </div>
      )}

      {dests.map((d) => {
        const destItems = d.notas.flatMap((n) => n.items);
        return (
          <div key={d.id} className="bg-white border border-[#e9e9e9] rounded-3xl overflow-hidden">
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 sm:px-5 py-3 bg-[#faf7f9] border-b border-[#eee] cursor-pointer">
              <input type="checkbox" className={CHECK_CLS} checked={allOn(destItems)} ref={partial(destItems)}
                onChange={() => setMany(destItems, !allOn(destItems))} aria-label={`Pilih semua ke ${d.name}`} />
              <span className="flex items-center gap-1.5 text-sm sm:text-base font-black text-[#313030]">
                <ArrowRight className="h-4 w-4 text-[#5f1340]" /> Ke {d.name}
              </span>
              <span className="text-xs font-bold text-slate-400 tabular-nums">{d.notas.length} nota · {d.count} item</span>
            </label>

            <div className="grid gap-3 p-3 sm:p-4 lg:grid-cols-2">
              {d.notas.map(({ head, items }) => (
                <article key={head.transaction_id} className="min-w-0 rounded-2xl border border-[#ececec] p-3 sm:p-3.5 flex flex-col gap-2.5">
                  {/* Klik area nota = pilih / lepas semua item nota ini */}
                  <div className="flex items-start gap-2.5 cursor-pointer select-none rounded-xl -m-1 p-1 hover:bg-[#5f1340]/[0.03]"
                    onClick={() => setMany(items, !allOn(items))}>
                    <input type="checkbox" className={`${CHECK_CLS} mt-0.5`} checked={allOn(items)} ref={partial(items)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => setMany(items, !allOn(items))} aria-label={`Pilih semua item ${head.order_no}`} />
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-[15px] sm:text-base font-black text-[#5f1340] break-all leading-tight">{head.order_no}</p>
                      <p className="mt-0.5 text-sm font-extrabold text-[#313030] truncate">{head.customer_name || '-'}</p>
                      {head.customer_address && <p className="text-xs text-slate-500 truncate">{head.customer_address}</p>}
                    </div>
                    <button type="button" title="Customer ambil di outlet ini"
                      onClick={(e) => { e.stopPropagation(); navigate(`/riwayat/${encodeURIComponent(head.order_no)}`, { state: { from: '/distribusi-nota' } }); }}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-black text-slate-500 hover:text-[#5f1340] hover:bg-[#5f1340]/5 cursor-pointer">
                      <ExternalLink className="h-3.5 w-3.5" /> <span className="hidden min-[420px]:inline">Ambil di sini</span><span className="min-[420px]:hidden">Ambil</span>
                    </button>
                  </div>

                  <div className="rounded-xl border border-[#f0f0f0] divide-y divide-[#f3f3f3] overflow-hidden">
                    {items.map((it) => {
                      const on = selected.has(it.id);
                      return (
                        <label key={it.id}
                          className={`flex items-center gap-2.5 px-2.5 sm:px-3 py-2 cursor-pointer transition-opacity hover:bg-[#fafafa] ${on ? '' : 'opacity-45'}`}>
                          <input type="checkbox" className={ITEM_CHECK_CLS} checked={on} onChange={() => setMany([it], !on)}
                            aria-label={`Pilih ${it.service_name}`} />
                          <span className="shrink-0 w-[4.25rem] text-sm font-black tabular-nums text-[#313030]">
                            {fmtQty(it.qty)} <span className="text-[11px] font-bold text-slate-400">{it.unit}</span>
                          </span>
                          <span className="min-w-0 flex-1 flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-[13px] font-semibold text-slate-700">{it.service_name}</span>
                            {it.fulfillment_type === 'Delivery_Kurir' && (
                              <span className="shrink-0 rounded-md bg-sky-50 border border-sky-100 px-1.5 py-px text-[10px] font-black text-sky-700">Delivery</span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          </div>
        );
      })}

      {rows.length > 0 && (
        <div className="sticky bottom-3 z-10 flex items-center gap-3 rounded-2xl bg-white border border-[#e5e5e5] px-3 sm:px-4 py-2.5 shadow-lg">
          <p className="flex-1 min-w-0 text-xs sm:text-sm text-slate-500 truncate">
            {chosen.length ? <>Dipilih <b className="text-[#313030]">{chosen.length} item</b></> : 'Pilih nota yang dibawa'}
          </p>
          <button type="button" disabled={!chosen.length || saving} onClick={() => { setError(''); setNotice(''); setPinOpen(true); }}
            className="shrink-0 inline-flex items-center justify-center gap-2 rounded-xl bg-[#5f1340] px-4 sm:px-5 py-2.5 text-sm font-black text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
            Siap Diambil
          </button>
        </div>
      )}

      {pinOpen && (
        <PinVerifyModal
          outletId={outletId}
          mode="pin"
          title="PIN Frontliner"
          description={`${chosen.length} item siap diambil untuk dikirim ke ${chosenDests.join(", ")}. Masukkan PIN frontliner outlet ini yang menyerahkan barang.`}
          submitLabel="Siap Diambil"
          onCancel={() => setPinOpen(false)}
          onVerified={submit}
        />
      )}
    </section>
  );
}
