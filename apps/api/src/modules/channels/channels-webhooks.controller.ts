import {
  BadRequestException,
  Controller,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import type { Request } from 'express';
import { Public } from '../../security/decorators';
import { ChannelsService } from './channels.service';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
  correlationId?: string;
}

@Controller('webhooks/channels')
export class ChannelsWebhooksController {
  constructor(@Inject(ChannelsService) private readonly channels: ChannelsService) {}

  @Public()
  @Post(':accountId')
  ingestWebhook(
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Req() req: RawBodyRequest,
  ) {
    const rawBody = req.rawBody;
    if (!rawBody || rawBody.length === 0) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Raw request body is required for webhook signature verification',
      });
    }
    return this.channels.ingestWebhook(
      accountId,
      rawBody,
      req.headers as Record<string, string | string[] | undefined>,
      req.correlationId ?? '',
    );
  }
}
