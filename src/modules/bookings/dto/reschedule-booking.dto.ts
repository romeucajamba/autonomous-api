import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RescheduleBookingDto {
  @ApiProperty({
    example: '2026-12-20',
    description: 'Nova data do serviço (YYYY-MM-DD)',
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'serviceDate deve estar no formato YYYY-MM-DD.',
  })
  serviceDate!: string;

  @ApiProperty({
    example: '15:00',
    description: 'Novo horário do serviço (HH:MM)',
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'serviceTime deve estar no formato HH:MM.',
  })
  serviceTime!: string;

  @ApiPropertyOptional({
    example: 90,
    description: 'Nova duração estimada em minutos (opcional)',
    minimum: 15,
    maximum: 1440,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(15)
  @Max(1440)
  durationMinutes?: number;

  @ApiPropertyOptional({
    example: 'Imprevisto pessoal, solicito alteração para o dia seguinte à tarde.',
    description: 'Motivo do reagendamento',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
