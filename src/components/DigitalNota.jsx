import React, { useMemo } from 'react';
import { buildCustomerTrackingUrl } from '../utils/customerTrackingUrl.js';
import { DEFAULT_CUSTOMER_SETTINGS } from '../utils/printerSettings.js';
import { WIB_TZ, addWibDays, toWibDateKey } from '../utils/wib.js';
import { getNotaPricing, itemParfumeLabel } from '../utils/notaPricing.js';
import { getMemberNotaRows, groupNotaItems } from '../utils/notaLayout.js';

/**
 * Satu sumber kalimat nota digital (WhatsApp / preview).
 * Teks saja. Tidak mengirim gambar nota / gambar barcode.
 */

function formatRp(n) {
  return `Rp${Number(n || 0).toLocaleString('id-ID')}`;
}

function paymentLabel(receipt) {
  const ps = receipt?.paymentStatus || 'Outstanding';
  if (ps === 'Lunas') return 'Lunas';
  if (ps === 'DP') return `DP (${formatRp(receipt?.paidAmount)})`;
  return 'Belum Lunas';
}

function formatQtyUnit(it) {
  const display = String(it?.qtyDisplay || '').trim();
  if (display) return display.replace(/(\d)\.(\d)/g, '$1,$2');
  const qty = Number(it?.qty);
  const n = Number.isFinite(qty) ? qty : 1;
  const unit = it?.unit || 'Pcs';
  const num = /kg/i.test(unit)
    ? n.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : n.toLocaleString('id-ID', { maximumFractionDigits: 2 });
  return `${num} ${unit}`;
}

/**
 * Per layanan (item kembar sudah digabung seperti nota thermal):
 *   ✦ *Cuci Kering Kiloan*
 *   ↳ 5,0 Kg × Rp8.000
 *   *Rp40.000*
 */
function itemBlock(it) {
  const name = it?.name || it?.serviceName || 'Layanan';
  const unit = Number(it?.unitPrice) || 0;
  const sub = Number(it?.effectiveSubtotal ?? it?.subtotal) || 0;
  const parf = itemParfumeLabel(it);
  return [
    `✦ *${name}*`,
    `↳ ${formatQtyUnit(it)}${unit > 0 ? ` × ${formatRp(unit)}` : ''}`,
    ...(parf ? [`↳ 🌸 Parfum ${parf}`] : []),
    ...(it?.isGoGreen ? [`↳ 🌱 Go-Green${Number(it.goGreenDiscount) > 0 ? ` -${formatRp(it.goGreenDiscount)}` : ''}`] : []),
    `*${formatRp(sub)}*`
  ].join('\n');
}

function parseDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' && /Jam|Hari Kerja/i.test(value)) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function wibParts(d) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: WIB_TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(d);
}

