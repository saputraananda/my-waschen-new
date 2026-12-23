import express from 'express';
import {
  listInventoryItems,
  createInventoryItem,
  updateInventoryItem,
  listOutletStock,
  updateStockThresholds,
  saveStockOpname,
  setOutletStockHandler,
  ensureOutletStockRows,
  createStockMovement,
  listInventoryLogs,
  getServiceBom,
  saveServiceBom
} from '../controllers/inventory.controller.js';
import {
  listOutletIncoming,
  receiveOutletIncoming,
  rejectOutletIncoming
} from '../controllers/warehouseIncoming.controller.js';
import { uploadWarehouseIncoming, verifyUploadContents } from '../middleware/upload.js';

const router = express.Router();

router.get('/items', listInventoryItems);
router.post('/items', createInventoryItem);
router.put('/items/:id', updateInventoryItem);

router.get('/stock', listOutletStock);
router.put('/stock/:stockId', updateStockThresholds);
router.put('/opname', saveStockOpname); // 410: pemakaian sudah tidak dipakai
router.post('/stock/set', setOutletStockHandler);
router.post('/stock/ensure', ensureOutletStockRows);

router.post('/movements', createStockMovement);
router.get('/logs', listInventoryLogs);

// Barang Masuk dari Warehouse Alora (Approve penerimaan)
router.get('/incoming', listOutletIncoming);
router.post('/incoming/:id/receive', uploadWarehouseIncoming, verifyUploadContents, receiveOutletIncoming);
router.post('/incoming/:id/reject', rejectOutletIncoming);

router.get('/service-bom/:serviceId', getServiceBom);
router.put('/service-bom/:serviceId', saveServiceBom);

export default router;
