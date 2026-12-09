// biometric/adapters/zkteco.adapter.ts

import type {
  BiometricAdapter,
  NormalizedBiometricEvent,
  BiometricEventType,
  BiometricVerificationType,
} from '../biometric.types';
import { parseDeviceTimestamp } from './time.util';

/**
 * ZKTeco / BioTime Biometric Adapter
 * Normalizes ZKTeco BioTime / Push API JSON payloads into NormalizedBiometricEvent.
 */
export class ZktecoBiometricAdapter implements BiometricAdapter {
  public readonly adapterName = 'ZKTECO_ADAPTER';

  public normalizeEvent(rawZkPayload: any): NormalizedBiometricEvent {
    if (!rawZkPayload || typeof rawZkPayload !== 'object') {
      throw new Error('Invalid ZKTeco event payload');
    }

    const snRaw =
      rawZkPayload.device_sn ??
      rawZkPayload.terminal_sn ??
      rawZkPayload.SN ??
      rawZkPayload.sn ??
      rawZkPayload.deviceSerialNumber;
    const deviceSerialNumber = snRaw ? String(snRaw).trim().toUpperCase() : undefined;
    const deviceId = rawZkPayload.deviceId ? String(rawZkPayload.deviceId).trim() : undefined;

    const rawUserId =
      rawZkPayload.emp_code ??
      rawZkPayload.user_id ??
      rawZkPayload.pin ??
      rawZkPayload.PIN ??
      rawZkPayload.card_no;
    if (rawUserId === undefined || rawUserId === null || String(rawUserId).trim() === '') {
      throw new Error('Invalid ZKTeco event: missing emp_code / user_id / pin');
    }
    const biometricUserId = String(rawUserId).trim();

    let eventType: BiometricEventType = 'CHECK_IN';
    const state = String(rawZkPayload.punch_state ?? rawZkPayload.status ?? '0').trim().toUpperCase();
    if (state === '1' || state === '2' || state === '5' || state.includes('OUT')) {
      eventType = 'CHECK_OUT';
    }

    let verificationType: BiometricVerificationType = 'FINGERPRINT';
    const verify = String(rawZkPayload.verify_type ?? rawZkPayload.verify_mode ?? '1').trim().toUpperCase();
    if (verify === '15' || verify === '11' || verify.includes('FACE')) {
      verificationType = 'FACE';
    } else if (verify === '2' || verify === '3' || verify.includes('CARD') || verify.includes('RFID')) {
      verificationType = 'RFID';
    } else if (verify === '0' || verify.includes('PIN') || verify.includes('PASS')) {
      verificationType = 'PIN';
    }

    const eventTime = parseDeviceTimestamp(
      rawZkPayload.punch_time ?? rawZkPayload.upload_time ?? rawZkPayload.timestamp
    );
    const rawTx = rawZkPayload.punch_id ?? rawZkPayload.id ?? rawZkPayload.transactionId;
    const transactionId = rawTx !== undefined && rawTx !== null ? String(rawTx).trim() : null;

    return {
      deviceId,
      deviceSerialNumber,
      biometricUserId,
      eventType,
      verificationType,
      eventTime,
      transactionId,
      rawData: rawZkPayload,
    };
  }
}

export const zktecoBiometricAdapter = new ZktecoBiometricAdapter();
