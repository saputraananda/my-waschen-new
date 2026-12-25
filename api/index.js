import express from 'express';
import cors from 'cors';
import compression from 'compression';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import authRoutes from './routes/auth/login.routes.js';
import customerRoutes from './routes/customer.routes.js';
import transactionRoutes from './routes/transaction.routes.js';
import serviceRoutes from './routes/service.routes.js';
import membershipRoutes from './routes/membership.routes.js';
import pettyCashRoutes from './routes/pettyCash.routes.js';
import dashboardRoutes from './routes/dashboard.routes.js';
import shiftRoutes from './routes/shift.routes.js';
import depositReportRoutes from './routes/depositReport.routes.js';
import masterRoutes from './routes/master.routes.js';
import historyRoutes from './routes/history.routes.js';
import printerRoutes from './routes/printer.routes.js';
import inventoryRoutes from './routes/inventory.routes.js';
import qcRoutes from './routes/qc.routes.js';
import qcItemPhotoInternalRoutes from './routes/qcItemPhotoInternal.routes.js';
import complaintRoutes from './routes/complaint.routes.js';
import complaintInternalRoutes from './routes/complaintInternal.routes.js';
import outletInternalRoutes from './routes/outletInternal.routes.js';
import deleteRequestInternalRoutes from './routes/deleteRequestInternal.routes.js';
import refundApprovalInternalRoutes from './routes/refundApprovalInternal.routes.js';
import membershipInternalRoutes from './routes/membershipInternal.routes.js';
import noteDistributionRoutes from './routes/noteDistribution.routes.js';
import { getBaseUploadDir, getUploadUrlPrefix, uploadPaymentReceipt, verifyUploadContents, buildUploadPublicUrl, safeUnlinkUploadUrl } from './middleware/upload.js';
import { requirePosAuth } from './middleware/requireAuth.js';
import { safeErrorMessage } from './middleware/safeErrorMessage.js';
import { getSessionSecret } from './utils/sessionSecret.js';
import { myWaschenPool } from './db/pool.js';

// Load environment variables
dotenv.config();
getSessionSecret(); // gagal start bila SESSION_SECRET kosong

const app = express();

// Middleware
app.use(cors());
// gzip respons JSON (daftar pelanggan bisa beberapa MB); file gambar/PDF dilewati otomatis
app.use(compression());
app.use(express.json());
// Pesan error ke layar tidak boleh menyebut nama tabel/kolom/SQL
app.use(safeErrorMessage);

// Serve static uploaded files — prefix URL = nama folder UPLOAD_BASE_DIR
app.use(getUploadUrlPrefix(), express.static(getBaseUploadDir()));

// General upload endpoint for payment proofs / images
// Optional body field oldUrl: hapus file lama saat ganti bukti
app.post('/api/upload', requirePosAuth, uploadPaymentReceipt, verifyUploadContents, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'File tidak diunggah' });
  }
  const filename = req.file.filename || path.basename(req.file.path);
  const relativePath = `assets/payment_receipt/${filename}`;
  const publicUrl = buildUploadPublicUrl(relativePath);
  const oldUrl = req.body?.oldUrl || req.body?.old_url || null;
  if (oldUrl) {
    await safeUnlinkUploadUrl(oldUrl);
  }
  return res.json({ success: true, url: publicUrl, filename });
});

// Dipakai POS untuk membedakan sinyal hilang dari request yang lambat. Tanpa data, tanpa sesi.
app.get('/api/health', async (req, res) => {
  try {
    await Promise.race([
      myWaschenPool.query('SELECT 1'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
    ]);
    return res.json({ success: true });
  } catch {
    return res.status(503).json({ success: false });
  }
});

// API Routes
app.use('/api/auth', authRoutes);
// Upload server-ke-server dari Super App (token sync sendiri, bukan JWT POS)
app.use('/api/internal/complaint-docs', complaintInternalRoutes);
// Super App → POS: perubahan outlet (Wajib Shift dll.) disiarkan realtime
app.use('/api/internal', outletInternalRoutes);
app.use('/api/internal/delete-request-docs', deleteRequestInternalRoutes);
app.use('/api/internal/refund-approval-docs', refundApprovalInternalRoutes);
app.use('/api/internal/memberships', membershipInternalRoutes);
// Waschen Mobile -> POS: QC Frontliner dari app Mobile ikut memperbarui galeri Foto Item
app.use('/api/internal/qc-item-photos', qcItemPhotoInternalRoutes);

// Semua route di bawah ini wajib sesi POS (JWT). Login & internal sudah di atas.
app.use('/api', requirePosAuth);

app.use('/api/customers', customerRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/memberships', membershipRoutes);
app.use('/api/petty-cash', pettyCashRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/shifts', shiftRoutes);
app.use('/api/deposit-report', depositReportRoutes);
app.use('/api/masters', masterRoutes);
app.use('/api/history', historyRoutes);
app.use('/api/printer-settings', printerRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/qc', qcRoutes);
app.use('/api/complaints', complaintRoutes);
app.use('/api/distribusi-nota', noteDistributionRoutes);

export default app;
