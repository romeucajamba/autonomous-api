import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { WalletRepository } from './wallet.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FinancialAuditService } from '../security/financial-audit.service.js';
import { TopupWalletDto } from './dto/topup-wallet.dto.js';
import { QueryWalletTransactionsDto } from './dto/query-wallet-transactions.dto.js';
import { TransferWalletDto } from './dto/transfer-wallet.dto.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

export interface WalletTransactionItem {
  id: string;
  type: 'payment' | 'earning' | 'refund' | 'withdrawal' | 'transfer_in' | 'transfer_out';
  direction: 'credit' | 'debit';
  amount: number;
  currency: string;
  status: string;
  description: string;
  reference?: string;
  createdAt: Date;
}

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly repository: WalletRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly financialAuditService?: FinancialAuditService,
  ) {}

  private async resolveProfileId(user: JwtPayload): Promise<string> {
    if (user.profileId) return user.profileId;
    const profile = await this.repository.findProfileByUserId(user.sub);
    return profile?.id || user.sub;
  }

  /**
   * Consulta o saldo e resumo financeiro da carteira conforme o papel (Cliente vs Prestador)
   */
  async getBalance(currentUser: JwtPayload) {
    const profileId = await this.resolveProfileId(currentUser);
    let cards = await this.repository.getUserCards(currentUser.sub);

    // Garante automaticamente que todo cliente tem uma conta/carteira virtual vinculada
    if (currentUser.role === Role.CLIENT && cards.length === 0) {
      const createdWallet = await this.repository.ensureClientWallet(
        currentUser.sub,
        currentUser.name,
      );
      cards = [createdWallet];
    }

    const cardsTotalBalance = cards.reduce((acc, c) => acc + (c.balance || 0), 0);
    const primaryWallet =
      cards.find((c) => c.cardType === 'virtual') || cards[0] || null;

    if (currentUser.role === Role.PROVIDER) {
      const earnings = await this.repository.getProviderEarningsAggregates(profileId);
      return {
        role: currentUser.role,
        currency: 'AOA',
        availableBalance: earnings.availableBalance,
        pendingRelease: earnings.pendingRelease,
        totalEarned: earnings.totalEarned,
        totalWithdrawn: earnings.totalWithdrawn,
        pendingWithdrawals: earnings.pendingWithdrawals,
        completedPaidServices: earnings.completedPaidServices,
        cardsBalance: cardsTotalBalance,
        wallet: primaryWallet,
      };
    }

    const clientStats = await this.repository.getClientPaymentAggregates(profileId);
    return {
      role: currentUser.role,
      currency: 'AOA',
      availableBalance: cardsTotalBalance,
      heldInEscrow: clientStats.heldInEscrow,
      totalSpent: clientStats.totalSpent,
      totalRefunded: clientStats.totalRefunded,
      totalPayments: clientStats.totalPayments,
      cardsCount: cards.length,
      wallet: primaryWallet,
    };
  }

  /**
   * Carregamento / depósito de saldo na carteira virtual do utilizador
   */
  async topUp(
    dto: TopupWalletDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const updatedCard = await this.repository.creditWalletBalance(
      currentUser.sub,
      dto.amount,
      dto.cardId,
      currentUser.name,
    );

    this.logger.log(
      `[WALLET_TOPUP] Utilizador ${currentUser.sub} carregou ${dto.amount} AOA na carteira/cartão ${updatedCard.id} | Novo saldo: ${updatedCard.balance} AOA | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'WALLET_TOPUP',
      entity: 'Card',
      entityId: updatedCard.id,
      details: {
        amount: dto.amount,
        newBalance: updatedCard.balance,
        reference: dto.reference || null,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'wallet_topup',
        entity: 'Card',
        entityId: updatedCard.id,
        actorUserId: currentUser.sub,
        amount: dto.amount,
        currency: updatedCard.currency,
        status: 'completed',
        ipAddress,
        metadata: { reference: dto.reference || null, newBalance: updatedCard.balance },
      });
    }

    return {
      message: `Carregamento de ${dto.amount} AOA efetuado com sucesso.`,
      cardId: updatedCard.id,
      balance: updatedCard.balance,
      currency: updatedCard.currency,
    };
  }

  /**
   * Extrato unificado de movimentações financeiras do utilizador
   */
  async getTransactions(
    query: QueryWalletTransactionsDto,
    currentUser: JwtPayload,
  ) {
    const profileId = await this.resolveProfileId(currentUser);
    const isProvider = currentUser.role === Role.PROVIDER;
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));

    const [payments, withdrawals, transfers] = await Promise.all([
      this.repository.getRecentPaymentsForProfile(profileId, isProvider),
      isProvider ? this.repository.getRecentWithdrawalsForProvider(profileId) : Promise.resolve([]),
      this.repository.getRecentTransfersForUser
        ? this.repository.getRecentTransfersForUser(currentUser.sub)
        : Promise.resolve([]),
    ]);

    const items: WalletTransactionItem[] = [];

    for (const p of payments) {
      if (isProvider) {
        items.push({
          id: p.id,
          type: p.escrowStatus === 'refunded' ? 'refund' : 'earning',
          direction: p.escrowStatus === 'refunded' ? 'debit' : 'credit',
          amount: p.providerNet ?? p.amount,
          currency: p.currency,
          status: p.escrowStatus,
          description: `Serviço: ${p.request?.serviceName || p.requestId || 'Pagamento'}`,
          createdAt: p.createdAt,
        });
      } else {
        items.push({
          id: p.id,
          type: p.escrowStatus === 'refunded' ? 'refund' : 'payment',
          direction: p.escrowStatus === 'refunded' ? 'credit' : 'debit',
          amount: p.amount,
          currency: p.currency,
          status: p.escrowStatus === 'refunded' ? 'refunded' : p.status,
          description: `Serviço: ${p.request?.serviceName || p.requestId || 'Pagamento'}`,
          createdAt: p.createdAt,
        });
      }
    }

    for (const w of withdrawals) {
      items.push({
        id: w.id,
        type: 'withdrawal',
        direction: 'debit',
        amount: w.amount,
        currency: w.currency,
        status: w.status,
        description: `Saque (${w.method || 'bank'})`,
        createdAt: w.createdAt,
      });
    }

    for (const t of transfers) {
      const isOutgoing = t.senderUserId === currentUser.sub;
      items.push({
        id: t.id,
        type: isOutgoing ? 'transfer_out' : 'transfer_in',
        direction: isOutgoing ? 'debit' : 'credit',
        amount: t.amount,
        currency: t.currency,
        status: t.status,
        reference: t.reference,
        description: isOutgoing
          ? `Transferência enviada para ${t.recipient?.name || t.recipientUserId}${t.description ? ` — ${t.description}` : ''}`
          : `Transferência recebida de ${t.sender?.name || t.senderUserId}${t.description ? ` — ${t.description}` : ''}`,
        createdAt: t.createdAt,
      });
    }

    items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const total = items.length;
    const start = (page - 1) * limit;
    const data = items.slice(start, start + limit);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Consulta de dados da conta — resumo financeiro pessoal completo
   */
  async getFinancialSummary(currentUser: JwtPayload) {
    const [account, balance, recentTx, cards] = await Promise.all([
      this.repository.findUserAccountInfo(currentUser.sub),
      this.getBalance(currentUser),
      this.getTransactions({ page: 1, limit: 10 }, currentUser),
      this.repository.getUserCards(currentUser.sub),
    ]);

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const allMonthItems = recentTx.data.filter((item) => item.createdAt >= monthStart);
    const monthlyCredits = allMonthItems
      .filter((i) => i.direction === 'credit')
      .reduce((acc, i) => acc + i.amount, 0);
    const monthlyDebits = allMonthItems
      .filter((i) => i.direction === 'debit')
      .reduce((acc, i) => acc + i.amount, 0);

    return {
      account,
      balance,
      monthlyOverview: {
        month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`,
        totalCredits: monthlyCredits,
        totalDebits: monthlyDebits,
        netFlow: monthlyCredits - monthlyDebits,
      },
      cards: cards.map((c) => ({
        id: c.id,
        brand: c.brand,
        cardType: c.cardType,
        lastFour: c.lastFour,
        balance: c.balance,
        currency: c.currency,
        isDefault: c.isDefault,
      })),
      recentTransactions: recentTx.data,
    };
  }

  /**
   * Transferência interna instantânea entre carteiras (ex.: pagamento direto)
   */
  async transferInternal(
    dto: TransferWalletDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const recipient = await this.repository.findRecipientUser(dto.recipient);
    if (!recipient) {
      throw new NotFoundException(
        'Destinatário não encontrado ou conta inativa. Verifique o ID, email ou número de telemóvel.',
      );
    }

    if (recipient.id === currentUser.sub) {
      throw new BadRequestException(
        'Não é permitido realizar uma transferência interna para a sua própria carteira.',
      );
    }

    const { transfer, newSenderBalance } =
      await this.repository.executeInternalTransferAtomic({
        senderUserId: currentUser.sub,
        recipientUserId: recipient.id,
        recipientName: recipient.name,
        amount: dto.amount,
        description: dto.description,
        senderCardId: dto.senderCardId,
        requestId: dto.requestId,
      });

    if (this.notificationsService) {
      await this.notificationsService.notifyManyUsers([
        {
          userId: currentUser.sub,
          type: 'wallet_transfer',
          title: 'Transferência enviada com sucesso',
          body: `Enviou ${dto.amount} AOA para ${recipient.name} (Ref.: ${transfer.reference}).`,
          data: { transferId: transfer.id, reference: transfer.reference },
        },
        {
          userId: recipient.id,
          type: 'wallet_transfer',
          title: 'Transferência recebida na carteira!',
          body: `Recebeu ${dto.amount} AOA de ${currentUser.name || 'um utilizador'} (Ref.: ${transfer.reference}).`,
          data: { transferId: transfer.id, reference: transfer.reference },
        },
      ]);
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'WALLET_INTERNAL_TRANSFER',
      entity: 'WalletTransfer',
      entityId: transfer.id,
      details: {
        recipientUserId: recipient.id,
        amount: dto.amount,
        reference: transfer.reference,
        newSenderBalance,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'wallet_transfer',
        entity: 'WalletTransfer',
        entityId: transfer.id,
        actorUserId: currentUser.sub,
        targetUserId: recipient.id,
        amount: dto.amount,
        currency: 'AOA',
        status: 'completed',
        ipAddress,
        metadata: { reference: transfer.reference },
      });
    }

    return {
      message: `Transferência interna de ${dto.amount} AOA para ${recipient.name} efetuada com sucesso.`,
      transfer,
      newBalance: newSenderBalance,
    };
  }
}
