import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateSubcategoryDto {
  @ApiProperty({
    example: 'Desentupimento de Esgotos',
    description: 'Nome da subcategoria ou serviço específico dentro da categoria',
  })
  @IsString()
  @IsNotEmpty({ message: 'O nome da subcategoria é obrigatório.' })
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({
    example: 'desentupimento-de-esgotos',
    description: 'Slug amigável (gerado automaticamente se omitido)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'O slug deve conter apenas letras minúsculas, números e hífens.',
  })
  slug?: string;

  @ApiPropertyOptional({
    example: 'Desentupimento mecânico ou por pressão de canalizações domésticas.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ example: 'droplets' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string;

  @ApiPropertyOptional({
    example: 12000,
    description: 'Preço base/sugerido de referência (opcional, em AOA)',
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  basePriceAmount?: number;

  @ApiPropertyOptional({ example: 8000, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  suggestedMinPrice?: number;

  @ApiPropertyOptional({ example: 25000, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  suggestedMaxPrice?: number;

  @ApiPropertyOptional({ example: 'AOA', default: 'AOA' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  priceCurrency?: string = 'AOA';

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean = true;
}
