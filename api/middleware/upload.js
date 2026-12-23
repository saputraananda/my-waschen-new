import fs from 'fs';
import path from 'path';
import multer from 'multer';

/** Subfolder bukti bayar di dalam UPLOAD_BASE_DIR */
export const PAYMENT_RECEIPT_SUBDIR = 'assets/payment_receipt';
/** Bukti pengajuan petty cash */
export const PETTY_CASH_EVIDENCE_SUBDIR = 'evidence-petty-cash';
/** Bukti setoran tunai frontliner (deposit report) */
export const DEPOSIT_REPORT_FRONTLINER_SUBDIR = 'assets/deposit-report-frontliner';

/**
 * Get base upload directory path from UPLOAD_BASE_DIR environment variable
 * Fallback to local 'uploads' directory if not specified
 */
export const getBaseUploadDir = () => {
  const envDir = process.env.UPLOAD_BASE_DIR ? process.env.UPLOAD_BASE_DIR.trim() : '';
  if (envDir) {
    return path.isAbsolute(envDir) ? envDir : path.resolve(process.cwd(), envDir);
  }
  // Local development default fallback: <project_root>/uploads
  return path.resolve(process.cwd(), 'uploads');
};

/**
 * URL prefix publik mengikuti nama folder UPLOAD_BASE_DIR
 * Contoh: UPLOAD_BASE_DIR=uploads → /uploads
 *         UPLOAD_BASE_DIR=/var/www/data/uploads → /uploads
 */
export const getUploadUrlPrefix = () => {
  const raw = (process.env.UPLOAD_BASE_DIR || 'uploads').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = raw.split('/').filter(Boolean);
  let segment = parts[parts.length - 1] || 'uploads';
  // Hindari segment drive Windows (C:)
  if (/^[A-Za-z]:$/.test(segment)) {
    segment = 'uploads';
  }
  return `/${segment}`;
};

/**
 * Bangun URL publik file relatif terhadap UPLOAD_BASE_DIR
 * @param {string} relativePath - path di dalam UPLOAD_BASE_DIR, e.g. assets/payment_receipt/a.jpg
 */
export const buildUploadPublicUrl = (relativePath) => {
  if (!relativePath) return null;
  const rel = String(relativePath).replace(/\\/g, '/').replace(/^\/+/, '');
  return `${getUploadUrlPrefix()}/${rel}`;
};

/**
 * Resolve public upload URL → absolute path under UPLOAD_BASE_DIR.
 * Accepts: "/uploads/...", "uploads/...", or full https URL with that pathname.
 * Returns null if outside root / invalid.
 */
export function resolveUploadUrlToAbsPath(publicUrl) {
  if (!publicUrl || typeof publicUrl !== 'string') return null;

  let pathname = publicUrl.trim();
  try {
    if (/^https?:\/\//i.test(pathname)) {
      pathname = new URL(pathname).pathname;
    }
  } catch {
    return null;
  }

  pathname = pathname.replace(/\\/g, '/');
  const prefix = getUploadUrlPrefix();
  if (pathname === prefix) return null;

  let relative;
  if (pathname.startsWith(`${prefix}/`)) {
    relative = pathname.slice(prefix.length).replace(/^\/+/, '');
  } else if (!pathname.includes('..') && /^\/?[a-zA-Z0-9_./-]+$/.test(pathname)) {
    relative = pathname.replace(/^\/+/, '');
  } else {
    return null;
  }

  if (!relative || relative.includes('\0')) return null;

  const base = path.resolve(getBaseUploadDir());
  const abs = path.resolve(base, relative);
  const relToBase = path.relative(base, abs);
  if (!relToBase || relToBase.startsWith('..') || path.isAbsolute(relToBase)) return null;
  return abs;
}

/** Best-effort unlink by public URL; never throws. */
export async function safeUnlinkUploadUrl(publicUrl) {
  const abs = resolveUploadUrlToAbsPath(publicUrl);
  if (!abs) return false;
  try {
    await fs.promises.unlink(abs);
    return true;
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn('[safeUnlinkUploadUrl]', abs, err?.message || err);
    }
    return false;
  }
}

/** Best-effort unlink by absolute disk path (e.g. req.file.path). */
export async function safeUnlinkAbsPath(absPath) {
  if (!absPath) return false;
  try {
    const base = path.resolve(getBaseUploadDir());
    const abs = path.resolve(absPath);
    const rel = path.relative(base, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    await fs.promises.unlink(abs);
    return true;
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn('[safeUnlinkAbsPath]', absPath, err?.message || err);
    }
    return false;
  }
}

/**
 * Hapus file lama jika URL berubah (setelah DB update sukses).
 */
export async function replaceUploadUrl(oldUrl, newUrl) {
  if (!oldUrl || !newUrl || String(oldUrl) === String(newUrl)) return false;
  return safeUnlinkUploadUrl(oldUrl);
}

/**
 * Automatically creates target subfolder inside UPLOAD_BASE_DIR if it doesn't exist yet
 *
 * @param {string} subFolder - Relative subfolder path (e.g. 'assets/evidence', 'assets/payment_receipt')
 * @returns {string} Absolute path of created folder
 */
