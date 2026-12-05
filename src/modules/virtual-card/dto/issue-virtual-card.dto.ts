import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class IssueVirtualCardDto {
  @ApiPropertyOptional({
    example: 'Multicaixa',
    enum: ['Multicaixa', 'Visa', 'Mastercard'],
    default: 'Multicaixa',
  })
  @IsOptional()
  @IsString()
  @IsIn(['Multicaixa', 'Visa', 'Mastercard'])
  brand?: string = 'Multicaixa';

  @ApiPropertyOptional({
    example: 'MANUEL ANTÓNIO',
    description: 'Nome do titular impresso no cartão virtual (usa o nome da conta por padrão)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  cardholderName?: string;

  @ApiPropertyOptional({
    example: true,
    description: 'Define o novo cartão virtual como cartão padrão da conta',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean = false;
}
