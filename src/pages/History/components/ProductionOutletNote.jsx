import { Building2 } from 'lucide-react';

/** Waktu DB ("YYYY-MM-DD HH:mm:ss" WIB atau ISO) → "4 Des 2026, 15.58". */
export function fmtAssignedAt(v) {
  if (!v) return '';
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (m && !String(v).endsWith('Z')) {
    const bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return `${Number(m[3])} ${bulan[Number(m[2]) - 1]} ${m[1]}, ${m[4]}.${m[5]}`;
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Badge kecil di baris item: item dikerjakan di outlet lain (Distribusi Drop Point). */
export function ProductionOutletBadge({ it }) {
  if (!it.productionOutletId) return null;
  return (
    <span
      title={`Dikerjakan di ${it.productionOutletName || 'outlet lain'}`}
      className="inline-flex items-center gap-1 text-[9px] font-extrabold text-indigo-800 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded-md"
    >
      <Building2 className="h-2.5 w-2.5" />
      Dikerjakan di {it.productionOutletCode || it.productionOutletName}
    </span>
  );
}

/** Keterangan lengkap di detail item: outlet pengerja + siapa & kapan mendistribusikan. */
export function ProductionOutletNote({ it, notaOutletName }) {
  if (!it.isProduction) return null;
  const distributed = Boolean(it.productionOutletId);
  return (
    <div
      className={`mt-3 rounded-2xl border px-3.5 py-2.5 ${
        distributed ? 'bg-indigo-50 border-indigo-200' : 'bg-white border-[#e0e0e0]'
      }`}
    >
      <span className={`text-[9px] font-bold uppercase tracking-wider block ${distributed ? 'text-indigo-800/70' : 'text-slate-400'}`}>
        Dikerjakan di Outlet
      </span>
      <span className={`text-xs font-black mt-0.5 flex items-center gap-1.5 ${distributed ? 'text-indigo-950' : 'text-[#313030]'}`}>
        <Building2 className="h-3.5 w-3.5 shrink-0" />
        {distributed
          ? `${it.productionOutletName || 'Outlet lain'}${it.productionOutletCode ? ` (${it.productionOutletCode})` : ''}`
          : notaOutletName || 'Outlet nota'}
      </span>
      {distributed ? (
        <span className="text-[11px] font-semibold text-indigo-900/80 mt-1 block leading-snug">
          Didistribusikan dari {notaOutletName || 'outlet nota'}
          {it.productionAssignedByName ? <> oleh <b>{it.productionAssignedByName}</b></> : ' (oleh admin)'}
          {it.productionAssignedAt ? <> pada <b>{fmtAssignedAt(it.productionAssignedAt)}</b></> : ''}
        </span>
      ) : (
        <span className="text-[11px] font-semibold text-slate-400 mt-1 block">Dikerjakan di outlet nota (tidak didistribusikan)</span>
      )}
    </div>
  );
}

/** Ringkasan di kepala nota: item yang didistribusikan ke outlet lain, per outlet. */
export function ProductionOutletSummary({ items = [] }) {
  const groups = new Map();
  for (const it of items) {
    if (!it.productionOutletId) continue;
    const g = groups.get(it.productionOutletId) || { name: it.productionOutletName || it.productionOutletCode, count: 0 };
    g.count += 1;
    groups.set(it.productionOutletId, g);
  }
  if (!groups.size) return null;
  const total = items.filter((it) => it.isProduction).length;
  return (
    <p className="mt-1.5 inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-900">
      <Building2 className="h-3.5 w-3.5 shrink-0" />
      Dikerjakan di:{' '}
      {[...groups.values()].map((g) => `${g.name} (${g.count}${total ? `/${total}` : ''} item)`).join(' · ')}
    </p>
  );
}
