import express from 'express';
import {
  getMembershipPackages,
  getMemberships,
  getMembershipMutations,
  createMembership,
  createDepositRequest,
  getDepositRequests,
  searchNotaForDeposit,
  createPaidDeposit,
  updateDepositRequest,
  deleteDepositRequest
} from '../controllers/membership.controller.js';
import { uploadPaymentReceipt, verifyUploadContents } from '../middleware/upload.js';
import { requirePosAuth } from '../middleware/requireAuth.js';

const router = express.Router();

router.get('/packages', getMembershipPackages);
router.get('/deposit-requests', getDepositRequests);
router.post('/deposit-requests', requirePosAuth, createDepositRequest);
router.patch('/deposit-requests/:id', requirePosAuth, updateDepositRequest);
router.delete('/deposit-requests/:id', requirePosAuth, deleteDepositRequest);
router.post('/deposit-paid', requirePosAuth, uploadPaymentReceipt, verifyUploadContents, createPaidDeposit);
router.get('/nota-search', searchNotaForDeposit);
router.get('/mutations', getMembershipMutations);
router.get('/', getMemberships);
router.post('/', requirePosAuth, uploadPaymentReceipt, verifyUploadContents, createMembership);

export default router;
