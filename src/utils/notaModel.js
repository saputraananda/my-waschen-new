import { on, PERHATIAN_ITEMS } from './printerSettings.js';
import { getNotaPricing, itemParfumeLabel, hasItemParfume } from './notaPricing.js';
import {
  rupiah,
  getQrValue,
  getRemaining,
  getPaymentStatusShort,
  getReceivedLabel,
  getEstimasiLabel,
  getOutletPhone,
  getOutletAddress,
  countTotalBarang,
  formatItemTitle,
  formatCustomerItemName,
  getUnitPrice,
  getItemQtyCount,
  getCashierStamp,
  getRackOrMeta,
  groupNotaItems,
  getMemberNotaRows
} from './notaLayout.js';

/** Rincian split payment (>1 metode) dari receipt.payments; null bila satu metode. */
const splitPaysOf = (receipt) => {
  const list = Array.isArray(receipt?.payments) ? receipt.payments.filter((p) => Number(p?.amount) > 0) : [];
  return list.length > 1 ? list : null;
};
const hasCashPart = (receipt) => /^tunai$/i.test(String(receipt?.paymentMethod || '').trim())
  || (splitPaysOf(receipt) || []).some((p) => /^tunai$/i.test(String(p.method || '').trim()));

/** Lebar karakter efektif 58mm */
export const NOTA_WIDTH = 32;
// Selebar baris teks (32 kolom) supaya angka rata kanan sejajar ujung garis
export const NOTA_DASH = '-'.repeat(NOTA_WIDTH);

