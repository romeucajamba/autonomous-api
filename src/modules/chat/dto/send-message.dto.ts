import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SendMessageDto {
  @ApiProperty({
    example: 'Olá! Confirmo que chego ao local às 14h com as ferramentas necessárias.',
    description: 'Conteúdo textual da mensagem ou legenda da imagem a enviar no chat temporário',
  })
  @IsString()
  @IsNotEmpty({ message: 'O conteúdo da mensagem não pode estar vazio.' })
  @MinLength(1, { message: 'A mensagem deve conter pelo menos 1 caractere.' })
  @MaxLength(3000, { message: 'A mensagem não pode exceder 3000 caracteres.' })
  content!: string;

  @ApiPropertyOptional({
    example: 'https://cdn.autonomous.ao/uploads/chat/problema.jpg',
    description: 'URL de imagem anexada (opcional — para envio de fotos do problema)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  attachmentUrl?: string;

  @ApiPropertyOptional({
    example: 'text',
    enum: ['text', 'image'],
    default: 'text',
  })
  @IsOptional()
  @IsString()
  @IsIn(['text', 'image'])
  messageType?: 'text' | 'image';
}
