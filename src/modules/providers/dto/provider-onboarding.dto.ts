import {
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ProviderOnboardingDto {
  @ApiProperty({
    example: 'Electricidade',
    description: 'Área principal de atuação do prestador',
  })
  @IsString()
  @IsNotEmpty({ message: 'A área de atuação é obrigatória.' })
  workArea!: string;

  @ApiProperty({
    example: 'Instalação de quadros elétricos, manutenção residencial e resolução de curto-circuitos.',
    description: 'Descrição detalhada dos serviços prestados',
  })
  @IsString()
  @IsNotEmpty({ message: 'A descrição do trabalho é obrigatória.' })
  @MinLength(15, { message: 'A descrição do trabalho deve ter pelo menos 15 caracteres.' })
  workDescription!: string;

  @ApiProperty({
    example: '3plus',
    description: 'Tempo de experiência profissional',
    enum: ['lt1', '2', '3plus'],
  })
  @IsString()
  @IsIn(['lt1', '2', '3plus'], {
    message: 'Tempo de experiência inválido. Utilize: "lt1", "2" ou "3plus".',
  })
  experienceTime!: string;

  @ApiPropertyOptional({
    example: 'Profissional certificado com mais de 5 anos de experiência em Luanda.',
    description: 'Biografia pública do prestador',
  })
  @IsOptional()
  @IsString()
  bio?: string;

  @ApiPropertyOptional({
    example: { days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '19:00' },
    description: 'Disponibilidade semanal do prestador',
  })
  @IsOptional()
  @IsObject()
  availability?: Record<string, unknown>;

  @ApiPropertyOptional({
    example: 'https://cdn.autonomous.app/avatars/provider-1.jpg',
    description: 'URL da fotografia de perfil',
  })
  @IsOptional()
  @IsUrl({}, { message: 'O avatarUrl deve ser um URL válido.' })
  avatarUrl?: string;

  @ApiPropertyOptional({
    example: 'Obrigado pelo pedido! Entrarei em contacto dentro de 10 minutos.',
    description: 'Mensagem automática enviada ao aceitar solicitações',
  })
  @IsOptional()
  @IsString()
  autoAcceptMessage?: string;
}
