import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { useNetworkRestored } from '../../../hooks/useNetworkRestored.js';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { ClipboardCheck, Camera, Images, QrCode, X, Loader2, Truck, Store, MessageCircle, CheckCircle2, XCircle, PauseCircle, Plus, Trash2, ChevronDown, StickyNote } from 'lucide-react';
import HeaderNav from '../../../components/HeaderNav';
import QcCameraModal from '../../../components/QcCameraModal.jsx';
import ImageLightbox from '../../../components/ImageLightbox.jsx';
import { extractOrderNo } from '../../../utils/extractOrderNo.js';
import { burnQcPhoto, buildQcPhotoLines } from '../../../utils/qcPhotoStamp.js';
import { customerPickLabel } from '../../../utils/customerPickLabel.js';
import { useAppDialog } from '../../../context/AppDialogContext.jsx';
import PinVerifyModal from '../../Shift/PinVerifyModal.jsx';

const MAX_PHOTOS = Infinity; // jumlah foto QC tidak dibatasi
const QC_PAGE_SIZE = 10;
const QC_PHOTO = { maxEdge: 2560, quality: 0.95 };

const TEMUAN_NOTE = {
  frontliner: {
    kiloan: 'Contoh : Ada 1 pcs baju kaos yang robek dibagian ketiak',
    satuan: 'Contoh : Ada noda tinta di bagian lengan'
  },
  washing: {
    kiloan: 'Contoh : Ada 1 pcs baju kaos yang robek dibagian ketiak',
    satuan: 'Contoh : Ada noda tinta di bagian lengan'
  },
  ironing: {
    kiloan: 'Contoh : Ada 1 pcs baju kaos yang robek dibagian ketiak',
    satuan: 'Contoh : Ada noda membandel dibagian dada'
  },
  packing: {
    kiloan: 'Contoh : Ada beberapa baju yang lecak, baju biru, dst.',
    satuan: 'Contoh : Masih ada noda di kerah kemeja'
  },
  delivery: {
    kiloan: 'Contoh : Packing tidak berurutan dan tidak presisi',
    satuan: 'Contoh : Packing tidak sempurna, plastik robek sedikit'
  }
};

/** Penanda nota lama yang dipindahkan dari Smartlink (tr_transaction.source = 'SMARTLINK'). */
function SmartlinkBadge() {
  return (
    <span
      className="shrink-0 bg-amber-50 text-amber-700 border border-amber-200 text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
      title="Nota lama yang dipindahkan dari Smartlink"
    >
      Smartlink
    </span>
  );
}

function qcNotePlaceholder(stage, kiloan, status) {
  if (status !== 'temuan') return 'Boleh Kosong Jika Aman';
  const row = TEMUAN_NOTE[stage === 'handover' ? 'delivery' : stage] || TEMUAN_NOTE.frontliner;
  return kiloan ? row.kiloan : row.satuan;
}
const QC_SCANNER_ID = 'qc-nota-scanner';

/** Identitas QC dibaca server dari token login, bukan PIN. */
const authCfg = () => ({
  headers: {
    Authorization: `Bearer ${localStorage.getItem('token') || ''}`,
    'X-Active-Outlet-Id': localStorage.getItem('activeOutletId') || ''
  }
});

/** Penanda nota yang dibuat di outlet Drop Point (mst_outlet.is_drop_point = 1). */
function DropPointBadge({ name }) {
  return (
    <span
      className="shrink-0 bg-sky-50 text-sky-700 border border-sky-200 text-[9px] font-extrabold px-1.5 py-0.5 rounded-md truncate max-w-[10rem]"
      title={`Nota dari outlet Drop Point ${name}`}
    >
      {name}
    </span>
  );
}

/**
 * Penanda nota dari outlet lain (hasil cari/scan lintas outlet). Nota tetap boleh di-QC;
 * tahap berikutnya tetap di alur outlet semula. Nota drop point sudah membawa namanya → "Outlet lain".
 */
function OtherOutletBadge({ txn }) {
  if (Number(txn?.is_other_outlet) !== 1) return null;
  return (
    <span
      className="shrink-0 bg-amber-50 text-amber-800 border border-amber-300 text-[9px] font-extrabold px-1.5 py-0.5 rounded-md truncate max-w-[10rem]"
      title={`Nota outlet ${txn.outlet_name || 'lain'}`}
    >
      {txn.drop_point_name ? 'Outlet lain' : (txn.outlet_name || 'Outlet lain')}
    </span>
  );
}

const STAGE_LABEL = {
  frontliner: 'Frontliner',
  washing: 'Tim Cuci',
  ironing: 'Tim Setrika',
  packing: 'Packing',
  delivery: 'Antar',
  handover: 'Serah Terima'
};

const formatDateTime = (v) => {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
  });
};

function holdWaText(finding, itemLabel) {
  return [
    'Halo Bapak/Ibu. Kami dari Waschen Laundry ingin menginformasikan terkait item.',
    '',
    `*${itemLabel}*`,
    '',
    `Tim kami menemukan kondisi pada cucian kiloan Bapak/Ibu berupa ${String(finding || '').trim()}`,
    '',
    'Mohon konfirmasinya, terima kasih 🙏'
  ].join('\n');
}

async function downloadPhotoUrls(urls) {
  const list = (urls || []).filter(Boolean);
  await Promise.all(list.map(async (url, i) => {
    const name = list.length > 1 ? `temuan-${i + 1}.jpg` : 'temuan-qc.jpg';
    let href = url;
    let revoke = false;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('foto');
      href = URL.createObjectURL(await res.blob());
      revoke = true;
    } catch { /* URL asli jika fetch tertahan */ }
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (revoke) setTimeout(() => URL.revokeObjectURL(href), 5000);
  }));
}

/** Total pcs rinci jenis pakaian satu plastik (master + lainnya). */
const kgBagSum = (b) =>
  Object.values(b.kg || {}).reduce((s, v) => s + (Number(v) || 0), 0) +
  (b.others || []).reduce((s, o) => s + (Number(o.qty) || 0), 0);

const isKiloan = (item) =>
  item?.category_code === 'KILOAN' || String(item?.unit || '').toLowerCase() === 'kg';

// QC lompat tahap (sama dengan Waschen Mobile): QC Delivery lewat pencarian boleh melewati tahap
// sebelumnya; tahap yang terlewat dicatat "Dilewati" oleh server.
const SKIP_FLOW = ['frontliner', 'washing', 'ironing', 'packing', 'delivery'];
const SKIP_STAGE_STATUS = {
  frontliner: 'Antrean',
  washing: 'Pencucian',
  ironing: 'Penyetrikaan',
  packing: 'Pengemasan',
  delivery: 'Siap Diantar'
};
const SKIP_STAGE_LABEL = {
  frontliner: 'Frontliner',
  washing: 'Tim Cuci',
  ironing: 'Tim Setrika',
  packing: 'Tim Packing'
};
/** Tahap yang dilewati bila item di-QC Delivery sekarang ([] = tidak perlu / tidak boleh lewati). */
const deliverySkipStages = (item) => {
  if (!item || Number(item.is_on_hold) === 1 || Number(item.is_cleanox) === 1) return [];
  const ci = SKIP_FLOW.findIndex((st) => SKIP_STAGE_STATUS[st] === item.item_work_status);
  const ti = SKIP_FLOW.indexOf('delivery');
  if (ci < 0 || ci >= ti) return [];
  return SKIP_FLOW.slice(ci, ti).filter((st) => !(st === 'ironing' && Number(item.requires_ironing) === 0));
};
const skipStagesLabel = (list) => list.map((st) => SKIP_STAGE_LABEL[st] || st).join(', ');

const stageFor = (tab, item) => {
  if (tab === 'delivery') {
    return item?.item_work_status === 'Sedang Diantar' ? 'handover' : 'delivery';
  }
  return 'frontliner';
};

function qcItemLabel(item) {
  const name = String(item?.service_name || 'Item').trim();
  const qtyNum = Number(item?.qty);
  const unit = String(item?.unit || '').trim();
  const qty = Number.isFinite(qtyNum) && qtyNum > 0
    ? (Number.isInteger(qtyNum) ? String(qtyNum) : String(qtyNum).replace('.', ','))
    : '';
  const prefix = qty && unit ? `${qty} ${unit}` : '';
  if (!prefix || name.toLowerCase().startsWith(prefix.toLowerCase())) return name;
  return `${prefix} ${name}`;
}

