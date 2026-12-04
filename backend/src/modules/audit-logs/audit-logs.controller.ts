import { Authenticated } from '../../shared/decorators/roles.decorator';
import {
  Controller,
  Get,
  Query,
  Param,
  UseGuards,
  Request,
  Header,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { AuditLogsService } from './audit-logs.service';
import { QueryAuditLogsDto } from './dto/query-audit-logs.dto';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { Roles } from '../../shared/decorators/roles.decorator';
import { Permissions } from '../../shared/decorators/permissions.decorator';
import { EXPORT_THROTTLE } from '../../shared/http/throttling';
import { UserRole } from '@prisma/client';

interface AuthenticatedRequest extends Request {
  user: {
    id: string;
    email: string;
    role: UserRole;
    branchId: string;
  };
}

/**
 * @cc [owner:nareshshah139,label:security] audit-log-route-roles
 * Audit log routes are read-only. List, statistics, export, user and single-entry reads MUST list
 * ADMIN and OWNER, the entity history read also DOCTOR, and my-activity MUST admit any
 * authenticated user but only ever return that user's own entries. The role guard admits
 * DOCTOR to every route today, which this contract does not remove; other roles MUST be refused.
 */
@ApiTags('Audit Logs')
@Controller('audit-logs')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  @Permissions('audit:read')
  @ApiOperation({ summary: 'Get all audit logs with filtering and pagination' })
  @ApiResponse({ status: 200, description: 'Audit logs retrieved successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Admin access required' })
  async findAll(@Request() req: AuthenticatedRequest, @Query() query: QueryAuditLogsDto) {
    return this.auditLogsService.findAll(query, req.user.branchId);
  }

  @Get('statistics')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  @Permissions('audit:read')
  @ApiOperation({ summary: 'Get audit log statistics' })
  @ApiResponse({ status: 200, description: 'Statistics retrieved successfully' })
  async getStatistics(
    @Request() req: AuthenticatedRequest,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.auditLogsService.getStatistics(startDate, endDate, req.user.branchId);
  }

  @Get('export')
  @EXPORT_THROTTLE
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  @Permissions('audit:export')
  @ApiOperation({ summary: 'Export audit logs' })
  @ApiResponse({ status: 200, description: 'Logs exported successfully' })
  @Header('Content-Type', 'text/csv')
  @Header('Content-Disposition', 'attachment; filename="audit-logs.csv"')
  async exportLogs(@Request() req: AuthenticatedRequest, @Query() query: QueryAuditLogsDto): Promise<StreamableFile> {
    const csv = await this.auditLogsService.exportLogs(query, 'csv', req.user.branchId);
    const buffer = Buffer.from(csv, 'utf-8');
    return new StreamableFile(buffer);
  }

  @Get('export/json')
  @EXPORT_THROTTLE
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  @Permissions('audit:export')
  @ApiOperation({ summary: 'Export audit logs as JSON' })
  @ApiResponse({ status: 200, description: 'Logs exported successfully' })
  async exportLogsJSON(@Request() req: AuthenticatedRequest, @Query() query: QueryAuditLogsDto) {
    return this.auditLogsService.exportLogs(query, 'json', req.user.branchId);
  }

  @Get('entity/:entity/:entityId')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.DOCTOR)
  @Permissions('audit:read')
  @ApiOperation({ summary: 'Get audit logs for a specific entity' })
  @ApiResponse({ status: 200, description: 'Entity audit logs retrieved' })
  async findByEntity(
    @Request() req: AuthenticatedRequest,
    @Param('entity') entity: string,
    @Param('entityId') entityId: string,
  ) {
    return this.auditLogsService.findByEntity(entity, entityId, req.user.branchId);
  }

  @Get('user/:userId')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  @Permissions('audit:read')
  @ApiOperation({ summary: 'Get audit logs for a specific user' })
  @ApiResponse({ status: 200, description: 'User audit logs retrieved' })
  async findByUser(
    @Request() req: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: QueryAuditLogsDto,
  ) {
    return this.auditLogsService.findByUser(userId, query, req.user.branchId);
  }

  @Get('my-activity')
  @Authenticated()
  @ApiOperation({ summary: 'Get current user activity logs' })
  @ApiResponse({ status: 200, description: 'User activity retrieved' })
  async getMyActivity(
    @Request() req: AuthenticatedRequest,
    @Query() query: QueryAuditLogsDto,
  ) {
    return this.auditLogsService.findByUser(req.user.id, query, req.user.branchId);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  @Permissions('audit:read')
  @ApiOperation({ summary: 'Get a specific audit log by ID' })
  @ApiResponse({ status: 200, description: 'Audit log retrieved' })
  @ApiResponse({ status: 404, description: 'Audit log not found' })
  async findOne(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.auditLogsService.findOne(id, req.user.branchId);
  }
}

