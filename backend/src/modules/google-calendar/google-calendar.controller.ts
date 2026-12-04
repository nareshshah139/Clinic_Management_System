import { Roles } from '../../shared/decorators/roles.decorator';
import { CLINIC_STAFF_ROLES } from '../../shared/decorators/clinic-staff-roles';
import { Controller, Get, Post, Query, Body, Param, Request, UseGuards, Res, Logger } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { CalendarActor, GoogleCalendarService } from './google-calendar.service';
import { localRedirectPath } from './redirect-path';

interface AuthenticatedRequest {
  user: { sub?: string; id?: string; branchId: string };
}

const actorOf = (req: AuthenticatedRequest): CalendarActor => ({
  id: req.user?.sub || req.user?.id || '',
  branchId: req.user?.branchId,
});

@ApiTags('GoogleCalendar')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('google-calendar')
@Roles(...CLINIC_STAFF_ROLES)
export class GoogleCalendarController {
  private readonly logger = new Logger('GoogleCalendarController');

  constructor(private readonly googleCalendar: GoogleCalendarService) {}

  @Get('configured')
  async configured() {
    return { configured: this.googleCalendar.isConfigured() };
  }

  @Get('status')
  async status(@Request() req: AuthenticatedRequest) {
    const userId = req.user?.sub || req.user?.id || '';
    return this.googleCalendar.getStatus(userId);
  }

  @Get('status/:doctorId')
  async doctorStatus(@Request() req: AuthenticatedRequest, @Param('doctorId') doctorId: string) {
    return this.googleCalendar.getDoctorStatus(doctorId, req.user?.branchId);
  }

  @Get('auth-url')
  async authUrl(
    @Request() req: AuthenticatedRequest,
    @Query('redirect') redirect?: string,
  ) {
    const url = await this.googleCalendar.createAuthUrl(actorOf(req), redirect);
    return { url };
  }

  @Post('exchange')
  async exchange(
    @Request() req: AuthenticatedRequest,
    @Body('code') code: string,
    @Body('state') state: string,
  ) {
    const actor = actorOf(req);
    this.logger.log(`OAuth exchange for user ${actor.id}`);
    const result = await this.googleCalendar.connect(actor, code, state);
    return { success: true, ...result };
  }

  @Post('disconnect')
  async disconnect(@Request() req: AuthenticatedRequest) {
    const userId = req.user?.sub || req.user?.id || '';
    await this.googleCalendar.disconnect(userId);
    return { success: true };
  }

  @Get('callback')
  async callback(
    @Request() req: AuthenticatedRequest,
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const actor = actorOf(req);
    this.logger.log(`OAuth callback for user ${actor.id}`);
    const { redirect } = await this.googleCalendar.connect(actor, code, state);
    res.redirect(303, localRedirectPath(redirect));
  }
}

