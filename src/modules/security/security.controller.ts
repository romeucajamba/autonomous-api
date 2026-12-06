import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Res,
  UseGuards,
  Ip,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { AntiFraudService } from './anti-fraud.service.js';
import { FinancialAuditService } from './financial-audit.service.js';
import { DataRetentionService } from './data-retention.service.js';
import { SecretsManagerService } from './secrets-manager.service.js';
import { TrafficSecurityService } from './traffic-security.service.js';
import {
  attachCsrfCookie,
  generateSignedCsrfToken,
} from '../../common/guards/csrf-protection.guard.js';
import { HeavyOperation } from '../../common/decorators/heavy-operation.decorator.js';
import {
  QueryFraudAlertsDto,
  ReviewFraudAlertDto,
  QueryFinancialAuditDto,
  RequestDataDeletionDto,
  RunRetentionPurgeDto,
  GenerateSecretCandidateDto,
} from './dto/security.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { RequirePermission } from '../../common/decorators/require-permission.decorator.js';
import { Permission } from '../../common/types/permission.enum.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Segurança, Antifraude & Conformidade')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('security')
export class SecurityController {
  constructor(
    private readonly antiFraudService: AntiFraudService,
    private readonly financialAuditService: FinancialAuditService,
    private readonly dataRetentionService: DataRetentionService,
    private readonly secretsManagerService: SecretsManagerService,
    private readonly trafficSecurityService: TrafficSecurityService,
  ) {}

  // --- Protecção CSRF (Double-Submit Cookie HMAC para clientes web com cookies) ---

  @Public()
  @Get('csrf-token')
  @ApiOperation({
    summary: 'Gerar token CSRF assinado (HMAC-SHA256) e cookie XSRF-TOKEN (SameSite=Strict)',
    description:
      'Para clientes web que utilizam cookies de sessão: devolve o token assinado e grava o cookie XSRF-TOKEN. Envie o mesmo valor no cabeçalho X-CSRF-Token em pedidos POST/PUT/PATCH/DELETE.',
  })
  issueCsrfToken(@Res({ passthrough: true }) res: Response) {
    const csrfToken = generateSignedCsrfToken();
    attachCsrfCookie(res, csrfToken);
    return {
      csrfToken,
      cookieName: 'XSRF-TOKEN',
      headerName: 'X-CSRF-Token',
      expiresInSeconds: 86400,
    };
  }

  // --- Política de Privacidade, Portabilidade & Direito ao Esquecimento ---

  @Public()
  @Get('privacy/policy')
  @ApiOperation({
    summary: 'Consultar política legal de retenção e eliminação de dados',
  })
  getLegalRetentionPolicy() {
    return this.dataRetentionService.getLegalRetentionPolicy();
  }

  @Get('privacy/my-data')
  @HeavyOperation({ key: 'privacy-export', maxConcurrent: 5, maxPerActor: 1, timeoutMs: 20_000 })
  @ApiOperation({
    summary: 'Exportar todos os dados pessoais do utilizador autenticado (portabilidade)',
  })
  async exportMyData(@CurrentUser('sub') userId: string) {
    return this.dataRetentionService.exportUserPersonalData(userId);
  }