function sortirWaText(notes, itemLabel) {
  return [
    'Halo Bapak/Ibu 🙏',
    '',
    `Saat proses sortir sebelum pencucian, kami menemukan ${String(notes || '').trim()} pada item`,
    '',
    `*${itemLabel}* (foto terlampir).`,
    '',
    'Mohon konfirmasinya apakah kami boleh melanjutkan ke proses pencucian dengan kondisi tersebut.',
    'Jika tidak ada konfirmasi, akan kami lanjutkan ke proses pencucian.',
    '',
    'Terima kasih 🙏',
    '*Total Care For Happy Life*'
  ].join('\n');
}

function downloadQcPhotos(photos) {
  photos.forEach((p, i) => {
    if (!p?.file) return;
    const url = URL.createObjectURL(p.file);
    const a = document.createElement('a');
    a.href = url;
    a.download = photos.length > 1 ? `temuan-${i + 1}.jpg` : 'temuan-qc.jpg';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
}

const fmtKg = (n) => Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });

/** Berat diterima (QC Penerimaan kiloan) dibanding berat di nota. */
function ReceiveKgField({ item, value, onChange }) {
  const notaKg = Number(item?.qty) || 0;
  const text = String(value || '').trim().replace(',', '.');
  const kg = text === '' ? null : Number(text);
  const gap = kg != null && Number.isFinite(kg) ? Math.round((kg - notaKg) * 100) / 100 : null;
  return (
    <div>
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Berat diterima (kg)</p>
      <div className="flex items-center gap-2">
        <input
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, '').slice(0, 7))}
          placeholder={`Contoh : ${fmtKg(notaKg)}`}
          className="flex-1 min-w-0 h-11 text-base font-extrabold text-slate-800 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl px-3 outline-none focus:border-[#5f1340]/50 focus:bg-white"
        />
        <span className="shrink-0 text-xs font-bold text-slate-500">Nota: {fmtKg(notaKg)} kg</span>
      </div>
      {gap != null && (
        <p className={`mt-1.5 text-[11px] font-extrabold ${gap === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
          {gap === 0 ? 'Sesuai berat nota' : `Selisih ${gap > 0 ? '+' : ''}${fmtKg(gap)} kg dari nota`}
        </p>
      )}
    </div>
  );
}

/** Pembanding jumlah pcs QC Frontliner outlet pengirim vs hitungan penerimaan. */
function ReceiveBagCompare({ refBags, bags, fromName }) {
  const refTotal = refBags.reduce((s, b) => s + (Number(b.qty_pcs) || 0), 0);
  const total = bags.reduce((s, b) => s + (Number(b.qty) || 0), 0);
  return (
    <div className="mb-2 rounded-xl border border-[#e0e0e0] bg-[#f8f8f8] px-3 py-2 text-[11px] text-slate-600">
      <p className="font-extrabold text-slate-700">
        QC Frontliner{fromName ? ` ${fromName}` : ''}: {refTotal} pcs
        {refBags.length > 1 && <span className="font-semibold text-slate-500"> ({refBags.map((b) => `P${b.bag_no}: ${b.qty_pcs}`).join(', ')})</span>}
      </p>
      {total > 0 && (
        <p className={`mt-0.5 font-extrabold ${total === refTotal ? 'text-emerald-700' : 'text-amber-700'}`}>
          Dihitung: {total} pcs · {total === refTotal ? 'sesuai' : `selisih ${total - refTotal > 0 ? '+' : ''}${total - refTotal} pcs`}
        </p>
      )}
    </div>
  );
}

/**
 * Form QC. `receive` terisi = dipakai menu Distribusi Nota (tab Terima):
 *   kind 'frontliner' → QC Penerimaan digabung QC Frontliner (item belum QC Frontliner);
 *   kind 'qc'         → QC Penerimaan saja (sudah QC Frontliner di outlet pengirim).
 * receive = { kind, dist, fromName, url, cfg }
 */
export function QcSheet({ target, onClose, onSaved, receive = null }) {
  const { txn, item, stage } = target;
  const receiveQc = receive?.kind === 'qc';
  // QC Akhir: barang kembali ke outlet nota setelah packing di outlet pengerja
  const receiveFinal = receive?.kind === 'akhir';
  // Semua foto saat Terima (termasuk QC Frontliner gabungan) dicap "Tanda Terima"
  const photoStage = receiveFinal ? 'receive_final' : receive ? 'receive' : stage;
  const [kgReceived, setKgReceived] = useState('');
  const [refBags, setRefBags] = useState([]);
  const handover = stage === 'handover';
  const kiloan = isKiloan(item);
  const [qcStatus, setQcStatus] = useState('aman');
  const [decision, setDecision] = useState('lanjut');
  const [notes, setNotes] = useState('');
  const [waContacted, setWaContacted] = useState(false);
  const [requiresIroning, setRequiresIroning] = useState(Number(item?.requires_ironing) !== 0);
  const [bags, setBags] = useState([{ qty: '', kg: {}, others: [] }]);
  const [kgMaster, setKgMaster] = useState([]);
  const [photos, setPhotos] = useState([]);
  // QC Frontliner berbagi galeri dengan Foto Item nota: terisi otomatis, bisa dibuang/ditambah
  const shareItemPhotos = stage === 'frontliner' && !receiveQc && !receiveFinal;
  const [itemPhotos, setItemPhotos] = useState([]);
  const [removedItemPhotoIds, setRemovedItemPhotoIds] = useState([]);
  const [itemPhotosLoading, setItemPhotosLoading] = useState(shareItemPhotos);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [receivePinOpen, setReceivePinOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const photosRef = useRef([]);
  photosRef.current = photos;

  const needBags = kiloan && stage === 'frontliner' && !receiveFinal;
  // Kiloan: setrika sudah ditentukan paket layanan, jangan tanya lagi di QC.
  const askIroning = stage === 'frontliner' && !kiloan && !receiveQc && !receiveFinal;

  useEffect(() => () => {
    photosRef.current.forEach((p) => URL.revokeObjectURL(p.preview));
  }, []);

  useEffect(() => {
    if (!shareItemPhotos || !item?.id) return undefined;
    let cancelled = false;
    setItemPhotosLoading(true);
    axios.get(`/api/qc/item-photos/${item.id}`, authCfg())
      .then((res) => { if (!cancelled) setItemPhotos(Array.isArray(res.data?.data) ? res.data.data : []); })
      .catch(() => { if (!cancelled) setItemPhotos([]); })
      .finally(() => { if (!cancelled) setItemPhotosLoading(false); });
    return () => { cancelled = true; };
  }, [shareItemPhotos, item?.id]);

  const photoCount = itemPhotos.length + photos.length;

  // Rinci jenis pakaian opsional (bantu Tim Cuci saat load penuh)
  useEffect(() => {
    if (!needBags) return undefined;
    let cancelled = false;
    axios.get('/api/qc/item-kg', authCfg())
      .then((res) => { if (!cancelled) setKgMaster(res.data?.data || []); })
      .catch(() => { if (!cancelled) setKgMaster([]); });
    return () => { cancelled = true; };
  }, [needBags]);

  // QC Frontliner ulang (item dikembalikan ke Antrean): isi otomatis rincian Frontliner sebelumnya
  const [rincianPrefilled, setRincianPrefilled] = useState(false);
  useEffect(() => {
    if (!needBags || !item?.id) return undefined;
    let cancelled = false;
    axios.get(`/api/qc/item-rincian/${item.id}`, authCfg())
      .then((res) => {
        const prev = Array.isArray(res.data?.data) ? res.data.data : [];
        if (cancelled || !prev.length) return;
        // QC Penerimaan: rincian QC Frontliner outlet pengirim jadi pembanding, form dihitung ulang
        if (receiveQc) { setRefBags(prev); return; }
        setBags(prev.map((b) => ({
          qty: Number(b.qty_pcs) > 0 ? String(b.qty_pcs) : '',
          kg: Object.fromEntries(b.items.filter((k) => k.item_kg_id).map((k) => [k.item_kg_id, String(k.qty_pcs)])),
          others: b.items.filter((k) => !k.item_kg_id).map((k) => ({ name: k.item_name || '', qty: String(k.qty_pcs) }))
        })));
        setRincianPrefilled(true);
      })
      .catch(() => { /* tanpa rincian lama: form kosong seperti biasa */ });
    return () => { cancelled = true; };
  }, [needBags, item?.id, receiveQc]);

  const addPhoto = async (file, { alreadyStamped = false } = {}) => {
    if (!file || photos.length >= MAX_PHOTOS) return;
    setBusy(true);
    setError('');
    try {
      const stamped = alreadyStamped ? file : await burnQcPhoto(file, { orderNo: txn.order_no, stage: photoStage, ...QC_PHOTO });
      setPhotos((prev) => [...prev, { file: stamped, preview: URL.createObjectURL(stamped) }]);
    } catch {
      setError('Gagal memproses foto.');
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setError('');
    if (qcStatus === 'temuan' && !notes.trim()) {
      setError('Catatan temuan wajib diisi.');
      return;
    }
    if (itemPhotosLoading) {
      setError('Foto Item masih dimuat, tunggu sebentar.');
      return;
    }
    if (!receive && photoCount === 0) {
      setError(handover ? 'Serah terima wajib minimal 1 foto.' : 'QC wajib minimal 1 foto.');
      return;
    }
    // Jumlah per plastik opsional; tapi plastik yang dirinci jenis pakaiannya wajib ada jumlahnya
    const noQtyIdx = needBags ? bags.findIndex((b) => !(Number(b.qty) > 0) && kgBagSum(b) > 0) : -1;
    if (noQtyIdx >= 0) {
      setError(`Plastik ${noQtyIdx + 1}: isi jumlah pakaian, atau kosongkan rinciannya.`);
      return;
    }
    if (needBags) {
      const mismatchIdx = bags.findIndex((b) => kgBagSum(b) > 0 && kgBagSum(b) !== Number(b.qty));
      if (mismatchIdx >= 0) {
        const b = bags[mismatchIdx];
        setError(`Plastik ${mismatchIdx + 1}: total rincian (${kgBagSum(b)}) harus sama dengan jumlah plastik (${Number(b.qty)}), atau kosongkan rinciannya.`);
        return;
      }
      if (bags.some((b) => b.others.some((o) => Number(o.qty) > 0 && !o.name.trim()))) {
        setError('Rincian "Lainnya": nama jenis pakaian wajib diisi.');
        return;
      }
    }
    if (receive) {
      await submitReceive();
      return;
    }
    setBusy(true);
    try {
      const fd = buildQcForm();
      const res = await axios.post('/api/qc/submit', fd, authCfg());
      const sync = res.data?.itemPhotos;
      const syncNote = sync?.error
        ? ' · Foto Item gagal diperbarui'
        : sync?.skipped
          ? ` · ${sync.skipped} foto tidak masuk Foto Item (maks 10 per item)`
          : '';
      onSaved(`${res.data?.message || 'QC tersimpan'}${syncNote}`);
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal menyimpan QC');
    } finally {
      setBusy(false);
    }
  };

  /** Plastik terisi + rincian jenis pakaian (plastik kosong tidak dikirim). */
  const bagPayload = () => {
    if (!needBags) return { filledBags: [], kgItems: [] };
    const filledBags = bags
      .map((b, i) => ({ bag_no: i + 1, qty_pcs: Number(b.qty) }))
      .filter((b) => b.qty_pcs > 0);
    const kgItems = bags.flatMap((b, i) => [
      ...Object.entries(b.kg)
        .filter(([, q]) => Number(q) > 0)
        .map(([id, q]) => ({ bag_no: i + 1, item_kg_id: Number(id), qty_pcs: Number(q) })),
      ...b.others
        .filter((o) => Number(o.qty) > 0)
        .map((o) => ({ bag_no: i + 1, item_name: o.name.trim(), qty_pcs: Number(o.qty) }))
    ]);
    return { filledBags, kgItems };
  };

  const buildQcForm = () => {
    const fd = new FormData();
    fd.append('transaction_detail_id', String(item.id));
    fd.append('stage', stage);
    fd.append('qc_status', qcStatus);
    fd.append('qc_decision', handover || qcStatus === 'aman' ? 'lanjut' : decision);
    if (notes.trim()) fd.append('notes', notes.trim());
    fd.append('wa_contacted', stage === 'frontliner' && waContacted ? '1' : '0');
    if (askIroning) fd.append('requires_ironing', requiresIroning ? '1' : '0');
    if (needBags) {
      // Plastik yang dikosongkan tidak dikirim (rincian plastik Frontliner opsional)
      const { filledBags, kgItems } = bagPayload();
      if (filledBags.length) fd.append('bags', JSON.stringify(filledBags));
      if (kgItems.length) fd.append('kg_items', JSON.stringify(kgItems));
    }
    photos.forEach((p) => fd.append('photos', p.file, p.file.name));
    if (shareItemPhotos) {
      fd.append('item_photo_ids', JSON.stringify(itemPhotos.map((p) => p.id)));
      if (removedItemPhotoIds.length) fd.append('removed_item_photo_ids', JSON.stringify(removedItemPhotoIds));
    }
    return fd;
  };

  /**
   * Terima kiriman Distribusi Nota. Isian QC kosong → diterima tanpa QC (QC Frontliner, bila belum,
   * tetap menunggu di menu QC). Terisi → QC Penerimaan; kind 'frontliner' disimpan sebagai QC
   * Frontliner (Waschen Mobile) lalu dicatat di kiriman. Temuan → item di-hold menunggu pengirim.
   */
  const submitReceive = async () => {
    const kgText = String(kgReceived || '').trim().replace(',', '.');
    const kgVal = kgText === '' ? null : Number(kgText);
    if (kgVal != null && !(kgVal >= 0)) {
      setError('Berat diterima tidak valid.');
      return;
    }
    // Foto baru saat diterima = tanda terima (Foto Item lama dari nota tidak dihitung)
    if (photos.length === 0) {
      setError('Ambil minimal 1 foto barang sebagai tanda terima.');
      return;
    }
    // Terima wajib PIN: pemilik PIN tercatat sebagai penerima
    setError('');
    setReceivePinOpen(true);
  };

  const doReceive = async (pin) => {
    setReceivePinOpen(false);
    const { filledBags, kgItems } = bagPayload();
    const kgText = String(kgReceived || '').trim().replace(',', '.');
    const kgVal = kgText === '' ? null : Number(kgText);
    const temuan = qcStatus === 'temuan';
    const hasQc = temuan || Boolean(notes.trim()) || photos.length > 0 || filledBags.length > 0 || kgItems.length > 0 || kgVal != null;
    setBusy(true);
    try {
      let progressId = null;
      if (hasQc && receive.kind === 'frontliner') {
        const fd = buildQcForm();
        fd.set('qc_decision', 'lanjut');
        const qc = await axios.post('/api/qc/submit', fd, authCfg());
        progressId = Number(qc.data?.data?.progress_id) || null;
      }
      const rf = new FormData();
      // Belum diserahkan outlet pengerja → server mencatat perpindahan saat Terima ini
      if (receive.dist.pull) rf.append('detailId', String(receive.dist.transaction_detail_id));
      else rf.append('distId', String(receive.dist.id));
      rf.append('pin', pin);
      if (hasQc) {
        rf.append('qc_status', qcStatus);
        if (notes.trim()) rf.append('notes', notes.trim());
        if (kgVal != null) rf.append('kg_received', String(kgVal));
        if (filledBags.length) rf.append('bags', JSON.stringify(filledBags));
        if (kgItems.length) rf.append('kg_items', JSON.stringify(kgItems));
        if (progressId) rf.append('progress_id', String(progressId));
        if (receiveFinal && temuan) rf.append('decision', decision === 'packing' ? 'packing' : 'lanjut');
        photos.forEach((p) => rf.append('photos', p.file, p.file.name));
      }
      const res = await axios.post(receive.url, rf, receive.cfg());
      onSaved(res.data?.message || 'Item diterima');
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal menerima item');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] bg-[#313030]/60 flex items-center justify-center p-4">
      {receivePinOpen && (
        <PinVerifyModal
          outletId={receive?.outletId}
          mode="pin"
          title="PIN Penerima"
          description={`${item.service_name} (${txn.order_no}). Masukkan PIN karyawan yang menerima barang.`}
          submitLabel={receiveFinal ? 'Simpan QC Akhir' : 'Terima'}
          onCancel={() => setReceivePinOpen(false)}
          onVerified={({ pin }) => doReceive(pin)}
        />
      )}
      <div className="bg-white w-full max-w-lg max-h-[min(92dvh,760px)] flex flex-col overflow-hidden rounded-3xl border border-[#e0e0e0] shadow-2xl">
        <div className="shrink-0 bg-white border-b border-[#e0e0e0] px-4 sm:px-5 py-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-black text-[#313030] break-words">{receiveFinal ? 'QC Akhir' : receive ? 'Terima' : handover ? 'Serah Terima' : 'QC'} — {item.service_name}</h2>
            <p className="text-[11px] text-slate-500 mt-0.5">{txn.order_no} · {Number(item.qty).toLocaleString('id-ID')} {item.unit}{receive?.fromName ? ` · dari ${receive.fromName}` : ''}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Tutup" className="w-8 h-8 shrink-0 rounded-xl border border-[#e0e0e0] grid place-items-center">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar overscroll-contain p-4 sm:p-5 space-y-4">
          {/* Catatan per item dari frontliner saat nota dibuat (condition_notes) */}
          {String(item.condition_notes || '').trim() && String(item.condition_notes).trim() !== '-' && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2.5">
              <p className="text-[10px] font-black uppercase tracking-wider text-amber-800 flex items-center gap-1.5">
                <StickyNote className="h-3.5 w-3.5" /> Catatan Item
              </p>
              <p className="mt-1 text-xs font-semibold text-amber-950 whitespace-pre-wrap break-words">{String(item.condition_notes).trim()}</p>
            </div>
          )}
          {Number(item.has_finding) === 1 && (
            <div className="rounded-2xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              Temuan sebelumnya: {item.finding_note || 'Ada catatan temuan.'}
            </div>
          )}

          {receive && kiloan && !receiveFinal && (
            <ReceiveKgField item={item} value={kgReceived} onChange={setKgReceived} />
          )}

          {needBags && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Rincian Plastik{receive ? '' : ` — ${STAGE_LABEL[stage] || stage}`}</p>
              {!receive && (
                <p className="text-[10.5px] text-slate-500 leading-snug mb-2">
                  Opsional — jumlah plastik & rincian jenis pakaian boleh dikosongkan (dihitung Tim Cuci).
                </p>
              )}
              {receiveQc && refBags.length > 0 && (
                <ReceiveBagCompare refBags={refBags} bags={bags} fromName={receive.fromName} />
              )}
              {rincianPrefilled && (
                <p className="text-[10.5px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5 leading-snug mb-2">
                  Rincian QC Frontliner sebelumnya sudah dimuat — cek & ubah bila perlu.
                </p>
              )}
              <div className="flex flex-col gap-2">
                {bags.map((b, i) => {
                  const patchBag = (fn) => setBags((prev) => prev.map((row, idx) => (idx === i ? fn(row) : row)));
                  const kgSum = kgBagSum(b);
                  const kgMatch = kgSum > 0 && kgSum === Number(b.qty);
                  return (
                    <div key={i} className="flex flex-col gap-1.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold text-slate-500 w-[70px] shrink-0">Plastik {i + 1}</span>
                        <input
                          inputMode="numeric"
                          value={b.qty}
                          onChange={(e) => patchBag((row) => ({ ...row, qty: e.target.value.replace(/[^\d]/g, '') }))}
                          placeholder="Contoh : 10"
                          className="flex-1 min-w-0 text-xs font-bold text-slate-700 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl px-3 py-2 outline-none"
                        />
                        {bags.length > 1 && (
                          <button type="button" onClick={() => setBags((prev) => prev.filter((_, idx) => idx !== i))} className="w-8 h-8 rounded-[10px] border border-red-200 bg-red-50 text-red-500 grid place-items-center shrink-0" aria-label={`Hapus plastik ${i + 1}`}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <details className="group sm:ml-[78px] rounded-xl border border-dashed border-[#5f1340]/30 bg-[#5f1340]/[0.03] overflow-hidden">
                        <summary className="list-none cursor-pointer px-3 py-2 flex items-center justify-between gap-2">
                          <span className="text-[11px] font-extrabold text-[#5f1340]">Rinci jenis pakaian{receive ? '' : ' (opsional)'}</span>
                          <span className="flex items-center gap-1.5 text-[10.5px] font-extrabold">
                            {kgSum > 0 && (
                              <span className={kgMatch ? 'text-emerald-600' : 'text-amber-600'}>
                                {kgSum}/{Number(b.qty) || 0} pcs
                              </span>
                            )}
                            <ChevronDown className="w-4 h-4 text-[#5f1340] transition-transform group-open:rotate-180" />
                          </span>
                        </summary>
                        <div className="border-t border-[#5f1340]/10 bg-white p-3 flex flex-col gap-2.5">
                          {kgMaster.map((m) => (
                            <div key={m.id} className="flex items-center justify-between gap-3 py-0.5">
                              <span className="text-[14.5px] font-semibold text-slate-800 min-w-0 leading-snug">{m.name}</span>
                              <input
                                inputMode="numeric"
                                placeholder="0"
                                aria-label={`Plastik ${i + 1} ${m.name}`}
                                value={b.kg[m.id] ?? ''}
                                onChange={(e) => patchBag((row) => ({ ...row, kg: { ...row.kg, [m.id]: e.target.value.replace(/[^\d]/g, '').slice(0, 3) } }))}
                                className="w-[76px] sm:w-[88px] h-11 shrink-0 text-base font-extrabold text-slate-800 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl px-2 outline-none text-center focus:border-[#5f1340]/50 focus:bg-white"
                              />
                            </div>
                          ))}
                          {b.others.map((o, oi) => {
                            const patchOther = (p) => patchBag((row) => ({ ...row, others: row.others.map((y, yi) => (yi === oi ? { ...y, ...p } : y)) }));
                            return (
                              <div key={`o${oi}`} className="flex items-center gap-2">
                                <input
                                  type="text"
                                  maxLength={100}
                                  placeholder="Lainnya, contoh : Selimut"
                                  value={o.name}
                                  onChange={(e) => patchOther({ name: e.target.value })}
                                  className="flex-1 min-w-0 h-11 text-[14.5px] font-semibold text-slate-800 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl px-3 outline-none focus:border-[#5f1340]/50 focus:bg-white"
                                />
                                <input
                                  inputMode="numeric"
                                  placeholder="0"
                                  aria-label={`Plastik ${i + 1} lainnya ${oi + 1}`}
                                  value={o.qty}
                                  onChange={(e) => patchOther({ qty: e.target.value.replace(/[^\d]/g, '').slice(0, 3) })}
                                  className="w-[76px] sm:w-[88px] h-11 shrink-0 text-base font-extrabold text-slate-800 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl px-2 outline-none text-center focus:border-[#5f1340]/50 focus:bg-white"
                                />
                                <button
                                  type="button"
                                  onClick={() => patchBag((row) => ({ ...row, others: row.others.filter((_, yi) => yi !== oi) }))}
                                  className="w-11 h-11 rounded-xl border border-red-200 bg-red-50 text-red-500 grid place-items-center shrink-0"
                                  aria-label={`Hapus lainnya ${oi + 1}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => patchBag((row) => ({ ...row, others: [...row.others, { name: '', qty: '' }] }))}
                            className="self-start pt-1.5 pb-0.5 text-[13px] font-extrabold text-[#5f1340] flex items-center gap-1"
                          >
                            <Plus className="w-4 h-4" /> Lainnya
                          </button>
                        </div>
                      </details>
                    </div>
                  );
                })}
              </div>
              <button type="button" onClick={() => setBags((prev) => [...prev, { qty: '', kg: {}, others: [] }])} className="mt-2 text-[11px] font-extrabold text-[#5f1340] flex items-center gap-1">
                <Plus className="w-3.5 h-3.5" /> Tambah Plastik
              </button>
            </div>
          )}

          {askIroning && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">Perlu setrika?</p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setRequiresIroning(true)} className={`py-2.5 rounded-xl text-xs font-black ${requiresIroning ? 'bg-[#5f1340] text-white' : 'bg-[#f8f8f8] border border-[#e0e0e0]'}`}>Ya, perlu</button>
                <button type="button" onClick={() => setRequiresIroning(false)} className={`py-2.5 rounded-xl text-xs font-black ${!requiresIroning ? 'bg-[#5f1340] text-white' : 'bg-[#f8f8f8] border border-[#e0e0e0]'}`}>Tidak, skip</button>
              </div>
            </div>
          )}

          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">{handover ? 'Kondisi serah terima' : 'Hasil QC'}</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => { setQcStatus('aman'); setDecision('lanjut'); }} className={`py-3 rounded-2xl text-xs font-black border ${qcStatus === 'aman' ? 'bg-emerald-50 text-emerald-700 border-emerald-300' : 'bg-[#f8f8f8] border-[#e0e0e0] text-slate-500'}`}>Aman</button>
              <button type="button" onClick={() => { setQcStatus('temuan'); setDecision(receiveFinal ? 'packing' : handover || stage === 'frontliner' ? 'lanjut' : 'kembali'); }} className={`py-3 rounded-2xl text-xs font-black border ${qcStatus === 'temuan' ? 'bg-red-50 text-red-700 border-red-300' : 'bg-[#f8f8f8] border-[#e0e0e0] text-slate-500'}`}>Temuan</button>
            </div>
          </div>

          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
              Catatan{qcStatus === 'temuan' ? ' (Wajib)' : ''}
            </p>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder={qcNotePlaceholder(stage, kiloan, qcStatus)}
              className="w-full rounded-xl border border-[#e0e0e0] px-3 py-2 text-sm"
            />
          </div>

          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
              {handover ? 'Foto bukti diantar (wajib)' : receive ? (qcStatus === 'temuan' ? 'Foto tanda terima & temuan (wajib)' : 'Foto tanda terima (wajib)') : qcStatus === 'temuan' ? 'Foto temuan (wajib)' : 'Foto (wajib)'}{photoCount ? ` · ${photoCount} foto` : ''}
            </p>
            {receive && (
              <p className="text-[10.5px] text-slate-500 leading-snug mb-2">
                Foto barang saat diterima, minimal 1. Foto otomatis dicap "Tanda Terima".
              </p>
            )}
            {shareItemPhotos && !receive && (
              <p className="text-[10.5px] text-slate-500 leading-snug mb-2">
                {itemPhotosLoading
                  ? 'Memuat Foto Item dari nota…'
                  : 'Foto Item dari nota sudah terisi dan ikut jadi bukti QC. Foto baru otomatis masuk Foto Item; foto yang dihapus di sini ikut terhapus dari Foto Item setelah QC disimpan.'}
              </p>
            )}
            <div className="grid grid-cols-3 gap-2">
              {itemPhotos.map((p) => (
                <div key={`item-${p.id}`} className="relative aspect-square rounded-xl overflow-hidden border border-[#5f1340]/30">
                  <img src={p.photo_url} alt="Foto Item" className="w-full h-full object-cover" />
                  <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded-md bg-[#5f1340]/85 text-white text-[9px] font-black">Foto Item</span>
                  <button
                    type="button"
                    onClick={() => {
                      setItemPhotos((prev) => prev.filter((x) => x.id !== p.id));
                      if (/^\d+$/.test(String(p.id))) setRemovedItemPhotoIds((prev) => [...prev, p.id]);
                    }}
                    className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white grid place-items-center"
                    aria-label="Hapus Foto Item"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {photos.map((p, i) => (
                <div key={i} className="relative aspect-square rounded-xl overflow-hidden border border-[#e0e0e0]">
                  <img src={p.preview} alt="" className="w-full h-full object-cover" />
                  <button type="button" onClick={() => setPhotos((prev) => { URL.revokeObjectURL(prev[i].preview); return prev.filter((_, idx) => idx !== i); })} className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white grid place-items-center"><X className="h-3 w-3" /></button>
                </div>
              ))}
            </div>
            {photos.length < MAX_PHOTOS && (
              <div className="grid grid-cols-2 gap-2 mt-2">
                <button type="button" disabled={busy} onClick={() => setCameraOpen(true)} className="py-3 rounded-2xl border border-dashed border-[#e0e0e0] text-center text-[11px] font-bold text-slate-500 disabled:opacity-50">
                  <Camera className="h-4 w-4 mx-auto mb-1" /> Kamera
                </button>
                <label className="py-3 rounded-2xl border border-dashed border-[#e0e0e0] text-center text-[11px] font-bold text-slate-500 cursor-pointer">
                  <Images className="h-4 w-4 mx-auto mb-1" /> Galeri
                  <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) addPhoto(f); }} />
                </label>
              </div>
            )}
          </div>

          {qcStatus === 'temuan' && !handover && !receive && stage === 'frontliner' && txn.customer_phone && (
            <button
              type="button"
              onClick={() => {
                if (!notes.trim()) {
                  setError('Isi catatan temuan dulu.');
                  return;
                }
                if (!photos.length) {
                  setError('Ambil foto temuan dulu. Foto terunduh ke galeri saat WhatsApp dibuka.');
                  return;
                }
                downloadQcPhotos(photos);
                setWaContacted(true);
                const digits = String(txn.customer_phone).replace(/\D/g, '').replace(/^0/, '62');
                const url = `https://api.whatsapp.com/send?phone=${digits}&text=${encodeURIComponent(sortirWaText(notes, qcItemLabel(item)))}`;
                window.open(url, '_blank', 'noopener,noreferrer');
              }}
              className="block w-full text-center py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-black"
            >
              Hubungi customer via WA
            </button>
          )}

          {qcStatus === 'temuan' && receiveFinal && (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setDecision('packing')} className={`py-2.5 px-2 rounded-xl text-xs font-black border leading-tight ${decision === 'packing' ? 'bg-amber-50 text-amber-800 border-amber-300' : 'border-[#e0e0e0]'}`}>
                Kembalikan ke packing{receive.fromName ? ` ${receive.fromName}` : ''}
              </button>
              <button type="button" onClick={() => setDecision('lanjut')} className={`py-2.5 rounded-xl text-xs font-black border ${decision === 'lanjut' ? 'bg-[#5f1340] text-white border-[#5f1340]' : 'border-[#e0e0e0]'}`}>Lanjut + catatan</button>
            </div>
          )}

          {qcStatus === 'temuan' && receive && !receiveFinal && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
              Item di-hold sampai {receive.fromName || 'outlet pengirim'} memilih Lanjutkan atau Tarik kembali.
            </p>
          )}

          {qcStatus === 'temuan' && !handover && !receive && (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setDecision(stage === 'frontliner' ? 'hold' : 'kembali')} className={`py-2.5 px-2 rounded-xl text-xs font-black border leading-tight ${decision !== 'lanjut' ? 'bg-amber-50 text-amber-800 border-amber-300' : 'border-[#e0e0e0]'}`}>
                {stage === 'frontliner' ? 'Hold' : 'Kembalikan ke packing'}
              </button>
              <button type="button" onClick={() => setDecision('lanjut')} className={`py-2.5 rounded-xl text-xs font-black border ${decision === 'lanjut' ? 'bg-[#5f1340] text-white border-[#5f1340]' : 'border-[#e0e0e0]'}`}>Lanjut + catatan</button>
            </div>
          )}

          {qcStatus === 'temuan' && handover && (
            <p className="text-xs text-slate-500">Temuan tetap menandai item selesai. Foto bukti tetap wajib.</p>
          )}

        </div>

        <div className="shrink-0 border-t border-[#f0f0f0] bg-white px-4 sm:px-5 py-3 space-y-2">
          {error && <p className="text-xs font-bold text-red-600">{error}</p>}

          <button
            type="button"
            disabled={busy}
            onClick={submit}
            className="w-full py-3 rounded-2xl bg-[#5f1340] text-white text-sm font-black disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {receiveFinal && qcStatus === 'temuan' && decision === 'packing' ? 'Kembalikan ke packing' : receive ? 'Terima' : handover ? 'Tandai selesai' : 'Simpan QC'}
          </button>
        </div>
      </div>

      <QcCameraModal
        open={cameraOpen}
        title={handover ? 'Ambil Foto Serah Terima' : 'Ambil Foto QC'}
        buildOverlayLines={(date) => buildQcPhotoLines({ orderNo: txn.order_no, stage: photoStage, date })}
        jpegQuality={QC_PHOTO.quality}
        maxEdge={QC_PHOTO.maxEdge}
        onCapture={(file) => { setCameraOpen(false); addPhoto(file, { alreadyStamped: true }); }}
        onClose={() => setCameraOpen(false)}
      />
    </div>
  );
}

