/**
 * Pencarian nota di sisi browser — aturan sama dengan api/utils/notaSearch.js:
 * angka saja → nomor nota dicocokkan dari DIGIT TERAKHIR (123456 cocok WLCG22123456,
 * tidak cocok WLCG12345677); selain itu "mengandung". No. HP hanya dicocokkan bila ≥ 8 digit.
 */
const isDigits = (q) => /^\d+$/.test(q);

/** Nomor nota cocok dengan kata cari? */
export function matchNotaNo(notaNo, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  const no = String(notaNo ?? '').toLowerCase();
  return isDigits(q) ? no.endsWith(q) : no.includes(q);
}

/** No. HP cocok? (angka < 8 digit tidak dicocokkan ke no. HP) */
export function matchPhone(phone, query) {
  const q = String(query ?? '').trim();
  if (!q) return true;
  if (isDigits(q) && q.length < 8) return false;
  return String(phone ?? '').includes(q);
}
