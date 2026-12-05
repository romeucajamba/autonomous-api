import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class TopupWalletDto {
  @ApiProperty({
    example: 25000,
    description: 'Montante a carregar na carteira virtual em Kwanzas (AOA)',
    minimum: 100,
    maximum: 50000000,
  })
  @Type(() => Number)
  @IsInt({ message: 'O montante deve ser um valor inteiro.' })
  @Min(100, { message: 'O valor mínimo de carregamento é 100 AOA.' })
  @Max(50000000, { message: 'O valor máximo por carregamento é 50.000.000 AOA.' })
  amount!: number;

  @ApiPropertyOptional({
    example: 'd290f1ee-6c54-4b01-90e6-d701748f0851',
    description: 'UUID de um cartão virtual específico (se omitido, carrega o cartão padrão)',
  })
  @IsOptional()
  @IsString()
  cardId?: string;

  @ApiPropertyOptional({
    example: 'MCX-2026-998811',
    description: 'Referência externa do depósito (Multicaixa / Transferência)',
  })
  @IsOptional()
  @IsString()
  reference?: string;
}
