import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class TransferWalletDto {
  @ApiProperty({
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    description: 'UUID do utilizador destinatário, UUID do perfil, email ou telemóvel',
  })
  @IsString()
  @IsNotEmpty({ message: 'O destinatário da transferência é obrigatório.' })
  recipient!: string;

  @ApiProperty({
    example: 10000,
    description: 'Valor a transferir em Kwanzas (AOA)',
    minimum: 100,
    maximum: 10000000,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor da transferência deve ser um número inteiro.' })
  @Min(100, { message: 'O valor mínimo de transferência interna é 100 AOA.' })
  @Max(10000000)
  amount!: number;

  @ApiPropertyOptional({
    example: 'Pagamento direto pelo serviço adicional de material',
    description: 'Descrição ou motivo da transferência interna',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional({
    example: 'd290f1ee-6c54-4b01-90e6-d701748f0851',
    description: 'UUID do cartão/carteira virtual de origem (usa padrão se omitido)',
  })
  @IsOptional()
  @IsString()
  senderCardId?: string;

  @ApiPropertyOptional({
    example: '8cb38f24-5182-4a57-8902-6e938f66afa7',
    description: 'UUID de solicitação associada (opcional)',
  })
  @IsOptional()
  @IsString()
  requestId?: string;
}
