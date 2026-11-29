/**
 * Harga parfum per item (Phase 20, Transyogi) = harga parfum × QTY TERTAGIH item.
 * Qty tertagih = subtotal layanan ÷ harga satuan (kiloan ikut minimal kg; satuan 1 pcs per baris).
 * HARUS sama dengan api/utils/orderExtras.js (server menolak nota bila total berbeda).
 */
export function billedQty(subtotal, unitPrice, fallbackQty = 1) {
  const unit = Number(unitPrice) || 0;
  const q = unit > 0 ? (Number(subtotal) || 0) / unit : Number(fallbackQty) || 1;
  return Math.round(q * 10000) / 10000;
}

export function parfumeLinePrice(parfumePrice, subtotal, unitPrice, fallbackQty = 1) {
  const price = Number(parfumePrice) || 0;
  if (price <= 0) return 0;
  return Math.round(price * billedQty(subtotal, unitPrice, fallbackQty));
}
