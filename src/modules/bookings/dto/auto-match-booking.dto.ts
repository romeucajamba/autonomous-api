import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AutoMatchBookingDto {
  @ApiProperty({
    example: 'Canalização',
    description: 'Termo do serviço procurado (ex.: Canalização, Eletricista, Pintura, Desentupimento)',
  })
  @IsString()
  @IsNotEmpty({ message: 'O termo do serviço procurado é obrigatório.' })
  @MinLength(2, { message: 'O termo deve conter pelo menos 2 caracteres.' })
  @MaxLength(100)
  serviceQuery!: string;

  @ApiProperty({
    example: 'Preciso de reparação de uma fuga de água urgente na torneira da cozinha.',
    description: 'Descrição detalhada da necessidade ou problema a ser resolvido',
  })
  @IsString()
  @IsNotEmpty({ message: 'A descrição da solicitação é obrigatória.' })
  @MinLength(10, { message: 'A descrição deve conter pelo menos 10 caracteres.' })
  @MaxLength(2000)
  description!: string;

  @ApiProperty({
    example: 'Bairro Alvalade, Rua Comandante Gika, Luanda',
    description: 'Localização onde o serviço deverá ser prestado',
  })
  @IsString()
  @IsNotEmpty({ message: 'A localização é obrigatória para o agendamento.' })
  @MaxLength(255)
  location!: string;

  @ApiPropertyOptional({
    example: '2026-10-25',
    description: 'Data pretendida para o serviço (YYYY-MM-DD)',
  })
  @IsOptional()
  @IsString()
  serviceDate?: string;

  @ApiPropertyOptional({
    example: '14:30',
    description: 'Horário pretendido (ex.: 14:30)',
  })
  @IsOptional()
  @IsString()
  serviceTime?: string;

  @ApiPropertyOptional({
    example: 30000,
    description: 'Orçamento máximo pretendido em Kwanzas (AOA)',
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxBudget?: number;

  @ApiPropertyOptional({
    example: false,
    description: 'Indica pedido de emergência/urgente (matching prioritário e notificação imediata)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  isUrgent?: boolean = false;

  @ApiPropertyOptional({
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    description: 'UUID ou slug da categoria de serviço (opcional)',
  })
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({
    example: '7fa85f64-5717-4562-b3fc-2c963f66afa9',
    description: 'UUID da subcategoria de serviço (opcional)',
  })
  @IsOptional()
  @IsString()
  subcategoryId?: string;

  @ApiPropertyOptional({
    example: ['https://cdn.autonomous.ao/uploads/requests/photo1.jpg'],
    description: 'Fotos do problema enviadas pelo cliente',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  photos?: string[];

  @ApiPropertyOptional({
    example: 60,
    description: 'Duração estimada em minutos',
    default: 60,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(15)
  @Max(1440)
  durationMinutes?: number = 60;

  @ApiPropertyOptional({
    example: -8.8383,
    description: 'Latitude GPS do cliente para encontrar automaticamente o prestador disponível mais próximo',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({
    example: 13.2344,
    description: 'Longitude GPS do cliente para encontrar automaticamente o prestador disponível mais próximo',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiPropertyOptional({
    example: 25,
    description: 'Raio máximo de distância em quilómetros para pesquisa de prestadores próximos (opcional)',
    minimum: 1,
    maximum: 500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  maxDistanceKm?: number;
}
