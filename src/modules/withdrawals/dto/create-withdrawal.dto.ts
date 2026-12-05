import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateWithdrawalDto {
  @ApiProperty({
    example: 15000,
    description: 'Valor do saque em Kwanzas (AOA)',
    minimum: 1000,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor do saque deve ser um número inteiro.' })
  @Min(1000, { message: 'O valor mínimo de saque é 1.000 AOA.' })
  @Max(50000000)
  amount!: number;

  @ApiProperty({
    example: 'flex_pay',
    description: 'Método de transferência do saque',
    enum: ['flex_pay', 'bank', 'multicaixa_express'],
  })
  @IsString()
  @IsIn(['flex_pay', 'bank', 'multicaixa_express'], {
    message:
      'Método de saque inválido. Utilize "flex_pay", "bank" ou "multicaixa_express".',
  })
  method!: 'flex_pay' | 'bank' | 'multicaixa_express';

  @ApiPropertyOptional({
    example: 'AOA',
    default: 'AOA',
  })
  @IsOptional()
  @IsString()
  currency?: string = 'AOA';

  @ApiPropertyOptional({
    example: 'BAI - Banco Angolano de Investimentos',
    description: 'Nome do banco destinatário (obrigatório para método "bank")',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  bankName?: string;

  @ApiPropertyOptional({
    example: 'AO06004000001234567890123',
    description: 'IBAN bancário (ex.: AO06 + 21 dígitos — obrigatório para método "bank")',
  })
  @IsOptional()
  @IsString()
  @MaxLength(34)
  iban?: string;

  @ApiPropertyOptional({
    example: 'João Silva Prestador',
    description: 'Nome completo do titular da conta bancária ou telemóvel',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  accountHolderName?: string;

  @ApiPropertyOptional({
    example: '+244923456789',
    description: 'Número de telemóvel para levantamento FlexPay / Multicaixa Express',
  })
  @IsOptional()
  @IsString()
  @MaxLength(25)
  phoneNumber?: string;
}
