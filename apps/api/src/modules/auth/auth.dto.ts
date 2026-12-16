import {
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { trim, trimLower } from '../common/common';

export class RegisterDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  fullName!: string;

  @trimLower()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  organizationName!: string;
}

export class LoginDto {
  @trimLower()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  // No minimum beyond non-empty: a short wrong password must get the
  // same generic 401 as any other bad credential, not a 400.
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

export class ForgotPasswordDto {
  @trimLower()
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class ResetPasswordDto {
  // Opaque token from the reset email link (base64url, 43 chars today;
  // bounds are loose so the format can evolve).
  @trim()
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  token!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class VerifyEmailDto {
  @trim()
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  token!: string;
}

export class SwitchOrganizationDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  organizationId!: string;
}
