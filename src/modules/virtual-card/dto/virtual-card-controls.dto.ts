import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateCardLimitsDto {
  @ApiPropertyOptional({
    example: 100000,
    description: 'Limite máximo por transação única em AOA (null para ilimitado)',
    minimum: 500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(500)
  @Max(50000000)
  perTransactionLimit?: number | null;

  @ApiPropertyOptional({
    example: 250000,
    description: 'Limite máximo de utilização diária em AOA',
    minimum: 1000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(50000000)
  dailySpendLimit?: number | null;

  @ApiPropertyOptional({
    example: 1500000,
    description: 'Limite máximo de utilização mensal em AOA',
    minimum: 1000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(100000000)
  monthlySpendLimit?: number | null;
}

export class AdminBlockCardDto {
  @ApiProperty({
    example: 'Atividade suspeita detetada pela equipa de risco/conformidade.',
    description: 'Motivo administrativo do bloqueio do cartão virtual',
  })
  @IsString()
  @IsNotEmpty({ message: 'O motivo do bloqueio é obrigatório.' })
  @MaxLength(500)
  reason!: string;
}

export class TopupWebhookDto {
  @ApiProperty({ example: 'MCX-2026-12345678' })
  @IsString()
  @IsNotEmpty()
  providerReference!: string;

  @ApiProperty({ example: 'completed', enum: ['completed', 'failed'] })
  @IsString()
  @IsIn(['completed', 'failed'])
  status!: 'completed' | 'failed';

  @ApiPropertyOptional({ example: 25000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  amount?: number;
}
