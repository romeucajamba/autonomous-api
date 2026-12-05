import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateProviderCategoriesDto {
  @ApiProperty({
    example: ['3fa85f64-5717-4562-b3fc-2c963f66afa6'],
    description: 'Lista de UUIDs (ou slugs) das categorias de serviço oferecidas pelo prestador',
    type: [String],
  })
  @IsArray({ message: 'categoryIds deve ser uma lista de categorias.' })
  @ArrayMinSize(1, { message: 'Selecione pelo menos 1 categoria de serviço.' })
  @ArrayMaxSize(10, { message: 'Um prestador pode associar no máximo 10 categorias.' })
  @IsString({ each: true })
  categoryIds!: string[];
}
