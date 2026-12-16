import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { RequirePermissions } from '../../security/decorators';
import { LocationsService } from './locations.service';

const createLocationSchema = z.object({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  locationType: z.enum(['WAREHOUSE', 'RETAIL_STORE', 'STORAGE_LOCATION']),
  isActive: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  addressLine1: z.string().trim().max(255).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  pincode: z.string().trim().max(16).optional(),
  country: z.string().trim().length(2).optional(),
});

const updateLocationSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  locationType: z.enum(['WAREHOUSE', 'RETAIL_STORE', 'STORAGE_LOCATION']).optional(),
  isActive: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  addressLine1: z.string().trim().max(255).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  state: z.string().trim().max(100).nullable().optional(),
  pincode: z.string().trim().max(16).nullable().optional(),
});

const createBinSchema = z.object({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  isActive: z.boolean().optional(),
});

const locationAccessSchema = z.object({
  locationIds: z.array(z.uuid()),
  locationScope: z.enum(['ALL_LOCATIONS', 'ASSIGNED_LOCATIONS', 'NO_LOCATIONS']).optional(),
});

@Controller('locations')
export class LocationsController {
  constructor(@Inject(LocationsService) private readonly locationsService: LocationsService) {}

  @RequirePermissions('inventory:read')
  @Get()
  async list(@Req() req: AuthenticatedRequest, @Query('includeInactive') includeInactive?: string): Promise<{ data: unknown[] }> {
    const auth = getAuthContext(req);
    return {
      data: await this.locationsService.listLocations(auth, includeInactive !== 'false'),
    };
  }

  @RequirePermissions('location:manage')
  @Post()
  async create(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const parsed = createLocationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid location payload',
      });
    }
    const auth = getAuthContext(req);
    return this.locationsService.createLocation(auth, parsed.data, req.correlationId ?? 'unknown');
  }

  @RequirePermissions('location:manage')
  @Patch(':id')
  async update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = updateLocationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid location update payload',
      });
    }
    const auth = getAuthContext(req);
    return this.locationsService.updateLocation(auth, id, parsed.data, req.correlationId ?? 'unknown');
  }

  @RequirePermissions('location:manage')
  @Delete(':id')
  async remove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const auth = getAuthContext(req);
    return this.locationsService.deleteLocation(auth, id, req.correlationId ?? 'unknown');
  }

  @RequirePermissions('location:manage')
  @Post(':id/bins')
  async createBin(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = createBinSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid bin payload',
      });
    }
    const auth = getAuthContext(req);
    return this.locationsService.createBin(auth, id, parsed.data);
  }

  @RequirePermissions('location:manage')
  @Delete('bins/:binId')
  async deleteBin(
    @Param('binId', new ParseUUIDPipe({ version: '4' })) binId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const auth = getAuthContext(req);
    return this.locationsService.deleteBin(auth, binId);
  }

  @RequirePermissions('user:admin')
  @Put('access/:userId')
  async setUserAccess(
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const parsed = locationAccessSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid location access payload',
      });
    }
    const auth = getAuthContext(req);
    return this.locationsService.setUserLocationAccess(
      auth,
      userId,
      parsed.data.locationIds,
      req.correlationId ?? 'unknown',
      parsed.data.locationScope,
    );
  }
}
