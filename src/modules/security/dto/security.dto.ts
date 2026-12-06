import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class QueryFraudAlertsDto {
  @ApiPropertyOptional({ enum: ['open', 'investigating', 'resolved', 'dismissed'] })
  @IsOptional()
  @IsString()
  @IsIn(['open', 'investigating', 'resolved', 'dismissed'])
  status?: string;

  @ApiPropertyOptional({ enum: ['low', 'medium', 'high', 'critical'] })
  @IsOptional()
  @IsString()
  @IsIn(['low', 'medium', 'high', 'critical'])
  severity?: string;

  @ApiPropertyOptional({
    enum: [
      'duplicate_identity',
      'multi_account_ip',
      'multi_account_device',
      'abusive_request_rate',
      'abusive_cancellations',
      'suspicious_financial',
    ],
  })
  @IsOptional()
  @IsString()
  alertType?: string;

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

export class ReviewFraudAlertDto {
  @ApiProperty({ enum: ['investigating', 'resolved', 'dismissed'] })
  @IsString()
  @IsIn(['investigating', 'resolved', 'dismissed'])
  status!: 'investigating' | 'resolved' | 'dismissed';

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class QueryFinancialAuditDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  transactionType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  actorUserId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  entity?: string;

  @ApiPropertyOptional({ example: '2026-01-01' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;
}

export class RequestDataDeletionDto {
  @ApiPropertyOptional({
    example: 'Desejo encerrar a minha conta e solicitar eliminação dos meus dados pessoais conforme a política de privacidade.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class RunRetentionPurgeDto {
  @ApiPropertyOptional({
    default: true,
    description: 'Quando true, simula e contabiliza os registos elegíveis sem apagar da base de dados',
  })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  dryRun?: boolean = true;
}

export class GenerateSecretCandidateDto {
  @ApiProperty({
    enum: ['jwt', 'api_access_token', 'webhook_secret', 'encryption_key'],
    example: 'jwt',
    description: 'Tipo de segredo a gerar para rotação periódica sem downtime',
  })
  @IsString()
  @IsIn(['jwt', 'api_access_token', 'webhook_secret', 'encryption_key'])
  kind!: 'jwt' | 'api_access_token' | 'webhook_secret' | 'encryption_key';
}
