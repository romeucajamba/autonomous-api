import { IsNotEmpty, IsString, Length } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class Verify2faDto {
  @ApiProperty({
    example: '123456',
    description: 'Código de 6 dígitos gerado pelo Authenticator (TOTP) ou recebido por SMS',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @IsNotEmpty({ message: 'O código 2FA é obrigatório.' })
  @Length(6, 6, { message: 'O código 2FA deve conter exatamente 6 dígitos.' })
  code!: string;
}
