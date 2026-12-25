import express from 'express';
import {
  requireDistributionAccess,
  getTargetOutlets,
  getCounts,
  getItems,
  getIncoming,
  getConfirmations,
  getItemHistory,
  sendItems,
  cancelSend,
  returnItems,
  uploadReceivePhotos,
  receiveItem,
  confirmFinding
} from '../controllers/noteDistribution.controller.js';
import { requirePosAuth } from '../middleware/requireAuth.js';

/**
 * Distribusi Nota — semua outlet. Outlet kerja = outlet di header POS (staf: X-Active-Outlet-Id;
 * Manajemen: dikirim juga sebagai ?outletId=).
 */
const router = express.Router();

router.use(requirePosAuth, requireDistributionAccess);
router.get('/outlets', getTargetOutlets);
router.get('/counts', getCounts);
router.get('/items', getItems);
router.get('/incoming', getIncoming);
router.get('/confirmations', getConfirmations);
router.get('/history/:detailId', getItemHistory);
router.post('/send', sendItems);
router.post('/cancel', cancelSend);
router.post('/return', returnItems);
router.post('/receive', uploadReceivePhotos, receiveItem);
router.post('/confirm', confirmFinding);

export default router;
