import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class VirtualCardTopupDto {
  @ApiProperty({
    example: 10000,
    description: 'Valor a carregar no cartão virtual em Kwanzas (AOA)',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O montante deve ser um valor inteiro.' })
  @Min(100, { message: 'O valor mínimo de carregamento é 100 AOA.' })
  @Max(50000000)
  amount!: number;

  @ApiPropertyOptional({
    example: 'multicaixa_reference',
    enum: ['instant', 'bank_transfer', 'multicaixa_reference', 'multicaixa_express', 'gpay'],
    description:
      'Método de carregamento: bank_transfer (Transferência IBAN), multicaixa_reference (Referência Multicaixa), multicaixa_express, gpay ou instant',
    default: 'instant',
  })
  @IsOptional()
  @IsString()
  @IsIn(['instant', 'bank_transfer', 'multicaixa_reference', 'multicaixa_express', 'gpay'])
  method?: 'instant' | 'bank_transfer' | 'multicaixa_reference' | 'multicaixa_express' | 'gpay' =
    'instant';

  @ApiPropertyOptional({
    example: 'DEP-MCX-12345',
    description: 'Referência externa da recarga (opcional)',
  })
  @IsOptional()
  @IsString()
  reference?: string;
}
