import express from 'express';
import {
  createTransaction,
  getTransactions,
  getTransactionDetail,
  updateWorkStatus,
  updateItemWorkStatus,
  completeTransactionItems,
  updateFulfillment,
  markTransactionAsPaid,
  requestDeleteTransaction,
  requestVoidPayment,
  getPaymentVoidRequests,
  requestRefundTransaction,
  getRefundRequests,
  settlePaymentBatch,
  getPaymentBatchByNo,
  searchUnpaidNotas,
  uploadPaymentProof,
  uploadItemPhotoDraft,
  uploadItemPhoto,
  deleteItemPhoto,
  ensureDigitalNotaAccess,
  getTransactionMemberInfo,
  decideCleanoxHold,
  transferItemToCleanox
} from '../controllers/transaction.controller.js';
import { uploadPaymentReceipt, uploadItemPhotoFile,uploadDeleteRequestAttachment, uploadRefundRequestAttachment, verifyUploadContents } from '../middleware/upload.js';
import { requirePosAuth } from '../middleware/requireAuth.js';

const router = express.Router();

router.post('/', createTransaction);
router.get('/', getTransactions);
router.post('/settle-batch', settlePaymentBatch);
router.get('/batch/:batchNo', getPaymentBatchByNo);
router.get('/unpaid-search', searchUnpaidNotas);
router.get('/refunds', getRefundRequests);
router.get('/payment-voids', getPaymentVoidRequests);
router.post('/:orderNo/digital-nota-access', ensureDigitalNotaAccess);
router.get('/:orderNo/member-info', requirePosAuth, getTransactionMemberInfo);
router.post('/:id/payment-proof', requirePosAuth, uploadPaymentReceipt, verifyUploadContents, uploadPaymentProof);
router.post('/item-photo', requirePosAuth, uploadItemPhotoFile, verifyUploadContents, uploadItemPhotoDraft);
router.post('/:id/items/:itemId/photo', requirePosAuth, uploadItemPhotoFile, verifyUploadContents, uploadItemPhoto);
router.delete('/:id/items/:itemId/photos/:photoId', requirePosAuth, deleteItemPhoto);
router.get('/:orderNo', getTransactionDetail);
router.patch('/:id/complete-items', requirePosAuth, completeTransactionItems);
router.patch('/:id/items/:itemId/status', updateItemWorkStatus);
router.put('/:id/items/:itemId/status', updateItemWorkStatus);
router.patch('/:id/cleanox-items/:cleanoxId/decision', requirePosAuth, decideCleanoxHold);
router.patch('/:id/items/:itemId/transfer-cleanox', requirePosAuth, transferItemToCleanox);
router.patch('/:id/fulfillment', updateFulfillment);
router.put('/:id/fulfillment', updateFulfillment);
router.patch('/:id/status', updateWorkStatus);
router.put('/:id/status', updateWorkStatus);
router.patch('/:id/pay', markTransactionAsPaid);
router.put('/:id/pay', markTransactionAsPaid);
router.patch('/:id/request-delete', requirePosAuth, uploadDeleteRequestAttachment, verifyUploadContents, requestDeleteTransaction);
router.patch('/:id/request-void-payment', requirePosAuth, uploadDeleteRequestAttachment, verifyUploadContents, requestVoidPayment);
router.patch('/:id/request-refund', requirePosAuth, uploadRefundRequestAttachment, verifyUploadContents, requestRefundTransaction);

export default router;
