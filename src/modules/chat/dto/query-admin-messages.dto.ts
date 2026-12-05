import { IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryAdminMessagesDto {
  @ApiPropertyOptional({ description: 'Filtrar por UUID da sala de chat' })
  @IsOptional()
  @IsString()
  roomId?: string;

  @ApiPropertyOptional({ description: 'Filtrar apenas mensagens sinalizadas/suspeitas' })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return undefined;
  })
  @IsBoolean()
  isFlagged?: boolean;

  @ApiPropertyOptional({
    description: 'Filtrar por estado de moderação (clean | flagged | reviewed | removed)',
  })
  @IsOptional()
  @IsString()
  moderationStatus?: string;

  @ApiPropertyOptional({ description: 'Pesquisa textual no conteúdo das mensagens' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 50;
}
