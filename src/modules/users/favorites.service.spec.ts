import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FavoritesService } from './favorites.service.js';
import { Role } from '../../generated/prisma/client.js';

describe('FavoritesService (Algoritmo de Prestadores Mais Contactados)', () => {
  let service: FavoritesService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findProfileByUserId: vi.fn(),
      findProviderByIdOrUserId: vi.fn(),
      getClientInteractionSignals: vi.fn(),
      findExistingFavorites: vi.fn().mockResolvedValue([]),
      upsertFavorite: vi.fn().mockImplementation(async (p: any) => ({ id: 'fav-1', ...p })),
      removeFavorite: vi.fn().mockResolvedValue(true),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new FavoritesService(mockRepo, mockAudit);
  });

  it('deve marcar automaticamente como favorito um prestador contactado frequentemente com bom histórico', async () => {
    mockRepo.getClientInteractionSignals.mockResolvedValue({
      requests: [
        {
          providerId: 'prov-1',
          status: 'completed',
          createdAt: new Date('2026-11-01'),
          provider: { id: 'prov-1', role: 'professional', approvalStatus: 'approved', user: { status: 'ACTIVE' } },
        },
        {
          providerId: 'prov-1',
          status: 'completed',
          createdAt: new Date('2026-11-15'),
          provider: { id: 'prov-1', role: 'professional', approvalStatus: 'approved', user: { status: 'ACTIVE' } },
        },
        {
          providerId: 'prov-2',
          status: 'pending',
          createdAt: new Date('2026-11-10'),
          provider: { id: 'prov-2', role: 'professional', approvalStatus: 'approved', user: { status: 'ACTIVE' } },
        },
      ],
      chatRooms: [
        { providerId: 'prov-1', updatedAt: new Date('2026-11-16'), _count: { messages: 12 } },
      ],
      reviews: [
        { providerId: 'prov-1', rating: 5, wouldRecommend: true, inappropriateBehavior: false, createdAt: new Date() },
      ],
    });

    const result = await service.syncFrequentContactFavorites({
      sub: 'usr-1',
      email: 'cli@t.ao',
      role: Role.CLIENT,
      profileId: 'prof-cli-1',
    });

    expect(result.analyzedProviders).toBe(2);
    expect(result.autoFavoritedCount).toBe(1);
    expect(result.ranking[0].providerId).toBe('prov-1');
    expect(result.ranking[0].qualifiesAsAutoFavorite).toBe(true);
    expect(mockRepo.upsertFavorite).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: 'prof-cli-1',
        providerId: 'prov-1',
        isAutoDetected: true,
      }),
    );
  });

  it('NÃO deve marcar automaticamente prestador com avaliação negativa ou conduta imprópria', async () => {
    mockRepo.getClientInteractionSignals.mockResolvedValue({
      requests: [
        {
          providerId: 'prov-bad',
          status: 'completed',
          createdAt: new Date(),
          provider: { id: 'prov-bad', role: 'professional', approvalStatus: 'approved', user: { status: 'ACTIVE' } },
        },
        {
          providerId: 'prov-bad',
          status: 'completed',
          createdAt: new Date(),
          provider: { id: 'prov-bad', role: 'professional', approvalStatus: 'approved', user: { status: 'ACTIVE' } },
        },
      ],
      chatRooms: [],
      reviews: [
        { providerId: 'prov-bad', rating: 1, wouldRecommend: false, inappropriateBehavior: true, createdAt: new Date() },
      ],
    });

    const result = await service.syncFrequentContactFavorites({
      sub: 'usr-1',
      email: 'cli@t.ao',
      role: Role.CLIENT,
      profileId: 'prof-cli-1',
    });

    expect(result.autoFavoritedCount).toBe(0);
    expect(result.ranking[0].excludedByNegativeReview).toBe(true);
    expect(mockRepo.upsertFavorite).not.toHaveBeenCalled();
  });
});
