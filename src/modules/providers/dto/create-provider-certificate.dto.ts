import { IsNotEmpty, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateProviderCertificateDto {
  @ApiPropertyOptional({
    example: 'Certificado Profissional de Eletricidade Residencial - INEFOP',
    description: 'Nome ou título do certificado/documento',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiProperty({
    example: 'https://cdn.autonomous.app/docs/certificado-inefop.pdf',
    description: 'URL do ficheiro/documento do certificado',
  })
  @IsNotEmpty({ message: 'O URL do ficheiro do certificado é obrigatório.' })
  @IsUrl({}, { message: 'fileUrl deve ser um URL válido.' })
  fileUrl!: string;
}
