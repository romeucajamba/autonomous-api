import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, HttpStatus } from '@nestjs/common';
import { GlobalExceptionFilter } from './global-exception.js';
import {
  ErrorCode,
  InsufficientBalanceException,
  InvalidStateTransitionException,
} from '../exceptions/domain.exceptions.js';

describe('GlobalExceptionFilter', () => {
  let filter: GlobalExceptionFilter;
  let mockJson: any;
  let mockStatus: any;
  let mockHost: any;

  beforeEach(() => {
    filter = new GlobalExceptionFilter();
    mockJson = vi.fn();
    mockStatus = vi.fn().mockReturnValue({ json: mockJson });
    mockHost = {
      switchToHttp: () => ({
        getResponse: () => ({ status: mockStatus }),
        getRequest: () => ({
          method: 'POST',
          url: '/payments',
          ip: '127.0.0.1',
          requestId: 'req-trace-123',
          headers: {},
          user: { sub: 'user-1' },
        }),
      }),
    };
  });

  it('deve formatar DomainException com código de erro estruturado e details', () => {
    filter.catch(new InsufficientBalanceException(1000, 5000, 'AOA'), mockHost);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        statusCode: 422,
        code: ErrorCode.INSUFFICIENT_BALANCE,
        requestId: 'req-trace-123',
        details: { available: 1000, required: 5000, currency: 'AOA' },
      }),
    );
  });

  it('deve formatar InvalidStateTransitionException corretamente', () => {
    filter.catch(
      new InvalidStateTransitionException('Request', 'completed', 'cancel'),
      mockHost,
    );

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.INVALID_STATE_TRANSITION,
      }),
    );
  });

  it('deve mapear Prisma P2002 para 409 CONFLICT sem expor detalhes internos', () => {
    filter.catch({ code: 'P2002', meta: { target: ['email'] } }, mockHost);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.CONFLICT,
        statusCode: 409,
      }),
    );
  });

  it('deve mapear Prisma P1001 (DB offline) para 503 SERVICE_UNAVAILABLE', () => {
    filter.catch({ code: 'P1001' }, mockHost);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        statusCode: 503,
      }),
    );
  });

  it('deve mapear HttpException padrão (BadRequestException) para VALIDATION_ERROR', () => {
    filter.catch(new BadRequestException(['email inválido']), mockHost);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.VALIDATION_ERROR,
        message: ['email inválido'],
      }),
    );
  });
});
