import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class GatewayStatementEntryDto {
  @ApiProperty({ example: 'AUT0N0M0S6772ABCD', description: 'transaction_id no gateway GpayGo' })
  @IsString()
  @IsNotEmpty()
  transactionId!: string;

  @ApiProperty({ example: 18430, description: 'Montante no extrato do gateway (pode incluir desconto GpayGo se original_amount estiver presente)' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  amount!: number;

  @ApiPropertyOptional({
    example: 19000,
    description:
      'Valor original do pagamento na GpayGo (sem desconto de taxas). Quando presente, tem prioridade absoluta sobre amount na reconciliação.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  original_amount?: number;

  @ApiPropertyOptional({ example: 19000, description: 'Valor bruto opcional no extrato GpayGo' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  gross_amount?: number;

  @ApiProperty({
    example: 'succeeded',
    description: 'Estado no extrato do gateway (Success, Sucesso, Concluído, succeeded, failed, pending, canceled)',
  })
  @IsString()
  @IsNotEmpty()
  status!: string;

  @ApiPropertyOptional({ example: '534265764' })
  @IsOptional()
  @IsString()
  referenceNumber?: string;
}

export class TriggerReconciliationRunDto {
  @ApiPropertyOptional({
    enum: ['full', 'gateway', 'wallets', 'webhooks'],
    default: 'full',
    description: 'Âmbito da reconciliação a executar',
  })
  @IsOptional()
  @IsString()
  @IsIn(['full', 'gateway', 'wallets', 'webhooks'])
  scope?: 'full' | 'gateway' | 'wallets' | 'webhooks' = 'full';

  @ApiPropertyOptional({ default: 24, minimum: 1, maximum: 720 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  lookbackHours?: number = 24;

  @ApiPropertyOptional({
    type: [GatewayStatementEntryDto],
    description: 'Extrato opcional de transações exportado do gateway GpayGo para cruzamento direto',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GatewayStatementEntryDto)
  gatewayStatement?: GatewayStatementEntryDto[];
}

export class QueryDiscrepanciesDto {
  @ApiPropertyOptional({
    enum: ['open', 'investigating', 'adjusted', 'resolved', 'dismissed'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['open', 'investigating', 'adjusted', 'resolved', 'dismissed'])
  status?: string;

  @ApiPropertyOptional({
    enum: ['low', 'medium', 'high', 'critical'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['low', 'medium', 'high', 'critical'])
  severity?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class ApplyReconciliationAdjustmentDto {
  @ApiProperty({
    enum: [
      'wallet_credit',
      'wallet_debit',
      'payment_status_sync',
      'webhook_reprocess',
      'manual_writeoff',
      'note_only',
    ],
    example: 'wallet_credit',
    description: 'Tipo de ajuste contabilístico/operacional a aplicar',
  })
  @IsString()
  @IsIn([
    'wallet_credit',
    'wallet_debit',
    'payment_status_sync',
    'webhook_reprocess',
    'manual_writeoff',
    'note_only',
  ])
  adjustmentType!:
    | 'wallet_credit'
    | 'wallet_debit'
    | 'payment_status_sync'
    | 'webhook_reprocess'
    | 'manual_writeoff'
    | 'note_only';

  @ApiPropertyOptional({
    example: 5000,
    description: 'Valor do ajuste em AOA (obrigatório em wallet_credit / wallet_debit)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount?: number;

  @ApiPropertyOptional({
    enum: ['succeeded', 'failed', 'canceled'],
    description: 'Novo estado do pagamento (usado em payment_status_sync)',
  })
  @IsOptional()
  @IsString()
  @IsIn(['succeeded', 'failed', 'canceled'])
  targetPaymentStatus?: 'succeeded' | 'failed' | 'canceled';

  @ApiPropertyOptional({
    enum: ['adjusted', 'resolved', 'dismissed', 'investigating'],
    default: 'adjusted',
    description: 'Estado final da discrepância após o ajuste',
  })
  @IsOptional()
  @IsString()
  @IsIn(['adjusted', 'resolved', 'dismissed', 'investigating'])
  resolutionStatus?: 'adjusted' | 'resolved' | 'dismissed' | 'investigating';

  @ApiProperty({
    example: 'Ajuste após conferência com extrato GpayGo ref. #534265764.',
    description: 'Justificação contabilística obrigatória para trilha de auditoria',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class QueryWebhookEventsDto {
  @ApiPropertyOptional({
    enum: ['received', 'processed', 'failed', 'replayed', 'ignored'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['received', 'processed', 'failed', 'replayed', 'ignored'])
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  transactionId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class ReplayWebhooksDto {
  @ApiPropertyOptional({
    description: 'ID específico de um WebhookEventLog a reprocessar (se omitido, reprocessa pendentes/falhados)',
  })
  @IsOptional()
  @IsString()
  eventId?: string;

  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 25;
}
