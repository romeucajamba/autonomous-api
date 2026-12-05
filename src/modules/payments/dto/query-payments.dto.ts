import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryPaymentsDto {
  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ example: 20, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({
    enum: ['requires_payment_method', 'processing', 'succeeded', 'canceled', 'payment_failed'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['requires_payment_method', 'processing', 'succeeded', 'canceled', 'payment_failed'])
  status?: string;

  @ApiPropertyOptional({
    enum: ['held', 'released', 'refunded'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['held', 'released', 'refunded'])
  escrowStatus?: string;
}
