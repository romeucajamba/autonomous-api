import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateRefundDto {
  @ApiProperty({
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    description: 'UUID do pagamento a reembolsar',
  })
  @IsString()
  @IsNotEmpty({ message: 'O paymentId é obrigatório.' })
  paymentId!: string;

  @ApiProperty({
    example: 'O prestador não compareceu na data e hora acordadas.',
    description: 'Motivo do reembolso',
  })
  @IsString()
  @IsNotEmpty({ message: 'O motivo do reembolso é obrigatório.' })
  @MinLength(5, { message: 'Descreva o motivo com pelo menos 5 caracteres.' })
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    example: 7500,
    description:
      'Valor a reembolsar em AOA (omitir para reembolso total; informar valor menor para reembolso parcial)',
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'O valor do reembolso deve ser um número inteiro.' })
  @Min(1, { message: 'O valor mínimo do reembolso é 1 AOA.' })
  amount?: number;

  @ApiPropertyOptional({
    example: '8fa85f64-5717-4562-b3fc-2c963f66afa9',
    description: 'UUID da disputa associada (ativa fluxo de aprovação manual)',
  })
  @IsOptional()
  @IsString()
  disputeId?: string;
}
