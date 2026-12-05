import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReviewVerificationDto {
  @ApiProperty({
    example: 'verified',
    enum: ['verified', 'rejected'],
    description: 'Decisão administrativa da verificação documental/antecedentes',
  })
  @IsString()
  @IsIn(['verified', 'rejected'], {
    message: 'Decisão inválida. Utilize "verified" ou "rejected".',
  })
  status!: 'verified' | 'rejected';

  @ApiPropertyOptional({
    example: 'Documento de identificação e registo criminal conferidos com sucesso.',
    description: 'Observação da análise administrativa',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
