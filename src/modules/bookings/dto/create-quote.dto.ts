import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateQuoteDto {
  @ApiProperty({
    example: 25000,
    description: 'Valor total orçamentado pelo prestador em Kwanzas (AOA)',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor do orçamento deve ser um número inteiro.' })
  @Min(100, { message: 'O valor mínimo de orçamento é 100 AOA.' })
  amount!: number;

  @ApiProperty({
    example: 'Substituição completa da torneira, vedação de juntas e teste de pressão (inclui material).',
    description: 'Detalhamento do orçamento (mão-de-obra, materiais, prazo)',
  })
  @IsString()
  @IsNotEmpty({ message: 'A descrição detalhada do orçamento é obrigatória.' })
  @MaxLength(2000)
  description!: string;

  @ApiPropertyOptional({
    example: '2026-12-15T23:59:59.000Z',
    description: 'Data/hora de validade do orçamento (ISO 8601)',
  })
  @IsOptional()
  @IsDateString()
  validUntil?: string;
}
