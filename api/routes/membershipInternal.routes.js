import express from 'express';
import { requireSyncToken } from './complaintInternal.routes.js';
import { uploadPaymentReceipt, verifyUploadContents } from '../middleware/upload.js';
import { createMembership, createPaidDeposit } from '../controllers/membership.controller.js';

/**
 * Aktivasi / top up membership dari Alora SuperApp (admin) — memakai logika POS yang sama persis
 * (bonus saldo, tier tertinggi dipertahankan, kelebihan bayar, bukti bayar wajib field `proof`).
 */
const router = express.Router();

function takeUpload(req, res, next) {
  uploadPaymentReceipt(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File maksimal 5 MB' : `File tidak valid: ${err.message}`;
    return res.status(400).json({ success: false, message });
  });
}

router.post('/', requireSyncToken, takeUpload, verifyUploadContents, createMembership);
router.post('/deposit', requireSyncToken, takeUpload, verifyUploadContents, createPaidDeposit);

export default router;
