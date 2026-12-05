import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateClientReviewDto {
  @ApiProperty({
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    description: 'UUID da solicitação de serviço concluída',
  })
  @IsString()
  @IsNotEmpty({ message: 'O identificador da solicitação (requestId) é obrigatório.' })
  requestId!: string;

  @ApiProperty({
    example: 5,
    description: 'Classificação de 1 a 5 estrelas atribuída ao cliente pelo prestador',
    minimum: 1,
    maximum: 5,
  })
  @Type(() => Number)
  @IsInt({ message: 'A classificação deve ser um número inteiro de 1 a 5.' })
  @Min(1, { message: 'A nota mínima é 1.' })
  @Max(5, { message: 'A nota máxima é 5.' })
  rating!: number;

  @ApiPropertyOptional({
    example: 'Cliente pontual, educado e com condições preparadas no local.',
    description: 'Comentário do prestador sobre o cliente',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @ApiPropertyOptional({
    example: true,
    description: 'Indica se o cliente foi educado e respeitoso',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  polite?: boolean = true;

  @ApiPropertyOptional({
    example: false,
    description: 'Indica se o cliente alterou o escopo do trabalho fora do acordado',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  changedScope?: boolean = false;
}
