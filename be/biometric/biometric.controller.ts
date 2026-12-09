// biometric/biometric.controller.ts

import type { Request, Response } from 'express';
import { BiometricService } from './biometric.service';
import { EsslBiometricAdapter, esslBiometricAdapter } from './adapters/essl.adapter';
import { resolveAdapter, SUPPORTED_BIOMETRIC_BRANDS } from './adapters';
import { BiometricDevice } from '../models/biometricDevice.model';
import { BiometricUser } from '../models/biometricUser.model';
import { BiometricEventLog } from '../models/biometricEventLog.model';
import { ClientAttendance } from '../models/clientAttendance.model';
import { Attendance } from '../models/staffAttendance.model';
import { Staff } from '../models/staff.model';
import ApiResponse from '../lib/ApiResponse';
import ApiError from '../lib/ApiError';
import { HttpStatusCode } from '../lib/const';
import { asyncHandler } from '../lib/AsyncHandler';
import type { BiometricProcessingResult, BiometricUserType } from './biometric.types';

/**
 * Extract raw payload(s) from JSON, multipart/form-data (e.g. Hikvision event_log), or text/plain (eSSL ATTLOG).
 */
async function processIncomingPayloads(
  req: Request,
  options: { enforceWebhookSecret: boolean }
): Promise<{ results: BiometricProcessingResult[]; adapterUsed: string }> {
  const explicitBrand = (
    req.params['brand'] ||
    (req.headers['x-biometric-brand'] as string) ||
    (req.query['brand'] as string) ||
    (typeof req.body === 'object' && req.body ? req.body.brand : undefined)
  ) as string | undefined;

  const providedSecret = (
    (req.headers['x-biometric-secret'] as string) ||
    (req.query['secret'] as string) ||
    undefined
  );

  // Handle raw text ATTLOG pushes sent to /events/essl or /events with text/plain
  if (typeof req.body === 'string') {
    const sn = String(req.query['SN'] || req.query['sn'] || req.headers['x-device-sn'] || '').trim();
    const lines = req.body
      .split('\n')
      .map((l) => l.replace(/\r/g, '').trim())
      .filter((l) => l.length > 0);

    if (lines.length === 0) {
      throw new ApiError(HttpStatusCode.BAD_REQUEST, 'Empty biometric text payload');
    }

    const results: BiometricProcessingResult[] = [];
    for (const line of lines) {
      const parsed = EsslBiometricAdapter.parseAttLogLine(line, sn);
      if (!parsed) continue;
      const normalized = esslBiometricAdapter.normalizeEvent(parsed);
      const res = await BiometricService.processBiometricEvent(normalized, {
        enforceWebhookSecret: options.enforceWebhookSecret,
        providedSecret,
      });
      results.push(res);
    }
    return { results, adapterUsed: esslBiometricAdapter.adapterName };
  }

  // Extract body object (or multipart event_log)
  let rawBody: any = req.body;
  if (rawBody && typeof rawBody.event_log === 'string' && Object.keys(rawBody).length === 1) {
    try {
      rawBody = JSON.parse(rawBody.event_log);
    } catch {
      // Keep rawBody as-is for adapter
    }
  }

  const payloads = Array.isArray(rawBody) ? rawBody : Array.isArray(rawBody?.events) ? rawBody.events : [rawBody];
  const results: BiometricProcessingResult[] = [];
  let adapterUsed = 'GENERIC_ADAPTER';

  for (const item of payloads) {
    // If no explicit brand was provided, check registered device's manufacturer when serial/id is known
    let deviceManufacturer: string | undefined;
    if (!explicitBrand && item && typeof item === 'object') {
      const snCandidate =
        item.deviceSerialNumber ??
        item.serialNumber ??
        item.device_sn ??
        item.deviceID ??
        item.deviceSn ??
        item.sn ??
        item.SN;
      if (item.deviceId) {
        const dev = await BiometricDevice.findById(item.deviceId).select('manufacturer').lean();
        deviceManufacturer = dev?.manufacturer;
      } else if (snCandidate) {
        const dev = await BiometricDevice.findOne({
          serialNumber: String(snCandidate).trim().toUpperCase(),
        })
          .select('manufacturer')
          .lean();
        deviceManufacturer = dev?.manufacturer;
      }
    }

    const adapter = resolveAdapter(explicitBrand, deviceManufacturer);
    adapterUsed = adapter.adapterName;
    const normalizedEvent = adapter.normalizeEvent(item);
    const result = await BiometricService.processBiometricEvent(normalizedEvent, {
      enforceWebhookSecret: options.enforceWebhookSecret,
      providedSecret,
    });
    results.push(result);
  }

  return { results, adapterUsed };
}