export function wrapNotaText(str, width = NOTA_WIDTH) {
  const raw = String(str ?? '');
  if (!raw) return [''];
  const words = raw.split(/\s+/);
  const lines = [];
  let cur = '';

  const flushLong = (word) => {
    for (let i = 0; i < word.length; i += width) {
      lines.push(word.slice(i, i + width));
    }
  };

  for (const word of words) {
    if (!word) continue;
    if (word.length > width) {
      if (cur) {
        lines.push(cur);
        cur = '';
      }
      flushLong(word);
      continue;
    }
    if (!cur) cur = word;
    else if (`${cur} ${word}`.length <= width) cur = `${cur} ${word}`;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

export function padNotaRow(left, right, width = NOTA_WIDTH) {
  const L = String(left ?? '');
  const R = String(right ?? '');
  if (L.length + R.length >= width) {
    const maxL = Math.max(0, width - R.length - 1);
    return `${L.slice(0, maxL)} ${R}`.slice(0, width);
  }
  return L + ' '.repeat(width - L.length - R.length) + R;
}

/** Satu baris seperti "Terima": buang koma setelah hari jika lewat lebar kertas */
function estimasiLine(receipt) {
  const text = `Estimasi : ${getEstimasiLabel(receipt)}`;
  return text.length > NOTA_WIDTH ? text.replace(', ', ' ') : text;
}

function T(text, extra = {}) {
  return { type: 'text', text: String(text ?? ''), align: 'left', bold: false, size: 'normal', ...extra };
}

/** "Tipe : Express" / "Tipe : Reguler" (toggle Tipe Pengerjaan) */
function pushTipe(rows, receipt, settings) {
  if (!on(settings, 'show_express')) return;
  const express = getNotaPricing(receipt).isExpress;
  rows.push(T(`Tipe : ${express ? 'EXPRESS' : 'Reguler'}`, express ? { bold: true } : {}));
}

/**
 * Rincian harga: harga asli, biaya express, promo, lalu Grand Total.
 * Tanpa express/promo tetap seperti format lama (Total = Grand Total).
 */
function pushTotals(rows, receipt, settings) {
  const p = getNotaPricing(receipt);
  const showPromo = p.hasPromo && on(settings, 'show_discount');
  if (!p.hasSurcharge && !showPromo && !p.hasParfume && !p.hasGoGreen) {
    rows.push(T(padNotaRow('Total :', rupiah(p.grand))));
    rows.push({ type: 'dash' });
    rows.push(T(padNotaRow('Grand Total', rupiah(p.grand)), { bold: true }));
    return;
  }
  if (p.hasSurcharge || p.hasParfume || p.hasGoGreen) {
    rows.push(T(padNotaRow('Subtotal :', rupiah(p.subtotal))));
    if (p.hasSurcharge) rows.push(T(padNotaRow('Biaya Express :', `+${rupiah(p.surcharge)}`)));
    if (p.hasParfume) rows.push(T(padNotaRow('Parfum :', `+${rupiah(p.parfumeTotal)}`)));
    if (p.hasGoGreen) rows.push(T(padNotaRow('Go-Green :', `-${rupiah(p.goGreenTotal)}`)));
  }
  rows.push(T(padNotaRow('Harga Normal :', rupiah(p.original))));
  if (showPromo && p.hasManualPromo) {
    wrapNotaText(`Promo : ${p.promoName}`).forEach((l) => rows.push(T(l)));
    rows.push(T(padNotaRow('Potongan Promo :', `-${rupiah(p.manualDiscount)}`)));
  }
  if (showPromo && p.hasMemberPromo) {
    wrapNotaText(`Promo Member : ${p.memberPromoName}`).forEach((l) => rows.push(T(l)));
    rows.push(T(padNotaRow('Potongan Member :', `-${rupiah(p.memberDiscount)}`)));
  }
  rows.push({ type: 'dash' });
  rows.push(T(padNotaRow('Grand Total', rupiah(p.grand)), { bold: true }));
  const saved = (showPromo ? p.discount : 0) + p.goGreenTotal;
  // Rata kanan sejajar Grand Total (bukan center: tengah kertas 32 kolom tidak sejajar garis)
  if (saved > 0) rows.push(T(padNotaRow('Anda hemat', rupiah(saved))));
}

/** Baris parfum & Go-Green di bawah item (parfum per item, Phase 20) */
function pushItemExtras(rows, item, withPrice) {
  const parf = withPrice ? itemParfumeLabel(item) : item?.parfumeName;
  if (parf) wrapNotaText(`  Parfum: ${parf}`).forEach((l) => rows.push(T(l)));
  if (item?.isGoGreen) {
    rows.push(T(withPrice && Number(item.goGreenDiscount) > 0
      ? `  Go-Green (-${rupiah(item.goGreenDiscount)})`
      : '  Kemasan Go-Green'));
  }
}

const DC_TAG = '(DC)';
const CLEANOX_TAG = '(Cleanox)';

/** Label per item di belakang nama: "(DC)" dan/atau "(Cleanox)", dicetak bold */
function itemTags(item) {
  return [item?.isDryClean && DC_TAG, item?.isCleanox && CLEANOX_TAG].filter(Boolean).join(' ');
}

/** Teks item dibungkus; akhiran label ("(DC)", "(Cleanox)") saja yang dicetak bold */
function pushItemText(rows, text, item) {
  const tags = itemTags(item);
  const lines = wrapNotaText(tags ? `${text} ${tags}` : text);
  // Label bisa terbungkus ke baris berikutnya → tebalkan akhiran label di baris mana pun
  const tails = [tags, item?.isCleanox && CLEANOX_TAG, item?.isDryClean && DC_TAG].filter(Boolean);
  lines.forEach((l) => {
    const tail = tags ? tails.find((t) => l.endsWith(t)) : null;
    rows.push(T(l, tail ? { boldTail: tail } : {}));
  });
}

/**
 * title (opsional): judul besar yang boleh membungkus beberapa baris di samping QR
 * size 'large': baris lebih besar & dibungkus per kata (nota internal)
 */
function header(qrValue, lines, title = null, size = 'normal') {
  // Baris boleh string atau { text, nowrap: true } (mis. no. telp wajib satu baris)
  const entries = (lines || [])
    .map((l) => (l != null && typeof l === 'object' ? l : { text: l }))
    .filter((l) => l.text != null && String(l.text).length);
  return {
    type: 'header',
    qr: qrValue || null,
    title: title || null,
    size,
    lines: entries.map((l) => String(l.text)),
    nowrap: entries.map((l, i) => (l.nowrap ? i : -1)).filter((i) => i >= 0)
  };
}

/**
 * INTERNAL — QR kiri + nama/telp/rak kanan (referensi gambar 1)
 */
export function buildInternalNotaModel(receipt, settings) {
  const rows = [];
  const rack = getRackOrMeta(receipt);
  const headLines = [];

  const addr = receipt.customerAddress;
  const hasAddr = addr && addr !== '-' && String(addr).trim() !== '';

  if (on(settings, 'show_customer_name')) headLines.push(receipt.customerName || '-');
  if (on(settings, 'show_customer_address') && hasAddr) headLines.push(String(addr).trim());
  if (on(settings, 'show_customer_phone')) headLines.push({ text: receipt.customerPhone || '-', nowrap: true });
  if (rack) headLines.push(String(rack));

  if (on(settings, 'show_qr') || headLines.length) {
    rows.push(header(
      on(settings, 'show_qr') ? getQrValue(receipt) : null,
      headLines,
      null,
      'large'
    ));
  }

  rows.push(T(receipt.id || '', { bold: true, size: 'huge' }));
  pushTipe(rows, receipt, settings);

  if (on(settings, 'show_outlet_name')) {
    // Usahakan satu baris: buang awalan "Waschen Laundry" jika nama outlet kepanjangan
    let outletLine = `Outlet : ${receipt.branch || '-'}`;
    if (outletLine.length > NOTA_WIDTH) outletLine = outletLine.replace(/Outlet : Waschen Laundry +/i, 'Outlet : ');
    wrapNotaText(outletLine).forEach((l) => rows.push(T(l)));
  }
  if (on(settings, 'show_datetime')) {
    wrapNotaText(`Terima : ${getReceivedLabel(receipt)}`).forEach((l) => rows.push(T(l)));
  }

  rows.push(T(estimasiLine(receipt)));

  if (on(settings, 'show_perfume') && !hasItemParfume(receipt.items)) {
    rows.push(T(`Parfum : ${receipt.perfume && receipt.perfume !== '-' ? receipt.perfume : '-'}`));
  }
  if (on(settings, 'show_notes') && receipt.generalNotes && receipt.generalNotes !== '-') {
    wrapNotaText(`Catatan : ${String(receipt.generalNotes).trim()}`).forEach((l) => rows.push(T(l)));
  }

  rows.push({ type: 'dash' });
  rows.push(T('Layanan :'));
  for (const item of groupNotaItems(receipt.items)) {
    pushItemText(rows, `> ${formatItemTitle(item)}`, item);
    pushItemExtras(rows, item, false);
  }
  rows.push({ type: 'dash' });

  rows.push(T(`Sisa bayar : ${rupiah(getRemaining(receipt))}`));
  rows.push(T(getPaymentStatusShort(receipt), { bold: true, align: 'center' }));

  return rows;
}

/**
 * CUSTOMER — QR kiri + brand/outlet/telp kanan (referensi gambar 2)
 */
export function buildCustomerNotaModel(receipt, settings) {
  const rows = [];
  const items = receipt.items || [];
  const paid = Number(receipt.paidAmount) || 0;
  const addr = receipt.customerAddress;
  const hasAddr = addr && addr !== '-' && String(addr).trim() !== '';
  const outletPhone = getOutletPhone(receipt);
  const outletAddr = getOutletAddress(receipt);
  const branch = receipt.branch || '-';

  // Judul = nama outlet lengkap (mis. "Waschen Laundry Citra Gran"), tanpa diulang di baris bawahnya
  const title = on(settings, 'show_outlet_name') && branch !== '-'
    ? (/^waschen/i.test(branch) ? branch : `Waschen Laundry ${branch}`)
    : 'Waschen Laundry';
  const headLines = [];
  if (outletAddr && outletAddr !== branch) headLines.push(outletAddr);
  if (outletPhone) headLines.push(outletPhone);

  rows.push(header(
    on(settings, 'show_qr') ? getQrValue(receipt) : null,
    headLines,
    title
  ));

  pushTipe(rows, receipt, settings);

  wrapNotaText(`Nota : ${receipt.id}`).forEach((l) => rows.push(T(l)));
  if (on(settings, 'show_customer_name')) {
    wrapNotaText(`Customer : ${receipt.customerName || '-'}`).forEach((l) => rows.push(T(l)));
  }
  if (on(settings, 'show_customer_phone')) {
    wrapNotaText(`Telp : ${receipt.customerPhone || '-'}`).forEach((l) => rows.push(T(l)));
  }
  if (on(settings, 'show_datetime')) {
    wrapNotaText(`Terima : ${getReceivedLabel(receipt)}`).forEach((l) => rows.push(T(l)));
  }
  wrapNotaText(estimasiLine(receipt)).forEach((l) => rows.push(T(l)));
  if (on(settings, 'show_perfume') && !hasItemParfume(items)) {
    wrapNotaText(`Parfum : ${receipt.perfume || 'Tanpa parfum'}`).forEach((l) => rows.push(T(l)));
  }
  if (on(settings, 'show_customer_address')) {
    if (hasAddr) wrapNotaText(`Alamat : ${addr}`).forEach((l) => rows.push(T(l)));
    else rows.push(T('Alamat Konsumen Kosong'));
  }
  // Catatan nota (special_notes) juga tampil di nota customer
  if (on(settings, 'show_notes') && receipt.generalNotes && String(receipt.generalNotes).trim() !== '-') {
    wrapNotaText(`Catatan : ${String(receipt.generalNotes).trim()}`).forEach((l) => rows.push(T(l)));
  }

  rows.push({ type: 'dash' });
  rows.push(T('Layanan :'));
  for (const item of groupNotaItems(items)) {
    const sub = Number(item.effectiveSubtotal || item.subtotal) || 0;
    const title = formatCustomerItemName(item);
    if (on(settings, 'show_item_price')) {
      rows.push(T(padNotaRow(title, rupiah(sub))));
      rows.push(T(`@ ${rupiah(getUnitPrice(item))}`));
    } else {
      wrapNotaText(title).forEach((l) => rows.push(T(l)));
    }
    pushItemText(rows, `- ${getItemQtyCount(item)} Barang`, item);
    pushItemExtras(rows, item, true);
  }

  rows.push({ type: 'dash' });
  rows.push(T(`Total Item : ${Math.round(countTotalBarang(items))} Item`));
  rows.push({ type: 'dash' });

  if (on(settings, 'show_total')) pushTotals(rows, receipt, settings);

  if (on(settings, 'show_payment')) {
    rows.push(T('Pembayaran:'));
    const splitPays = splitPaysOf(receipt);
    if (splitPays) {
      splitPays.forEach((p) => rows.push(T(padNotaRow(`- ${p.method || '-'}`, rupiah(Number(p.amount) || 0)))));
    } else if (paid > 0) {
      rows.push(T(padNotaRow(`- ${receipt.paymentMethod || 'Tunai'}`, rupiah(paid))));
    } else {
      rows.push(T('- Belum ada pembayaran'));
    }
    rows.push({ type: 'dash' });
    rows.push(T(padNotaRow('Status :', getPaymentStatusShort(receipt))));
  }

  // Blok member: Tipe Member, Saldo Sebelum, Saldo Terakhir, Masa Aktif
  const memberRows = getMemberNotaRows(receipt);
  if (memberRows.length) {
    rows.push({ type: 'dash' });
    rows.push(T('MEMBER WASCHEN', { bold: true })); // 58mm: rata kiri
    memberRows.forEach(([label, value]) => {
      const left = `${label} :`;
      if (left.length + value.length + 1 > NOTA_WIDTH) {
        rows.push(T(left));
        rows.push(T(padNotaRow('', value)));
      } else {
        rows.push(T(padNotaRow(left, value)));
      }
    });
  }

  rows.push({ type: 'dash' });
  if (on(settings, 'show_cashier')) {
    wrapNotaText(getCashierStamp(receipt)).forEach((l) => rows.push(T(l)));
  }

  if (on(settings, 'show_perhatian')) {
    rows.push(T('PERHATIAN :', { bold: true }));
    PERHATIAN_ITEMS.forEach((t, i) => {
      wrapNotaText(`${i + 1}. ${t}`).forEach((l) => rows.push(T(l)));
    });
  }

  if (on(settings, 'show_footer_thanks')) {
    rows.push(T('Terima kasih', { align: 'center' }));
  }

  if (hasCashPart(receipt)) {
    rows.push({ type: 'blank' });
    rows.push(T('Tanda Terima Konsumen', { align: 'center', bold: true }));
    rows.push({ type: 'blank' });
    rows.push({ type: 'blank' });
    rows.push(T('________________________', { align: 'center' }));
  }

  return rows;
}

export function buildNotaModel(receipt, settings, variant = 'customer') {
  return variant === 'internal'
    ? buildInternalNotaModel(receipt, settings)
    : buildCustomerNotaModel(receipt, settings);
}
