// biometric/adapters/generic.adapter.ts

import type {
  BiometricAdapter,
  NormalizedBiometricEvent,
  BiometricEventType,
  BiometricVerificationType,
} from '../biometric.types';
import { parseDeviceTimestamp } from './time.util';

/**
 * Generic Biometric Adapter
 * Normalizes standard JSON event payloads from any custom machine, SDK bridge, or webhook.
 */
export class GenericBiometricAdapter implements BiometricAdapter {
  public readonly adapterName = 'GENERIC_ADAPTER';

  public normalizeEvent(rawEvent: any): NormalizedBiometricEvent {
    if (!rawEvent || typeof rawEvent !== 'object') {
      throw new Error('Invalid raw event payload: payload must be an object');
    }

    // Extract device identifier
    const deviceId = rawEvent.deviceId ? String(rawEvent.deviceId).trim() : undefined;
    const snCandidate =
      rawEvent.deviceSerialNumber ??
      rawEvent.serialNumber ??
      rawEvent.serial_number ??
      rawEvent.deviceSn ??
      rawEvent.device_sn ??
      rawEvent.sn ??
      rawEvent.SN;
    const deviceSerialNumber = snCandidate
      ? String(snCandidate).trim().toUpperCase()
      : undefined;

    // Extract biometric user ID across common brand field names
    const rawUserId =
      rawEvent.biometricUserId ??
      rawEvent.userId ??
      rawEvent.user_id ??
      rawEvent.uid ??
      rawEvent.enrollId ??
      rawEvent.empCode ??
      rawEvent.emp_code ??
      rawEvent.employeeId ??
      rawEvent.employee_id ??
      rawEvent.cardNo ??
      rawEvent.pin ??
      rawEvent.PIN;
    if (rawUserId === undefined || rawUserId === null || String(rawUserId).trim() === '') {
      throw new Error('Invalid biometric event: missing biometric user ID');
    }
    const biometricUserId = String(rawUserId).trim();

    // Normalize event type
    let eventType: BiometricEventType = 'CHECK_IN';
    const rawType = String(
      rawEvent.eventType || rawEvent.type || rawEvent.action || rawEvent.punchState || ''
    ).toUpperCase();
    if (rawType.includes('OUT') || rawType === 'CHECK_OUT' || rawType === 'EXIT' || rawType === '1') {
      eventType = 'CHECK_OUT';
    } else if (rawType.includes('ACCESS') || rawType === 'ENTRY') {
      eventType = 'ACCESS';
    } else if (rawType.includes('IN') || rawType === 'CHECK_IN' || rawType === '0') {
      eventType = 'CHECK_IN';
    } else if (rawEvent.eventType) {
      eventType = 'UNKNOWN';
    }

    // Normalize verification type
    let verificationType: BiometricVerificationType = 'UNKNOWN';
    const rawVerify = String(
      rawEvent.verificationType || rawEvent.verifyMode || rawEvent.verify_type || rawEvent.mode || ''
    ).toUpperCase();
    if (rawVerify.includes('FINGER') || rawVerify === 'FP' || rawVerify === '1') {
      verificationType = 'FINGERPRINT';
    } else if (rawVerify.includes('FACE') || rawVerify === '15' || rawVerify === '11') {
      verificationType = 'FACE';
    } else if (rawVerify.includes('RFID') || rawVerify.includes('CARD') || rawVerify === '2') {
      verificationType = 'RFID';
    } else if (rawVerify.includes('PIN') || rawVerify.includes('PASS') || rawVerify === '0') {
      verificationType = 'PIN';
    }

    // Normalize event time
    const eventTime = parseDeviceTimestamp(
      rawEvent.eventTime ?? rawEvent.time ?? rawEvent.timestamp ?? rawEvent.punch_time
    );

    // Transaction ID for idempotency
    const rawTx =
      rawEvent.transactionId ?? rawEvent.logId ?? rawEvent.log_id ?? rawEvent.recordId ?? rawEvent.punch_id;
    const transactionId = rawTx !== undefined && rawTx !== null ? String(rawTx).trim() : null;

    return {
      deviceId,
      deviceSerialNumber,
      biometricUserId,
      eventType,
      verificationType,
      eventTime,
      transactionId,
      rawData: rawEvent,
    };
  }
}

export const genericBiometricAdapter = new GenericBiometricAdapter();
