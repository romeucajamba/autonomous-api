import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateDisputeDto {
  @ApiProperty({
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    description: 'UUID da solicitação de serviço (Request) em conflito',
  })
  @IsString()
  @IsNotEmpty({ message: 'O requestId da solicitação é obrigatório.' })
  requestId!: string;

  @ApiProperty({
    example: 'poor_quality',
    enum: [
      'service_not_delivered',
      'poor_quality',
      'overcharge',
      'no_show',
      'conduct',
      'other',
    ],
  })
  @IsString()
  @IsIn([
    'service_not_delivered',
    'poor_quality',
    'overcharge',
    'no_show',
    'conduct',
    'other',
  ])
  category!:
    | 'service_not_delivered'
    | 'poor_quality'
    | 'overcharge'
    | 'no_show'
    | 'conduct'
    | 'other';

  @ApiProperty({
    example: 'Serviço incompleto e fuga de água persistente',
    description: 'Resumo/assunto da disputa',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(150)
  subject!: string;

  @ApiProperty({
    example: 'O prestador finalizou o serviço sem substituir a junta e a fuga voltou duas horas depois.',
    description: 'Descrição detalhada do conflito',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(3000)
  description!: string;

  @ApiPropertyOptional({ enum: ['normal', 'high', 'urgent'], default: 'normal' })
  @IsOptional()
  @IsString()
  @IsIn(['normal', 'high', 'urgent'])
  priority?: 'normal' | 'high' | 'urgent' = 'normal';

  @ApiPropertyOptional({
    description: 'URLs de fotos/documentos iniciais como evidência',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  evidenceUrls?: string[];

  @ApiPropertyOptional({
    description: 'UUIDs de mensagens do chat do pedido anexadas como prova',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  chatMessageIds?: string[];
}

export class AddDisputeEvidenceDto {
  @ApiProperty({
    example: 'photo',
    enum: ['photo', 'document', 'chat_message', 'note'],
  })
  @IsString()
  @IsIn(['photo', 'document', 'chat_message', 'note'])
  evidenceType!: 'photo' | 'document' | 'chat_message' | 'note';

  @ApiPropertyOptional({ description: 'URL de foto ou documento (se não usar upload multipart)' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  fileUrl?: string;

  @ApiPropertyOptional({ description: 'UUID da mensagem do chat do serviço referenciada como prova' })
  @IsOptional()
  @IsString()
  chatMessageId?: string;

  @ApiPropertyOptional({ description: 'Descrição ou contexto da evidência' })
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  description?: string;
}

export class UpdateDisputeStatusDto {
  @ApiProperty({
    example: 'in_review',
    enum: ['open', 'in_review', 'escalated'],
    description: 'Novo estado da disputa (para concluir, utilize /disputes/:id/resolve)',
  })
  @IsString()
  @IsIn(['open', 'in_review', 'escalated'])
  status!: 'open' | 'in_review' | 'escalated';

  @ApiPropertyOptional({ description: 'UUID do administrador/mediador atribuído' })
  @IsOptional()
  @IsString()
  assignedAdminId?: string;

  @ApiPropertyOptional({ enum: ['normal', 'high', 'urgent'] })
  @IsOptional()
  @IsString()
  @IsIn(['normal', 'high', 'urgent'])
  priority?: 'normal' | 'high' | 'urgent';

  @ApiPropertyOptional({ description: 'Motivo de escalonamento para nível superior' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  escalationReason?: string;
}

export class ResolveDisputeDto {
  @ApiProperty({
    example: 'partial_refund',
    enum: ['full_refund', 'partial_refund', 'release_to_provider', 'dismissed'],
    description: 'Decisão final de mediação',
  })
  @IsString()
  @IsIn(['full_refund', 'partial_refund', 'release_to_provider', 'dismissed'])
  resolutionType!:
    | 'full_refund'
    | 'partial_refund'
    | 'release_to_provider'
    | 'dismissed';

  @ApiPropertyOptional({
    example: 10000,
    description: 'Valor em AOA para reembolso parcial (obrigatório quando resolutionType = partial_refund)',
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  resolutionAmount?: number;

  @ApiProperty({
    example: 'Após análise das fotos e mensagens do chat, aprova-se reembolso parcial de 50% ao cliente.',
    description: 'Parecer detalhado da mediação administrativa',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(2000)
  resolutionNote!: string;
}

export class QueryDisputesDto {
  @ApiPropertyOptional({ enum: ['open', 'in_review', 'resolved', 'escalated'] })
  @IsOptional()
  @IsString()
  @IsIn(['open', 'in_review', 'resolved', 'escalated'])
  status?: string;

  @ApiPropertyOptional({ enum: ['normal', 'high', 'urgent'] })
  @IsOptional()
  @IsString()
  @IsIn(['normal', 'high', 'urgent'])
  priority?: string;

  @ApiPropertyOptional({ description: 'Filtrar por UUID de utilizador/perfil (Admin/Suporte)' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
