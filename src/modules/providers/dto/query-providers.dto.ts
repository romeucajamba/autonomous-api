import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryProvidersDto {
  @ApiPropertyOptional({
    description: 'Pesquisar por nome do prestador, biografia ou especialidade',
    example: 'Eletricista',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Filtrar por área de atuação profissional',
    example: 'Eletricidade',
  })
  @IsOptional()
  @IsString()
  workArea?: string;

  @ApiPropertyOptional({
    description: 'Filtrar por UUID ou slug de categoria de serviço',
    example: 'eletricidade',
  })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({
    description: 'Filtrar por província de atendimento',
    example: 'Luanda',
  })
  @IsOptional()
  @IsString()
  province?: string;

  @ApiPropertyOptional({
    description: 'Filtrar por município/zona de atendimento',
    example: 'Talatona',
  })
  @IsOptional()
  @IsString()
  municipality?: string;

  @ApiPropertyOptional({
    description: 'Filtrar por código de selo/badge (ex.: VERIFIED, TOP_PROVIDER, FAST_RESPONDER)',
    example: 'VERIFIED',
  })
  @IsOptional()
  @IsString()
  badge?: string;

  @ApiPropertyOptional({
    description: 'Filtrar apenas prestadores disponíveis no momento',
    example: true,
  })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  onlyAvailableNow?: boolean;

  @ApiPropertyOptional({
    description: 'Avaliação média mínima do prestador (0 a 5 estrelas)',
    example: 4.0,
    minimum: 0,
    maximum: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(5)
  minRating?: number;

  @ApiPropertyOptional({
    description: 'Preço mínimo de referência no catálogo do prestador (AOA)',
    example: 5000,
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minPrice?: number;

  @ApiPropertyOptional({
    description: 'Preço máximo de referência no catálogo do prestador (AOA)',
    example: 30000,
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxPrice?: number;

  @ApiPropertyOptional({
    description: 'Ordenação dos resultados',
    enum: ['rating', 'price_asc', 'price_desc', 'name'],
    example: 'rating',
  })
  @IsOptional()
  @IsString()
  @IsIn(['rating', 'price_asc', 'price_desc', 'name'])
  sortBy?: 'rating' | 'price_asc' | 'price_desc' | 'name';

  @ApiPropertyOptional({
    description: 'Página da listagem de prestadores',
    default: 1,
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Quantidade de registos por página',
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
