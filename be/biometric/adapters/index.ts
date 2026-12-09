// biometric/adapters/index.ts

import type { BiometricAdapter } from '../biometric.types';
import { esslBiometricAdapter } from './essl.adapter';
import { zktecoBiometricAdapter } from './zkteco.adapter';
import { hikvisionBiometricAdapter } from './hikvision.adapter';
import { anvizBiometricAdapter } from './anviz.adapter';
import { genericBiometricAdapter } from './generic.adapter';

const ADAPTER_REGISTRY: Record<string, BiometricAdapter> = {
  essl: esslBiometricAdapter,
  biomax: esslBiometricAdapter,
  realtime: esslBiometricAdapter,
  adms: esslBiometricAdapter,
  zkteco: zktecoBiometricAdapter,
  biotime: zktecoBiometricAdapter,
  hikvision: hikvisionBiometricAdapter,
  isapi: hikvisionBiometricAdapter,
  anviz: anvizBiometricAdapter,
  crosschex: anvizBiometricAdapter,
  generic: genericBiometricAdapter,
  custom: genericBiometricAdapter,
};

export const SUPPORTED_BIOMETRIC_BRANDS = [
  'eSSL',
  'ZKTeco',
  'Hikvision',
  'Anviz',
  'BioMax',
  'Realtime',
  'Generic',
] as const;

/**
 * Resolve the appropriate adapter by explicit brand key or device manufacturer name.
 * Falls back to GenericBiometricAdapter for any unknown brand.
 */
export function resolveAdapter(brand?: string, manufacturer?: string): BiometricAdapter {
  const candidates = [brand, manufacturer]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));

  for (const key of candidates) {
    if (ADAPTER_REGISTRY[key]) {
      return ADAPTER_REGISTRY[key];
    }
  }

  return genericBiometricAdapter;
}

