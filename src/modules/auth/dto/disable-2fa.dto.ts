import { IsNotEmpty, IsOptional, IsString, Length } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class Disable2faDto {
  @ApiProperty({
    example: 'SenhaForte@2026',
    description: 'Palavra-passe atual para confirmar desativação do 2FA',
  })
  @IsString()
  @IsNotEmpty({ message: 'A palavra-passe atual é obrigatória.' })
  password!: string;

  @ApiPropertyOptional({
    example: '123456',
    description: 'Código TOTP atual (obrigatório quando método 2FA ativo é totp)',
  })
  @IsOptional()
  @IsString()
  @Length(6, 6)
  code?: string;
}
