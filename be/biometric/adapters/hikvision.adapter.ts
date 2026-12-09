// biometric/adapters/hikvision.adapter.ts

import type {
  BiometricAdapter,
  NormalizedBiometricEvent,
  BiometricEventType,
  BiometricVerificationType,
} from '../biometric.types';
import { parseDeviceTimestamp } from './time.util';

/**
 * Hikvision ISAPI Access Control Adapter
 * Normalizes Hikvision AccessControllerEvent JSON payloads (webhook or multipart event_log).
 */
export class HikvisionBiometricAdapter implements BiometricAdapter {
  public readonly adapterName = 'HIKVISION_ADAPTER';

  public normalizeEvent(rawPayload: any): NormalizedBiometricEvent {
    let payload = rawPayload;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        throw new Error('Invalid Hikvision payload: expected JSON object');
      }
    }
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid Hikvision event payload');
    }

    // Hikvision ISAPI wraps access events inside AccessControllerEvent (or event_log string)
    if (typeof payload.event_log === 'string') {
      try {
        payload = JSON.parse(payload.event_log);
      } catch {
        // Ignore and continue with outer object
      }
    }

    const acs = payload.AccessControllerEvent || payload;

    const snRaw =
      payload.deviceID ??
      payload.serialNumber ??
      acs.deviceSerialNo ??
      acs.serialNumber ??
      payload.macAddress ??
      acs.macAddress;
    const deviceSerialNumber = snRaw ? String(snRaw).trim().toUpperCase() : undefined;
    const deviceId = payload.deviceId ? String(payload.deviceId).trim() : undefined;

    const rawUserId =
      acs.employeeNoString ??
      acs.employeeNo ??
      acs.cardNo ??
      payload.employeeNoString ??
      payload.userId ??
      payload.pin;
    if (rawUserId === undefined || rawUserId === null || String(rawUserId).trim() === '') {
      throw new Error('Invalid Hikvision event: missing employeeNoString / cardNo');
    }
    const biometricUserId = String(rawUserId).trim();

    let eventType: BiometricEventType = 'CHECK_IN';
    const statusStr = String(
      acs.attendanceStatus ?? acs.statusValue ?? payload.eventType ?? ''
    ).toLowerCase();
    if (statusStr.includes('checkout') || statusStr === 'check_out' || statusStr === 'out') {
      eventType = 'CHECK_OUT';
    }

    let verificationType: BiometricVerificationType = 'UNKNOWN';
    const verifyStr = String(acs.currentVerifyMode ?? acs.verifyMode ?? '').toLowerCase();
    const subEvent = Number(acs.subEventType);
    if (verifyStr.includes('face') || subEvent === 75) {
      verificationType = 'FACE';
    } else if (verifyStr.includes('fp') || verifyStr.includes('finger') || subEvent === 38) {
      verificationType = 'FINGERPRINT';
    } else if (verifyStr.includes('card') || subEvent === 1) {
      verificationType = 'RFID';
    } else if (verifyStr.includes('pw') || verifyStr.includes('pin')) {
      verificationType = 'PIN';
    }

    const eventTime = parseDeviceTimestamp(payload.dateTime ?? acs.time ?? payload.timestamp);
    const rawTx = acs.serialNo ?? payload.serialNo ?? payload.transactionId;
    const transactionId = rawTx !== undefined && rawTx !== null ? String(rawTx).trim() : null;

    return {
      deviceId,
      deviceSerialNumber,
      biometricUserId,
      eventType,
      verificationType,
      eventTime,
      transactionId,
      rawData: rawPayload,
    };
  }
}

export const hikvisionBiometricAdapter = new HikvisionBiometricAdapter();

