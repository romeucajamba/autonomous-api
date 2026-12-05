import { HttpException, HttpStatus } from '@nestjs/common';

export enum ErrorCode {
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  UNAUTHORIZED = 'UNAUTHORIZED',
  TOKEN_EXPIRED = 'TOKEN_EXPIRED',
  TOKEN_REVOKED = 'TOKEN_REVOKED',
  FORBIDDEN = 'FORBIDDEN',
  RESOURCE_NOT_FOUND = 'RESOURCE_NOT_FOUND',
  CONFLICT = 'CONFLICT',
  INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE',
  PAYMENT_FAILED = 'PAYMENT_FAILED',
  INVALID_STATE_TRANSITION = 'INVALID_STATE_TRANSITION',
  OTP_INVALID_OR_EXPIRED = 'OTP_INVALID_OR_EXPIRED',
  PROVIDER_NOT_APPROVED = 'PROVIDER_NOT_APPROVED',
  RATE_LIMIT_EXCEEDED = 'RATE_LIMIT_EXCEEDED',
  EXTERNAL_SERVICE_ERROR = 'EXTERNAL_SERVICE_ERROR',
  DATABASE_ERROR = 'DATABASE_ERROR',
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
}

export interface DomainExceptionOptions {
  code: ErrorCode;
  message: string;
  statusCode?: HttpStatus;
  details?: Record<string, unknown>;
}

/**
 * Excepção base de domínio com código legível por máquina (ErrorCode) e detalhes estruturados
 */
export class DomainException extends HttpException {
  public readonly code: ErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(options: DomainExceptionOptions) {
    const status = options.statusCode ?? HttpStatus.BAD_REQUEST;
    super(
      {
        code: options.code,
        message: options.message,
        details: options.details,
      },
      status,
    );
    this.code = options.code;
    this.details = options.details;
  }
}

export class ResourceNotFoundException extends DomainException {
  constructor(resource: string, identifier?: string) {
    super({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      message: identifier
        ? `${resource} (${identifier}) não encontrado.`
        : `${resource} não encontrado.`,
      statusCode: HttpStatus.NOT_FOUND,
      details: { resource, ...(identifier ? { identifier } : {}) },
    });
  }
}

export class BusinessConflictException extends DomainException {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      code: ErrorCode.CONFLICT,
      message,
      statusCode: HttpStatus.CONFLICT,
      details,
    });
  }
}

export class InsufficientBalanceException extends DomainException {
  constructor(available: number, required: number, currency = 'AOA') {
    super({
      code: ErrorCode.INSUFFICIENT_BALANCE,
      message: `Saldo insuficiente (disponível: ${available} ${currency}, necessário: ${required} ${currency}).`,
      statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      details: { available, required, currency },
    });
  }
}

export class InvalidStateTransitionException extends DomainException {
  constructor(entity: string, currentState: string, attemptedAction: string) {
    super({
      code: ErrorCode.INVALID_STATE_TRANSITION,
      message: `Operação "${attemptedAction}" não permitida para ${entity} no estado atual "${currentState}".`,
      statusCode: HttpStatus.BAD_REQUEST,
      details: { entity, currentState, attemptedAction },
    });
  }
}

export class ProviderNotApprovedException extends DomainException {
  constructor(providerId?: string) {
    super({
      code: ErrorCode.PROVIDER_NOT_APPROVED,
      message:
        'O prestador ainda não foi aprovado pela plataforma para realizar esta operação.',
      statusCode: HttpStatus.FORBIDDEN,
      details: providerId ? { providerId } : undefined,
    });
  }
}

export class OtpVerificationException extends DomainException {
  constructor(message = 'Código de verificação inválido ou expirado.') {
    super({
      code: ErrorCode.OTP_INVALID_OR_EXPIRED,
      message,
      statusCode: HttpStatus.BAD_REQUEST,
    });
  }
}

export class PaymentProcessingException extends DomainException {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      code: ErrorCode.PAYMENT_FAILED,
      message,
      statusCode: HttpStatus.PAYMENT_REQUIRED,
      details,
    });
  }
}

export class ExternalGatewayException extends DomainException {
  constructor(gatewayName: string, message?: string) {
    super({
      code: ErrorCode.EXTERNAL_SERVICE_ERROR,
      message:
        message ||
        `Falha de comunicação com o serviço externo (${gatewayName}). Tente novamente em breve.`,
      statusCode: HttpStatus.BAD_GATEWAY,
      details: { gateway: gatewayName },
    });
  }
}

export class SessionRevokedException extends DomainException {
  constructor(
    message = 'Sessão revogada ou encerrada. Por favor, inicie sessão novamente.',
  ) {
    super({
      code: ErrorCode.TOKEN_REVOKED,
      message,
      statusCode: HttpStatus.UNAUTHORIZED,
    });
  }
}
