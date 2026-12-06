import {
  Controller,
  Post,
  Get,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Headers,
  Ip,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiHeader,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { RegisterProviderDto } from './dto/register-provider.dto.js';
import { ActivateAccountDto } from './dto/activate-account.dto.js';
import { ResendActivationCodeDto } from './dto/resend-activation-code.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshTokenDto } from './dto/refresh-token.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { Setup2faDto } from './dto/setup-2fa.dto.js';
import { Verify2faDto } from './dto/verify-2fa.dto.js';
import { Verify2faLoginDto } from './dto/verify-2fa-login.dto.js';
import { Disable2faDto } from './dto/disable-2fa.dto.js';
import { GoogleLoginDto } from './dto/google-login.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Autenticação & Sessões')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 300000, blockDuration: 300000 } })
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Registo de novo Cliente',
    description:
      'Cria conta CLIENT + perfil + carteira virtual automática em PENDING_VERIFICATION e envia código OTP de 6 dígitos por SMS/Email.',
  })
  @ApiResponse({ status: 201, description: 'Cliente registado e carteira criada.' })
  async register(
    @Body() dto: RegisterDto,
    @Ip() ip: string,
    @Headers('x-device-fingerprint') deviceFingerprint?: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.authService.register(
      dto,
      ip,
      deviceFingerprint || dto.deviceFingerprint,
      userAgent,
    );
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 300000, blockDuration: 300000 } })
  @Post('register-provider')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Registo de novo Prestador de Serviços',
    description:
      'Cria conta PROVIDER + perfil profissional em PENDING_VERIFICATION e envia código OTP de 6 dígitos por SMS/Email.',
  })
  async registerProvider(
    @Body() dto: RegisterProviderDto,
    @Ip() ip: string,
    @Headers('x-device-fingerprint') deviceFingerprint?: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.authService.registerProvider(
      dto,
      ip,
      deviceFingerprint || dto.deviceFingerprint,
      userAgent,
    );
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 300000, blockDuration: 300000 } })
  @Post('activate-account')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ativação de conta por código OTP de 6 dígitos (SMS/Email)',
  })
  async activateAccount(
    @Body() dto: ActivateAccountDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.authService.activateAccount(dto, ip, userAgent);
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 300000 } })
  @Post('resend-activation-code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reenviar código OTP de ativação por SMS/Email (cooldown 60s)',
  })
  async resendActivationCode(@Body() dto: ResendActivationCodeDto, @Ip() ip: string) {
    return this.authService.resendActivationCode(dto, ip);
  }

  @Public()
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Get('challenge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Obter desafio anti-bot interno (CAPTCHA HMAC) para login após falhas',
    description:
      'Gera um desafio aritmético assinado com HMAC-SHA256 e uso único (TTL 180s), exigido automaticamente após 3 tentativas falhadas de login.',
  })
  async getAuthChallenge(@Ip() ip: string, @Query('identifier') identifier?: string) {
    return this.authService.issueAuthChallenge(ip, identifier);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000, blockDuration: 120000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Autenticação / Login (Email ou Telefone + Palavra-passe)',
    description:
      'Aceita email ou número de telemóvel + senha. Inclui bloqueio progressivo de conta (15m -> 30m -> 2h -> 24h), desafio anti-bot interno após 3 falhas, protecção anti-enumeração em tempo constante, 2FA opcional e gestão de sessões multi-dispositivo.',
  })
  async login(
    @Body() dto: LoginDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
    @Headers('x-device-fingerprint') deviceFingerprint?: string,
    @Headers('x-auth-challenge-token') challengeToken?: string,
    @Headers('x-auth-challenge-answer') challengeAnswer?: string,
  ) {
    return this.authService.login(
      dto,
      ip,
      userAgent,
      deviceFingerprint,
      challengeToken,
      challengeAnswer,
    );
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('google')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Social com Google (Opcional)',
    description:
      'Valida o Google ID Token, vincula a conta existente pelo email ou cria automaticamente uma nova conta CLIENT ativa com carteira virtual.',
  })
  async loginWithGoogle(
    @Body() dto: GoogleLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.authService.loginWithGoogle(dto, ip, userAgent);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 300000, blockDuration: 300000 } })
  @Post('2fa/verify-login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Concluir login com código 2FA (TOTP ou SMS)',
  })
  async verifyTwoFactorLogin(
    @Body() dto: Verify2faLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.authService.verifyTwoFactorLogin(dto, ip, userAgent);
  }

  @Post('2fa/setup')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Iniciar configuração de 2FA opcional (TOTP Authenticator ou SMS)',
  })
  async setupTwoFactor(
    @CurrentUser('sub') userId: string,
    @Body() dto: Setup2faDto,
    @Ip() ip: string,
  ) {
    return this.authService.setupTwoFactor(userId, dto, ip);
  }

  @Post('2fa/verify-setup')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 300000, blockDuration: 300000 } })
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Confirmar código de 6 dígitos e ativar 2FA na conta',
  })
  async verifyTwoFactorSetup(
    @CurrentUser('sub') userId: string,
    @Body() dto: Verify2faDto,
    @Ip() ip: string,
  ) {
    return this.authService.verifyTwoFactorSetup(userId, dto, ip);
  }

  @Post('2fa/disable')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Desativar autenticação de dois factores (2FA)',
  })
  async disableTwoFactor(
    @CurrentUser('sub') userId: string,
    @Body() dto: Disable2faDto,
    @Ip() ip: string,
  ) {
    return this.authService.disableTwoFactor(userId, dto, ip);
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 60000, blockDuration: 300000 } })
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Solicitar código OTP para recuperação de palavra-passe',
  })
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Ip() ip: string) {
    return this.authService.forgotPassword(dto, ip);
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 300000, blockDuration: 300000 } })
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Redefinir palavra-passe validando código OTP de 6 dígitos',
  })
  async resetPassword(@Body() dto: ResetPasswordDto, @Ip() ip: string) {
    return this.authService.resetPassword(dto, ip);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Renovação de Sessão (Refresh Token com rotação)',
  })
  @ApiHeader({
    name: 'x-refresh-token',
    required: false,
    description: 'Refresh token enviado como cabeçalho customizado (opcional)',
  })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Ip() ip: string,
    @Headers('authorization') authHeader?: string,
    @Headers('x-refresh-token') xRefreshToken?: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    const token =
      dto?.refreshToken ||
      xRefreshToken ||
      (authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader);

    return this.authService.refreshToken(token || '', ip, userAgent);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Encerramento da sessão atual (Logout)',
  })
  async logout(@CurrentUser() user: JwtPayload, @Ip() ip: string) {
    return this.authService.logout(user.sub, ip, user.sid);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Listar sessões ativas (dispositivos conectados) do utilizador',
  })
  async listSessions(@CurrentUser() user: JwtPayload) {
    return this.authService.listActiveSessions(user.sub, user.sid);
  }

  @Delete('sessions/:sessionId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Terminar remotamente uma sessão específica',
  })
  @ApiParam({ name: 'sessionId', description: 'UUID da sessão ativa a encerrar' })
  async revokeRemoteSession(
    @CurrentUser('sub') userId: string,
    @Param('sessionId') sessionId: string,
    @Ip() ip: string,
  ) {
    return this.authService.revokeRemoteSession(userId, sessionId, ip);
  }

  @Delete('sessions')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Terminar todas as outras sessões remotas (ou todas com includeCurrent=true)',
  })
  @ApiQuery({ name: 'includeCurrent', required: false, type: Boolean })
  async revokeAllSessions(
    @CurrentUser() user: JwtPayload,
    @Query('includeCurrent') includeCurrent?: string,
    @Ip() ip?: string,
  ) {
    return this.authService.revokeAllSessions(
      user.sub,
      user.sid,
      includeCurrent === 'true',
      ip,
    );
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Consultar claims do Token JWT atual',
  })
  async getMe(@CurrentUser() user: JwtPayload) {
    return user;
  }
}
