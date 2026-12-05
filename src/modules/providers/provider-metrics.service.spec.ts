import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ProviderMetricsService } from './provider-metrics.service.js';

describe('ProviderMetricsService (Estatísticas & Badges)', () => {
  let service: ProviderMetricsService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      profile: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'prov-1',
          role: 'professional',
          approvalStatus: 'approved',
          experienceTime: '3plus',
        }),
      },
      request: {
        findMany: vi.fn(),
      },
      review: {
        findMany: vi.fn(),
      },
      favoriteProvider: {
        count: vi.fn().mockResolvedValue(4),
      },
      providerVerification: {
        findMany: vi.fn().mockResolvedValue([
          { verificationType: 'identity_document' },
          { verificationType: 'criminal_record' },
        ]),
      },
      providerBadge: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        upsert: vi.fn().mockResolvedValue({}),
        findMany: vi.fn(),
      },
      $transaction: vi.fn().mockImplementation(async (cb: any) => cb(mockPrisma)),
    };

    service = new ProviderMetricsService(mockPrisma);
  });

  it('deve calcular serviços concluídos, taxa de aceitação e tempo médio de resposta em minutos', async () => {
    const base = new Date('2026-11-01T10:00:00Z');
    const makeReq = (status: string, responseDelayMin: number) => ({
      status,
      createdAt: base,
      acceptedAt:
        status === 'accepted' || status === 'completed'
          ? new Date(base.getTime() + responseDelayMin * 60_000)
          : null,
      rejectedAt:
        status === 'rejected'
          ? new Date(base.getTime() + responseDelayMin * 60_000)
          : null,
    });

    mockPrisma.request.findMany.mockResolvedValue([
      makeReq('completed', 10),
      makeReq('completed', 12),
      makeReq('completed', 8),
      makeReq('rejected', 10),
    ]);
    mockPrisma.review.findMany.mockResolvedValue([
      { rating: 5, wouldRecommend: true },
      { rating: 5, wouldRecommend: true },
    ]);

    const stats = await service.getProviderStats('prov-1');

    expect(stats.completedServices).toBe(3);
    expect(stats.acceptanceRate).toBe(75); // 3 aceites/concluídos de 4 decididos
    expect(stats.averageResponseTimeMinutes).toBe(10);
    expect(stats.averageRating).toBe(5);
    expect(stats.favoritesCount).toBe(4);
  });

  it('deve atribuir badges VERIFIED, TOP_PROVIDER, FAST_RESPONDER, IDENTITY_VERIFIED e BACKGROUND_CHECKED', async () => {
    const base = new Date('2026-11-01T10:00:00Z');
    const completedList = Array.from({ length: 10 }, () => ({
      status: 'completed',
      createdAt: base,
      acceptedAt: new Date(base.getTime() + 10 * 60_000),
      rejectedAt: null,
    }));

    mockPrisma.request.findMany.mockResolvedValue(completedList);
    mockPrisma.review.findMany.mockResolvedValue(
      Array.from({ length: 6 }, () => ({ rating: 5, wouldRecommend: true })),
    );
    mockPrisma.providerBadge.findMany.mockResolvedValue([
      { code: 'VERIFIED' },
      { code: 'IDENTITY_VERIFIED' },
      { code: 'BACKGROUND_CHECKED' },
      { code: 'TOP_PROVIDER' },
      { code: 'FAST_RESPONDER' },
      { code: 'EXPERIENCED' },
      { code: 'HIGHLY_RECOMMENDED' },
      { code: 'TRUSTED_FAVORITE' },
    ]);

    const result = await service.recalculateAndSyncBadges('prov-1');

    expect(result.total).toBe(8);
    expect(mockPrisma.providerBadge.upsert).toHaveBeenCalledTimes(8);
  });
});
