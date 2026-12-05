import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateServiceAreaDto {
  @ApiProperty({
    example: 'Luanda',
    description: 'Província de atuação do prestador',
  })
  @IsString()
  @IsNotEmpty({ message: 'A província de atuação é obrigatória.' })
  serviceProvince!: string;

  @ApiProperty({
    example: ['Ingombota', 'Maianga', 'Talatona', 'Kilamba Kiaxi'],
    description: 'Lista de municípios ou zonas cobertas pelo prestador',
    type: [String],
  })
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  serviceMunicipalities!: string[];

  @ApiPropertyOptional({
    example: 25,
    description: 'Raio máximo de deslocação em quilómetros (km)',
    minimum: 1,
    maximum: 500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  serviceRadiusKm?: number;

  @ApiPropertyOptional({ example: -8.838333, description: 'Latitude da base operacional' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  baseLatitude?: number;

  @ApiPropertyOptional({ example: 13.234444, description: 'Longitude da base operacional' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  baseLongitude?: number;
}