export class BiometricController {
  /**
   * GET /api/v1/biometric/brands
   * Lists supported biometric brands and ingestion endpoints
   */
  public static getSupportedBrands = asyncHandler(async (_req: Request, res: Response) => {
    return res.status(HttpStatusCode.OK).json(
      new ApiResponse(
        HttpStatusCode.OK,
        {
          brands: SUPPORTED_BIOMETRIC_BRANDS,
          endpoints: {
            admsPush: '/iclock/cdata',
            genericWebhook: '/api/v1/biometric/events',
            brandWebhook: '/api/v1/biometric/events/:brand',
          },
        },
        'Supported biometric brands fetched successfully'
      )
    );
  });

  /**
   * POST /api/v1/biometric/events
   * POST /api/v1/biometric/events/:brand
   * Ingest biometric event(s) from any brand adapter, webhook, or LAN pull bridge
   */
  public static handleBiometricEvent = asyncHandler(async (req: Request, res: Response) => {
    const { results, adapterUsed } = await processIncomingPayloads(req, {
      enforceWebhookSecret: true,
    });

    if (results.length === 0) {
      throw new ApiError(HttpStatusCode.BAD_REQUEST, 'No valid biometric events found in payload');
    }

    if (results.length === 1 && results[0]) {
      const single = results[0];
      return res
        .status(HttpStatusCode.OK)
        .json(new ApiResponse(HttpStatusCode.OK, { ...single, adapterUsed }, single.message));
    }

    return res.status(HttpStatusCode.OK).json(
      new ApiResponse(
        HttpStatusCode.OK,
        { count: results.length, adapterUsed, results },
        `Processed ${results.length} biometric event(s)`
      )
    );
  });

