import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class UploadImageMetaDto {
  @ApiPropertyOptional({
    enum: ['avatars', 'portfolio', 'catalog', 'requests', 'chat', 'disputes', 'general'],
    example: 'general',
    description: 'Pasta lógica no Cloudinary',
  })
  @IsOptional()
  @IsString()
  @IsIn(['avatars', 'portfolio', 'catalog', 'requests', 'chat', 'disputes', 'general'])
  folder?: 'avatars' | 'portfolio' | 'catalog' | 'requests' | 'chat' | 'disputes' | 'general';
}

export class UploadDocumentMetaDto {
  @ApiPropertyOptional({
    enum: ['documents', 'certificates', 'verifications', 'disputes', 'invoices'],
    example: 'documents',
    description: 'Pasta lógica no Cloudinary',
  })
  @IsOptional()
  @IsString()
  @IsIn(['documents', 'certificates', 'verifications', 'disputes', 'invoices'])
  folder?: 'documents' | 'certificates' | 'verifications' | 'disputes' | 'invoices';
}

export class ReplaceFileDto {
  @ApiProperty({
    example: 'https://res.cloudinary.com/demo/image/upload/v1700000000/autonomous/avatars/old.jpg',
    description: 'URL antiga do ficheiro a substituir e apagar no Cloudinary',
  })
  @IsString()
  @IsNotEmpty({ message: 'Informe o campo "oldUrl" com a URL do ficheiro anterior a substituir.' })
  @MaxLength(2048)
  oldUrl!: string;

  @ApiPropertyOptional({
    enum: ['image', 'document'],
    example: 'image',
    description: 'Tipo do ficheiro: image (padrão) ou document',
  })
  @IsOptional()
  @IsString()
  @IsIn(['image', 'document'])
  type?: 'image' | 'document';

  @ApiPropertyOptional({
    example: 'avatars',
    description: 'Pasta lógica de destino no Cloudinary',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  folder?: string;
}
