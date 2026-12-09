// biometric/biometric.service.ts

import moment from 'moment-timezone';
import { Types } from 'mongoose';
import { BiometricDevice } from '../models/biometricDevice.model';
import type { IBiometricDevice } from '../models/biometricDevice.model';
import { BiometricUser } from '../models/biometricUser.model';
import type { IBiometricUser } from '../models/biometricUser.model';
import { BiometricEventLog } from '../models/biometricEventLog.model';
import { Client } from '../models/client.model';
import type { IClient } from '../models/client.model';
import { ClientAttendance } from '../models/clientAttendance.model';
import { Staff } from '../models/staff.model';
import type { IStaff } from '../models/staff.model';
import { Attendance } from '../models/staffAttendance.model';
import type {
  NormalizedBiometricEvent,
  BiometricProcessingResult,
  BiometricReasonCode,
  BiometricProcessingStatus,
  BiometricUserType,
} from './biometric.types';
import { BiometricValidator } from './biometric.validation';
import { BIOMETRIC_CONSTANTS } from './biometric.constants';
import ApiError from '../lib/ApiError';
import { HttpStatusCode } from '../lib/const';

export class BiometricService {
  /**
   * Main pipeline: Ingests and processes a normalized biometric event from ANY adapter/device.
   */
  public static async processBiometricEvent(
    event: NormalizedBiometricEvent,
    options?: { enforceWebhookSecret?: boolean; providedSecret?: string }
  ): Promise<BiometricProcessingResult> {
    const eventTime = event.eventTime ? new Date(event.eventTime) : new Date();

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 1: Validate Event Payload
    // ─────────────────────────────────────────────────────────────────────────
    const validation = BiometricValidator.validateEvent(event);
    if (!validation.isValid) {
      await this.createAuditLog({
        deviceSerialNumber: event.deviceSerialNumber,
        biometricUserId: event.biometricUserId || 'UNKNOWN',
        transactionId: event.transactionId,
        eventType: event.eventType || 'UNKNOWN',
        verificationType: event.verificationType || 'UNKNOWN',
        eventTime,
        processingStatus: 'PROCESSING_FAILED',
        accessAllowed: false,
        failureReason: 'INVALID_EVENT',
        errorDetails: validation.errors.join(', '),
        rawData: event.rawData || {},
      });

      return {
        success: false,
        accessAllowed: false,
        reason: 'INVALID_EVENT',
        message: `Invalid event payload: ${validation.errors.join('; ')}`,
        eventTime,
        eventType: event.eventType || 'UNKNOWN',
        verificationType: event.verificationType || 'UNKNOWN',
        transactionId: event.transactionId,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 2: Find & Validate Biometric Device
    // ─────────────────────────────────────────────────────────────────────────
    let device: IBiometricDevice | null = null;

    if (event.deviceId && Types.ObjectId.isValid(event.deviceId)) {
      device = await BiometricDevice.findById(event.deviceId);
    }

    if (!device && event.deviceSerialNumber) {
      device = await BiometricDevice.findOne({
        serialNumber: event.deviceSerialNumber.trim().toUpperCase(),
      });
    }

    if (!device && event.deviceId) {
      // Fallback: lookup by serial number if deviceId passed as alphanumeric serial
      device = await BiometricDevice.findOne({
        serialNumber: event.deviceId.trim().toUpperCase(),
      });
    }

    if (!device) {
      await this.createAuditLog({
        deviceSerialNumber: event.deviceSerialNumber || event.deviceId,
        biometricUserId: event.biometricUserId,
        transactionId: event.transactionId,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        eventTime,
        processingStatus: 'PROCESSING_FAILED',
        accessAllowed: false,
        failureReason: 'DEVICE_NOT_FOUND',
        errorDetails: 'No registered device matches the provided deviceId / serialNumber',
        rawData: event.rawData || {},
      });

      return {
        success: false,
        accessAllowed: false,
        reason: 'DEVICE_NOT_FOUND',
        message: 'Biometric device is not registered in the system',
        eventTime,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        transactionId: event.transactionId,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 3: Verify Device Status & Active State
    // ─────────────────────────────────────────────────────────────────────────
    if (!device.isActive || device.status === 'DISABLED') {
      await this.createAuditLog({
        deviceId: device._id,
        deviceSerialNumber: device.serialNumber,
        gymId: device.gymId,
        adminId: device.adminId,
        biometricUserId: event.biometricUserId,
        transactionId: event.transactionId,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        eventTime,
        processingStatus: 'DEVICE_DISABLED',
        accessAllowed: false,
        failureReason: 'DEVICE_DISABLED',
        errorDetails: `Device ${device.name} (${device.serialNumber}) is disabled`,
        rawData: event.rawData || {},
      });

      return {
        success: false,
        accessAllowed: false,
        reason: 'DEVICE_DISABLED',
        message: `Device ${device.name} is disabled`,
        deviceId: device._id.toString(),
        eventTime,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        transactionId: event.transactionId,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 3B: Optional Webhook Secret Verification (for HTTP / LAN-agent pushes)
    // ─────────────────────────────────────────────────────────────────────────
    if (options?.enforceWebhookSecret && device.webhookSecret) {
      if (options.providedSecret !== device.webhookSecret) {
        await this.createAuditLog({
          deviceId: device._id,
          deviceSerialNumber: device.serialNumber,
          gymId: device.gymId,
          adminId: device.adminId,
          biometricUserId: event.biometricUserId,
          transactionId: event.transactionId,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          eventTime,
          processingStatus: 'ACCESS_DENIED',
          accessAllowed: false,
          failureReason: 'UNAUTHORIZED_DEVICE',
          errorDetails: `Invalid or missing webhook secret for device ${device.name}`,
          rawData: event.rawData || {},
        });

        return {
          success: false,
          accessAllowed: false,
          reason: 'UNAUTHORIZED_DEVICE',
          message: 'Unauthorized biometric device secret',
          deviceId: device._id.toString(),
          eventTime,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          transactionId: event.transactionId,
        };
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 4: Idempotency & Duplicate Punch Prevention
    // ─────────────────────────────────────────────────────────────────────────
    // 4A: Check by Transaction ID if provided
    if (event.transactionId) {
      const existingTransaction = await BiometricEventLog.findOne({
        deviceId: device._id,
        transactionId: event.transactionId,
        processingStatus: { $in: ['PROCESSED', 'DUPLICATE'] },
      });

      if (existingTransaction) {
        await this.createAuditLog({
          deviceId: device._id,
          deviceSerialNumber: device.serialNumber,
          gymId: device.gymId,
          adminId: device.adminId,
          userType: existingTransaction.userType,
          memberId: existingTransaction.memberId,
          staffId: existingTransaction.staffId,
          biometricUserId: event.biometricUserId,
          transactionId: event.transactionId,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          eventTime,
          processingStatus: 'DUPLICATE',
          accessAllowed: false,
          failureReason: 'DUPLICATE_EVENT',
          errorDetails: `Duplicate transaction ID: ${event.transactionId}`,
          rawData: event.rawData || {},
        });

        return {
          success: false,
          accessAllowed: false,
          reason: 'DUPLICATE_EVENT',
          message: `Transaction ${event.transactionId} has already been processed`,
          deviceId: device._id.toString(),
          userType: existingTransaction.userType || undefined,
          memberId: existingTransaction.memberId?.toString(),
          staffId: existingTransaction.staffId?.toString(),
          eventTime,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          transactionId: event.transactionId,
        };
      }
    }

    // 4B: Debounce Window Fallback (prevents rapid multiple punches)
    const duplicateWindowSeconds =
      device.duplicateWindowSeconds || BIOMETRIC_CONSTANTS.DEFAULT_DUPLICATE_WINDOW_SECONDS;
    if (duplicateWindowSeconds > 0) {
      const windowStart = new Date(eventTime.getTime() - duplicateWindowSeconds * 1000);
      const windowEnd = new Date(eventTime.getTime() + duplicateWindowSeconds * 1000);

      const recentPunch = await BiometricEventLog.findOne({
        deviceId: device._id,
        biometricUserId: event.biometricUserId,
        eventTime: { $gte: windowStart, $lte: windowEnd },
        processingStatus: 'PROCESSED',
      });

      if (recentPunch) {
        await this.createAuditLog({
          deviceId: device._id,
          deviceSerialNumber: device.serialNumber,
          gymId: device.gymId,
          adminId: device.adminId,
          userType: recentPunch.userType,
          memberId: recentPunch.memberId,
          staffId: recentPunch.staffId,
          biometricUserId: event.biometricUserId,
          transactionId: event.transactionId,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          eventTime,
          processingStatus: 'DUPLICATE',
          accessAllowed: false,
          failureReason: 'DUPLICATE_EVENT',
          errorDetails: `Duplicate punch received within ${duplicateWindowSeconds}s window`,
          rawData: event.rawData || {},
        });

        return {
          success: false,
          accessAllowed: false,
          reason: 'DUPLICATE_EVENT',
          message: `Duplicate punch ignored within ${duplicateWindowSeconds}s debounce window`,
          deviceId: device._id.toString(),
          userType: recentPunch.userType || undefined,
          memberId: recentPunch.memberId?.toString(),
          staffId: recentPunch.staffId?.toString(),
          eventTime,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          transactionId: event.transactionId,
        };
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 5: Update Device Communication Health
    // ─────────────────────────────────────────────────────────────────────────
    device.lastCommunicationAt = new Date();
    device.status = 'ONLINE';
    await device.save();

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 6: Identify Biometric User (Device + biometricUserId)
    // ─────────────────────────────────────────────────────────────────────────
    const biometricUser = await BiometricUser.findOne({
      deviceId: device._id,
      biometricUserId: String(event.biometricUserId).trim(),
      status: 'active',
    });

    if (!biometricUser) {
      await this.createAuditLog({
        deviceId: device._id,
        deviceSerialNumber: device.serialNumber,
        gymId: device.gymId,
        adminId: device.adminId,
        biometricUserId: event.biometricUserId,
        transactionId: event.transactionId,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        eventTime,
        processingStatus: 'UNKNOWN_USER',
        accessAllowed: false,
        failureReason: 'BIOMETRIC_USER_NOT_REGISTERED',
        errorDetails: `No active member mapping for biometric user ID: ${event.biometricUserId} on device: ${device.name}`,
        rawData: event.rawData || {},
      });

      return {
        success: false,
        accessAllowed: false,
        reason: 'BIOMETRIC_USER_NOT_REGISTERED',
        message: `Biometric user ID ${event.biometricUserId} is not mapped to any member on this device`,
        deviceId: device._id.toString(),
        eventTime,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        transactionId: event.transactionId,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 7: Resolve Member (Client) or Staff & Record Attendance
    // ─────────────────────────────────────────────────────────────────────────
    const resolvedUserType: BiometricUserType =
      biometricUser.userType === 'staff' || (!!biometricUser.staffId && !biometricUser.memberId)
        ? 'staff'
        : 'member';

    if (resolvedUserType === 'staff') {
      const staff = biometricUser.staffId ? await Staff.findById(biometricUser.staffId) : null;

      if (!staff) {
        await this.createAuditLog({
          deviceId: device._id,
          deviceSerialNumber: device.serialNumber,
          gymId: device.gymId,
          adminId: device.adminId,
          userType: 'staff',
          staffId: biometricUser.staffId,
          biometricUserId: event.biometricUserId,
          transactionId: event.transactionId,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          eventTime,
          processingStatus: 'ACCESS_DENIED',
          accessAllowed: false,
          failureReason: 'STAFF_NOT_FOUND',
          errorDetails: `Mapped staff record ${biometricUser.staffId} no longer exists`,
          rawData: event.rawData || {},
        });

        return {
          success: false,
          accessAllowed: false,
          reason: 'STAFF_NOT_FOUND',
          message: 'Associated staff profile was not found',
          deviceId: device._id.toString(),
          userType: 'staff',
          eventTime,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          transactionId: event.transactionId,
        };
      }

      if (staff.status === 'inactive') {
        await this.createAuditLog({
          deviceId: device._id,
          deviceSerialNumber: device.serialNumber,
          gymId: device.gymId,
          adminId: device.adminId,
          userType: 'staff',
          staffId: staff._id,
          biometricUserId: event.biometricUserId,
          transactionId: event.transactionId,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          eventTime,
          processingStatus: 'ACCESS_DENIED',
          accessAllowed: false,
          failureReason: 'STAFF_INACTIVE',
          errorDetails: `Staff member ${staff.fullName} is inactive`,
          rawData: event.rawData || {},
        });

        return {
          success: false,
          accessAllowed: false,
          reason: 'STAFF_INACTIVE',
          message: `Staff account for ${staff.fullName} is currently inactive`,
          deviceId: device._id.toString(),
          userType: 'staff',
          staffId: staff._id.toString(),
          userName: staff.fullName,
          eventTime,
          eventType: event.eventType,
          verificationType: event.verificationType || 'UNKNOWN',
          transactionId: event.transactionId,
        };
      }

      const staffAttendance = await this.recordStaffAttendance({
        staffId: staff._id,
        eventTime,
        eventType: event.eventType,
        sourceDeviceName: device.name,
      });

      await this.createAuditLog({
        deviceId: device._id,
        deviceSerialNumber: device.serialNumber,
        gymId: device.gymId,
        adminId: device.adminId,
        userType: 'staff',
        staffId: staff._id,
        biometricUserId: event.biometricUserId,
        transactionId: event.transactionId,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        eventTime,
        processingStatus: 'PROCESSED',
        accessAllowed: true,
        failureReason: null,
        attendanceId: staffAttendance?._id,
        attendanceModel: 'Attendance',
        rawData: event.rawData || {},
      });

      biometricUser.lastSyncedAt = new Date();
      await biometricUser.save();

      return {
        success: true,
        accessAllowed: true,
        reason: 'ACCESS_ALLOWED',
        message: `Access granted for staff ${staff.fullName}`,
        deviceId: device._id.toString(),
        userType: 'staff',
        staffId: staff._id.toString(),
        userName: staff.fullName,
        attendanceId: staffAttendance?._id ? staffAttendance._id.toString() : undefined,
        eventTime,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        transactionId: event.transactionId,
      };
    }

    // Member flow
    const member = biometricUser.memberId ? await Client.findById(biometricUser.memberId) : null;

    if (!member) {
      await this.createAuditLog({
        deviceId: device._id,
        deviceSerialNumber: device.serialNumber,
        gymId: device.gymId,
        adminId: device.adminId,
        userType: 'member',
        memberId: biometricUser.memberId,
        biometricUserId: event.biometricUserId,
        transactionId: event.transactionId,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        eventTime,
        processingStatus: 'MEMBERSHIP_DENIED',
        accessAllowed: false,
        failureReason: 'MEMBER_NOT_FOUND',
        errorDetails: `Mapped client record ${biometricUser.memberId} no longer exists`,
        rawData: event.rawData || {},
      });

      return {
        success: false,
        accessAllowed: false,
        reason: 'MEMBER_NOT_FOUND',
        message: 'Associated gym member profile was not found',
        deviceId: device._id.toString(),
        userType: 'member',
        eventTime,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        transactionId: event.transactionId,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 8: Membership & Access Validation
    // ─────────────────────────────────────────────────────────────────────────
    const accessCheck = this.validateMemberAccess(member, eventTime);

    if (!accessCheck.allowed) {
      await this.createAuditLog({
        deviceId: device._id,
        deviceSerialNumber: device.serialNumber,
        gymId: device.gymId,
        adminId: device.adminId,
        userType: 'member',
        memberId: new Types.ObjectId(member._id as string),
        biometricUserId: event.biometricUserId,
        transactionId: event.transactionId,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        eventTime,
        processingStatus: 'MEMBERSHIP_DENIED',
        accessAllowed: false,
        failureReason: accessCheck.reason,
        errorDetails: accessCheck.message,
        rawData: event.rawData || {},
      });

      return {
        success: false,
        accessAllowed: false,
        reason: accessCheck.reason,
        message: accessCheck.message,
        deviceId: device._id.toString(),
        userType: 'member',
        memberId: member._id.toString(),
        memberName: member.fullName,
        userName: member.fullName,
        eventTime,
        eventType: event.eventType,
        verificationType: event.verificationType || 'UNKNOWN',
        transactionId: event.transactionId,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 9: Create / Update Attendance Record in ClientAttendance
    // ─────────────────────────────────────────────────────────────────────────
    const attendanceRecord = await this.recordAttendance({
      clientId: new Types.ObjectId(member._id as string),
      adminId: member.userId
        ? (member.userId instanceof Types.ObjectId ? member.userId : new Types.ObjectId(member.userId as unknown as string))
        : device.adminId,
      eventTime,
      eventType: event.eventType,
      sourceDeviceName: device.name,
    });

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 10: Record Audit Event Log
    // ─────────────────────────────────────────────────────────────────────────
    await this.createAuditLog({
      deviceId: device._id,
      deviceSerialNumber: device.serialNumber,
      gymId: device.gymId,
      adminId: device.adminId,
      userType: 'member',
      memberId: new Types.ObjectId(member._id as string),
      biometricUserId: event.biometricUserId,
      transactionId: event.transactionId,
      eventType: event.eventType,
      verificationType: event.verificationType || 'UNKNOWN',
      eventTime,
      processingStatus: 'PROCESSED',
      accessAllowed: true,
      failureReason: null,
      attendanceId: attendanceRecord?._id,
      attendanceModel: 'ClientAttendance',
      rawData: event.rawData || {},
    });

    // Update BiometricUser sync timestamp
    biometricUser.lastSyncedAt = new Date();
    await biometricUser.save();

    return {
      success: true,
      accessAllowed: true,
      reason: 'ACCESS_ALLOWED',
      message: `Access granted for ${member.fullName}`,
      deviceId: device._id.toString(),
      userType: 'member',
      memberId: member._id.toString(),
      memberName: member.fullName,
      userName: member.fullName,
      attendanceId: attendanceRecord?._id ? attendanceRecord._id.toString() : undefined,
      eventTime,
      eventType: event.eventType,
      verificationType: event.verificationType || 'UNKNOWN',
      transactionId: event.transactionId,
    };
  }

  /**
   * Membership Access Rule Engine
   */
  public static validateMemberAccess(
    member: IClient,
    checkDate: Date = new Date()
  ): { allowed: boolean; reason: BiometricReasonCode; message: string } {
    if (member.status === 'inactive') {
      return {
        allowed: false,
        reason: 'MEMBERSHIP_INACTIVE',
        message: 'Member account is currently inactive',
      };
    }

    // Check if member has active freezes
    if (member.freezes && Array.isArray(member.freezes) && member.freezes.length > 0) {
      const isFrozen = member.freezes.some((f: any) => {
        if (!f || f.status === 'canceled') return false;
        const fStart = f.startDate ? new Date(f.startDate) : null;
        const fEnd = f.endDate ? new Date(f.endDate) : null;
        if (fStart && fEnd) {
          return checkDate >= fStart && checkDate <= fEnd;
        }
        return false;
      });

      if (isFrozen) {
        return {
          allowed: false,
          reason: 'MEMBERSHIP_FROZEN',
          message: 'Membership is currently frozen',
        };
      }
    }

    // Check Start Date
    if (member.startDate) {
      const start = new Date(member.startDate);
      start.setHours(0, 0, 0, 0);
      if (checkDate < start) {
        return {
          allowed: false,
          reason: 'MEMBERSHIP_NOT_STARTED',
          message: `Membership plan begins on ${moment(start).format('DD-MM-YYYY')}`,
        };
      }
    }

    // Check Expiry Date
    if (member.endDate) {
      const end = new Date(member.endDate);
      end.setHours(23, 59, 59, 999);
      if (checkDate > end || member.status === 'expired') {
        return {
          allowed: false,
          reason: 'MEMBERSHIP_EXPIRED',
          message: 'Membership plan has expired',
        };
      }
    }

    if (member.status !== 'active') {
      return {
        allowed: false,
        reason: 'NO_ACTIVE_MEMBERSHIP',
        message: `Membership status is ${member.status}`,
      };
    }

    return {
      allowed: true,
      reason: 'ACCESS_ALLOWED',
      message: 'Membership active and valid',
    };
  }

  /**
   * Seamlessly creates/updates records in the existing ClientAttendance collection
   */
  private static async recordAttendance(params: {
    clientId: Types.ObjectId;
    adminId: Types.ObjectId;
    eventTime: Date;
    eventType: string;
    sourceDeviceName: string;
  }) {
    const { clientId, adminId, eventTime, eventType, sourceDeviceName } = params;
    const todayNormalized = moment(eventTime).tz(BIOMETRIC_CONSTANTS.TIMEZONE).startOf('day').toDate();

    let record = await ClientAttendance.findOne({
      clientId,
      date: todayNormalized,
    });

    if (!record) {
      // First punch of the day: create attendance record
      record = await ClientAttendance.create({
        clientId,
        adminId,
        date: todayNormalized,
        checkInTime: eventTime,
        status: 'present',
        notes: `Biometric Entry (${sourceDeviceName})`,
      });
    } else {
      // Subsequent punch on same day: update check-out if appropriate
      if (eventType === 'CHECK_OUT' || (record.checkInTime && !record.checkOutTime)) {
        record.checkOutTime = eventTime;
        record.notes = (record.notes ? record.notes + ' | ' : '') + `Biometric Exit (${sourceDeviceName})`;
        await record.save();
      }
    }

    return record;
  }

  /**
   * Seamlessly creates/updates records in the existing Staff Attendance collection
   */
  private static async recordStaffAttendance(params: {
    staffId: Types.ObjectId;
    eventTime: Date;
    eventType: string;
    sourceDeviceName: string;
  }) {
    const { staffId, eventTime, eventType, sourceDeviceName } = params;
    const m = moment(eventTime).tz(BIOMETRIC_CONSTANTS.TIMEZONE);
    const dayStart = m.clone().startOf('day').toDate();
    const dayEnd = m.clone().endOf('day').toDate();

    let record = await Attendance.findOne({
      staffId,
      date: { $gte: dayStart, $lte: dayEnd },
    });

    if (!record) {
      record = await Attendance.create({
        staffId,
        date: dayStart,
        status: 'present',
        checkInTime: eventTime,
        notes: `Biometric Entry (${sourceDeviceName})`.slice(0, 500),
      });
    } else {
      let dirty = false;
      if (!record.checkInTime) {
        record.checkInTime = eventTime;
        if (record.status === 'absent') record.status = 'present';
        dirty = true;
      } else if (eventType === 'CHECK_OUT' || !record.checkOutTime) {
        record.checkOutTime = eventTime;
        const exitNote = `Biometric Exit (${sourceDeviceName})`;
        record.notes = (record.notes ? `${record.notes} | ${exitNote}` : exitNote).slice(0, 500);
        dirty = true;
      }
      if (dirty) {
        await record.save();
      }
    }

    return record;
  }

  /**
   * Helper to write raw & processed audit event logs
   */
  public static async createAuditLog(params: {
    deviceId?: Types.ObjectId | null;
    deviceSerialNumber?: string;
    gymId?: Types.ObjectId | null;
    adminId?: Types.ObjectId | null;
    userType?: BiometricUserType | null;
    memberId?: Types.ObjectId | null;
    staffId?: Types.ObjectId | null;
    biometricUserId: string;
    transactionId?: string | null;
    eventType: string;
    verificationType?: string;
    eventTime: Date;
    processingStatus: BiometricProcessingStatus;
    accessAllowed: boolean;
    failureReason?: string | null;
    attendanceId?: Types.ObjectId | null;
    attendanceModel?: 'ClientAttendance' | 'Attendance' | null;
    rawData?: Record<string, any>;
    errorDetails?: string | null;
  }) {
    try {
      return await BiometricEventLog.create({
        ...params,
        eventType: params.eventType || 'UNKNOWN',
        verificationType: params.verificationType || 'UNKNOWN',
        processedAt: new Date(),
      });
    } catch (err) {
      console.error('⚠️ Failed to write biometric audit log:', err);
      return null;
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // DEVICE MANAGEMENT METHODS
  // ───────────────────────────────────────────────────────────────────────────

  public static async registerDevice(data: {
    name: string;
    gymId: string;
    adminId: string;
    manufacturer?: string;
    model?: string;
    serialNumber: string;
    deviceType?: any;
    connectionType?: any;
    ipAddress?: string;
    port?: number;
    duplicateWindowSeconds?: number;
    webhookSecret?: string | null;
    metadata?: Record<string, any>;
  }) {
    const serial = data.serialNumber.trim().toUpperCase();
    const existing = await BiometricDevice.findOne({
      gymId: data.gymId,
      serialNumber: serial,
    });

    if (existing) {
      throw new ApiError(
        HttpStatusCode.CONFLICT,
        `Device with serial number ${serial} is already registered in this gym branch`
      );
    }

    return await BiometricDevice.create({
      ...data,
      serialNumber: serial,
      status: 'ONLINE',
      isActive: true,
    });
  }

  public static async updateDevice(id: string, data: Partial<IBiometricDevice>) {
    if (data.serialNumber) {
      data.serialNumber = String(data.serialNumber).trim().toUpperCase();
    }
    return await BiometricDevice.findByIdAndUpdate(id, data, { new: true });
  }

  public static async getDevices(filter: { gymId?: string; adminId?: string; isActive?: boolean }) {
    const query: any = {};
    if (filter.gymId) query.gymId = filter.gymId;
    if (filter.adminId) query.adminId = filter.adminId;
    if (filter.isActive !== undefined) query.isActive = filter.isActive;
    return await BiometricDevice.find(query).sort({ createdAt: -1 });
  }

  public static async getDeviceById(id: string) {
    return await BiometricDevice.findById(id);
  }

  public static async deleteDevice(id: string) {
    // Also remove or suspend associated user mappings
    await BiometricUser.deleteMany({ deviceId: id });
    return await BiometricDevice.findByIdAndDelete(id);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // BIOMETRIC USER MAPPING METHODS
  // ───────────────────────────────────────────────────────────────────────────

  public static async mapBiometricUser(data: {
    userType?: BiometricUserType;
    memberId?: string;
    staffId?: string;
    deviceId: string;
    gymId: string;
    adminId: string;
    biometricUserId: string;
    status?: 'active' | 'suspended';
    metadata?: Record<string, any>;
  }) {
    const bUid = String(data.biometricUserId).trim();
    const userType: BiometricUserType =
      data.userType === 'staff' || (!!data.staffId && !data.memberId) ? 'staff' : 'member';

    if (userType === 'staff') {
      if (!data.staffId) throw new ApiError(HttpStatusCode.BAD_REQUEST, 'Staff ID is required for staff mapping');
      const staff = await Staff.findById(data.staffId);
      if (!staff) {
        throw new ApiError(HttpStatusCode.NOT_FOUND, 'Staff profile does not exist');
      }
    } else {
      if (!data.memberId) throw new ApiError(HttpStatusCode.BAD_REQUEST, 'Member (Client) ID is required for member mapping');
      const member = await Client.findById(data.memberId);
      if (!member) {
        throw new ApiError(HttpStatusCode.NOT_FOUND, 'Member (Client) profile does not exist');
      }
    }

    // Verify Device exists
    const device = await BiometricDevice.findById(data.deviceId);
    if (!device) {
      throw new ApiError(HttpStatusCode.NOT_FOUND, 'Biometric device does not exist');
    }

    // Check existing mapping on this device
    const existing = await BiometricUser.findOne({
      deviceId: data.deviceId,
      biometricUserId: bUid,
    });

    if (existing) {
      const sameTarget =
        userType === 'staff'
          ? existing.userType === 'staff' && existing.staffId?.toString() === data.staffId
          : existing.userType !== 'staff' && existing.memberId?.toString() === data.memberId;

      if (sameTarget) {
        existing.status = data.status || 'active';
        existing.metadata = data.metadata || existing.metadata;
        return await existing.save();
      } else {
        throw new ApiError(
          HttpStatusCode.CONFLICT,
          `Biometric user ID ${bUid} on device "${device.name}" is already mapped to another ${existing.userType || 'member'}`
        );
      }
    }

    return await BiometricUser.create({
      userType,
      memberId: userType === 'member' ? data.memberId : null,
      staffId: userType === 'staff' ? data.staffId : null,
      deviceId: data.deviceId,
      gymId: data.gymId || device.gymId,
      adminId: data.adminId || device.adminId,
      biometricUserId: bUid,
      status: data.status || 'active',
      enrolledAt: new Date(),
      metadata: data.metadata || {},
    });
  }

  public static async getBiometricUsers(filter: {
    deviceId?: string;
    userType?: BiometricUserType;
    memberId?: string;
    staffId?: string;
    gymId?: string;
    adminId?: string;
  }) {
    const query: any = {};
    if (filter.deviceId) query.deviceId = filter.deviceId;
    if (filter.userType) query.userType = filter.userType;
    if (filter.memberId) query.memberId = filter.memberId;
    if (filter.staffId) query.staffId = filter.staffId;
    if (filter.gymId) query.gymId = filter.gymId;
    if (filter.adminId) query.adminId = filter.adminId;

    return await BiometricUser.find(query)
      .populate('memberId', 'fullName email contactNumber status startDate endDate plan')
      .populate('staffId', 'fullName email contactNumber position status')
      .populate('deviceId', 'name serialNumber status deviceType manufacturer')
      .sort({ createdAt: -1 });
  }

  public static async removeBiometricUser(id: string) {
    return await BiometricUser.findByIdAndDelete(id);
  }
}
