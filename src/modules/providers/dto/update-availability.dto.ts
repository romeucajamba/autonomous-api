import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateAvailabilityDto {
  @ApiProperty({
    example: [1, 2, 3, 4, 5, 6],
    description: 'Dias da semana ativos (1 = Segunda ... 7 = Domingo)',
    type: [Number],
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'Selecione pelo menos um dia de trabalho.' })
  @ArrayMaxSize(7)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days!: number[];

  @ApiProperty({
    example: '08:00',
    description: 'Hora de início do expediente (HH:MM)',
  })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'start deve estar no formato HH:MM (ex.: 08:00).',
  })
  start!: string;

  @ApiProperty({
    example: '19:00',
    description: 'Hora de término do expediente (HH:MM)',
  })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'end deve estar no formato HH:MM (ex.: 19:00).',
  })
  end!: string;

  @ApiPropertyOptional({
    example: 'Africa/Luanda',
    default: 'Africa/Luanda',
  })
  @IsOptional()
  @IsString()
  timezone?: string = 'Africa/Luanda';

  @ApiPropertyOptional({
    example: true,
    description: 'Indica se o prestador está disponível imediatamente para novos pedidos',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  isAvailableNow?: boolean = true;

  @ApiPropertyOptional({
    example: ['2026-12-25', '2026-12-31'],
    description: 'Datas específicas indisponíveis (YYYY-MM-DD)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsString({ each: true })
  blockedDates?: string[];

  @ApiPropertyOptional({
    example: 1,
    description:
      'Número máximo de pedidos simultâneos permitidos no mesmo horário (sincronização de agenda para equipas)',
    minimum: 1,
    maximum: 10,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  maxConcurrentBookings?: number;
}
