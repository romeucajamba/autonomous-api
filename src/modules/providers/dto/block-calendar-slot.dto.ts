import { IsDateString, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class BlockCalendarSlotDto {
  @ApiProperty({
    example: '2026-12-10T09:00:00.000Z',
    description: 'Data/hora de início do bloqueio na agenda (ISO 8601)',
  })
  @IsDateString({}, { message: 'startAt deve ser uma data ISO 8601 válida.' })
  @IsNotEmpty()
  startAt!: string;

  @ApiProperty({
    example: '2026-12-10T12:00:00.000Z',
    description: 'Data/hora de término do bloqueio na agenda (ISO 8601)',
  })
  @IsDateString({}, { message: 'endAt deve ser uma data ISO 8601 válida.' })
  @IsNotEmpty()
  endAt!: string;

  @ApiPropertyOptional({
    example: 'Manutenção de equipamento / compromisso pessoal',
    description: 'Motivo ou observação do bloqueio',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}
