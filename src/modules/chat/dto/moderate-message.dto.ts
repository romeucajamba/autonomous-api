import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class FlagMessageDto {
  @ApiProperty({
    example: 'Tentativa de pagamento fora da plataforma ou comportamento abusivo.',
    description: 'Motivo da denúncia/sinalização da mensagem suspeita',
  })
  @IsString()
  @IsNotEmpty({ message: 'O motivo da sinalização é obrigatório.' })
  @MaxLength(500)
  reason!: string;
}

export class ModerateMessageDto {
  @ApiProperty({
    example: 'remove',
    enum: ['reviewed', 'removed'],
    description: 'Decisão administrativa: "reviewed" (arquivar alerta) ou "removed" (ocultar mensagem)',
  })
  @IsString()
  @IsIn(['reviewed', 'removed'], {
    message: 'Decisão inválida. Utilize "reviewed" ou "removed".',
  })
  decision!: 'reviewed' | 'removed';

  @ApiPropertyOptional({
    example: 'Mensagem violava a política da plataforma.',
    description: 'Nota interna de moderação',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
