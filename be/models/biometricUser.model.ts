// models/biometricUser.model.ts

import mongoose, { Schema, model, Document, Types } from 'mongoose';
import type { BiometricUserStatus, BiometricUserType } from '../biometric/biometric.types';

export interface IBiometricUser extends Document {
  _id: Types.ObjectId;
  userType: BiometricUserType;  // 'member' | 'staff'
  memberId?: Types.ObjectId | null; // Reference to Client (Gym Member)
  staffId?: Types.ObjectId | null;  // Reference to Staff (Gym Staff / Trainer)
  deviceId: Types.ObjectId;         // Reference to BiometricDevice
  gymId: Types.ObjectId;            // Reference to Gym (Branch)
  adminId: Types.ObjectId;          // Reference to User (Tenant Admin)
  biometricUserId: string;          // User ID / PIN on physical machine (e.g., "2936")
  status: BiometricUserStatus;      // 'active' | 'suspended' | 'deleted'
  enrolledAt?: Date | null;
  lastSyncedAt?: Date | null;
  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

const biometricUserSchema = new Schema<IBiometricUser>(
  {
    userType: {
      type: String,
      enum: ['member', 'staff'],
      default: 'member',
      required: true,
      index: true,
    },
    memberId: {
      type: Schema.Types.ObjectId,
      ref: 'Client',
      default: null,
      index: true,
    },
    staffId: {
      type: Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
      index: true,
    },
    deviceId: {
      type: Schema.Types.ObjectId,
      ref: 'BiometricDevice',
      required: [true, 'Device ID is required'],
      index: true,
    },
    gymId: {
      type: Schema.Types.ObjectId,
      ref: 'Gym',
      required: [true, 'Gym ID is required'],
      index: true,
    },
    adminId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Admin ID is required'],
      index: true,
    },
    biometricUserId: {
      type: String,
      required: [true, 'Biometric user ID is required'],
      trim: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'suspended', 'deleted'],
      default: 'active',
    },
    enrolledAt: {
      type: Date,
      default: Date.now,
    },
    lastSyncedAt: {
      type: Date,
      default: null,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true }
);

// Ensure either memberId or staffId is set matching userType
biometricUserSchema.pre('validate', function (next) {
  if (this.userType === 'staff') {
    if (!this.staffId) {
      return next(new Error('Staff ID is required when userType is "staff"'));
    }
    this.memberId = null;
  } else {
    this.userType = 'member';
    if (!this.memberId) {
      return next(new Error('Member (Client) ID is required when userType is "member"'));
    }
    this.staffId = null;
  }
  next();
});

// Compound unique index: deviceId + biometricUserId (One mapping per device per PIN)
biometricUserSchema.index({ deviceId: 1, biometricUserId: 1 }, { unique: true });

// Performance indexes for finding all devices where a member or staff is enrolled
biometricUserSchema.index({ memberId: 1, status: 1 });
biometricUserSchema.index({ staffId: 1, status: 1 });
biometricUserSchema.index({ gymId: 1, status: 1 });

export const BiometricUser = model<IBiometricUser>('BiometricUser', biometricUserSchema);
