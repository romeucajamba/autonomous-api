import {
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateProfileDto {
  @ApiPropertyOptional({
    example: 'Manuel António da Silva',
    description: 'Nome atualizado do utilizador',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'O nome não pode ficar vazio.' })
  name?: string;

  @ApiPropertyOptional({
    example: '923999888',
    description: 'Novo número de telefone (Angola: 9 dígitos ou +244)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^(\+?244)?\s?9\d{8}$/, {
    message: 'Forneça um número de telemóvel angolano válido (ex.: 923456789 ou +244923456789).',
  })
  phone?: string;

  @ApiPropertyOptional({
    example: 'Bairro Alvalade, Rua Comandante Gika, Prédio 14, Luanda',
    description: 'Morada principal do utilizador',
  })
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional({
    example: 'M',
    description: 'Género do utilizador ("M", "F", "OTHER")',
  })
  @IsOptional()
  @IsString()
  @IsIn(['M', 'F', 'OTHER', 'male', 'female', 'other'], {
    message: 'Género inválido. Valores permitidos: M, F, OTHER.',
  })
  gender?: string;

  @ApiPropertyOptional({
    example: '1994-05-18',
    description: 'Data de nascimento no formato ISO YYYY-MM-DD',
  })
  @IsOptional()
  @IsDateString({}, { message: 'A data de nascimento deve estar no formato YYYY-MM-DD.' })
  birthDate?: string;

  @ApiPropertyOptional({
    example: 'Especialista em instalações elétricas industriais e reparação de quadros elétricos.',
    description: 'Biografia profissional',
  })
  @IsOptional()
  @IsString()
  bio?: string;

  @ApiPropertyOptional({
    example: 'Electricidade',
    description: 'Área de trabalho principal',
  })
  @IsOptional()
  @IsString()
  workArea?: string;

  @ApiPropertyOptional({
    example: 'Serviços de manutenção preventiva e corretiva com garantia.',
    description: 'Descrição detalhada dos serviços prestados',
  })
  @IsOptional()
  @IsString()
  workDescription?: string;

  @ApiPropertyOptional({
    example: '3plus',
    description: 'Tempo de experiência ("lt1", "2", "3plus")',
    enum: ['lt1', '2', '3plus'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['lt1', '2', '3plus'], {
    message: 'Tempo de experiência inválido. Utilize: "lt1", "2" ou "3plus".',
  })
  experienceTime?: string;

  @ApiPropertyOptional({
    example: { days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' },
    description: 'Disponibilidade semanal do prestador ({ days: [1..7], start: "08:00", end: "18:00" })',
  })
  @IsOptional()
  @IsObject({ message: 'A disponibilidade deve ser um objeto válido.' })
  availability?: Record<string, unknown>;

  @ApiPropertyOptional({
    example: 'https://cdn.autonomous.app/avatars/user-123.jpg',
    description: 'URL pública da imagem de perfil (avatar)',
  })
  @IsOptional()
  @IsUrl({}, { message: 'O avatarUrl deve ser um URL válido.' })
  avatarUrl?: string;

  @ApiPropertyOptional({
    example: 'Olá! Recebi o seu pedido e entrarei em contacto nos próximos 15 minutos.',
    description: 'Mensagem padrão enviada automaticamente ao aceitar um pedido de serviço',
  })
  @IsOptional()
  @IsString()
  autoAcceptMessage?: string;
}
