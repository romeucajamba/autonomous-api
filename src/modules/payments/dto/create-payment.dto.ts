import {
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreatePaymentDto {
  @ApiProperty({
    example: 19000,
    description: 'Valor do pagamento em Kwanzas (AOA) — mínimo 100 AOA (acima de 99 Kz).',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor (amount) deve ser um número inteiro em AOA.' })
  @Min(100, { message: 'O valor mínimo de pagamento é 100 AOA (acima de 99 Kz).' })
  @Max(50000000)
  amount!: number;

  @ApiProperty({
    example: 'reference',
    description:
      'Método de pagamento: "reference" (Referência GpayGo para Multicaixa Express/ATM) ou "wallet" (Saldo digital do cartão do cliente transferido para a carteira do prestador).',
    enum: ['reference', 'wallet'],
    default: 'reference',
  })
  @IsString({ message: 'O payment_method deve ser uma string.' })
  @IsNotEmpty({ message: 'O payment_method é obrigatório.' })
  @IsIn(['reference', 'wallet'], {
    message:
      'Método de pagamento inválido. Utilize: "reference" (GpayGo) ou "wallet" (saldo do cartão).',
  })
  payment_method!: 'reference' | 'wallet';

  @ApiPropertyOptional({
    description: 'UUID da solicitação de serviço (opcional — se omitido, resolve automaticamente o último pedido não pago).',
  })
  @IsOptional()
  @IsUUID('4', { message: 'requestId deve ser um UUID válido.' })
  requestId?: string;

  @ApiPropertyOptional({
    description: 'UUID do perfil do prestador destinatário (usado em transferências directas por saldo sem requestId).',
  })
  @IsOptional()
  @IsUUID('4', { message: 'providerId deve ser um UUID válido.' })
  providerId?: string;

  @ApiPropertyOptional({
    description: 'UUID do cartão virtual do cliente a debitar (quando payment_method="wallet").',
  })
  @IsOptional()
  @IsUUID('4', { message: 'cardId deve ser um UUID válido.' })
  cardId?: string;

  @ApiPropertyOptional({
    example: 'Pagamento de reparação eléctrica',
    description: 'Descrição opcional do serviço pago.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

export class GenerateProviderReferenceDto {
  @ApiProperty({
    example: 19000,
    description: 'Valor final do serviço concluído em Kwanzas (AOA) — mínimo 100 AOA (acima de 99 Kz).',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor (amount) deve ser um número inteiro em AOA.' })
  @Min(100, { message: 'O valor mínimo para emissão de referência é 100 AOA (acima de 99 Kz).' })
  @Max(50000000)
  amount!: number;

  @ApiProperty({
    example: 'reference',
    description: 'Método de pagamento GpayGo (apenas pagamento por referência suportado).',
    enum: ['reference'],
    default: 'reference',
  })
  @IsString({ message: 'O payment_method deve ser uma string.' })
  @IsNotEmpty({ message: 'O payment_method é obrigatório.' })
  @IsIn(['reference'], {
    message: 'Método de pagamento inválido. Utilize exclusivamente: reference (GpayGo).',
  })
  payment_method!: 'reference';
}

/**
 * Método 1A: Cliente solicita carregamento do seu cartão virtual via Referência GpayGo (>= 100 AOA).
 */
export class CreateWalletTopupReferenceDto {
  @ApiProperty({
    example: 15000,
    description: 'Montante a carregar no cartão do cliente em Kwanzas (AOA). Deve ser acima de 99 Kz (mínimo 100 AOA).',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor (amount) deve ser um número inteiro em AOA.' })
  @Min(100, { message: 'O valor mínimo para gerar referência de carregamento é 100 AOA (acima de 99 Kz).' })
  @Max(50000000)
  amount!: number;

  @ApiPropertyOptional({
    description: 'UUID de um cartão virtual específico do cliente (opcional — usa o cartão padrão se omitido).',
  })
  @IsOptional()
  @IsUUID('4', { message: 'cardId deve ser um UUID válido.' })
  cardId?: string;
}

/**
 * Método 1B: Cliente paga serviço usando o saldo digital do seu cartão -> débito no cliente + crédito no prestador.
 */
export class PayWithWalletDto {
  @ApiProperty({
    example: 12000,
    description: 'Valor a pagar ao prestador a partir do saldo do cartão do cliente (mínimo 100 AOA).',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor (amount) deve ser um número inteiro em AOA.' })
  @Min(100, { message: 'O valor mínimo de pagamento por carteira é 100 AOA.' })
  @Max(50000000)
  amount!: number;

  @ApiPropertyOptional({
    description: 'UUID da solicitação de serviço a liquidar (opcional se enviar providerId ou se existir pedido pendente).',
  })
  @IsOptional()
  @IsUUID('4', { message: 'requestId deve ser um UUID válido.' })
  requestId?: string;

  @ApiPropertyOptional({
    description: 'UUID do perfil do prestador que vai receber o crédito na carteira (obrigatório caso não exista requestId).',
  })
  @IsOptional()
  @IsUUID('4', { message: 'providerId deve ser um UUID válido.' })
  providerId?: string;

  @ApiPropertyOptional({
    description: 'UUID do cartão virtual do cliente a debitar (opcional — usa o cartão padrão se omitido).',
  })
  @IsOptional()
  @IsUUID('4', { message: 'cardId deve ser um UUID válido.' })
  cardId?: string;

  @ApiPropertyOptional({
    example: 'Pagamento do serviço de canalização',
    description: 'Descrição opcional da transacção.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

/**
 * Método 2: Prestador gera uma referência GpayGo por si (com ou sem requestId) para entregar ao cliente pagar no Multicaixa Express/ATM.
 */
export class ProviderGenerateReferenceDto {
  @ApiProperty({
    example: 25000,
    description: 'Montante a cobrar ao cliente em Kwanzas (AOA). Deve ser acima de 99 Kz (mínimo 100 AOA).',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor (amount) deve ser um número inteiro em AOA.' })
  @Min(100, { message: 'O valor mínimo para gerar referência de pagamento é 100 AOA (acima de 99 Kz).' })
  @Max(50000000)
  amount!: number;

  @ApiPropertyOptional({
    description: 'UUID da solicitação de serviço associada (opcional — se omitido, gera referência directa para o prestador entregar ao cliente).',
  })
  @IsOptional()
  @IsUUID('4', { message: 'requestId deve ser um UUID válido.' })
  requestId?: string;

  @ApiPropertyOptional({
    example: 'João Silva',
    description: 'Nome do cliente pagador (opcional — usado nos dados da referência GpayGo).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  clientName?: string;

  @ApiPropertyOptional({
    example: '923456789',
    description: 'Telefone do cliente pagador (opcional).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  clientPhone?: string;

  @ApiPropertyOptional({
    example: 'cliente@exemplo.ao',
    description: 'Email do cliente pagador (opcional).',
  })
  @IsOptional()
  @IsEmail({}, { message: 'clientEmail deve ser um email válido.' })
  clientEmail?: string;

  @ApiPropertyOptional({
    example: 'Instalação de ar condicionado',
    description: 'Descrição do serviço cobrado pelo prestador.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}
