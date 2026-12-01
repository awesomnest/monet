import { IsBoolean, IsEmail, IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export const ROLE_VALUES = ['ADMIN', 'ADULT', 'CHILD'] as const;
export const LOCALE_VALUES = ['sk', 'en'] as const;

export class CreateUserDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(12) @MaxLength(256) password!: string;
  @IsEnum(ROLE_VALUES) role!: (typeof ROLE_VALUES)[number];
  @IsOptional() @IsEnum(LOCALE_VALUES) locale?: (typeof LOCALE_VALUES)[number];
  /**
   * When true the user must change the password on first login (admin-assigned temp password).
   * When false (default) the caller chose their own password and no change is required.
   */
  @IsOptional() @IsBoolean() mustChangePassword?: boolean;
  /** Link the new login to an existing person (decision 14), or create a person with this name. */
  @IsOptional() @IsUUID() personId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) personName?: string;
}

export class UpdateUserDto {
  @IsOptional() @IsEnum(ROLE_VALUES) role?: (typeof ROLE_VALUES)[number];
  @IsOptional() @IsEnum(LOCALE_VALUES) locale?: (typeof LOCALE_VALUES)[number];
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** ADMIN sets a temporary password. The user must change it at the next login (plan section 21). */
export class SetPasswordDto {
  @IsString() @MinLength(12) @MaxLength(256) password!: string;
}

export class CreatePersonDto {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
}

export class UpdatePersonDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
