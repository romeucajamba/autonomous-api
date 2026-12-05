import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class GoogleLoginDto {
  @ApiProperty({
    example: 'eyJhbGciOiJSUzI1NiIsImtpZCI6Ij...',
    description: 'Google ID Token obtido pelo cliente (Web/Mobile Google Sign-In)',
  })
  @IsString()
  @IsNotEmpty({ message: 'O idToken do Google é obrigatório.' })
  idToken!: string;
}
