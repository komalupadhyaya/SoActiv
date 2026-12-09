// biometric/biometric.routes.ts

import express, { Router } from 'express';
import multer from 'multer';
import { BiometricController } from './biometric.controller';
import { authMiddleware } from '../middlewares/auth.middleware';

const router = Router();
const webhookUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});
const rawTextParser = express.text({ type: ['text/plain', 'application/octet-stream'] });

// ─────────────────────────────────────────────────────────────────────────────
// EVENT INGESTION & TEST ENDPOINTS
// ─────────────────────────────────────────────────────────────────────────────

// Device Event Ingestion (auto-detects brand or uses :brand; supports JSON, multipart/form-data, and text/plain)
router.post('/events', rawTextParser, webhookUpload.any(), BiometricController.handleBiometricEvent);
router.post('/events/:brand', rawTextParser, webhookUpload.any(), BiometricController.handleBiometricEvent);

// Mock Device Test Event (Runs same business pipeline)
router.post('/test-event', rawTextParser, webhookUpload.any(), BiometricController.handleTestEvent);

// ─────────────────────────────────────────────────────────────────────────────
// PROTECTED MANAGEMENT ROUTES (Admin / Superadmin)
// ─────────────────────────────────────────────────────────────────────────────
router.use(authMiddleware);

router.get('/brands', BiometricController.getSupportedBrands);

// Device Management
router.post('/devices', BiometricController.createDevice);
router.get('/devices', BiometricController.getDevices);
router.get('/devices/:id', BiometricController.getDeviceById);
router.put('/devices/:id', BiometricController.updateDevice);
router.delete('/devices/:id', BiometricController.deleteDevice);
router.get('/devices/:id/status', BiometricController.getDeviceStatus);

// Biometric User Mapping (Members & Staff)
router.post('/users', BiometricController.createBiometricUser);
router.get('/users', BiometricController.getBiometricUsers);
router.put('/users/:id', BiometricController.updateBiometricUser);
router.delete('/users/:id', BiometricController.deleteBiometricUser);

// Audit Logs & Attendance
router.get('/events', BiometricController.getEventLogs);
router.get('/attendance', BiometricController.getBiometricAttendance);

export default router;
