// Realtime stok outlet: siarkan ke layar POS (socket 'stock:updated') dan Waschen Mobile (domain 'stock').
// Dipanggil setelah Approve/Tolak Barang Masuk, Set stok, atau saat SuperApp / Mobile mengabari.
import { getIO } from '../socket.js';

function notifyMobile(outletId, kind) {
  const secret = process.env.WASCHEN_MOBILE_REALTIME_SECRET;
  if (!secret) return;
  const base = (process.env.WASCHEN_MOBILE_API_URL || 'http://127.0.0.1:9001').replace(/\/$/, '');
  fetch(`${base}/api/realtime/notify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Realtime-Secret': secret },
    body: JSON.stringify({ domain: 'stock', outletId, action: kind, meta: { source: 'pos' } }),
    signal: AbortSignal.timeout(5000)
  }).catch((err) => console.warn('[stockRealtime mobile] skipped:', err.cause?.code || err.message));
}

/**
 * kind: 'incoming' (kiriman / petty cash baru atau diproses) | 'stock' (angka stok berubah)
 * source: siapa pengubahnya — 'mobile' tidak dikabari balik ke Mobile.
 */
export function broadcastStockChanged(outletIds, { kind = 'stock', source = 'pos' } = {}) {
  const ids = [...new Set((Array.isArray(outletIds) ? outletIds : [outletIds]).map(Number).filter(Boolean))];
  if (!ids.length) return;
  const io = getIO();
  for (const outletId of ids) {
    io?.emit('stock:updated', { outletId, kind, source, at: new Date().toISOString() });
    if (source !== 'mobile' && source !== 'superapp') notifyMobile(outletId, kind);
  }
}
