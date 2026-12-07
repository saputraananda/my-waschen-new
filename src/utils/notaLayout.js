import { PERHATIAN_ITEMS } from './printerSettings.js';
import { formatEmployeeName } from './FormatName.js';
import { getCustomerTrackingQrValue } from './customerTrackingUrl.js';
import { WIB_TZ, addWibDays, toWibDateKey } from './wib.js';

export { PERHATIAN_ITEMS };

export function rupiah(n) {
  return `Rp${Number(n || 0).toLocaleString('id-ID')}`;
}

/** Format tanggal nota: "Kamis, 27/08/26 14:03" — selalu Asia/Jakarta */
export function formatNotaDateTime(value, addDays = 0) {
  if (!value && addDays === 0) return '-';

  let d = null;
  if (value instanceof Date) {
    d = value;
  } else if (typeof value === 'string') {
    if (/^\s*[A-Za-zÀ-ÿ]+,/.test(value) || value.includes('Jam') || value.includes('Hari')) {
      if (addDays === 0) return value;
    }
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) d = parsed;
  } else if (typeof value === 'number') {
    d = new Date(value);
  }

  if (!d || Number.isNaN(d.getTime())) {
    d = new Date();
  }

  if (addDays) {
    const key = toWibDateKey(d);
    const shifted = addWibDays(key, addDays);
    // noon WIB agar tidak geser hari
    d = new Date(`${shifted}T12:00:00+07:00`);
  }

  const parts = new Intl.DateTimeFormat('id-ID', {
    timeZone: WIB_TZ,
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  const weekday = get('weekday');
  const cap = weekday ? weekday.charAt(0).toUpperCase() + weekday.slice(1) : '';
  return `${cap}, ${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

export function getQrValue(receipt) {
  // Arahkan ke Waschen Customer /tracking — bukan origin POS
  const url = getCustomerTrackingQrValue(receipt);
  if (url) return url;
  // Fallback aman: hanya nomor nota (bukan URL POS yang salah)
  return String(receipt?.id || '').trim();
}

export function getRemaining(receipt) {
  return Math.max(0, (Number(receipt?.grandTotal) || 0) - (Number(receipt?.paidAmount) || 0));
}

export function getPaymentStatusShort(receipt) {
  const ps = receipt?.paymentStatus || 'Lunas';
  if (ps === 'Lunas') return 'Lunas';
  if (ps === 'DP') return 'DP';
  return 'Belum Lunas';
}

export function getReceivedLabel(receipt) {
  return formatNotaDateTime(receipt?.createdAtRaw || receipt?.createdAt || new Date());
}

export function getEstimasiLabel(receipt) {
  if (receipt?.estimatedCompletion
    && !/Jam|Hari Kerja/i.test(String(receipt.estimatedCompletion))) {
    return formatNotaDateTime(receipt.estimatedCompletion);
  }
  if (receipt?.estimatedAt) return formatNotaDateTime(receipt.estimatedAt);
  if (receipt?.estimatedFinishedAt) return formatNotaDateTime(receipt.estimatedFinishedAt);
  // Fallback hanya untuk nota lama tanpa estimasi tersimpan

  const base = receipt?.createdAtRaw || receipt?.createdAt || new Date();
  const days = receipt?.isExpress ? 1 : 2;
  // Kalau estimasi teks bebas (1x24 Jam), tetap hitung tanggal konkret untuk nota
  return formatNotaDateTime(base, days);
}

export function getOutletPhone(receipt) {
  return receipt?.outletPhone
    || localStorage.getItem('activeOutletPhone')
    || localStorage.getItem('outletPhone')
    || '';
}

export function getOutletAddress(receipt) {
  return receipt?.outletAddress
    || receipt?.branchAddress
    || receipt?.branch
    || '';
}

export function countTotalBarang(items = []) {
  return items.reduce((sum, it) => {
    const q = Number(it.qty);
    if (!Number.isNaN(q) && q > 0) return sum + q;
    // fallback: parse dari qtyDisplay "3 kg" / "2 Pcs"
    const m = String(it.qtyDisplay || '').match(/([\d.]+)/);
    return sum + (m ? parseFloat(m[1]) || 1 : 1);
  }, 0);
}

/**
 * Gabungkan item kembar supaya nota tidak panjang:
 * 8 baris "1 Pcs - Celana Panjang/Jeans" → 1 baris "8 Pcs - Celana Panjang/Jeans".
 * Kunci gabung: nama layanan + satuan + harga satuan + Dry Clean. Item kiloan (KG / qty pecahan)
 * tetap per baris karena tiap timbangan berbeda. Urutan mengikuti kemunculan pertama.
 */
export function groupNotaItems(items = []) {
  const groups = new Map();
  const out = [];
  for (const it of items || []) {
    const qty = Number(it.qty);
    const qtyText = String(it.qtyDisplay || '');
    const unit = (qtyText.replace(/^[\d.,\s]+/, '').trim() || String(it.unit || 'Pcs')).trim();
    const isKg = /^kg$/i.test(unit) || /kg/i.test(String(it.unit || '')) || !(Number.isInteger(qty) && qty > 0);
    if (isKg) {
      out.push(it);
      continue;
    }
    const name = String(it.name || it.serviceName || 'Layanan').trim();
    const key = [name.toLowerCase(), unit.toLowerCase(), getUnitPrice(it), it.isDryClean ? 1 : 0, it.isCleanox ? 1 : 0,
      String(it.parfumeName || '').toLowerCase(), it.isGoGreen ? 1 : 0].join('|');
    const g = groups.get(key);
    if (!g) {
      const copy = { ...it, qty, qtyDisplay: `${qty} ${unit}`, _unitLabel: unit };
      groups.set(key, copy);
      out.push(copy);
      continue;
    }
    g.qty += qty;
    g.qtyDisplay = `${g.qty} ${g._unitLabel}`;
    g.parfumePrice = (Number(g.parfumePrice) || 0) + (Number(it.parfumePrice) || 0);
    g.goGreenDiscount = (Number(g.goGreenDiscount) || 0) + (Number(it.goGreenDiscount) || 0);
    if (it.subtotal != null || g.subtotal != null) g.subtotal = (Number(g.subtotal) || 0) + (Number(it.subtotal) || 0);
    if (it.effectiveSubtotal != null || g.effectiveSubtotal != null) {
      g.effectiveSubtotal = (Number(g.effectiveSubtotal || g.subtotal) || 0) + (Number(it.effectiveSubtotal || it.subtotal) || 0);
    }
  }
  return out;
}

export function formatItemTitle(item) {
  // Internal style: "12.6 KG - Setrika (Kg)"
  const qty = item.qtyDisplay || (item.qty != null ? `${item.qty}` : '');
  const name = item.name || item.serviceName || 'Layanan';
  if (qty) return `${qty} - ${name}`;
  return name;
}

export function formatCustomerItemName(item) {
  // Customer style: "Sandal Dewasa 1 PCS"
  const name = item.name || item.serviceName || 'Layanan';
  const qty = item.qtyDisplay || '';
  if (!qty) return name;
  // Jika nama belum mengandung qty
  if (String(name).toLowerCase().includes(String(qty).toLowerCase().split(' ')[0])) {
    return name;
  }
  return `${name} ${qty}`.trim();
}

export function getUnitPrice(item) {
  if (item.unitPrice != null) return Number(item.unitPrice) || 0;
  const qty = Number(item.qty);
  const sub = Number(item.effectiveSubtotal || item.subtotal) || 0;
  if (qty > 0) return Math.round(sub / qty);
  return sub;
}

export function getItemQtyCount(item) {
  const q = Number(item.qty);
  if (!Number.isNaN(q) && q > 0) {
    // untuk kg tampilkan sebagai 1 barang per line item di style referensi "N Barang"
    // referensi: "- 2 Barang" untuk 2 pasang
    return Number.isInteger(q) ? q : 1;
  }
  const m = String(item.qtyDisplay || '').match(/([\d.]+)/);
  if (!m) return 1;
  const n = parseFloat(m[1]);
  return Number.isInteger(n) ? n : 1;
}

export function getCashierStamp(receipt) {
  const when = (() => {
    try {
      const d = receipt?.createdAtRaw ? new Date(receipt.createdAtRaw) : new Date();
      if (Number.isNaN(d.getTime())) return new Date().toLocaleString('id-ID');
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const yyyy = d.getFullYear();
      const hh = String(d.getHours()).padStart(2, '0');
      const mi = String(d.getMinutes()).padStart(2, '0');
      return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
    } catch {
      return '';
    }
  })();
  // Nota cukup nama depan pembuat nota (mis. "Annisa Puspa" -> "Annisa")
  const name = formatEmployeeName(receipt?.cashierName || receipt?.cashierFullName || 'Kasir').split(/\s+/)[0];
  return `${when} ${name}`.trim();
}

/** Nomor urut nota di outlet pada hari itu: "#1", "#2", dst. */
export function getRackOrMeta(receipt) {
  const n = Number(receipt?.queueNo);
  return Number.isFinite(n) && n > 0 ? `#${Math.round(n)}` : '';
}

const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

/** "2027-05-22" → "22 Mei 2027" (tanpa geser zona waktu). */
export function formatMemberDate(ymd) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '-';
  return `${Number(m[3])} ${MONTHS_ID[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

/**
 * Baris blok MEMBER di nota customer (receipt.memberInfo dari /member-info; null = bukan member).
 * Hasil: [[label, nilai], ...] — Tipe Member, Saldo Sebelum, Saldo Terakhir, Masa Aktif.
 */
export function getMemberNotaRows(receipt) {
  const m = receipt?.memberInfo;
  if (!m) return [];
  const rows = [
    ['Tipe Member', m.tier || 'Member'],
    ['Saldo Sebelum', rupiah(m.balanceBefore)]
  ];
  rows.push(['Saldo Terakhir', rupiah(m.balanceAfter)]);
  rows.push(['Masa Aktif', m.expiresAt ? `s/d ${formatMemberDate(m.expiresAt)}${m.isExpired ? ' (habis)' : ''}` : '-']);
  return rows;
}
