import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReportReviewDto {
  @ApiProperty({
    example: 'Avaliação falsa/abusiva contendo linguagem ofensiva que não corresponde ao serviço prestado.',
    description: 'Motivo detalhado da denúncia da avaliação',
  })
  @IsString()
  @IsNotEmpty({ message: 'O motivo da denúncia é obrigatório.' })
  @MaxLength(1000)
  reason!: string;
}

export class ModerateReviewDto {
  @ApiProperty({
    example: 'hidden',
    enum: ['approved', 'hidden', 'removed'],
    description:
      'Decisão da moderação: "approved" (mantém avaliação pública), "hidden" (oculta do cálculo e perfil) ou "removed" (remove definitivamente da média)',
  })
  @IsString()
  @IsIn(['approved', 'hidden', 'removed'], {
    message: 'Decisão inválida. Utilize "approved", "hidden" ou "removed".',
  })
  decision!: 'approved' | 'hidden' | 'removed';

  @ApiPropertyOptional({
    example: 'Avaliação verificada como abusiva e ocultada da reputação pública.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
