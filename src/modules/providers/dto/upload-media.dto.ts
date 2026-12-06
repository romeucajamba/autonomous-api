import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class UploadPortfolioMetaDto {
  @ApiPropertyOptional({ maxLength: 500, description: 'Legenda da foto do portfólio' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Título de destaque' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  highlightTitle?: string;

  @ApiPropertyOptional({ enum: ['post', 'story'], example: 'post' })
  @IsOptional()
  @IsString()
  @IsIn(['post', 'story'])
  postType?: string;
}

export class UploadCertificateMetaDto {
  @ApiPropertyOptional({ maxLength: 160, description: 'Nome do documento ou certificado' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({
    enum: ['certificate', 'bi', 'nif', 'criminal_record', 'license', 'other'],
    example: 'certificate',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  documentType?: string;
}
