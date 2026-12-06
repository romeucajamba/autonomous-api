import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LoginDto {
  @ApiPropertyOptional({
    example: 'cliente@exemplo.ao',
    description:
      'Email ou número de telemóvel cadastrado (aceita ambos para conveniência). Pode também ser enviado em phoneOrEmail ou identifier.',
  })
  @IsOptional()
  @IsString({ message: 'O email ou telefone deve ser um texto válido.' })
  email?: string;

  @ApiPropertyOptional({
    example: '923456789',
    description: 'Número de telemóvel ou endereço de email da conta',
  })
  @IsOptional()
  @IsString({ message: 'O identificador deve ser um texto válido.' })
  phoneOrEmail?: string;

  @ApiPropertyOptional({
    example: 'cliente@exemplo.ao',
    description: 'Alias alternativo para email ou telefone',
  })
  @IsOptional()
  @IsString()
  identifier?: string;

  @ApiProperty({
    example: 'SenhaForte@2026',
    description: 'Palavra-passe da conta',
  })
  @IsString({ message: 'A palavra-passe deve ser um texto válido.' })
  @IsNotEmpty({ message: 'A palavra-passe é obrigatória.' })
  password!: string;

  @ApiPropertyOptional({
    description:
      'Token do desafio anti-bot interno (exigido automaticamente após 3 tentativas falhadas de login).',
  })
  @IsOptional()
  @IsString()
  challengeToken?: string;

  @ApiPropertyOptional({
    example: '21',
    description:
      'Resposta ao desafio anti-bot interno (pode também ser enviada no cabeçalho X-Auth-Challenge-Answer).',
  })
  @IsOptional()
  @IsString()
  challengeAnswer?: string;
}