function formatStamp(value, addDays = 0) {
  let d = parseDate(value);
  if (!d) return '-';
  if (addDays) {
    const key = toWibDateKey(d);
    const shifted = addWibDays(key, addDays);
    if (!shifted) return '-';
    const src = wibParts(d);
    const hh = src.find((p) => p.type === 'hour')?.value || '00';
    const mm = src.find((p) => p.type === 'minute')?.value || '00';
    d = new Date(`${shifted}T${hh}:${mm}:00+07:00`);
  }
  const parts = wibParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('day')}/${get('month')}/${get('year')} · ${get('hour')}:${get('minute')}`;
}

function selesaiStamp(receipt) {
  const est = receipt?.estimatedCompletion;
  if (est && !/Jam|Hari Kerja/i.test(String(est))) {
    const formatted = formatStamp(est);
    if (formatted !== '-') return formatted;
  }
  if (receipt?.estimatedAt) {
    const formatted = formatStamp(receipt.estimatedAt);
    if (formatted !== '-') return formatted;
  }
  if (receipt?.estimatedFinishedAt) {
    const formatted = formatStamp(receipt.estimatedFinishedAt);
    if (formatted !== '-') return formatted;
  }
  // Fallback hanya untuk nota lama tanpa estimasi tersimpan
  const base = receipt?.createdAtRaw || receipt?.createdAt;
  return formatStamp(base, getNotaPricing(receipt).isExpress ? 1 : 2);
}

/** Rincian harga asli → express → promo, hanya bila ada express / promo. */
function pricingLines(pricing) {
  if (!pricing.showBreakdown) return [];
  const lines = [];
  if (pricing.hasSurcharge || pricing.hasParfume || pricing.hasGoGreen) {
    lines.push(`Subtotal: ${formatRp(pricing.subtotal)}`);
    if (pricing.hasSurcharge) lines.push(`Biaya Express: +${formatRp(pricing.surcharge)}`);
    if (pricing.hasParfume) lines.push(`Parfum: +${formatRp(pricing.parfumeTotal)}`);
    if (pricing.hasGoGreen) lines.push(`Kemasan Go-Green: -${formatRp(pricing.goGreenTotal)}`);
  }
  lines.push(`Harga normal: ${formatRp(pricing.original)}`);
  if (pricing.hasManualPromo) {
    lines.push(`🎁 Promo ${pricing.promoName}: -${formatRp(pricing.manualDiscount)}`);
  }
  if (pricing.hasMemberPromo) {
    lines.push(`💳 Promo Member ${pricing.memberPromoName}: -${formatRp(pricing.memberDiscount)}`);
  }
  lines.push('');
  return lines;
}

const RULE = '━━━━━━━━━━━━━━';

/** Blok member (Tipe Member, Saldo Sebelum, Saldo Terakhir, Masa Aktif); kosong bila bukan member. */
function memberLines(receipt) {
  const rows = getMemberNotaRows(receipt);
  if (!rows.length) return [];
  return ['', '💳 *MEMBER WASCHEN*', ...rows.map(([label, value]) => `${label}: ${label === 'Saldo Terakhir' ? `*${value}*` : value}`)];
}

/**
 * Ringkasan rincian pesanan untuk chat WA.
 */
export function buildDigitalNotaBody(receipt) {
  if (!receipt) return '';
  const orderNo = receipt.id || receipt.orderNo || '';
  const items = Array.isArray(receipt.items) ? receipt.items : [];
  const pricing = getNotaPricing(receipt);
  const groups = groupNotaItems(items);
  const detail = items.length
    ? groups.map(itemBlock).join('\n\n')
    : `✦ *${receipt.serviceType || receipt.category || 'Layanan Laundry'}*`;

  return [
    '*WASCHEN PREMIUM LAUNDRY*',
    '',
    `*NOTA ${orderNo}*`,
    ...(pricing.isExpress ? ['⚡ *NOTA EXPRESS*'] : []),
    '',
    `Pelanggan: ${receipt.customerName || 'Pelanggan'}`,
    `Outlet: ${receipt.branch || '-'}`,
    `Terima: ${formatStamp(receipt.createdAtRaw || receipt.createdAt)}`,
    `Selesai: ${selesaiStamp(receipt)}`,
    ...(receipt.generalNotes && String(receipt.generalNotes).trim() && String(receipt.generalNotes).trim() !== '-'
      ? [`Catatan: ${String(receipt.generalNotes).trim()}`]
      : []),
    '',
    '*DETAIL PESANAN*',
    '',
    detail,
    '',
    RULE,
    '',
    ...pricingLines(pricing),
    `*TOTAL · ${formatRp(receipt.grandTotal)}*`,
    ...(pricing.saved > 0 ? [`_Anda hemat ${formatRp(pricing.saved)}_`] : []),
    `Pembayaran: *${paymentLabel(receipt)}*`,
    ...memberLines(receipt)
  ].join('\n');
}

/**
 * Teks lengkap yang di-prefill ke chat WhatsApp.
 * Wajib punya trackingUrl + accessCode yang valid dari server.
 */
export function buildDigitalNotaMessage(receipt, _settings = DEFAULT_CUSTOMER_SETTINGS) {
  const orderNo = receipt?.id || receipt?.orderNo || '';
  const trackingUrl = String(receipt?.trackingUrl || buildCustomerTrackingUrl(orderNo) || '').trim();
  const accessCode = String(receipt?.accessCode || '').replace(/\D/g, '');
  const body = buildDigitalNotaBody(receipt);
  const thanks = [
    '*Terima kasih telah mempercayakan perawatan pakaian Anda kepada Waschen*',
    '*Total Care for Happy Life*'
  ];

  if (!orderNo) {
    return 'Nomor nota tidak valid. Hubungi kasir Waschen.';
  }

  const track = (!trackingUrl || !/^https?:\/\//i.test(trackingUrl))
    ? 'PERHATIAN: Link tracking belum tersedia. Mohon hubungi kasir Waschen untuk mengirim ulang nota digital.'
    : (!/^\d{4}$/.test(accessCode)
      ? 'PERHATIAN: Kode akses belum siap. Mohon hubungi kasir Waschen untuk mengirim ulang nota digital.'
      : `${trackingUrl} · Kode *${accessCode}*`);

  return [
    body,
    '',
    '📦 *Lacak Pesanan & Syarat Ketentuan*',
    track,
    '',
    ...thanks
  ].join('\n');
}

/** @deprecated pakai buildDigitalNotaMessage */
export const buildCustomerNotaWhatsAppText = buildDigitalNotaMessage;

/**
 * Preview teks nota digital (opsional di UI).
 */
export default function DigitalNota({
  receipt,
  settings = DEFAULT_CUSTOMER_SETTINGS,
  className = ''
}) {
  const message = useMemo(
    () => (receipt ? buildDigitalNotaMessage(receipt, settings) : ''),
    [receipt, settings]
  );

  if (!receipt) return null;

  return (
    <div
      className={`rounded-2xl border border-[#e0e0e0] bg-[#fffefb] p-4 font-mono text-[11px] leading-relaxed text-slate-800 whitespace-pre-wrap ${className}`}
    >
      {message}
    </div>
  );
}
