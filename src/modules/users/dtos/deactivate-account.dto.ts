import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class DeactivateAccountDto {
  @ApiProperty({
    example: 'SenhaAtual123!',
    description: 'Palavra-passe atual para confirmar desativação/eliminação da conta',
  })
  @IsString()
  @IsNotEmpty({ message: 'A palavra-passe atual é obrigatória para confirmar esta ação.' })
  password!: string;

  @ApiPropertyOptional({
    example: 'Já não preciso de utilizar a plataforma no momento.',
    description: 'Motivo opcional da desativação/eliminação da conta',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
