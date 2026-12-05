import { IsIn, IsNotEmpty, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateProviderPostDto {
  @ApiProperty({
    example: 'https://cdn.autonomous.app/portfolio/obra-1.jpg',
    description: 'URL da imagem do trabalho realizado',
  })
  @IsNotEmpty({ message: 'O URL da imagem é obrigatório.' })
  @IsUrl({}, { message: 'imageUrl deve ser um URL válido.' })
  imageUrl!: string;

  @ApiPropertyOptional({
    example: 'Instalação completa de iluminação LED em apartamento T3 no Talatona.',
    description: 'Legenda descritiva da publicação',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  @ApiPropertyOptional({
    example: 'Iluminação LED',
    description: 'Título de destaque para o portfólio',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  highlightTitle?: string;

  @ApiPropertyOptional({
    example: 'post',
    enum: ['post', 'story'],
    default: 'post',
  })
  @IsOptional()
  @IsIn(['post', 'story'])
  postType?: string = 'post';
}
