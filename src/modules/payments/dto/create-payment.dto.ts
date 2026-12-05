import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreatePaymentDto {
  @ApiProperty({
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    description: 'UUID da solicitação de serviço (Request) a pagar',
  })
  @IsString()
  @IsNotEmpty({ message: 'O requestId da solicitação é obrigatório.' })
  requestId!: string;

  @ApiProperty({
    example: 'wallet',
    description: 'Método de pagamento escolhido',
    enum: ['wallet', 'card', 'bank_transfer', 'gpay_multicaixa', 'gpay_reference'],
  })
  @IsString()
  @IsIn(['wallet', 'card', 'bank_transfer', 'gpay_multicaixa', 'gpay_reference'], {
    message:
      'Método de pagamento inválido. Utilize: wallet, card, bank_transfer, gpay_multicaixa ou gpay_reference.',
  })
  paymentMethod!:
    | 'wallet'
    | 'card'
    | 'bank_transfer'
    | 'gpay_multicaixa'
    | 'gpay_reference';

  @ApiPropertyOptional({
    example: 'd290f1ee-6c54-4b01-90e6-d701748f0851',
    description: 'UUID do cartão/carteira virtual a debitar (quando aplicável)',
  })
  @IsOptional()
  @IsString()
  cardId?: string;

  @ApiPropertyOptional({
    example: false,
    description: 'Indica se o serviço é urgente (adiciona taxa de urgência de 15%)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  isUrgent?: boolean = false;

  @ApiPropertyOptional({
    example: 'PROMO20',
    description: 'Código de cupão/desconto promocional (opcional)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  couponCode?: string;
}
