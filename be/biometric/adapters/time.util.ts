// biometric/adapters/time.util.ts

import moment from 'moment-timezone';
import { BIOMETRIC_CONSTANTS } from '../biometric.constants';

const EXPLICIT_TZ_REGEX = /(Z|[+-]\d{2}:?\d{2})$/i;
const DEVICE_TIME_FORMATS = [
  'YYYY-MM-DD HH:mm:ss',
  'YYYY-MM-DDTHH:mm:ss',
  'YYYY/MM/DD HH:mm:ss',
  'DD-MM-YYYY HH:mm:ss',
  'DD/MM/YYYY HH:mm:ss',
  moment.ISO_8601,
];

/**
 * Parse a device timestamp consistently.
 * Strings without an explicit UTC/offset suffix are interpreted in the gym's configured timezone.
 */
export function parseDeviceTimestamp(
  rawTime: unknown,
  timezone: string = BIOMETRIC_CONSTANTS.TIMEZONE
): Date {
  if (!rawTime) return new Date();
  if (rawTime instanceof Date && !isNaN(rawTime.getTime())) return rawTime;

  if (typeof rawTime === 'number') {
    const ms = rawTime < 1e12 ? rawTime * 1000 : rawTime;
    const d = new Date(ms);
    return isNaN(d.getTime()) ? new Date() : d;
  }

  const str = String(rawTime).trim();
  if (!str) return new Date();

  if (/^\d{10,13}$/.test(str)) {
    const num = Number(str);
    const ms = str.length === 10 ? num * 1000 : num;
    const d = new Date(ms);
    return isNaN(d.getTime()) ? new Date() : d;
  }

  if (EXPLICIT_TZ_REGEX.test(str)) {
    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) return parsed;
  }

  const tzParsed = moment.tz(str, DEVICE_TIME_FORMATS, true, timezone);
  if (tzParsed.isValid()) return tzParsed.toDate();

  const looseTz = moment.tz(str, timezone);
  if (looseTz.isValid()) return looseTz.toDate();

  const fallback = new Date(str);
  return isNaN(fallback.getTime()) ? new Date() : fallback;
}

