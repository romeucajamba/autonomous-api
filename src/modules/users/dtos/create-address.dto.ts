import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateAddressDto {
  @ApiProperty({
    example: 'home',
    enum: ['home', 'work', 'other'],
    description: 'Categoria da morada: casa (home), trabalho (work) ou outra (other)',
  })
  @IsString()
  @IsIn(['home', 'work', 'other'], {
    message: 'Tipo de morada inválido. Utilize: "home", "work" ou "other".',
  })
  label!: 'home' | 'work' | 'other';

  @ApiPropertyOptional({
    example: 'Casa dos Pais',
    description: 'Etiqueta personalizada quando label = "other"',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  customLabel?: string;

  @ApiProperty({
    example: 'Rua Comandante Gika, Prédio 14, 2º Andar',
    description: 'Rua, prédio e número da porta',
  })
  @IsString()
  @IsNotEmpty({ message: 'A rua/morada é obrigatória.' })
  @MaxLength(200)
  street!: string;

  @ApiPropertyOptional({
    example: 'Alvalade',
    description: 'Bairro ou condomínio',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  neighborhood?: string;

  @ApiPropertyOptional({
    example: 'Luanda',
    default: 'Luanda',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string = 'Luanda';

  @ApiPropertyOptional({
    example: 'Luanda',
    description: 'Província',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  province?: string;

  @ApiPropertyOptional({
    example: 'Junto à clínica Sagrada Esperança',
    description: 'Ponto de referência para facilitar a chegada do prestador',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @ApiPropertyOptional({ example: -8.838333 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({ example: 13.234444 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiPropertyOptional({ example: true, default: false })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean = false;
}
