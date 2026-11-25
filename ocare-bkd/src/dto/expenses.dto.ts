import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsDateString,
} from 'class-validator';

export class CreateBranchExpenseDto {
  @IsNotEmpty()
  branchId: string;

  /** id from Expenses → Categories (preferred) */
  @IsString()
  @IsOptional()
  categoryId?: string;

  /** category name (older screens) */
  @IsString()
  @IsOptional()
  category?: string;

  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsNumber()
  amount: number;

  @IsDateString()
  dateIncurred: string; // ISO string

  @IsNotEmpty()
  recordedBy: string; // Employee ID
}

export class UpdateBranchExpenseDto {
  @IsString()
  @IsOptional()
  categoryId?: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsNumber()
  @IsOptional()
  amount?: number;

  @IsDateString()
  @IsOptional()
  dateIncurred?: string;
}