export const ensureUploadFolder = (subFolder = '') => {
  const baseDir = getBaseUploadDir();
  const targetDir = subFolder ? path.join(baseDir, subFolder) : baseDir;

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  return targetDir;
};

const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf'
};

/**
 * Dynamic Multer Upload Middleware Factory
 * Automatically checks and creates subfolders inside process.env.UPLOAD_BASE_DIR
 *
 * @param {string} subFolder - Subfolder path (e.g. 'assets/evidence', 'assets/payment_receipt')
 * @param {Object} options - Custom options (fileTypes, maxFileSize)
 */
export const createUploader = (subFolder = 'assets/documents', options = {}) => {
  const {
    fileTypes = /jpeg|jpg|png|webp|pdf|doc|docx/,
    maxFileSize = 10 * 1024 * 1024 // Default 10MB
  } = options;

  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      try {
        const targetPath = ensureUploadFolder(subFolder);
        cb(null, targetPath);
      } catch (err) {
        cb(err, null);
      }
    },
    filename: (req, file, cb) => {
      let ext = path.extname(file.originalname || '').toLowerCase();
      if (!ext) {
        ext = MIME_EXT[(file.mimetype || '').toLowerCase()] || '.jpg';
      }
      const rawName = path.basename(file.originalname || 'capture', path.extname(file.originalname || ''))
        || 'capture';
      const nameWithoutExt = rawName
        .replace(/[^a-zA-Z0-9]/g, '_')
        .substring(0, 30) || 'capture';
      const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
      cb(null, `${nameWithoutExt}_${uniqueSuffix}${ext}`);
    }
  });

  const fileFilter = (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().replace('.', '');
    const mime = (file.mimetype || '').toLowerCase();
    const extOk = Boolean(ext) && fileTypes.test(ext);
    const mimeOk = fileTypes.test(mime);
    const name = String(file.originalname || '');
    const nameOk = !name.includes('..') && !/[\\/]/.test(name);

    if (extOk && mimeOk && nameOk) {
      return cb(null, true);
    }
    cb(new Error(`Tipe file tidak didukung (${file.originalname || mime}). Format yang diperbolehkan: jpeg, jpg, png, webp, pdf`));
  };

  return multer({
    storage,
    limits: { fileSize: maxFileSize },
    fileFilter
  });
};

function hasSig(buf, offset, bytes) {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

/** Cek isi file, bukan hanya nama/MIME, supaya ekstensi palsu ditolak. */
export async function verifyUploadContents(req, res, next) {
  const file = req.file;
  if (!file?.path) return next();
  try {
    const fh = await fs.promises.open(file.path, 'r');
    const buf = Buffer.alloc(16);
    await fh.read(buf, 0, 16, 0);
    await fh.close();
    const mime = (file.mimetype || '').toLowerCase();
    const ok = mime === 'application/pdf'
      ? hasSig(buf, 0, [0x25, 0x50, 0x44, 0x46])
      : mime === 'image/png'
        ? hasSig(buf, 0, [0x89, 0x50, 0x4e, 0x47])
        : mime === 'image/webp'
          ? hasSig(buf, 0, [0x52, 0x49, 0x46, 0x46]) && hasSig(buf, 8, [0x57, 0x45, 0x42, 0x50])
          : hasSig(buf, 0, [0xff, 0xd8, 0xff]);
    if (!ok) {
      await safeUnlinkAbsPath(file.path);
      return res.status(400).json({ success: false, message: 'Isi file tidak sesuai format yang diizinkan' });
    }
    return next();
  } catch {
    await safeUnlinkAbsPath(file.path);
    return res.status(400).json({ success: false, message: 'File tidak bisa diperiksa' });
  }
}

/**
 * Kompres foto hasil unggah (bukan PDF) supaya server tidak berat: sisi terpanjang maks 1600px,
 * Tetap tajam untuk teks bukti transfer: lebar maks 1600px / tinggi maks 2800px (screenshot HP panjang),
 * JPEG mozjpeg q85 tanpa chroma subsampling (4:4:4) supaya huruf tidak buram; kualitas hanya turun
 * sedikit (min q75) bila masih > 1 MB. File < 1 MB dengan ukuran wajar dibiarkan apa adanya.
 * Bila sharp tidak tersedia / gagal, file asli dipakai apa adanya.
 */
const COMPRESS_TARGET_BYTES = 1024 * 1024;
let sharpLib;
async function loadSharp() {
  if (sharpLib === undefined) {
    try { sharpLib = (await import('sharp')).default; } catch { sharpLib = null; }
  }
  return sharpLib;
}

export async function compressImageFile(file, { maxWidth = 1600, maxHeight = 2800, skipBelowBytes = COMPRESS_TARGET_BYTES } = {}) {
  if (!file?.path || !/^image\/(jpeg|jpg|png|webp)$/i.test(file.mimetype || '')) return file;
  const sharp = await loadSharp();
  if (!sharp) return file;
  try {
    const input = await fs.promises.readFile(file.path);
    const meta = await sharp(input).metadata();
    const fitsSize = (meta.width || 0) <= maxWidth && (meta.height || 0) <= maxHeight;
    if (input.length < skipBelowBytes && fitsSize) return file;

    let out = null;
    for (const [scale, quality] of [[1, 85], [1, 80], [1, 75], [0.85, 75]]) {
      out = await sharp(input)
        .rotate() // ikuti orientasi EXIF kamera HP
        .resize({ width: Math.round(maxWidth * scale), height: Math.round(maxHeight * scale), fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' }) // PNG transparan → latar putih
        .jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' })
        .toBuffer();
      if (out.length <= COMPRESS_TARGET_BYTES) break;
    }
    if (!out || out.length >= input.length) return file;

    const dir = path.dirname(file.path);
    const base = path.basename(file.filename || file.path, path.extname(file.filename || file.path));
    const newName = `${base}.jpg`;
    const newPath = path.join(dir, newName);
    await fs.promises.writeFile(newPath, out);
    // Hapus file asli hanya bila namanya beda (asli .jpg → ditimpa di tempat)
    if (path.resolve(newPath) !== path.resolve(file.path)) await fs.promises.unlink(file.path).catch(() => {});
    file.path = newPath;
    file.filename = newName;
    file.mimetype = 'image/jpeg';
    file.size = out.length;
  } catch (err) {
    console.warn('[upload] kompres foto gagal, pakai file asli:', err?.message || err);
  }
  return file;
}

/** Bungkus middleware multer: setelah file tersimpan, foto dikompres. */
export function withImageCompression(multerMiddleware, options) {
  return (req, res, next) => multerMiddleware(req, res, async (err) => {
    if (err) return next(err);
    if (req.file) await compressImageFile(req.file, options);
    return next();
  });
}

/** Bukti pembayaran → {UPLOAD_BASE_DIR}/assets/payment_receipt (foto dikompres maks ~1 MB) */
export const uploadPaymentReceipt = withImageCompression(createUploader(PAYMENT_RECEIPT_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp|pdf/,
  maxFileSize: 5 * 1024 * 1024
}).single('proof'));

export const uploadPettyCashEvidence = createUploader(PETTY_CASH_EVIDENCE_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp|pdf/,
  maxFileSize: 5 * 1024 * 1024
}).single('evidence');

/** Bukti setoran tunai frontliner → {UPLOAD_BASE_DIR}/assets/deposit-report-frontliner */
export const uploadDepositReport = createUploader(DEPOSIT_REPORT_FRONTLINER_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp|pdf/,
  maxFileSize: 5 * 1024 * 1024
}).single('proof');

