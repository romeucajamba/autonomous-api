import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { WithdrawalsRepository } from './withdrawals.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FinancialAuditService } from '../security/financial-audit.service.js';
import { CryptoUtils } from '../../common/utils/crypto.utils.js';
import { CreateWithdrawalDto } from './dto/create-withdrawal.dto.js';
import { ProcessWithdrawalDto } from './dto/process-withdrawal.dto.js';
import { QueryWithdrawalsDto } from './dto/query-withdrawals.dto.js';
import { Role } from '../../generated/prisma/client.js';
import { env } from '../../config/env.config.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

const ANGOLA_IBAN_REGEX = /^AO06\d{21}$/;
const GENERIC_IBAN_REGEX = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const ANGOLA_PHONE_REGEX = /^(\+?244)?9\d{8}$/;

@Injectable()
export class WithdrawalsService {
  private readonly logger = new Logger(WithdrawalsService.name);

  constructor(
    private readonly repository: WithdrawalsRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly financialAuditService?: FinancialAuditService,
  ) {}

  private sanitizeWithdrawalForOutput(w: any) {
    if (!w) return w;
    return {
      ...w,
      iban: w.iban ? CryptoUtils.maskSensitive(w.iban, 4, 4) : null,
    };
  }

  private getWithdrawalPolicy() {
    return {
      autoApproveMax: env.WITHDRAWAL_AUTO_APPROVE_MAX ?? 50000,
      dailyLimit: env.WITHDRAWAL_DAILY_LIMIT ?? 500000,
      monthlyLimit: env.WITHDRAWAL_MONTHLY_LIMIT ?? 3000000,
    };
  }

  private async resolveProviderProfileId(currentUser: JwtPayload): Promise<string> {
    if (currentUser.profileId) return currentUser.profileId;
    const profile = await this.repository.findProfileByUserId(currentUser.sub);
    if (!profile) {
      throw new NotFoundException('Perfil de prestador não encontrado.');
    }
    return profile.id;
  }

  /**
   * Valida dados bancários (IBAN, banco, titular) ou número de telemóvel conforme o método de levantamento
   */
  private validatePayoutDetails(
    dto: CreateWithdrawalDto,
    profile?: any,
  ): {
    bankName?: string;
    iban?: string;
    accountHolderName?: string;
    phoneNumber?: string;
  } {
    const bankName = dto.bankName?.trim() || profile?.defaultBankName || undefined;
    const rawIban = (
      dto.iban ||
      (profile?.defaultIban ? CryptoUtils.decryptSensitive(profile.defaultIban) : '')
    )
      .replace(/\s+/g, '')
      .toUpperCase();
    const accountHolderName =
      dto.accountHolderName?.trim() ||
      profile?.defaultAccountHolder ||
      profile?.name ||
      undefined;
    const rawPhone = (dto.phoneNumber || profile?.defaultPayoutPhone || profile?.phone || '')
      .replace(/[\s()-]/g, '');

    if (dto.method === 'bank') {
      if (!rawIban) {
        throw new BadRequestException(
          'O IBAN bancário é obrigatório para saques via transferência bancária.',
        );
      }
      if (!ANGOLA_IBAN_REGEX.test(rawIban) && !GENERIC_IBAN_REGEX.test(rawIban)) {
        throw new BadRequestException(
          'IBAN inválido. Para contas em Angola utilize o formato AO06 seguido de 21 dígitos (25 caracteres).',
        );
      }
      if (!bankName) {
        throw new BadRequestException(
          'O nome do banco (bankName) é obrigatório para saques bancários.',
        );
      }
      if (!accountHolderName) {
        throw new BadRequestException(
          'O nome do titular da conta (accountHolderName) é obrigatório para saques bancários.',
        );
      }
      return { bankName, iban: rawIban, accountHolderName };
    }

    if (dto.method === 'multicaixa_express' && !rawPhone) {
      throw new BadRequestException(
        'O número de telemóvel associado ao Multicaixa Express é obrigatório.',
      );
    }

    if (rawPhone && !ANGOLA_PHONE_REGEX.test(rawPhone)) {
      throw new BadRequestException(
        'Número de telemóvel inválido para levantamento. Utilize um número angolano válido (ex.: +244923456789).',
      );
    }

    return {
      phoneNumber: rawPhone || undefined,
      accountHolderName,
    };
  }

  /**
   * Consulta limites diário/mensal de saque e consumo atual do prestador
   */
  async getLimits(currentUser: JwtPayload) {
    if (currentUser.role !== Role.PROVIDER) {
      throw new ForbiddenException('Apenas prestadores de serviços possuem limites de saque.');
    }

    const providerId = await this.resolveProviderProfileId(currentUser);
    const policy = this.getWithdrawalPolicy();
    const usage = this.repository.getUsageForLimits
      ? await this.repository.getUsageForLimits(providerId)
      : { dailyUsed: 0, monthlyUsed: 0 };

    return {
      currency: 'AOA',
      autoApproveMax: policy.autoApproveMax,
      daily: {
        limit: policy.dailyLimit,
        used: usage.dailyUsed,
        remaining: Math.max(0, policy.dailyLimit - usage.dailyUsed),
      },
      monthly: {
        limit: policy.monthlyLimit,
        used: usage.monthlyUsed,
        remaining: Math.max(0, policy.monthlyLimit - usage.monthlyUsed),
      },
    };
  }

