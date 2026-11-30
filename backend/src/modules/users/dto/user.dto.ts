import { IsString, IsOptional, IsEmail, IsEnum, IsBoolean, IsArray, IsDateString, MinLength, MaxLength, IsByteLength } from 'class-validator';
import { BCRYPT_MAX_BYTES, PASSWORD_BYTES } from '../../auth/dto/password-reset.dto';
import { UserRole, UserStatus } from '@prisma/client';
import { Transform } from 'class-transformer';

const trimmed = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

// Runtime enums for class-validator to avoid undefined during decorator evaluation in some build environments
export enum UserRoleEnum {
  OWNER = 'OWNER',
  ADMIN = 'ADMIN',
  DOCTOR = 'DOCTOR',
  NURSE = 'NURSE',
  RECEPTION = 'RECEPTION',
  ACCOUNTANT = 'ACCOUNTANT',
  PHARMACIST = 'PHARMACIST',
  LAB_TECH = 'LAB_TECH',
  MANAGER = 'MANAGER',
  PATIENT = 'PATIENT',
}

export enum UserStatusEnum {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  SUSPENDED = 'SUSPENDED',
  PENDING = 'PENDING',
}

// User Management DTOs
export class CreateUserDto {
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  firstName: string;

  @IsString()
  @MinLength(2)
  @MaxLength(50)
  lastName: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8)
  @MaxLength(20)
  password: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsEnum(UserRoleEnum)
  role: UserRole;

  @IsEnum(UserStatusEnum)
  @IsOptional()
  status?: UserStatus;


  @IsString()
  @IsOptional()
  employeeId?: string;

  @IsString()
  @IsOptional()
  designation?: string;

  @IsString()
  @IsOptional()
  department?: string;

  @IsDateString()
  @IsOptional()
  dateOfJoining?: Date;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  state?: string;

  @IsString()
  @IsOptional()
  pincode?: string;

  @IsString()
  @IsOptional()
  emergencyContact?: string;

  @IsString()
  @IsOptional()
  emergencyPhone?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  permissions?: string[];

  @IsOptional()
  metadata?: any;
}

export class UpdateUserDto {
  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(50)
  firstName?: string;

  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(50)
  lastName?: string;

  @IsEmail()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsEnum(UserRoleEnum)
  @IsOptional()
  role?: UserRole;

  @IsEnum(UserStatusEnum)
  @IsOptional()
  status?: UserStatus;

  @IsString()
  @IsOptional()
  employeeId?: string;

  @IsString()
  @IsOptional()
  designation?: string;

  @IsString()
  @IsOptional()
  department?: string;

  @IsDateString()
  @IsOptional()
  dateOfJoining?: Date;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  state?: string;

  @IsString()
  @IsOptional()
  pincode?: string;

  @IsString()
  @IsOptional()
  emergencyContact?: string;

  @IsString()
  @IsOptional()
  emergencyPhone?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  permissions?: string[];

  @IsOptional()
  metadata?: any;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(72)
  currentPassword: string;

  @IsString()
  @MinLength(8)
  @IsByteLength(0, BCRYPT_MAX_BYTES, { message: PASSWORD_BYTES })
  newPassword: string;

  @IsString()
  @MinLength(8)
  @IsByteLength(0, BCRYPT_MAX_BYTES, { message: PASSWORD_BYTES })
  confirmPassword: string;
}

export class UpdateProfileDto {
  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(50)
  firstName?: string;

  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(50)
  lastName?: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  state?: string;

  @IsString()
  @IsOptional()
  pincode?: string;

  @IsString()
  @IsOptional()
  emergencyContact?: string;

  @IsString()
  @IsOptional()
  emergencyPhone?: string;

  // Arbitrary key-value metadata for user settings/preferences
  @IsOptional()
  metadata?: any;
}

export class AssignRoleDto {
  @IsEnum(UserRoleEnum)
  role: UserRole;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  permissions?: string[];
}

export class UpdatePermissionsDto {
  @IsArray()
  @IsString({ each: true })
  permissions: string[];
}

export class UserStatusDto {
  @IsEnum(UserStatusEnum)
  status: UserStatus;

  @IsString()
  @IsOptional()
  reason?: string;
}

// Branch Management DTOs
export class CreateBranchDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  address: string;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  state?: string;

  @IsString()
  @IsOptional()
  pincode?: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsEmail()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  website?: string;

  @IsString()
  @IsOptional()
  gstNumber?: string;

  @IsString()
  @IsOptional()
  licenseNumber?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsOptional()
  metadata?: any;
}

export class UpdateBranchDto {
  @trimmed()
  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  description?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  address?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  city?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  state?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  pincode?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  phone?: string;

  @trimmed()
  @IsEmail()
  @IsOptional()
  email?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  website?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  gstNumber?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  licenseNumber?: string;

  @trimmed()
  @IsString()
  @IsOptional()
  @MaxLength(200)
  openingHours?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

// Permission Management DTOs
export class CreatePermissionDto {
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  name: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  resource: string;

  @IsString()
  action: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

export class UpdatePermissionDto {
  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(50)
  name?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  resource?: string;

  @IsString()
  @IsOptional()
  action?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

// Role Management DTOs
export class CreateRoleDto {
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  name: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsArray()
  @IsOptional()
  permissions?: string[];

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

export class UpdateRoleDto {
  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(50)
  name?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsArray()
  @IsOptional()
  permissions?: string[];

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}
