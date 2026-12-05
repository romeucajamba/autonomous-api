import { IsIn, IsInt, IsNotEmpty, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class CreatePaymentDto {
  @ApiProperty({
    example: 19000,
    description: 'Valor do pagamento em Kwanzas (AOA).',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor (amount) deve ser um número inteiro em AOA.' })
  @Min(100, { message: 'O valor mínimo de pagamento é 100 AOA.' })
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

export class GenerateProviderReferenceDto {
  @ApiProperty({
    example: 19000,
    description: 'Valor final do serviço concluído em Kwanzas (AOA).',
    minimum: 100,
  })
  @Type(() => Number)
  @IsInt({ message: 'O valor (amount) deve ser um número inteiro em AOA.' })
  @Min(100, { message: 'O valor mínimo para emissão de referência é 100 AOA.' })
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
