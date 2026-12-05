import { IsIn, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SubmitVerificationDto {
  @ApiProperty({
    example: 'identity_document',
    enum: ['identity_document', 'criminal_record', 'professional_license'],
    description: 'Tipo de verificação: documento de identidade (BI/Passaporte), registo criminal ou licença profissional',
  })
  @IsString()
  @IsIn(['identity_document', 'criminal_record', 'professional_license'], {
    message:
      'Tipo de verificação inválido. Utilize: identity_document, criminal_record ou professional_license.',
  })
  verificationType!: 'identity_document' | 'criminal_record' | 'professional_license';

  @ApiPropertyOptional({
    example: '004521890LA042',
    description: 'Número do BI, Passaporte, NIF ou registo profissional',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  documentNumber?: string;

  @ApiPropertyOptional({
    example: 'https://cdn.autonomous.app/docs/bi-frente.pdf',
    description: 'URL do documento (opcional caso o ficheiro seja enviado em multipart/form-data no campo file)',
  })
  @IsOptional()
  @IsUrl({}, { message: 'documentUrl deve ser um URL válido.' })
  documentUrl?: string;
}
