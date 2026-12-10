import express from 'express';
import { getQcList, getItemKgMaster, getQcItemPhotos, getQcItemRincian, submitPosQc, resolvePosHold, uploadQcPhotos } from '../controllers/qc.controller.js';

const router = express.Router();

router.get('/list', getQcList);
router.get('/item-kg', getItemKgMaster);
router.get('/item-photos/:detailId', getQcItemPhotos);
router.get('/item-rincian/:detailId', getQcItemRincian);
router.post('/submit', uploadQcPhotos, submitPosQc);
router.post('/hold-resolve', resolvePosHold);

export default router;
