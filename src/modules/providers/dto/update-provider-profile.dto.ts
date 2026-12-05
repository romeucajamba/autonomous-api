import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateProviderProfileDto {
  @ApiPropertyOptional({
    example: 'Eletricidade',
    description: 'Área principal de atuação do prestador',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  workArea?: string;

  @ApiPropertyOptional({
    example: ['Quadros elétricos', 'Iluminação LED', 'Geradores'],
    description: 'Lista de especialidades técnicas do prestador',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  specialties?: string[];

  @ApiPropertyOptional({
    example: 'Eletricista certificado com 8 anos de experiência em instalações residenciais e comerciais.',
    description: 'Biografia resumida',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bio?: string;

  @ApiPropertyOptional({
    example: 'Instalação e manutenção de sistemas elétricos, diagnóstico de curto-circuitos com garantia de 90 dias.',
    description: 'Descrição detalhada dos serviços prestados',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  workDescription?: string;

  @ApiPropertyOptional({
    example: '3plus',
    enum: ['lt1', '2', '3plus'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['lt1', '2', '3plus'])
  experienceTime?: string;

  @ApiPropertyOptional({
    example: 'Luanda',
    description: 'Província principal de atendimento',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  serviceProvince?: string;

  @ApiPropertyOptional({
    example: ['Belas', 'Talatona', 'Ingombota', 'Maianga'],
    description: 'Municípios/zonas de atendimento',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  serviceMunicipalities?: string[];

  @ApiPropertyOptional({
    example: 'Olá! Recebi o seu pedido e confirmo disponibilidade para o horário indicado.',
    description: 'Mensagem enviada automaticamente no chat ao aceitar uma solicitação',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  autoAcceptMessage?: string;
}
