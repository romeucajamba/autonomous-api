import { IsDateString, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryRefundsDto {
  @ApiPropertyOptional({ enum: ['pending_approval', 'processed', 'rejected'] })
  @IsOptional()
  @IsString()
  @IsIn(['pending_approval', 'processed', 'rejected'])
  status?: string;

  @ApiPropertyOptional({ enum: ['full', 'partial'] })
  @IsOptional()
  @IsString()
  @IsIn(['full', 'partial'])
  refundType?: string;

  @ApiPropertyOptional({ example: '2026-01-01' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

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
}
