import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegisterDto {
  @ApiProperty({
    example: 'cliente@exemplo.ao',
    description: 'Endereço de email único do cliente',
  })
  @IsEmail({}, { message: 'Por favor, forneça um endereço de email válido.' })
  @IsNotEmpty({ message: 'O email é obrigatório.' })
  email: string;

  @ApiProperty({
    example: 'SenhaForte@2026',
    description: 'Palavra-passe de acesso (mínimo de 8 caracteres)',
    minLength: 8,
  })
  @IsString({ message: 'A palavra-passe deve ser um texto válido.' })
  @MinLength(8, { message: 'A palavra-passe deve conter pelo menos 8 caracteres.' })
  password: string;

  @ApiProperty({
    example: 'Manuel António',
    description: 'Nome completo do utilizador',
  })
  @IsString({ message: 'O nome deve ser um texto válido.' })
  @IsNotEmpty({ message: 'O nome é obrigatório.' })
  name: string;

  @ApiProperty({
    example: '923456789',
    description: 'Número de telemóvel para receber o código SMS de 6 dígitos de ativação da conta',
  })
  @IsNotEmpty({ message: 'O número de telemóvel é obrigatório para ativação da conta por SMS.' })
  @IsString({ message: 'O número de telemóvel deve ser um texto válido.' })
  phone: string;

  @ApiPropertyOptional({
    example: 'individual',
    enum: ['individual', 'company'],
    description: 'Tipo de conta: particular (individual) ou empresa (company)',
    default: 'individual',
  })
  @IsOptional()
  @IsString()
  @IsIn(['individual', 'company'])
  accountType?: 'individual' | 'company' = 'individual';

  @ApiPropertyOptional({
    example: '001234567LA042',
    description:
      'Número do Bilhete de Identidade (BI) — obrigatório (em alternativa ao NIF) para clientes particulares',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  biNumber?: string;

  @ApiPropertyOptional({
    example: '5000123456',
    description:
      'Número de Identificação Fiscal (NIF) — obrigatório para empresas ou alternativa ao BI para particulares',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  nif?: string;

  @ApiPropertyOptional({
    example: 'dev-fp-9a8b7c6d',
    description: 'Identificador/fingerprint do dispositivo para deteção antifraude de múltiplas contas',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceFingerprint?: string;
}
