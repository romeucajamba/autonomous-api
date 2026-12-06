import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger, Optional } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  QUEUE_NAMES,
  type MatchingJobPayload,
} from '../../infra/queues/queues.constants.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { QueuesService } from '../../infra/queues/queues.service.js';
import { AuditService } from '../audit/audit.service.js';

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

@Processor(QUEUE_NAMES.MATCHING, { concurrency: 4 })
export class MatchingWorker extends WorkerHost {
  private readonly logger = new Logger(MatchingWorker.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly queuesService?: QueuesService,
    @Optional() private readonly auditService?: AuditService,
  ) {
    super();
  }

  async process(
    job: Job<MatchingJobPayload>,
  ): Promise<{ matched: boolean; candidatesNotified: number; requestId: string }> {
    const { requestId, categoryId, latitude, longitude, maxDistanceKm = 25, attempt = 1 } =
      job.data;

    this.logger.log(
      `[WORKER_MATCHING] Processando job ${job.id} (tipo: ${job.data.type}, requestId: ${requestId}, tentativa: ${attempt})`,
    );

    if (!this.prisma) {
      return { matched: false, candidatesNotified: 0, requestId };
    }

    const request = await this.prisma.request.findUnique({
      where: { id: requestId },
      select: {
        id: true,
        status: true,
        serviceName: true,
        providerId: true,
        categoryId: true,
      },
    });

    // Se o pedido já foi aceite, concluído ou cancelado, não reenvia matching
    if (!request || request.status !== 'pending') {
      return { matched: false, candidatesNotified: 0, requestId };
    }

    const expandedRadiusKm = maxDistanceKm * Math.min(attempt, 3);

    const providers = await this.prisma.profile.findMany({
      where: {
        isAvailableNow: true,
        approvalStatus: 'approved',
        user: { role: 'PROVIDER', status: 'ACTIVE' },
        ...(categoryId || request.categoryId
          ? {
              services: {
                some: {
                  categoryId: categoryId || request.categoryId || undefined,
                  isActive: true,
                },
              },
            }
          : {}),
      },
      include: {
        user: { select: { id: true, email: true, phone: true, name: true } },
        reviewsReceived: { select: { rating: true } },
      },
      take: 40,
    });

    const ranked = providers
      .map((p) => {
        const hasCoords =
          typeof latitude === 'number' &&
          typeof longitude === 'number' &&
          typeof p.baseLatitude === 'number' &&
          typeof p.baseLongitude === 'number';
        const distanceKm = hasCoords
          ? haversineKm(latitude, longitude, p.baseLatitude!, p.baseLongitude!)
          : 9999;
        const reviews = p.reviewsReceived || [];
        const avgRating =
          reviews.length > 0
            ? reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length
            : 5;
        return { profile: p, distanceKm, avgRating };
      })
      .filter((item) => item.distanceKm <= expandedRadiusKm || item.distanceKm === 9999)
      .sort((a, b) => {
        if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
        return b.avgRating - a.avgRating;
      })
      .slice(0, 5);

    if (ranked.length === 0) {
      this.logger.warn(
        `[WORKER_MATCHING] Nenhum prestador disponível encontrado para pedido ${requestId} (raio: ${expandedRadiusKm}km)`,
      );
      return { matched: false, candidatesNotified: 0, requestId };
    }

    let candidatesNotified = 0;
    for (const candidate of ranked) {
      const targetUser = candidate.profile.user;
      if (!targetUser) continue;

      await this.prisma.notification
        .create({
          data: {
            userId: targetUser.id,
            type: 'booking_matching',
            title:
              job.data.type === 'urgent_broadcast'
                ? 'Pedido urgente perto de si!'
                : 'Nova solicitação disponível na sua área',
            body: `Serviço "${request.serviceName}" disponível${candidate.distanceKm < 9999 ? ` a ${candidate.distanceKm.toFixed(1)} km` : ''}. Aceda para aceitar.`,
            data: {
              requestId,
              distanceKm:
                candidate.distanceKm < 9999 ? Number(candidate.distanceKm.toFixed(2)) : null,
              attempt,
            } as any,
            channel: 'push',
          },
        })
        .catch(() => {});

      if (this.queuesService && targetUser.email) {
        await this.queuesService
          .enqueueNotification({
            type: 'email',
            userId: targetUser.id,
            email: targetUser.email,
            name: targetUser.name || candidate.profile.name,
            notificationType: 'booking_matching',
            requestId,
            title: 'Nova solicitação de serviço próxima de si',
            body: `O pedido "${request.serviceName}" procura um prestador disponível na sua zona.`,
            data: {
              requestId,
              serviceTitle: request.serviceName,
              status: 'Aguardando Prestador',
            },
          })
          .catch(() => {});
      }

      candidatesNotified++;
    }

    await this.auditService?.log({
      action: 'MATCHING_ASYNC_DISPATCHED',
      entity: 'Request',
      entityId: requestId,
      details: {
        jobId: job.id,
        type: job.data.type,
        attempt,
        expandedRadiusKm,
        candidatesNotified,
      },
    });

    return { matched: candidatesNotified > 0, candidatesNotified, requestId };
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<MatchingJobPayload> | undefined, error: Error) {
    this.logger.error(
      `[WORKER_MATCHING_FAILED] Job ${job?.id || 'unknown'} falhou: ${error.message}`,
      error.stack,
    );
  }
}
