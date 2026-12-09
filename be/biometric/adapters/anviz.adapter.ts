// biometric/adapters/anviz.adapter.ts

import type {
  BiometricAdapter,
  NormalizedBiometricEvent,
  BiometricEventType,
  BiometricVerificationType,
} from '../biometric.types';
import { parseDeviceTimestamp } from './time.util';

/**
 * Anviz / CrossChex Cloud Biometric Adapter
 * Normalizes Anviz webhook / CrossChex payloads into NormalizedBiometricEvent.
 */
export class AnvizBiometricAdapter implements BiometricAdapter {
  public readonly adapterName = 'ANVIZ_ADAPTER';

  public normalizeEvent(rawPayload: any): NormalizedBiometricEvent {
    if (!rawPayload || typeof rawPayload !== 'object') {
      throw new Error('Invalid Anviz event payload');
    }

    const payload = rawPayload.payload || rawPayload.data || rawPayload;

    const snRaw =
      payload.deviceSn ??
      payload.device_sn ??
      payload.sn ??
      payload.serialNumber ??
      payload.device_id;
    const deviceSerialNumber = snRaw ? String(snRaw).trim().toUpperCase() : undefined;
    const deviceId = payload.deviceId ? String(payload.deviceId).trim() : undefined;

    const rawUserId =
      payload.workno ??
      payload.employee_id ??
      payload.employeeId ??
      payload.userid ??
      payload.userId ??
      payload.pin;
    if (rawUserId === undefined || rawUserId === null || String(rawUserId).trim() === '') {
      throw new Error('Invalid Anviz event: missing workno / employee_id / userid');
    }
    const biometricUserId = String(rawUserId).trim();

    let eventType: BiometricEventType = 'CHECK_IN';
    const checkType = String(payload.checktype ?? payload.checkType ?? payload.action ?? '0').toLowerCase();
    if (checkType === '1' || checkType === 'o' || checkType.includes('out')) {
      eventType = 'CHECK_OUT';
    }

    let verificationType: BiometricVerificationType = 'FINGERPRINT';
    const mode = String(payload.verify_mode ?? payload.verifyMode ?? payload.mode ?? '').toLowerCase();
    if (mode.includes('face') || mode === '15') {
      verificationType = 'FACE';
    } else if (mode.includes('card') || mode.includes('rfid') || mode === '2') {
      verificationType = 'RFID';
    } else if (mode.includes('pin') || mode.includes('pwd') || mode === '0') {
      verificationType = 'PIN';
    }

    const eventTime = parseDeviceTimestamp(
      payload.checktime ?? payload.checkTime ?? payload.punch_time ?? payload.timestamp
    );
    const rawTx = payload.log_id ?? payload.logId ?? payload.recordId ?? payload.transactionId;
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

export const anvizBiometricAdapter = new AnvizBiometricAdapter();

