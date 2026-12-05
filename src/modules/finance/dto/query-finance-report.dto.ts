import { IsDateString, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryFinanceReportDto {
  @ApiPropertyOptional({
    example: '2026-01-01',
    description: 'Data de início do período contabilístico (ISO YYYY-MM-DD)',
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Data de fim do período contabilístico (ISO YYYY-MM-DD)',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    example: 'month',
    enum: ['day', 'week', 'month'],
    description: 'Granularidade para séries temporais de volume',
    default: 'month',
  })
  @IsOptional()
  @IsString()
  @IsIn(['day', 'week', 'month'])
  granularity?: 'day' | 'week' | 'month' = 'month';

  @ApiPropertyOptional({ description: 'Filtro opcional de status (saques ou reembolsos)' })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ enum: ['full', 'partial'], description: 'Filtro de tipo de reembolso' })
  @IsOptional()
  @IsString()
  @IsIn(['full', 'partial'])
  refundType?: string;

  @ApiPropertyOptional({
    example: 'summary',
    enum: ['summary', 'ledger', 'withdrawals', 'refunds', 'payouts'],
    description: 'Tipo de relatório a exportar',
  })
  @IsOptional()
  @IsString()
  @IsIn(['summary', 'ledger', 'withdrawals', 'refunds', 'payouts'])
  report?: 'summary' | 'ledger' | 'withdrawals' | 'refunds' | 'payouts' = 'summary';

  @ApiPropertyOptional({
    example: 'csv',
    enum: ['csv', 'excel', 'pdf'],
    description: 'Formato do ficheiro de exportação (csv, excel ou pdf)',
  })
  @IsOptional()
  @IsString()
  @IsIn(['csv', 'excel', 'pdf'])
  format?: 'csv' | 'excel' | 'pdf' = 'csv';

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