  @Post('privacy/deletion-request')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Solicitar eliminação/anonimização dos próprios dados (conformidade legal)',
  })
  async requestDataDeletion(
    @Body() dto: RequestDataDeletionDto,
    @CurrentUser('sub') userId: string,
    @Ip() ip: string,
  ) {
    return this.dataRetentionService.requestDataDeletion(userId, dto.reason, ip);
  }

  // --- Alertas Antifraude (Admin / Suporte) ---

  @Get('fraud-alerts')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SUPPORT, Role.FINANCIAL)
  @RequirePermission(Permission.VIEW_AUDIT_LOGS)
  @ApiOperation({
    summary: 'Listar alertas antifraude (identidade duplicada, múltiplas contas IP/dispositivo, abusos)',
  })
  async listFraudAlerts(@Query() query: QueryFraudAlertsDto) {
    return this.antiFraudService.listFraudAlerts(query);
  }

  @Patch('fraud-alerts/:id/review')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SUPPORT)
  @RequirePermission(Permission.MODERATE_CONTENT)
  @ApiOperation({ summary: 'Analisar, resolver ou arquivar alerta antifraude' })
  @ApiParam({ name: 'id', description: 'UUID do alerta antifraude' })
  async reviewFraudAlert(
    @Param('id') id: string,
    @Body() dto: ReviewFraudAlertDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.antiFraudService.reviewFraudAlert(
      id,
      dto.status,
      dto.note,
      admin,
      ip,
    );
  }

  // --- Auditoria Imutável de Transações Financeiras ---

  @Get('financial-audit')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.FINANCIAL)
  @RequirePermission(Permission.VIEW_FINANCE)
  @ApiOperation({
    summary: 'Consultar registo de auditoria imutável de todas as transações financeiras',
  })
  async listFinancialAuditLogs(@Query() query: QueryFinancialAuditDto) {
    return this.financialAuditService.listLogs(query);
  }

  @Get('financial-audit/verify')
  @HeavyOperation({ key: 'audit-chain-verify', maxConcurrent: 2, maxPerActor: 1, timeoutMs: 30_000 })
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.FINANCIAL)
  @RequirePermission(Permission.VIEW_FINANCE)
  @ApiOperation({
    summary: 'Verificar integridade criptográfica (cadeia SHA-256) dos registos financeiros',
  })
  async verifyFinancialAuditIntegrity() {
    return this.financialAuditService.verifyChainIntegrity();
  }

  // --- Administração de Retenção e Eliminação de Dados ---

  @Get('admin/deletion-requests')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @RequirePermission(Permission.MANAGE_USERS)
  @ApiOperation({ summary: 'Listar pedidos de eliminação/anonimização de dados (Admin)' })
  async listDeletionRequests(@Query('status') status?: string) {
    return this.dataRetentionService.listDeletionRequests(status);
  }

  @Post('admin/deletion-requests/:id/execute')
  @HeavyOperation({ key: 'privacy-deletion', maxConcurrent: 2, maxPerActor: 1, timeoutMs: 30_000 })
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermission(Permission.MANAGE_ADMINS)
  @ApiOperation({
    summary: 'Executar anonimização legal de dados pessoais preservando registos fiscais obrigatórios',
  })
  @ApiParam({ name: 'id', description: 'UUID do pedido de eliminação' })
  async executeDeletionRequest(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.dataRetentionService.executeDeletionRequest(id, admin, ip);
  }

  @Post('admin/retention/run')
  @HeavyOperation({ key: 'retention-purge', maxConcurrent: 1, maxPerActor: 1, timeoutMs: 45_000 })
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermission(Permission.MANAGE_ADMINS)
  @ApiOperation({
    summary: 'Executar purga de dados expirados conforme política de retenção legal (suporta dryRun)',
  })
  async runRetentionPurge(
    @Body() dto: RunRetentionPurgeDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.dataRetentionService.runRetentionPurge(
      admin,
      dto.dryRun !== false,
      ip,
    );
  }

  // --- Gestão Segura de Segredos & Rotação Periódica de Chaves ---

  @Get('secrets/rotation-status')
  @UseGuards(RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermission(Permission.MANAGE_ADMINS)
  @ApiOperation({
    summary: 'Auditar estado e validade de rotação de segredos (JWT, API Keys, Webhooks) sem expor valores',
  })
  getSecretsRotationStatus() {
    return this.secretsManagerService.getRotationStatus();
  }

  @Post('secrets/generate-candidate')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @RequirePermission(Permission.MANAGE_ADMINS)
  @ApiOperation({
    summary: 'Gerar chave criptográfica forte (CSPRNG) candidata para rotação sem downtime',
  })
  generateSecretCandidate(@Body() dto: GenerateSecretCandidateDto) {
    return this.secretsManagerService.generateRotationCandidate(dto.kind);
  }

  // --- WAF In-App & Detecção de Tráfego Anómalo ---

  @Get('traffic/status')
  @UseGuards(RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermission(Permission.VIEW_AUDIT_LOGS)
  @ApiOperation({
    summary: 'Consultar estado do WAF interno, incidentes recentes e IPs bloqueados por anomalias',
  })
  getTrafficSecurityStatus() {
    return this.trafficSecurityService.getSecurityStatus();
  }

  @Post('traffic/unblock/:ip')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermission(Permission.MANAGE_ADMINS)
  @ApiOperation({
    summary: 'Desbloquear manualmente um endereço IP bloqueado pelo motor de anomalias',
  })
  @ApiParam({ name: 'ip', description: 'Endereço IPv4/IPv6 a desbloquear' })
  async unblockIp(@Param('ip') ip: string) {
    return this.trafficSecurityService.unblockIp(ip);
  }
}
