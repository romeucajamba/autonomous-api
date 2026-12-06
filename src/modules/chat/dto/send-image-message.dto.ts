import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class SendImageMessageDto {
  @ApiPropertyOptional({ maxLength: 500, description: 'Legenda opcional para a imagem enviada no chat' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;
}
