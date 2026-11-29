import express from 'express';
import { getQcList, getItemKgMaster, getQcItemPhotos, submitPosQc, resolvePosHold, uploadQcPhotos } from '../controllers/qc.controller.js';

const router = express.Router();

router.get('/list', getQcList);
router.get('/item-kg', getItemKgMaster);
router.get('/item-photos/:detailId', getQcItemPhotos);
router.post('/submit', uploadQcPhotos, submitPosQc);
router.post('/hold-resolve', resolvePosHold);

export default router;
