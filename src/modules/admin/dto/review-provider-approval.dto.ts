import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class ReviewProviderApprovalDto {
  @ApiPropertyOptional({
    example: 'Documentação e certificados validados com sucesso.',
    description: 'Nota administrativa sobre a aprovação ou rejeição do prestador',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