  /**
   * POST /api/v1/biometric/test-event
   * Mock test endpoint - runs through the EXACT SAME business service pipeline
   */
  public static handleTestEvent = asyncHandler(async (req: Request, res: Response) => {
    const { results, adapterUsed } = await processIncomingPayloads(req, {
      enforceWebhookSecret: false,
    });

    const single = results[0];
    if (!single) {
      throw new ApiError(HttpStatusCode.BAD_REQUEST, 'No valid biometric events found in payload');
    }

    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, { ...single, adapterUsed }, single.message));
  });

  // ─────────────────────────────────────────────────────────────────────────
  // DEVICE MANAGEMENT CONTROLLERS
  // ─────────────────────────────────────────────────────────────────────────

  public static createDevice = asyncHandler(async (req: Request, res: Response) => {
    const user = (req as any).user;
    const {
      name,
      serialNumber,
      gymId,
      manufacturer,
      model,
      deviceType,
      connectionType,
      ipAddress,
      port,
      duplicateWindowSeconds,
      webhookSecret,
      metadata,
    } = req.body;

    if (!name || !serialNumber) {
      throw new ApiError(HttpStatusCode.BAD_REQUEST, 'Device name and serial number are required');
    }

    const device = await BiometricService.registerDevice({
      name,
      serialNumber,
      gymId: gymId || user.gym,
      adminId: user.id || user._id,
      manufacturer,
      model,
      deviceType,
      connectionType,
      ipAddress,
      port,
      duplicateWindowSeconds,
      webhookSecret: webhookSecret || null,
      metadata,
    });

    return res
      .status(HttpStatusCode.CREATED)
      .json(new ApiResponse(HttpStatusCode.CREATED, device, 'Biometric device registered successfully'));
  });

  public static getDevices = asyncHandler(async (req: Request, res: Response) => {
    const user = (req as any).user;
    const { gymId, isActive } = req.query;

    const filter: any = {};
    if (user.role !== 'superadmin') {
      filter.adminId = user.id || user._id;
      if (user.gym) filter.gymId = user.gym;
    }
    if (gymId) filter.gymId = gymId;
    if (isActive !== undefined) filter.isActive = isActive === 'true';

    const devices = await BiometricService.getDevices(filter);
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, devices, 'Devices fetched successfully'));
  });

  public static getDeviceById = asyncHandler(async (req: Request, res: Response) => {
    const id = req.params['id'] as string;
    const device = await BiometricService.getDeviceById(id);
    if (!device) {
      throw new ApiError(HttpStatusCode.NOT_FOUND, 'Device not found');
    }
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, device, 'Device details fetched successfully'));
  });

  public static updateDevice = asyncHandler(async (req: Request, res: Response) => {
    const id = req.params['id'] as string;
    const updated = await BiometricService.updateDevice(id, req.body);
    if (!updated) {
      throw new ApiError(HttpStatusCode.NOT_FOUND, 'Device not found');
    }
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, updated, 'Device updated successfully'));
  });

  public static deleteDevice = asyncHandler(async (req: Request, res: Response) => {
    const id = req.params['id'] as string;
    const deleted = await BiometricService.deleteDevice(id);
    if (!deleted) {
      throw new ApiError(HttpStatusCode.NOT_FOUND, 'Device not found');
    }
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, null, 'Device deleted successfully'));
  });

  public static getDeviceStatus = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const device = await BiometricDevice.findById(id).select(
      'name serialNumber manufacturer status isActive lastPingAt lastCommunicationAt'
    );
    if (!device) {
      throw new ApiError(HttpStatusCode.NOT_FOUND, 'Device not found');
    }
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, device, 'Device status fetched successfully'));
  });

  // ─────────────────────────────────────────────────────────────────────────
  // BIOMETRIC USER MAPPING CONTROLLERS (Members & Staff)
  // ─────────────────────────────────────────────────────────────────────────

  public static createBiometricUser = asyncHandler(async (req: Request, res: Response) => {
    const user = (req as any).user;
    const { userType, memberId, staffId, deviceId, biometricUserId, gymId, status, metadata } = req.body;

    const resolvedType: BiometricUserType =
      userType === 'staff' || (!!staffId && !memberId) ? 'staff' : 'member';
    const targetId = resolvedType === 'staff' ? staffId : memberId;

    if (!targetId || !deviceId || !biometricUserId) {
      throw new ApiError(
        HttpStatusCode.BAD_REQUEST,
        `${resolvedType === 'staff' ? 'staffId' : 'memberId'}, deviceId, and biometricUserId are required`
      );
    }

    const mapping = await BiometricService.mapBiometricUser({
      userType: resolvedType,
      memberId: resolvedType === 'member' ? targetId : undefined,
      staffId: resolvedType === 'staff' ? targetId : undefined,
      deviceId,
      gymId: gymId || user.gym,
      adminId: user.id || user._id,
      biometricUserId,
      status,
      metadata,
    });

    return res
      .status(HttpStatusCode.CREATED)
      .json(new ApiResponse(HttpStatusCode.CREATED, mapping, 'Biometric user mapped successfully'));
  });

  public static getBiometricUsers = asyncHandler(async (req: Request, res: Response) => {
    const user = (req as any).user;
    const { deviceId, userType, memberId, staffId, gymId } = req.query;

    const filter: any = {};
    if (user.role !== 'superadmin') {
      filter.adminId = user.id || user._id;
      if (user.gym) filter.gymId = user.gym;
    }
    if (deviceId) filter.deviceId = deviceId as string;
    if (userType === 'member' || userType === 'staff') filter.userType = userType;
    if (memberId) filter.memberId = memberId as string;
    if (staffId) filter.staffId = staffId as string;
    if (gymId) filter.gymId = gymId as string;

    const users = await BiometricService.getBiometricUsers(filter);
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, users, 'Biometric user mappings fetched successfully'));
  });

  public static updateBiometricUser = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const updated = await BiometricUser.findByIdAndUpdate(id, req.body, { new: true });
    if (!updated) {
      throw new ApiError(HttpStatusCode.NOT_FOUND, 'Biometric user mapping not found');
    }
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, updated, 'Mapping updated successfully'));
  });

  public static deleteBiometricUser = asyncHandler(async (req: Request, res: Response) => {
    const id = req.params['id'] as string;
    const deleted = await BiometricService.removeBiometricUser(id);
    if (!deleted) {
      throw new ApiError(HttpStatusCode.NOT_FOUND, 'Biometric user mapping not found');
    }
    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, null, 'Mapping removed successfully'));
  });

  // ─────────────────────────────────────────────────────────────────────────
  // AUDIT LOGS & ATTENDANCE QUERY CONTROLLERS
  // ─────────────────────────────────────────────────────────────────────────

  public static getEventLogs = asyncHandler(async (req: Request, res: Response) => {
    const user = (req as any).user;
    const {
      deviceId,
      userType,
      memberId,
      staffId,
      processingStatus,
      accessAllowed,
      limit = '50',
      page = '1',
    } = req.query;

    const query: any = {};
    if (user.role !== 'superadmin') {
      query.adminId = user.id || user._id;
      if (user.gym) query.gymId = user.gym;
    }
    if (deviceId) query.deviceId = deviceId;
    if (userType === 'member' || userType === 'staff') query.userType = userType;
    if (memberId) query.memberId = memberId;
    if (staffId) query.staffId = staffId;
    if (processingStatus) query.processingStatus = processingStatus;
    if (accessAllowed !== undefined) query.accessAllowed = accessAllowed === 'true';

    const pageNum = parseInt(page as string, 10) || 1;
    const limitNum = Math.min(parseInt(limit as string, 10) || 50, 100);
    const skip = (pageNum - 1) * limitNum;

    const [logs, total] = await Promise.all([
      BiometricEventLog.find(query)
        .populate('deviceId', 'name serialNumber manufacturer')
        .populate('memberId', 'fullName email contactNumber')
        .populate('staffId', 'fullName email contactNumber position')
        .sort({ processedAt: -1 })
        .skip(skip)
        .limit(limitNum),
      BiometricEventLog.countDocuments(query),
    ]);

    return res.status(HttpStatusCode.OK).json(
      new ApiResponse(
        HttpStatusCode.OK,
        {
          logs,
          pagination: {
            total,
            page: pageNum,
            limit: limitNum,
            totalPages: Math.ceil(total / limitNum),
          },
        },
        'Biometric audit event logs fetched successfully'
      )
    );
  });

  public static getBiometricAttendance = asyncHandler(async (req: Request, res: Response) => {
    const user = (req as any).user;
    const { startDate, endDate, clientId, staffId, userType = 'member' } = req.query;

    const dateFilter: any = {};
    if (startDate) dateFilter.$gte = new Date(startDate as string);
    if (endDate) dateFilter.$lte = new Date(endDate as string);

    if (userType === 'staff') {
      const staffQuery: any = {};
      if (user.role !== 'superadmin' && user.gym) {
        const gymStaffIds = await Staff.find({ gym: user.gym }).distinct('_id');
        staffQuery.staffId = { $in: gymStaffIds };
      }
      if (staffId) staffQuery.staffId = staffId;
      if (startDate || endDate) staffQuery.date = dateFilter;

      const records = await Attendance.find(staffQuery)
        .populate('staffId', 'fullName email contactNumber position status')
        .sort({ date: -1, checkInTime: -1 })
        .limit(100);

      return res
        .status(HttpStatusCode.OK)
        .json(new ApiResponse(HttpStatusCode.OK, records, 'Staff biometric attendance fetched successfully'));
    }

    const query: any = {};
    if (user.role !== 'superadmin') {
      query.adminId = user.id || user._id;
    }
    if (clientId) query.clientId = clientId;
    if (startDate || endDate) query.date = dateFilter;

    const records = await ClientAttendance.find(query)
      .populate('clientId', 'fullName email contactNumber plan status')
      .sort({ date: -1, checkInTime: -1 })
      .limit(100);

    return res
      .status(HttpStatusCode.OK)
      .json(new ApiResponse(HttpStatusCode.OK, records, 'Biometric attendance fetched successfully'));
  });
}
