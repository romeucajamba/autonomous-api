import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReviewRefundDto {
  @ApiProperty({
    example: 'approve',
    enum: ['approve', 'reject'],
    description: 'Decisão sobre a solicitação de reembolso manual',
  })
  @IsString()
  @IsIn(['approve', 'reject'], {
    message: 'Decisão inválida. Utilize "approve" ou "reject".',
  })
  decision!: 'approve' | 'reject';

  @ApiPropertyOptional({
    example: 10000,
    description: 'Valor aprovado em AOA (permite aprovar reembolso parcial diferente do solicitado)',
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  approvedAmount?: number;

  @ApiPropertyOptional({
    example: 'Reembolso parcial aprovado conforme evidências apresentadas na disputa.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
