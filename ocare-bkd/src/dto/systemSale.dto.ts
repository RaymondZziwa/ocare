import {
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  IsNumber,
  ValidateNested,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export enum PaymentMethod {
  CASH = 'cash',
  MTN = 'mtn',
  AIRTEL = 'airtel',
  VISA = 'visa',
  PESAPAL = 'pesapal',
  MOMO = 'momo',
  CARD = 'card',
  SPLIT = 'split',
}

export enum TenderMethod {
  CASH = 'cash',
  MOMO = 'momo',
  CARD = 'card',
}

/** One way the customer paid. A sale can have several (split payment). */
export class TenderDto {
  @IsEnum(TenderMethod)
  method!: TenderMethod;

  /** The part of the sale this tender pays, in UGX */
  @IsNumber()
  @Min(0)
  amount!: number;

  /** Cash only: what the customer handed over (change = tendered − amount) */
  @IsOptional()
  @IsNumber()
  @Min(0)
  tendered?: number;

  @IsOptional()
  @IsString()
  phone?: string;

  /** Card slip / transaction number */
  @IsOptional()
  @IsString()
  reference?: string;
}

/** Prescription details for the register (prescription-only / controlled medicines). */
export class RxRecordDto {
  @IsOptional() @IsString() patientName?: string;
  @IsOptional() @IsString() patientPhone?: string;
  @IsOptional() @IsString() prescriber?: string;
  @IsOptional() @IsString() facility?: string;
  /** YYYY-MM-DD */
  @IsOptional() @IsString() prescriptionDate?: string;
  /** Why no prescription photo was taken (e.g. "Customer had no prescription — pharmacist advised") */
  @IsOptional() @IsString() skippedReason?: string;
}

export enum SaleType {
  RETAIL = 'retail',
  WHOLESALE = 'wholesale',
}

export class CreateSaleItemDto {
  @IsUUID()
  itemId: string;

  @IsUUID()
  batchId: string;

  @IsUUID()
  unitId: string;

  @IsEnum(SaleType)
  saleType: SaleType;

  @IsNumber()
  @Min(0.000001)
  quantity: number;

  /** Discount on this line, in UGX */
  @IsOptional()
  @IsNumber()
  @Min(0)
  discount?: number;

  /** Sold as a pack size (strip, tablet, carton…). Quantity is then counted in packs. */
  @IsOptional()
  @IsString()
  packId?: string;

  /** Number of packs (when packId is set). Defaults to quantity. */
  @IsOptional()
  @IsNumber()
  @Min(0.000001)
  packQuantity?: number;
}

export class CreateSystemSaleDto {
  @IsUUID()
  storeId!: string;

  @IsUUID()
  soldBy!: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsEnum(PaymentMethod)
  paymentMethod!: PaymentMethod;

  @IsOptional()
  @IsString()
  notes?: string;

  // Only required for MTN/Airtel
  @IsOptional()
  @IsString()
  phoneNumber?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateSaleItemDto)
  items!: CreateSaleItemDto[];

  /** Discount on the whole sale, as a percentage (0–100) */
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountPercent?: number;

  /** When the sale happened. YYYY-MM-DD (or ISO date-time). Defaults to now. */
  @IsOptional()
  @IsString()
  saleDate?: string;

  /** Draft this sale was completed from (it gets marked completed) */
  @IsOptional()
  @IsString()
  draftId?: string;

  /** Id made on the till for this sale. Sending the same sale twice (offline sync, retries) records it once. */
  @IsOptional()
  @IsString()
  offlineRef?: string;

  /** How the customer paid. Leave out for a single cash payment of the full total. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TenderDto)
  payments?: TenderDto[];

  /** The cashier's open shift (found automatically when left out) */
  @IsOptional()
  @IsString()
  shiftId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => RxRecordDto)
  rxRecord?: RxRecordDto;
}