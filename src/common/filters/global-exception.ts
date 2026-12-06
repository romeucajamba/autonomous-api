import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { env } from '../../config/env.config.js';
import { DomainException, ErrorCode } from '../exceptions/domain.exceptions.js';
import type { RequestWithContext } from '../interceptors/logging.interceptor.js';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<RequestWithContext>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCode = ErrorCode.INTERNAL_ERROR;
    let message: string | string[] =
      'Ocorreu um erro interno no servidor. Por favor, tente novamente mais tarde.';
    let errorName = 'InternalServerError';
    let details: Record<string, unknown> | undefined;

    if (exception instanceof DomainException) {
      status = exception.getStatus();
      code = exception.code;
      errorName = exception.name;
      details = exception.details;
      const res = exception.getResponse() as Record<string, unknown>;
      message = (res['message'] as string | string[]) || exception.message;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();

      if (typeof res === 'object' && res !== null) {
        const resObj = res as Record<string, unknown>;
        message = (resObj['message'] as string | string[]) || exception.message;
        errorName = (resObj['error'] as string) || exception.name;
        if (typeof resObj['code'] === 'string') {
          code = resObj['code'] as ErrorCode;
        }
      } else {
        message = String(res);
        errorName = exception.name;
      }

      if (code === ErrorCode.INTERNAL_ERROR) {
        code = this.mapHttpStatusToErrorCode(status);
      }

      if (status === HttpStatus.TOO_MANY_REQUESTS) {
        code = ErrorCode.RATE_LIMIT_EXCEEDED;
        errorName = 'TooManyRequests';
        const resObj = typeof res === 'object' && res !== null ? (res as Record<string, unknown>) : {};
        const retryAfterSeconds =
          typeof resObj['retryAfterSeconds'] === 'number' && resObj['retryAfterSeconds'] > 0
            ? resObj['retryAfterSeconds']
            : 60;

        if (!response.getHeader?.('Retry-After')) {
          response.setHeader?.('Retry-After', String(retryAfterSeconds));
        }

        message =
          (typeof resObj['message'] === 'string' && resObj['message']) ||
          `Demasiadas tentativas num curto intervalo de tempo. Por favor, aguarde ${retryAfterSeconds} segundos antes de tentar novamente.`;

        details = {
          retryAfterSeconds,
          ...(resObj['limit'] !== undefined ? { limit: resObj['limit'] } : {}),
          ...(resObj['resetAt'] !== undefined ? { resetAt: resObj['resetAt'] } : {}),
          ...(resObj['clientTier'] !== undefined ? { clientTier: resObj['clientTier'] } : {}),
          ...(resObj['scope'] !== undefined ? { scope: resObj['scope'] } : {}),
        };
      }
    } else if (
      typeof exception === 'object' &&
      exception !== null &&
      ('type' in exception || 'status' in exception) &&
      ((exception as { type?: string }).type === 'entity.too.large' ||
        (exception as { status?: number }).status === HttpStatus.PAYLOAD_TOO_LARGE)
    ) {
      status = HttpStatus.PAYLOAD_TOO_LARGE;
      code = ErrorCode.VALIDATION_ERROR;
      errorName = 'PayloadTooLargeException';
      message =
        'O tamanho do payload enviado excede o limite máximo permitido pela API.';
    } else if (
      typeof exception === 'object' &&
      exception !== null &&
      'code' in exception
    ) {
      // Tratamento seguro de erros do Prisma ORM (evita vazar nomes de tabelas/queries)
      const prismaError = exception as { code: string; meta?: Record<string, unknown> };
      if (prismaError.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        code = ErrorCode.CONFLICT;
        errorName = 'ConflictException';
        message = 'Já existe um registo com estes dados no sistema.';
      } else if (prismaError.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        code = ErrorCode.RESOURCE_NOT_FOUND;
        errorName = 'NotFoundException';
        message = 'O recurso solicitado não foi encontrado.';
      } else if (prismaError.code === 'P2003' || prismaError.code === 'P2014') {
        status = HttpStatus.BAD_REQUEST;
        code = ErrorCode.DATABASE_ERROR;
        errorName = 'BadRequestException';
        message = 'Operação inválida: referência de dados inconsistente.';
      } else if (prismaError.code === 'P1001' || prismaError.code === 'P1002') {
        status = HttpStatus.SERVICE_UNAVAILABLE;
        code = ErrorCode.SERVICE_UNAVAILABLE;
        errorName = 'ServiceUnavailableException';
        message =
          'Base de dados temporariamente indisponível. Por favor, tente novamente em instantes.';
      } else {
        status = HttpStatus.INTERNAL_SERVER_ERROR;
        code = ErrorCode.DATABASE_ERROR;
        errorName = 'InternalServerError';
        message =
          'Ocorreu um erro no processamento da base de dados. Por favor, tente novamente.';
      }
    }

    const isProduction = (process.env.NODE_ENV || env.NODE_ENV) === 'production';

    // Em produção, oculta completamente stack traces, mensagens internas 5xx e detalhes internos
    if (status >= 500 && isProduction) {
      message =
        'Ocorreu um erro interno no servidor. Por favor, tente novamente mais tarde.';
      errorName = 'InternalServerError';
      details = undefined;
    }

    const requestId =
      request.requestId ||
      (typeof request.headers?.['x-request-id'] === 'string'
        ? request.headers['x-request-id']
        : undefined);
    const tenantId = request.tenantId || null;
    const traceId = request.traceId || null;
    const ip = request.ip || request.socket?.remoteAddress || 'unknown';

    const logPayload = {
      message: `[${request.method}] ${request.url} -> ${status} (${code})`,
      request_id: requestId || null,
      tenant_id: tenantId,
      trace_id: traceId,
      statusCode: status,
      code,
      error: errorName,
      errorMessage:
        exception instanceof Error && status >= 500 ? exception.message : message,
      path: request.url,
      method: request.method,
      ip,
      userId: request.user?.sub || null,
    };

    if (status >= 500) {
      this.logger.error(
        logPayload,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else {
      this.logger.warn(logPayload);
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      code,
      error: errorName,
      message,
      ...(!isProduction && details ? { details } : isProduction && status < 500 && details ? { details } : {}),
      ...(requestId ? { requestId } : {}),
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }

  private mapHttpStatusToErrorCode(status: number): ErrorCode {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return ErrorCode.VALIDATION_ERROR;
      case HttpStatus.UNAUTHORIZED:
        return ErrorCode.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ErrorCode.FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return ErrorCode.RESOURCE_NOT_FOUND;
      case HttpStatus.CONFLICT:
        return ErrorCode.CONFLICT;
      case HttpStatus.TOO_MANY_REQUESTS:
        return ErrorCode.RATE_LIMIT_EXCEEDED;
      case HttpStatus.SERVICE_UNAVAILABLE:
        return ErrorCode.SERVICE_UNAVAILABLE;
      default:
        return status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.VALIDATION_ERROR;
    }
  }
}
