import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ProcessWithdrawalDto {
  @ApiProperty({
    example: 'paid',
    enum: ['paid', 'failed', 'rejected'],
    description: 'Novo estado após aprovação/processamento bancário ou rejeição',
  })
  @IsString()
  @IsIn(['paid', 'failed', 'rejected'], {
    message: 'Estado inválido. Utilize "paid", "failed" ou "rejected".',
  })
  status!: 'paid' | 'failed' | 'rejected';

  @ApiPropertyOptional({
    example: 'Transferência IBAN liquidada com comprovativo #TRX-8821',
    description: 'Nota operacional/financeira para auditoria',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