export default function QCFrontDeliv() {
  const navigate = useNavigate();
  const { showConfirm } = useAppDialog();
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') === 'delivery' ? 'delivery' : 'frontliner');
  const [search, setSearch] = useState(params.get('order') || '');
  const [rows, setRows] = useState([]);
  const [holds, setHolds] = useState([]);
  const [showHolds, setShowHolds] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState(null);
  const [holdNotes, setHoldNotes] = useState({});
  const [waFindings, setWaFindings] = useState({});
  const [holdBusyId, setHoldBusyId] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [userProfile, setUserProfile] = useState(null);
  const [outlets, setOutlets] = useState([]);
  const [activeOutletName, setActiveOutletName] = useState(localStorage.getItem('activeOutletName') || '');
  const [activeOutletId, setActiveOutletId] = useState(localStorage.getItem('activeOutletId') || '');
  const [pickup, setPickup] = useState('');
  const [scanOpen, setScanOpen] = useState(false);
  const [scanError, setScanError] = useState('');
  const scannerRef = useRef(null);
  const scanHandledRef = useRef(false);
  const keepErrorRef = useRef(false);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const reqSeqRef = useRef(0); // hanya respons request terbaru yang boleh mengisi state
  const loadedKeyRef = useRef('');
  const skipNextLoadRef = useRef(false); // pickup default dari server tidak perlu fetch ulang
  const lastSearchRef = useRef(search);

  // Halaman otomatis kembali ke 1 saat tab / pencarian / filter / outlet berubah
  const filterKey = `${tab}|${search}|${pickup}|${activeOutletId}`;
  const [pageState, setPageState] = useState({ key: '', page: 1 });
  const [pagination, setPagination] = useState({ page: 1, limit: QC_PAGE_SIZE, total: 0, totalPages: 1 });
  const page = pageState.key === filterKey ? pageState.page : 1;
  const goToPage = (p) => {
    setPageState({ key: filterKey, page: p });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    const listKey = `${tab}|${search}|${page}|${pickup}|${activeOutletId}`;
    setLoading(true);
    if (keepErrorRef.current) keepErrorRef.current = false;
    else setError('');
    try {
      const res = await axios.get('/api/qc/list', {
        params: {
          tab,
          search,
          page,
          limit: QC_PAGE_SIZE,
          outlet_id: activeOutletId || localStorage.getItem('activeOutletId') || undefined,
          ...(pickup ? { pickup } : {})
        },
        ...authCfg()
      });
      if (seq !== reqSeqRef.current) return;
      setRows(res.data?.data || []);
      setHolds(res.data?.holds || []);
      setPagination(res.data?.pagination || { page: 1, limit: QC_PAGE_SIZE, total: (res.data?.data || []).length, totalPages: 1 });
      loadedKeyRef.current = listKey;
      if (!pickup && res.data?.pickup) {
        skipNextLoadRef.current = true;
        setPickup(res.data.pickup);
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      // Sinyal putus saat refresh: daftar yang sama tetap tampil. Ganti tab/filter tetap dikosongkan.
      if (err.response || loadedKeyRef.current !== listKey) {
        setRows([]);
        setHolds([]);
        setPagination({ page: 1, limit: QC_PAGE_SIZE, total: 0, totalPages: 1 });
      }
      setError(err.response?.data?.message || 'Gagal memuat daftar');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [tab, search, page, pickup, activeOutletId]);

  useNetworkRestored(load);

  useEffect(() => {
    document.title = 'QC Frontliner & Delivery | Waschen Laundry';
    if (!localStorage.getItem('token')) {
      navigate('/login', { replace: true });
      return;
    }
    const isHq = localStorage.getItem('companyId') === '1';
    setUserProfile({
      fullName: localStorage.getItem('fullName') || 'Kasir Waschen',
      role: isHq ? 'Management Alora' : (localStorage.getItem('activeRole') || 'Staff Kasir')
    });
    axios.get('/api/masters/outlets').then((res) => {
      if (res.data?.success) setOutlets(res.data.data || []);
    }).catch(() => {});
  }, [navigate]);

  useEffect(() => {
    if (skipNextLoadRef.current) {
      skipNextLoadRef.current = false;
      return undefined;
    }
    // debounce hanya saat mengetik pencarian; ganti tab/filter/outlet langsung fetch
    const delay = search !== lastSearchRef.current ? 300 : 0;
    lastSearchRef.current = search;
    const t = setTimeout(load, delay);
    return () => clearTimeout(t);
  }, [load, search]);

  const stopScanner = useCallback(async () => {
    const scanner = scannerRef.current;
    scannerRef.current = null;
    setScanOpen(false);
    if (!scanner) return;
    try {
      if (scanner.isScanning) await scanner.stop();
      scanner.clear();
    } catch {
      /* kamera sudah tertutup */
    }
  }, []);

  const applyScan = useCallback(async (raw) => {
    const key = extractOrderNo(raw);
    await stopScanner();
    if (!key) return;
    setSearch(key);
    setPickup('all');
    setShowHolds(false);
    setError('');
    setNotice('');
    try {
      // scan selalu cari ke semua nota, jangan terhalang filter pickup
      const fetchTab = (t) => axios.get('/api/qc/list', {
        params: {
          tab: t,
          search: key,
          pickup: 'all',
          outlet_id: localStorage.getItem('activeOutletId') || undefined
        },
        ...authCfg()
      }).then((res) => res.data?.data || []);
      const [front, delivery] = await Promise.all([fetchTab('frontliner'), fetchTab('delivery')]);
      const onDelivery = tabRef.current === 'delivery';
      if (onDelivery && delivery.length) {
        setRows(delivery);
      } else if (front.length) {
        setTab('frontliner');
        setRows(front);
      } else if (delivery.length) {
        setTab('delivery');
        setRows(delivery);
      } else {
        setRows([]);
        keepErrorRef.current = true;
        setError(`Nota ${key} tidak ada di antrean QC (sudah dicari di semua outlet).`);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal mencari nota dari scan');
    }
  }, [stopScanner]);

  useEffect(() => {
    if (!scanOpen) return undefined;
    let cancelled = false;
    scanHandledRef.current = false;
    setScanError('');

    const start = async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (cancelled) return;
      const el = document.getElementById(QC_SCANNER_ID);
      if (el) el.innerHTML = '';
      const scanner = new Html5Qrcode(QC_SCANNER_ID, {
        verbose: false,
        formatsToSupport: [
          Html5QrcodeSupportedFormats.QR_CODE,
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.EAN_13
        ]
      });
      scannerRef.current = scanner;
      try {
        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 12,
            qrbox: (viewW, viewH) => {
              const side = Math.floor(Math.min(viewW, viewH) * 0.72);
              return { width: Math.max(180, side), height: Math.max(180, side) };
            }
          },
          (decodedText) => {
            if (cancelled || scanHandledRef.current) return;
            if (!extractOrderNo(decodedText)) return;
            scanHandledRef.current = true;
            applyScan(decodedText);
          },
          () => {}
        );
      } catch (err) {
        scannerRef.current = null;
        if (!cancelled) {
          setScanError(String(err?.message || '').includes('NotAllowed')
            ? 'Akses kamera ditolak. Izinkan kamera lalu coba lagi.'
            : 'Tidak dapat membuka kamera.');
        }
      }
    };
    start();
    return () => {
      cancelled = true;
      const scanner = scannerRef.current;
      scannerRef.current = null;
      if (scanner?.isScanning) {
        scanner.stop().catch(() => {}).finally(() => {
          try { scanner.clear(); } catch { /* ignore */ }
        });
      }
    };
  }, [scanOpen, applyScan]);

  const resolveHold = async (hold, decision) => {
    if (decision === 'batal' && !(await showConfirm({
      title: 'Batalkan item?',
      message: 'Item tidak akan diproses lebih lanjut dan status menjadi Dibatalkan.',
      confirmLabel: 'Ya, Batalkan',
      variant: 'danger'
    }))) return;
    setHoldBusyId(hold.detail_id);
    setError('');
    try {
      const res = await axios.post('/api/qc/hold-resolve', {
        detailId: hold.detail_id,
        decision,
        note: (holdNotes[hold.detail_id] || '').trim()
      }, authCfg());
      setHoldNotes((prev) => ({ ...prev, [hold.detail_id]: '' }));
      setNotice(res.data?.message || 'Konfirmasi tersimpan');
      load();
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal menyelesaikan hold');
    } finally {
      setHoldBusyId(null);
    }
  };

  const visibleItems = (txn) => (txn.items || []).filter((item) => {
    if (tab === 'delivery') {
      return ['Siap Diantar', 'Sedang Diantar'].includes(item.item_work_status)
        || (Boolean(search) && deliverySkipStages(item).length > 0);
    }
    return item.item_work_status === 'Antrean';
  });

  return (
    <div className="min-h-screen bg-[#f8f8f8] text-[#313030] overflow-x-hidden">
      <HeaderNav
        activeOutletName={activeOutletName}
        setActiveOutletName={setActiveOutletName}
        activeOutletId={activeOutletId}
        setActiveOutletId={setActiveOutletId}
        outlets={outlets}
        userProfile={userProfile}
      />
      <main className="max-w-[1600px] w-full mx-auto p-3 sm:p-5 lg:p-6 flex flex-col gap-4 sm:gap-5">
        <div className="bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-6">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-lg sm:text-2xl font-black flex items-center gap-2">
                <ClipboardCheck className="h-5 w-5 sm:h-6 sm:w-6 text-[#5f1340] shrink-0" />
                <span className="min-w-0">QC Frontliner &amp; Delivery</span>
              </h1>
              <p className="text-xs text-slate-400 mt-1">
                {showHolds
                  ? 'Item yang menunggu konfirmasi Anda sebelum diproses lagi.'
                  : tab === 'frontliner'
                    ? 'QC Awal: semua nota baru masuk (antar-jemput maupun ambil di outlet).'
                    : 'Antar & Serah Terima: nota yang sudah selesai packing dan siap diantar.'}
              </p>
            </div>
            <div className="flex flex-col gap-2 w-full lg:w-[560px] lg:shrink-0">
              <div className="grid grid-cols-2 rounded-2xl bg-[#f8f8f8] p-1">
                {[['frontliner', 'QC Awal'], ['delivery', 'Antar & Serah Terima']].map(([key, label]) => (
                  <button key={key} type="button" onClick={() => { setTab(key); setShowHolds(false); }} className={`px-2 sm:px-4 py-2.5 rounded-xl text-[11px] sm:text-xs font-black transition text-center leading-tight ${tab === key && !showHolds ? 'bg-[#5f1340] text-white' : 'text-slate-500 hover:text-[#5f1340]'}`}>{label}</button>
                ))}
              </div>
              <div className="flex gap-2 min-w-0">
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Cari nota / nama / HP" className="min-w-0 flex-1 rounded-2xl border border-[#e0e0e0] px-4 py-2.5 text-sm outline-none focus:border-[#5f1340]" />
                <button type="button" onClick={() => setScanOpen(true)} className="px-4 sm:px-5 py-2.5 rounded-2xl bg-[#5f1340] text-white text-xs font-black flex items-center justify-center gap-2 shrink-0">
                  <QrCode className="h-4 w-4" /> Scan
                </button>
              </div>
            </div>
          </div>

          {tab === 'frontliner' && !showHolds && (
            <div className="flex items-center gap-2 mt-4 flex-wrap">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Jenis nota</span>
              {[['all', 'Semua'], ['delivery', 'Antar-Jemput'], ['outlet', 'Ambil di Outlet']].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPickup(key)}
                  className={`px-3.5 py-1.5 rounded-xl text-[11px] font-black border transition ${pickup === key ? 'bg-[#5f1340] text-white border-[#5f1340]' : 'bg-white border-[#e0e0e0] text-slate-500 hover:border-[#5f1340]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {tab === 'frontliner' && (
          <button
            type="button"
            onClick={() => setShowHolds((v) => !v)}
            className={`w-full py-3 rounded-2xl border text-xs font-black flex items-center justify-center gap-2 transition ${
              showHolds
                ? 'bg-amber-500 text-white border-amber-500'
                : holds.length > 0
                  ? 'bg-amber-50 text-amber-700 border-amber-300'
                  : 'bg-white text-slate-500 border-[#e0e0e0]'
            }`}
          >
            <PauseCircle className="h-4 w-4" />
            {showHolds ? 'Kembali ke daftar QC' : `Perlu Konfirmasi${holds.length > 0 ? ` (${holds.length})` : ''}`}
          </button>
        )}

        {notice && <p className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-3">{notice}</p>}
        {error && <p className="text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-2xl px-4 py-3">{error}</p>}

        {showHolds && tab === 'frontliner' ? (
          holds.length === 0 ? (
            <div className="bg-white border border-[#e0e0e0] rounded-3xl py-16 text-center">
              <PauseCircle className="h-10 w-10 text-[#e0e0e0] mx-auto" />
              <p className="text-sm font-black mt-3">Tidak ada item yang perlu dikonfirmasi</p>
            </div>
          ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {holds.map((h) => {
                const fromOtherStage = h.reported_stage && h.reported_stage !== 'frontliner';
                const busyHold = holdBusyId === h.detail_id;
                return (
                  <div key={h.hold_id || h.detail_id} className="bg-white rounded-3xl border border-amber-200 p-4 shadow-[0_4px_16px_rgba(0,0,0,0.03)] min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="text-sm font-black text-[#313030] truncate">{h.order_no}</p>
                          {h.source === 'SMARTLINK' && <SmartlinkBadge />}
                          {h.drop_point_name && <DropPointBadge name={h.drop_point_name} />}
                        </div>
                        <p className="text-[11px] text-slate-400 font-medium truncate mt-0.5">
                          {h.customer_name || 'Customer'} · {h.service_name} · {Number(h.qty)} {h.unit}
                        </p>
                      </div>
                      <span className="text-[9.5px] font-black text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded-full shrink-0 uppercase text-center leading-tight max-w-[6.5rem]">
                        dari {STAGE_LABEL[h.reported_stage] || h.reported_stage}
                      </span>
                    </div>

                    {h.report_notes && (
                      fromOtherStage ? (
                        <div className="mt-2 rounded-xl border border-amber-100 bg-amber-50/60 px-3 py-2.5">
                          <p className="text-[9.5px] font-black text-amber-700 uppercase tracking-wider mb-1">
                            Catatan dari {STAGE_LABEL[h.reported_stage] || h.reported_stage}
                          </p>
                          <p className="text-[11.5px] text-slate-700 font-medium leading-relaxed">{h.report_notes}</p>
                        </div>
                      ) : (
                        <p className="mt-2 text-[11.5px] text-slate-600 font-medium bg-[#f8f8f8] rounded-xl px-3 py-2">{h.report_notes}</p>
                      )
                    )}

                    <p className="mt-1.5 text-[10px] text-slate-400 font-bold">
                      Dilaporkan {h.reported_by || '-'} · {formatDateTime(h.reported_at)}
                    </p>

                    {h.photos?.length > 0 && (
                      <div className="mt-2 flex gap-2 overflow-x-auto">
                        {h.photos.map((p, pi) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setPhotoPreview({ url: p.photo_url, title: `Bukti Temuan — ${h.order_no} (${pi + 1}/${h.photos.length})` })}
                            aria-label={`Preview bukti temuan ${pi + 1}`}
                            className="shrink-0 rounded-xl overflow-hidden border border-[#e0e0e0]"
                          >
                            <img src={p.photo_url} alt="Bukti temuan" className="w-16 h-16 object-cover" />
                          </button>
                        ))}
                      </div>
                    )}

                    {fromOtherStage && h.customer_phone && (
                      <>
                        <textarea
                          rows={2}
                          value={waFindings[h.detail_id] !== undefined ? waFindings[h.detail_id] : (h.report_notes || '')}
                          onChange={(e) => setWaFindings((prev) => ({ ...prev, [h.detail_id]: e.target.value }))}
                          placeholder="Tulis temuan untuk customer, sesuai catatan tim"
                          className="mt-3 w-full text-xs font-medium text-slate-700 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl px-3 py-2.5 outline-none resize-none focus:border-[#5f1340]"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const finding = (waFindings[h.detail_id] !== undefined ? waFindings[h.detail_id] : (h.report_notes || '')).trim();
                            if (!finding) {
                              setError('Isi temuan untuk customer dulu.');
                              return;
                            }
                            const popup = window.open('about:blank', '_blank');
                            const urls = (h.photos || []).map((p) => p.photo_url).filter(Boolean);
                            if (urls.length) await downloadPhotoUrls(urls);
                            const digits = String(h.customer_phone).replace(/\D/g, '').replace(/^0/, '62');
                            const link = `https://api.whatsapp.com/send?phone=${digits}&text=${encodeURIComponent(holdWaText(finding, qcItemLabel(h)))}`;
                            if (popup) popup.location.href = link;
                            else window.open(link, '_blank', 'noopener,noreferrer');
                          }}
                          className="mt-3 w-full py-3 rounded-2xl bg-emerald-500 text-white text-xs font-black flex items-center justify-center gap-2"
                        >
                          <MessageCircle className="h-4 w-4" /> Hubungi Customer via WA
                        </button>
                      </>
                    )}

                    <input
                      type="text"
                      placeholder="Contoh : Sudah konfirmasi ke customer"
                      value={holdNotes[h.detail_id] || ''}
                      onChange={(e) => setHoldNotes((prev) => ({ ...prev, [h.detail_id]: e.target.value }))}
                      className="mt-3 w-full text-xs font-medium text-slate-700 bg-[#f8f8f8] border border-[#e0e0e0] rounded-xl px-3 py-2.5 outline-none focus:border-[#5f1340]"
                    />

                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={busyHold}
                        onClick={() => resolveHold(h, 'batal')}
                        className="min-h-10 h-auto px-2 py-2 rounded-xl border border-red-200 bg-red-50 text-red-600 text-[11px] sm:text-xs font-black flex items-center justify-center gap-1.5 text-center leading-tight disabled:opacity-50"
                      >
                        <XCircle className="h-4 w-4" /> Batalkan Item
                      </button>
                      <button
                        type="button"
                        disabled={busyHold}
                        onClick={() => resolveHold(h, 'lanjut')}
                        className="min-h-10 h-auto px-2 py-2 rounded-xl bg-emerald-500 text-white text-[11px] sm:text-xs font-black flex items-center justify-center gap-1.5 text-center leading-tight disabled:opacity-50"
                      >
                        {busyHold ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4" /> Lanjutkan</>}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : loading ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="bg-white border border-[#e0e0e0] rounded-3xl p-5 animate-pulse">
                <div className="h-4 w-32 rounded bg-[#f0f0f0]" />
                <div className="h-3 w-44 rounded bg-[#f4f4f4] mt-2" />
                <div className="h-12 rounded-2xl bg-[#f6f6f6] mt-4" />
              </div>
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="bg-white border border-[#e0e0e0] rounded-3xl py-16 text-center">
            <ClipboardCheck className="h-10 w-10 text-[#e0e0e0] mx-auto" />
            <p className="text-sm font-black mt-3">Tidak ada item di tahap ini</p>
            <p className="text-xs text-slate-400 mt-1">
              {tab === 'frontliner'
                ? (pickup === 'delivery'
                  ? 'Belum ada nota antar-jemput. Klik "Semua" untuk melihat seluruh nota.'
                  : 'Nota baru akan muncul di sini setelah checkout.')
                : search
                  ? `Nota "${search}" tidak ditemukan di semua outlet (atau sudah selesai / dibatalkan).`
                  : 'Belum ada item siap diantar. Item masuk ke sini setelah lolos packing.'}
            </p>
            {tab === 'delivery' && !search && (
              <p className="text-xs text-sky-700 font-bold mt-3 px-4">
                Nota Ambil di Outlet yang mendadak minta diantar? Cari nomor nota / nama / HP atau Scan —
                nota akan muncul dan otomatis jadi Delivery saat di-QC.
              </p>
            )}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((txn) => {
              const items = visibleItems(txn);
              const lunas = String(txn.payment_status || '').toLowerCase() === 'lunas';
              const isPickup = items.some((it) => it.fulfillment_type === 'Delivery_Kurir');
              const place = customerPickLabel({
                street: txn.customer_street,
                block: txn.customer_block,
                houseNumber: txn.customer_house_number
              });
              return (
                <div key={txn.id} className="bg-white border border-[#e0e0e0] rounded-3xl p-4 sm:p-5 flex flex-col gap-4 min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p className="font-black text-sm text-[#5f1340] truncate">{txn.order_no}</p>
                        {txn.source === 'SMARTLINK' && <SmartlinkBadge />}
                        {txn.drop_point_name && <DropPointBadge name={txn.drop_point_name} />}
                        <OtherOutletBadge txn={txn} />
                        {tab === 'delivery' && Number(txn.convert_to_delivery) === 1 && (
                          <span title="Nota semula Ambil di Outlet. QC Delivery akan mengubahnya jadi Delivery." className="shrink-0 text-[9px] font-black px-1.5 py-0.5 rounded-full border bg-sky-50 text-sky-700 border-sky-200 whitespace-nowrap">
                            Ambil di Outlet → Diantar
                          </span>
                        )}
                      </div>
                      <p className="font-black text-base leading-tight text-[#313030] truncate mt-1">{txn.customer_name}</p>
                      {place && (
                        <p className="text-sm font-bold text-[#5f1340] leading-snug line-clamp-2 mt-0.5">{place}</p>
                      )}
                      {txn.customer_phone && <p className="text-xs text-slate-400 font-medium mt-0.5">{txn.customer_phone}</p>}
                      <span className={`inline-flex items-center gap-1 mt-2 text-[10px] font-black px-2.5 py-1 rounded-lg border ${isPickup ? 'bg-[#5f1340]/5 text-[#5f1340] border-[#5f1340]/20' : 'bg-slate-50 text-slate-600 border-slate-200'}`}>
                        {isPickup ? <Truck className="h-3 w-3" /> : <Store className="h-3 w-3" />}
                        {isPickup ? 'Antar-Jemput' : 'Ambil di Outlet'}
                      </span>
                    </div>
                    <span className={`text-[10px] font-black px-2.5 py-1 rounded-lg border shrink-0 ${lunas ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                      {txn.payment_status}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {items.map((item) => {
                      const held = Number(item.is_on_hold) === 1;
                      const finding = Number(item.has_finding) === 1;
                      const stage = stageFor(tab, item);
                      const skipped = tab === 'delivery' ? deliverySkipStages(item) : [];
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={held}
                          onClick={async () => {
                            if (skipped.length && !(await showConfirm({
                              title: 'Lewati tahap sebelumnya?',
                              message: `${item.service_name} masih di tahap ${item.item_work_status}. QC Delivery akan menandai ${skipStagesLabel(skipped)} sebagai "Dilewati".`,
                              confirmLabel: 'Ya, Lewati & QC',
                              variant: 'warning'
                            }))) return;
                            setTarget({ txn, item, stage });
                          }}
                          className={`w-full text-left rounded-2xl border px-4 py-3 flex items-center justify-between gap-3 transition disabled:opacity-60 disabled:cursor-not-allowed ${
                            held
                              ? 'bg-amber-50 border-amber-200'
                              : finding
                                ? 'bg-red-50 border-red-200 hover:border-red-400'
                                : 'bg-[#fafafa] border-[#e0e0e0] hover:border-[#5f1340]'
                          }`}
                        >
                          <span className="min-w-0">
                            <span className="block text-xs font-black truncate">{item.service_name}</span>
                            <span className="block text-[11px] text-slate-500 mt-0.5">
                              {Number(item.qty)} {item.unit} · {item.item_work_status}{held ? ' · HOLD' : ''}
                            </span>
                            {skipped.length > 0 && (
                              <span className="block text-[10px] font-bold text-amber-700 mt-0.5">
                                Lewati {skipStagesLabel(skipped)}
                              </span>
                            )}
                          </span>
                          <span className={`text-[10px] font-black px-3 py-1.5 rounded-xl shrink-0 ${held ? 'bg-amber-200/70 text-amber-800' : skipped.length ? 'bg-amber-500 text-white' : 'bg-[#5f1340] text-white'}`}>
                            {held ? 'HOLD' : stage === 'handover' ? 'Selesai' : skipped.length ? 'LEWATI →' : 'QC'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!loading && !error && rows.length > 0 && pagination.totalPages > 1 && (
          <div className="mt-5 flex items-center justify-between gap-3 flex-wrap">
            <p className="text-xs font-bold text-slate-500">
              Halaman {pagination.page} dari {pagination.totalPages} · {pagination.total} nota
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => goToPage(pagination.page - 1)}
                className="px-4 py-2 rounded-xl border border-[#e0e0e0] bg-white text-xs font-black text-[#5f1340] disabled:opacity-40 disabled:cursor-not-allowed hover:border-[#5f1340] transition"
              >
                Sebelumnya
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => goToPage(pagination.page + 1)}
                className="px-4 py-2 rounded-xl bg-[#5f1340] text-xs font-black text-white disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                Berikutnya
              </button>
            </div>
          </div>
        )}
      </main>

      {scanOpen && (
        <div className="fixed inset-0 z-[200] bg-black/70 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-3xl sm:rounded-3xl border border-[#e0e0e0] w-full max-w-md max-h-[100dvh] overflow-hidden pb-[env(safe-area-inset-bottom)]">
            <div className="px-4 py-3 border-b border-[#e0e0e0] flex items-center justify-between">
              <p className="text-sm font-black">Scan barcode / QR nota</p>
              <button type="button" onClick={stopScanner} className="w-8 h-8 rounded-xl border border-[#e0e0e0] grid place-items-center">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4">
              {scanError && <p className="mb-2 text-xs font-bold text-red-600">{scanError}</p>}
              <div id={QC_SCANNER_ID} className="w-full overflow-hidden rounded-2xl bg-black min-h-[220px] max-h-[60dvh]" />
            </div>
          </div>
        </div>
      )}

      {target && (
        <QcSheet
          target={target}
          onClose={() => setTarget(null)}
          onSaved={(message) => { setTarget(null); setNotice(message); load(); }}
        />
      )}

      {photoPreview && (
        <ImageLightbox
          src={photoPreview.url}
          alt={photoPreview.title}
          title={photoPreview.title}
          onClose={() => setPhotoPreview(null)}
        />
      )}
    </div>
  );
}
