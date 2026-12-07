import { CLINIC_STAFF_ROLES } from '../../shared/decorators/clinic-staff-roles';
import { Body, Controller, HttpException, HttpStatus, Post, Res, SetMetadata, Get, Request, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AuthService } from './auth.service';
import { PasswordResetService } from './password-reset.service';
import { ResetPasswordDto } from './dto/password-reset.dto';
import { UserRole } from '@prisma/client';
import { Authenticated, Roles } from '../../shared/decorators/roles.decorator';
import { PrismaService } from '../../shared/database/prisma.service';
import { ApiTags } from '@nestjs/swagger';

export const Public = () => SetMetadata('isPublic', true);

interface AuthenticatedRequest {
  user: {
    id: string;
    branchId: string;
    role: string;
  };
}

/**
 * @cc [owner:nareshshah139,label:security] no-dump-or-shell-endpoints
 * The API MUST NOT expose any route that dumps the database or runs a shell command; POST
 * /auth/backup and GET /auth/backup/:jobId MUST answer 404. Backups belong to the managed database.
 */
@ApiTags('auth')
@Controller('auth')
@Roles(...CLINIC_STAFF_ROLES)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly passwordReset: PasswordResetService,
  ) {}


  @Post('users/:id/reset-code')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  issueResetCode(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    return this.passwordReset.issueResetCode(req.user, id);
  }

  /**
   * @cc [owner:nareshshah139,label:security] reset-password-public-throttled
   * Reset MUST work without a token and MUST allow at most 5 attempts a minute per client. Every
   * rejected code (unknown, expired, already used, or held by an inactive user) MUST get the same
   * 400 message, so the response never reveals whether a code or account exists.
   */
  @Public()
  @Post('reset-password')
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  resetPassword(@Body() body: ResetPasswordDto) {
    return this.passwordReset.resetPassword(body.code, body.password, body.confirmPassword);
  }

  /**
   * @cc [owner:nareshshah139,label:security] login-strict-cookie
   * Login MUST be public, MUST answer 400 without an identifier and password, and MUST allow at
   * most 5 attempts a minute per client. Success MUST set auth_token as an HttpOnly, SameSite=Strict
   * cookie (Secure in production) and return the token and a user without the password hash.
   */
  @Public()
  @Post('login')
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async login(@Body() body: any, @Res({ passthrough: true }) res: Response) {
    const { identifier, phone, email, password } = body || {};
    const loginIdentifier = (identifier ?? phone ?? email)?.trim();

    if (!loginIdentifier || !password) {
      throw new HttpException('Login identifier and password are required', HttpStatus.BAD_REQUEST);
    }

    const user = await this.authService.validateUser(loginIdentifier, password);
    const { access_token } = await this.authService.login(user);
    res.cookie('auth_token', access_token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    return { access_token, user };
  }

  /**
   * @cc [owner:nareshshah139,label:security] logout-expires-cookie
   * Logout MUST be public and MUST expire the HttpOnly auth_token cookie.
   */
  @Public()
  @Post('logout')
  async logout(@Res({ passthrough: true }) res: Response) {
    res.cookie('auth_token', '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
      expires: new Date(0),
    });
    return { success: true };
  }

  @Get('statistics')
  async getStatistics(@Request() req: AuthenticatedRequest) {
    const branchId = req.user.branchId;
    
    try {
      const [userCount, branchCount] = await Promise.all([
        this.prisma.user.count({ where: { branchId, isActive: true } }),
        this.prisma.branch.count({ where: { isActive: true } }),
      ]);

      return {
        users: {
          total: userCount,
          active: userCount,
        },
        branches: {
          total: branchCount,
          active: branchCount,
        },
        system: {
          status: 'operational',
          version: '1.0.0',
          uptime: process.uptime(),
        },
        generatedAt: new Date(),
      };
    } catch (error) {
      throw new HttpException('Failed to fetch statistics', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Return current authenticated user
  @Get('me')
  @Authenticated()
  async me(@Request() req: any) {
    // Passport attaches whatever JwtStrategy.validate returns to req.user
    const u = req.user || {};
    return {
      id: u.userId || u.id,
      role: u.role,
      branchId: u.branchId,
    };
  }
}
