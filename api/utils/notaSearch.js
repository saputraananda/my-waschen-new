/**
 * Pola pencarian nota (POS & Waschen Mobile memakai aturan yang sama).
 *
 * - Ketik ANGKA saja (mis. 123456)  → nomor nota dicocokkan dari DIGIT TERAKHIR:
 *   WLCG22123456 cocok, WLCG12345677 tidak.
 * - Ketik selain angka (mis. WLCG22 / nama) → "mengandung" seperti biasa.
 * - No. HP: angka < 8 digit tidak dicocokkan ke no. HP (potongan pendek nota sering kebetulan
 *   ada di tengah no. HP pelanggan lain). No. HP lengkap / nama tetap "mengandung".
 *
 * Pola null dipakai di `col LIKE ?` → hasilnya NULL (tidak cocok), aman di dalam OR.
 * Salinan aturan ada di: waschen-mobile/api/utils/notaSearch.js, my-waschen-new/src/utils/notaSearch.js.
 */
/**
 * Kondisi cari QC (Update Progres): HANYA nomor nota & nama customer (sama dengan Waschen Mobile).
 * - Angka saja → nomor nota berakhiran angka itu (digit terakhir sama persis); tidak ke nama.
 * - Selain itu → nomor nota mengandung teks (nomor lengkap) atau nama customer mengandung teks.
 * Butuh alias t (tr_transaction) & c (mst_customer).
 */
export function notaSearchWhere(sp) {
  return sp.digitsOnly
    ? { sql: '(t.order_no LIKE ?)', params: [sp.nota] }
    : { sql: '(t.order_no LIKE ? OR c.name LIKE ?)', params: [sp.nota, sp.text] };
}

export function notaSearchPatterns(raw) {
  const q = String(raw ?? '').trim();
  const digitsOnly = /^\d+$/.test(q);
  return {
    q,
    digitsOnly,
    nota: digitsOnly ? `%${q}` : `%${q}%`,
    text: `%${q}%`,
    phone: digitsOnly && q.length < 8 ? null : `%${q}%`
  };
}
