import { IsNotEmpty, IsString, Length } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class Verify2faLoginDto {
  @ApiProperty({
    example: 'ch_8f3e1a9d0b4c...',
    description: 'Token temporário de desafio 2FA devolvido pelo /auth/login',
  })
  @IsString()
  @IsNotEmpty({ message: 'O challengeToken é obrigatório.' })
  challengeToken!: string;

  @ApiProperty({
    example: '482910',
    description: 'Código 2FA de 6 dígitos',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @IsNotEmpty({ message: 'O código 2FA é obrigatório.' })
  @Length(6, 6, { message: 'O código 2FA deve conter exatamente 6 dígitos.' })
  code!: string;
}
