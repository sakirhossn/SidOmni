import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import type { RequestWithCorrelation } from './correlation.middleware';

@Catch()
export class SafeExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(SafeExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<RequestWithCorrelation>();
    const correlationId = request.correlationId ?? 'unknown';

    let statusCode: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode: string = API_ERROR_CODES.INTERNAL_ERROR;
    let message = 'An unexpected error occurred';

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (typeof body === 'object') {
        const obj = body as Record<string, unknown>;
        if (typeof obj.errorCode === 'string') {
          errorCode = obj.errorCode;
        }
        if (typeof obj.message === 'string') {
          message = obj.message;
        } else if (Array.isArray(obj.message)) {
          message = obj.message.join('; ');
        }
      }
      if (statusCode === 429) {
        errorCode = API_ERROR_CODES.RATE_LIMITED;
      }
      if (statusCode === 401 || statusCode === 403 || statusCode === 429) {
        const ipHash = request.ip
          ? createHash('sha256').update(request.ip).digest('hex').slice(0, 16)
          : 'unknown';
        // Allowlisted structured security event: never log query strings, headers, tokens, or raw error strings
        this.logger.warn(
          JSON.stringify({
            eventType:
              statusCode === 429
                ? 'RATE_LIMITED'
                : statusCode === 401
                  ? 'AUTH_FAILURE'
                  : 'ACCESS_DENIED',
            statusCode,
            errorCode,
            method: request.method,
            path: request.path,
            correlationId,
            ipHash,
          }),
        );
      }
    } else {
      this.logger.error(
        JSON.stringify({
          eventType: 'INTERNAL_ERROR',
          statusCode,
          errorCode,
          method: request.method,
          path: request.path,
          correlationId,
          errorName: exception instanceof Error ? exception.name : 'UnknownError',
        }),
      );
    }

    response.status(statusCode).json({
      statusCode,
      errorCode,
      message,
      correlationId,
    });
  }
}