  async requestWithdrawal(
    dto: CreateWithdrawalDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (currentUser.role !== Role.PROVIDER) {
      throw new ForbiddenException('Apenas prestadores de serviços podem solicitar saques.');
    }

    const providerId = await this.resolveProviderProfileId(currentUser);
    const profile = this.repository.findProfileById
      ? await this.repository.findProfileById(providerId)
      : await this.repository.findProfileByUserId(currentUser.sub);

    const payoutDetails = this.validatePayoutDetails(dto, profile);
    const policy = this.getWithdrawalPolicy();

    const encryptedIban = payoutDetails.iban
      ? CryptoUtils.encryptSensitive(payoutDetails.iban)
      : undefined;

    const withdrawal = await this.repository.createWithdrawalAtomic({
      providerId,
      amount: dto.amount,
      currency: dto.currency || 'AOA',
      method: dto.method,
      ...payoutDetails,
      ...(encryptedIban ? { iban: encryptedIban } : {}),
      dailyLimit: policy.dailyLimit,
      monthlyLimit: policy.monthlyLimit,
      autoApproveMax: policy.autoApproveMax,
    });

    const isAutoPaid =
      withdrawal.status === 'paid' && (withdrawal as any).approvalMode === 'auto';

    if (this.notificationsService) {
      await this.notificationsService.notifyUser({
        userId: currentUser.sub,
        type: isAutoPaid ? 'withdrawal_paid' : 'withdrawal_requested',
        title: isAutoPaid
          ? 'Saque aprovado e processado automaticamente!'
          : 'Pedido de saque submetido para aprovação',
        body: isAutoPaid
          ? `O seu saque de ${withdrawal.amount} ${withdrawal.currency} via ${withdrawal.method} foi aprovado automaticamente e liquidado.`
          : `O seu pedido de saque de ${withdrawal.amount} ${withdrawal.currency} encontra-se em análise manual pela equipa financeira.`,
        phone: payoutDetails.phoneNumber || profile?.phone || undefined,
        data: {
          withdrawalId: withdrawal.id,
          status: withdrawal.status,
          approvalMode: (withdrawal as any).approvalMode,
        },
      });
    }

    this.logger.log(
      `[WITHDRAWAL_REQUESTED] Prestador ${providerId} solicitou saque ${withdrawal.id} de ${withdrawal.amount} ${withdrawal.currency} via ${withdrawal.method} | Status: ${withdrawal.status} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: isAutoPaid ? 'WITHDRAWAL_AUTO_APPROVED' : 'WITHDRAWAL_REQUESTED',
      entity: 'Withdrawal',
      entityId: withdrawal.id,
      details: {
        providerId,
        amount: withdrawal.amount,
        method: withdrawal.method,
        currency: withdrawal.currency,
        status: withdrawal.status,
        approvalMode: (withdrawal as any).approvalMode || 'manual',
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: isAutoPaid ? 'withdrawal_auto_approved' : 'withdrawal_requested',
        entity: 'Withdrawal',
        entityId: withdrawal.id,
        actorUserId: currentUser.sub,
        amount: withdrawal.amount,
        currency: withdrawal.currency,
        status: withdrawal.status,
        ipAddress,
        metadata: { method: withdrawal.method, approvalMode: (withdrawal as any).approvalMode },
      });
    }

    return {
      message: isAutoPaid
        ? 'Saque aprovado e processado automaticamente com sucesso!'
        : 'Pedido de saque registado com sucesso e aguardando aprovação/processamento.',
      withdrawal: this.sanitizeWithdrawalForOutput(withdrawal),
    };
  }

  async listWithdrawals(query: QueryWithdrawalsDto, currentUser: JwtPayload) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    let providerId: string | undefined;
    if (currentUser.role === Role.PROVIDER) {
      providerId = await this.resolveProviderProfileId(currentUser);
    } else if (currentUser.role !== Role.ADMIN && currentUser.role !== Role.FINANCIAL) {
      throw new ForbiddenException('Sem permissão para listar saques.');
    }

    const { items, total } = await this.repository.findMany({
      skip,
      take: limit,
      providerId,
      status: query.status,
    });

    return {
      data: items.map((w) => this.sanitizeWithdrawalForOutput(w)),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getWithdrawalById(id: string, currentUser: JwtPayload) {
    const withdrawal = await this.repository.findById(id);
    if (!withdrawal) {
      throw new NotFoundException('Pedido de saque não encontrado.');
    }

    if (currentUser.role !== Role.ADMIN && currentUser.role !== Role.FINANCIAL) {
      const isOwner =
        withdrawal.provider.userId === currentUser.sub ||
        withdrawal.providerId === currentUser.profileId;
      if (!isOwner) {
        throw new ForbiddenException('Não tem permissão para visualizar este saque.');
      }
    }

    return this.sanitizeWithdrawalForOutput(withdrawal);
  }

  async cancelWithdrawal(id: string, currentUser: JwtPayload, ipAddress?: string) {
    const withdrawal = await this.repository.findById(id);
    if (!withdrawal) {
      throw new NotFoundException('Pedido de saque não encontrado.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isOwner =
        withdrawal.provider.userId === currentUser.sub ||
        withdrawal.providerId === currentUser.profileId;
      if (!isOwner) {
        throw new ForbiddenException('Apenas o prestador titular pode cancelar este saque.');
      }
    }

    if (
      withdrawal.status !== 'processing' &&
      withdrawal.status !== 'pending_approval'
    ) {
      throw new BadRequestException(
        `Apenas saques pendentes ou em processamento podem ser cancelados (estado atual: ${withdrawal.status}).`,
      );
    }

    const updated = await this.repository.updateStatus(id, 'cancelled');

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'WITHDRAWAL_CANCELLED',
      entity: 'Withdrawal',
      entityId: id,
      details: { amount: withdrawal.amount },
      ipAddress,
    });

    return {
      message: 'Pedido de saque cancelado com sucesso. O saldo voltou a ficar disponível.',
      withdrawal: updated,
    };
  }

  async processWithdrawal(
    id: string,
    dto: ProcessWithdrawalDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const withdrawal = await this.repository.findById(id);
    if (!withdrawal) {
      throw new NotFoundException('Pedido de saque não encontrado.');
    }

    if (
      withdrawal.status !== 'processing' &&
      withdrawal.status !== 'pending_approval'
    ) {
      throw new BadRequestException(
        `Este saque já foi finalizado com estado "${withdrawal.status}".`,
      );
    }

    const paidAt = dto.status === 'paid' ? new Date() : null;
    const updated = await this.repository.updateStatus(id, dto.status, paidAt, {
      approvedBy: dto.status === 'paid' ? currentUser.sub : undefined,
      rejectionReason: dto.status !== 'paid' ? dto.note : undefined,
    });

    // Notificar prestador sobre saque processado ou rejeitado/falhado
    if (this.notificationsService && withdrawal.provider?.userId) {
      const isPaid = dto.status === 'paid';
      await this.notificationsService.notifyUser({
        userId: withdrawal.provider.userId,
        type: isPaid ? 'withdrawal_paid' : 'withdrawal_rejected',
        title: isPaid
          ? 'Saque processado e pago!'
          : dto.status === 'rejected'
            ? 'Pedido de saque rejeitado'
            : 'Falha no processamento do saque',
        body: isPaid
          ? `O seu saque de ${withdrawal.amount} ${withdrawal.currency} foi aprovado e transferido com sucesso.`
          : `O seu pedido de saque de ${withdrawal.amount} ${withdrawal.currency} foi ${dto.status === 'rejected' ? 'rejeitado' : 'marcado como falhado'}${dto.note ? `: ${dto.note}` : '.'} O saldo voltou a ficar disponível.`,
        phone: withdrawal.provider.phone || undefined,
        data: {
          withdrawalId: id,
          status: dto.status,
          note: dto.note || null,
        },
      });
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action:
        dto.status === 'paid'
          ? 'WITHDRAWAL_PAID'
          : dto.status === 'rejected'
            ? 'WITHDRAWAL_REJECTED'
            : 'WITHDRAWAL_FAILED',
      entity: 'Withdrawal',
      entityId: id,
      details: {
        providerId: withdrawal.providerId,
        amount: withdrawal.amount,
        status: dto.status,
        note: dto.note,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: dto.status === 'paid' ? 'withdrawal_paid' : 'withdrawal_rejected',
        entity: 'Withdrawal',
        entityId: id,
        actorUserId: currentUser.sub,
        targetUserId: withdrawal.provider?.userId || null,
        amount: withdrawal.amount,
        currency: withdrawal.currency,
        status: dto.status,
        ipAddress,
        metadata: { note: dto.note || null },
      });
    }

    return {
      message:
        dto.status === 'paid'
          ? 'Saque liquidado e marcado como pago com sucesso.'
          : dto.status === 'rejected'
            ? 'Saque rejeitado. O prestador foi notificado e o saldo voltou a ficar disponível.'
            : 'Saque marcado como falhado. O saldo voltou a ficar disponível ao prestador.',
      withdrawal: this.sanitizeWithdrawalForOutput(updated),
    };
  }
}
