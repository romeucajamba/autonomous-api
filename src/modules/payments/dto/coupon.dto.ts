import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateCouponDto {
  @ApiProperty({ example: 'BEMVINDO15', description: 'Código promocional único' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  code!: string;

  @ApiPropertyOptional({ example: '15% de desconto no primeiro serviço' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiProperty({ example: 'percentage', enum: ['percentage', 'fixed'] })
  @IsString()
  @IsIn(['percentage', 'fixed'])
  discountType!: 'percentage' | 'fixed';

  @ApiProperty({ example: 15, description: 'Percentagem (1..100) ou valor fixo em AOA' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  discountValue!: number;

  @ApiPropertyOptional({ example: 5000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minOrderAmount?: number = 0;

  @ApiPropertyOptional({ example: 10000, description: 'Teto máximo de desconto em AOA' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxDiscountAmount?: number;

  @ApiPropertyOptional({ example: 100, description: 'Limite total de utilizações' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxUses?: number;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxUsesPerUser?: number = 1;

  @ApiPropertyOptional({ description: 'Restringir cupão a uma categoria específica' })
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({ example: '2026-12-01T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  validFrom?: string;

  @ApiPropertyOptional({ example: '2027-01-31T23:59:59.000Z' })
  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean = true;
}

export class UpdateCouponDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  discountValue?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minOrderAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxDiscountAmount?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxUses?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ValidateCouponDto {
  @ApiProperty({ example: 'BEMVINDO15' })
  @IsString()
  @IsNotEmpty()
  code!: string;

  @ApiProperty({ example: 20000, description: 'Valor do serviço em AOA para simulação' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  orderAmount!: number;

  @ApiPropertyOptional({ description: 'UUID da categoria do serviço (opcional)' })
  @IsOptional()
  @IsString()
  categoryId?: string;
}

export class GpayWebhookCustomerDto {
  @ApiPropertyOptional({ example: 'cajamba-teste' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: 'romeucajambateste@gmail.com' })
  @IsOptional()
  @IsString()
  email?: string;

  @ApiPropertyOptional({ example: '943558106' })
  @IsOptional()
  @IsString()
  phone?: string;
}

export class GpayWebhookReferenceDto {
  @ApiPropertyOptional({ example: null, nullable: true })
  @IsOptional()
  @IsString()
  nib?: string | null;

  @ApiPropertyOptional({ example: '11424' })
  @IsOptional()
  @IsString()
  entity?: string;

  @ApiPropertyOptional({ example: '2026-10-09T10:08:59' })
  @IsOptional()
  @IsString()
  dueDate?: string;

  @ApiPropertyOptional({ example: '833127208' })
  @IsOptional()
  @IsString()
  referenceNumber?: string;
}

export class GpayWebhookDataDto {
  @ApiPropertyOptional({
    example: 'AUT0N0M0S6772ABCD',
    description:
      'Identificador único da transação enviado na criação (usado em conjunto com reference.referenceNumber para identificação).',
  })
  @IsOptional()
  @IsString()
  transaction_id?: string;

  @ApiProperty({
    example: 'paid',
    description: 'Estado da transação na GpayGo (ex.: paid, succeeded, failed, expired, pending)',
  })
  @IsString()
  @IsNotEmpty()
  status!: string;

  @ApiPropertyOptional({
    example: 18430,
    description:
      'Montante líquido com desconto da taxa GpayGo (NÃO usar como valor principal — utilizar sempre original_amount).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  amount?: number;

  @ApiPropertyOptional({ type: GpayWebhookCustomerDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => GpayWebhookCustomerDto)
  customer?: GpayWebhookCustomerDto;

  @ApiPropertyOptional({
    example: '{"referenceNumber":"833127208","dueDate":"2026-10-09T10:08:59","entity":"11424","nib":null}',
  })
  @IsOptional()
  metadata?: string | Record<string, unknown> | null;

  @ApiPropertyOptional({ type: GpayWebhookReferenceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => GpayWebhookReferenceDto)
  reference?: GpayWebhookReferenceDto;

  @ApiPropertyOptional({ example: 1500 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  fee_amount?: number;

  @ApiPropertyOptional({ example: 1200 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  net_amount?: number;

  @ApiPropertyOptional({ example: 2700 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  gross_amount?: number;

  @ApiPropertyOptional({ example: 'reference' })
  @IsOptional()
  @IsString()
  payment_method?: string;

  @ApiPropertyOptional({ example: 1200 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  account_balance?: number;

  @ApiPropertyOptional({
    example: 19000,
    description:
      'Valor ORIGINAL oficial do pagamento enviado à GpayGo (sem desconto de taxas GpayGo). Campo canónico usado na confirmação e reconciliação.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  original_amount?: number;

  @ApiPropertyOptional({ example: 'https://api.gpaygo.com/necessity/transactions/MP8W0U826' })
  @IsOptional()
  @IsString()
  verification_url?: string;
}

export class GpayWebhookDto {
  @ApiPropertyOptional({
    example: 'transaction.updated',
    description: 'Nome do evento enviado pelo webhook GpayGo',
  })
  @IsOptional()
  @IsString()
  event?: string;

  @ApiPropertyOptional({
    type: GpayWebhookDataDto,
    description: 'Payload oficial do evento GpayGo',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => GpayWebhookDataDto)
  data?: GpayWebhookDataDto;

  // Campos opcionais de compatibilidade retroativa (formato plano legado)
  @ApiPropertyOptional({ example: 'YP8P5P3Y0', description: 'Compatibilidade legada (preferir data.transaction_id)' })
  @IsOptional()
  @IsString()
  transactionId?: string;

  @ApiPropertyOptional({ example: 'succeeded', description: 'Compatibilidade legada (preferir data.status)' })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ example: 19000, description: 'Valor original do pagamento (formato plano legado)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  original_amount?: number;

  @ApiPropertyOptional({ example: 18430, description: 'Valor com desconto GpayGo (formato plano legado)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  amount?: number;

  @ApiPropertyOptional({ example: '534265764' })
  @IsOptional()
  @IsString()
  reference?: string;
}
