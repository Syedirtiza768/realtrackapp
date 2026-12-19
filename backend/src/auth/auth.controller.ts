import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { clientIp } from '../common/http/client-ip.js';
import { RbacService } from '../rbac/rbac.service.js';
import { AuthAuditService } from './auth-audit.service.js';
import { AuthService } from './auth.service';
import { UserOrganizationService } from './user-organization.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { Public } from './decorators/public.decorator.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { ChangePasswordDto, LoginDto, RegisterDto } from './dto/auth.dto.js';
import { User } from './entities/user.entity.js';
import { AllowPasswordChange } from './decorators/allow-password-change.decorator.js';
import { AuthSessionService } from './auth-session.service.js';
import {
  LoginAttemptLimiterService,
  normalizeEmail,
} from './login-attempt-limiter.service.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly userOrgs: UserOrganizationService,
    private readonly rbac: RbacService,
    private readonly authAudit: AuthAuditService,
    private readonly sessions: AuthSessionService,
    private readonly loginLimiter: LoginAttemptLimiterService,
  ) {}

  /**
   * Failed-login lockout (LoginAttemptLimiterService): after 5 failed logins
   * from one client IP for one email within 15 minutes, the pair gets 429 +
   * Retry-After for 15 minutes without a password check. Refused requests
   * write no audit row; the failure that starts the lock is logged as
   * `auth.login_failed` with `lockout: true` (one row per window).
   */
  @Public()
  @Post('login')
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ip = clientIp(req);
    const email = normalizeEmail(body.email);
    const lock = await this.loginLimiter.check(ip, email);
    if (lock.locked) {
      throw this.tooManyFailures(res, lock.retryAfterSeconds);
    }

    const result = await this.auth.validateAndSign(
      body.email,
      body.password,
      body.vertical,
    );
    if (!result) {
      const failure = await this.loginLimiter.recordFailure(ip, email);
      await this.authAudit.log('auth.login_failed', {
        metadata: {
          email,
          ...(failure.lockStarted
            ? {
                lockout: true,
                failures: failure.failures,
                lockedForSeconds: failure.retryAfterSeconds,
              }
            : {}),
        },
        req,
      });
      throw new UnauthorizedException('Invalid credentials');
    }
    await this.loginLimiter.clear(ip, email);
    await this.authAudit.log('auth.login_success', {
      actorId: result.user.id,
      entityId: result.user.id,
      req,
    });
    return result;
  }

  private tooManyFailures(res: Response, retryAfterSeconds: number) {
    res.setHeader('Retry-After', String(retryAfterSeconds));
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  @Public()
  @Get('public-config')
  @ApiOperation({ summary: 'Public auth UI config (registration gate, etc.)' })
  getPublicConfig() {
    return {
      registrationEnabled: this.auth.isPublicRegistrationEnabled(),
    };
  }

  @Public()
  @Post('register')
  async register(@Body() body: RegisterDto, @Req() req: Request) {
    const result = await this.auth.register(
      body.email,
      body.password,
      body.name,
    );
    await this.authAudit.log('auth.register', {
      actorId: result.user.id,
      entityId: result.user.id,
      req,
    });
    return result;
  }

  @Get('me')
  @AllowPasswordChange()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current authenticated user with permissions' })
  async me(@CurrentUser() user: User, @Req() req: Request) {
    const profile = await this.rbac.getAuthProfile(user);
    const organizations = await this.userOrgs.listForUser(user.id);
    return {
      user: { ...profile, passwordChangeRequired: user.passwordChangeRequired },
      organizations:
        organizations.length > 0
          ? organizations
          : [await this.userOrgs.ensureDefaultForUser(user.id)],
    };
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Logout (client should discard token)' })
  async logout(@CurrentUser() user: User, @Req() req: Request) {
    await this.sessions.revokeBearerToken(req.headers.authorization);
    await this.authAudit.log('auth.logout', {
      actorId: user.id,
      entityId: user.id,
      req,
    });
    return { ok: true };
  }

  @Patch('change-password')
  @AllowPasswordChange()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Change current user password' })
  async changePassword(
    @CurrentUser() user: User,
    @Body() body: ChangePasswordDto,
    @Req() req: Request,
  ) {
    await this.auth.changePassword(
      user.id,
      body.currentPassword,
      body.newPassword,
    );
    await this.authAudit.log('auth.password_changed', {
      actorId: user.id,
      entityId: user.id,
      req,
    });
    return { ok: true };
  }

  @Get('organizations')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'List Omni Core workspaces for the signed-in user (internal tenant, not eBay)',
  })
  async listOrganizations(@CurrentUser() user: User) {
    const organizations = await this.userOrgs.listForUser(user.id);
    if (organizations.length === 0) {
      const created = await this.userOrgs.ensureDefaultForUser(user.id);
      return { organizations: [created] };
    }
    return { organizations };
  }
}