/** Lampiran pengajuan hapus nota → {UPLOAD_BASE_DIR}/assets/delete-request */
export const DELETE_REQUEST_SUBDIR = 'assets/delete-request';
export const uploadDeleteRequestAttachment = createUploader(DELETE_REQUEST_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp|pdf/,
  maxFileSize: 5 * 1024 * 1024
}).single('attachment');

/** Bukti tambahan pengajuan refund (opsional) → {UPLOAD_BASE_DIR}/assets/refund-request */
export const REFUND_REQUEST_SUBDIR = 'assets/refund-request';
export const uploadRefundRequestAttachment = createUploader(REFUND_REQUEST_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp|pdf/,
  maxFileSize: 5 * 1024 * 1024
}).single('attachment');

/** Bukti pembayaran refund dari admin Super App saat Approve → {UPLOAD_BASE_DIR}/assets/refund-approval */
export const REFUND_APPROVAL_SUBDIR = 'assets/refund-approval';
export const uploadRefundApprovalProof = createUploader(REFUND_APPROVAL_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp|pdf/,
  maxFileSize: 5 * 1024 * 1024
}).single('attachment');

/** Foto fisik item cucian saat terima (di luar QC) → {UPLOAD_BASE_DIR}/assets/item-photo */
export const ITEM_PHOTO_SUBDIR = 'assets/item-photo';
export const uploadItemPhotoFile = createUploader(ITEM_PHOTO_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp/,
  maxFileSize: 10 * 1024 * 1024 // foto item tidak dikompres berat agar detail noda terlihat
}).single('photo');

/** True jika URL memang berasal dari folder foto item (cegah URL sembarang masuk DB). */
export const isItemPhotoUrl = (url) => {
  if (!url || typeof url !== 'string') return false;
  return url.startsWith(`${buildUploadPublicUrl(ITEM_PHOTO_SUBDIR)}/`) && !url.includes('..');
};

export const uploadEvidence = createUploader('assets/evidence');

export default createUploader;

/** Foto penerimaan barang dari Warehouse Alora → {UPLOAD_BASE_DIR}/assets/warehouse-incoming (dikompres) */
export const WAREHOUSE_INCOMING_SUBDIR = 'assets/warehouse-incoming';
export const uploadWarehouseIncoming = withImageCompression(createUploader(WAREHOUSE_INCOMING_SUBDIR, {
  fileTypes: /jpeg|jpg|png|webp/,
  maxFileSize: 8 * 1024 * 1024
}).single('photo'));
