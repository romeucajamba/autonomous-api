import { describe, it, expect } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './rbac.guard.js';
import { Role } from '../../generated/prisma/client.js';
import { Permission } from '../types/permission.enum.js';

function createContext(role: Role, rolesMeta?: Role[], permsMeta?: Permission[]) {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === 'roles') return rolesMeta;
      if (key === 'permissions') return permsMeta;
      return undefined;
    },
  } as unknown as Reflector;

  const guard = new RolesGuard(reflector);
  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user: { sub: 'u-1', role } }),
    }),
  } as any;

  return { guard, ctx };
}

describe('RolesGuard (RBAC por nível administrativo)', () => {
  it('deve conceder acesso total ao SUPER_ADMIN mesmo em rotas exclusivas ADMIN/FINANCIAL', () => {
    const { guard, ctx } = createContext(
      Role.SUPER_ADMIN,
      [Role.ADMIN],
      [Permission.MANAGE_ADMINS, Permission.EXPORT_FINANCE],
    );
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('deve permitir SUPPORT gerir disputas mas bloquear exportação financeira', () => {
    const allow = createContext(
      Role.SUPPORT,
      [Role.ADMIN, Role.SUPPORT],
      [Permission.MANAGE_DISPUTES],
    );
    expect(allow.guard.canActivate(allow.ctx)).toBe(true);

    const deny = createContext(
      Role.SUPPORT,
      [Role.ADMIN, Role.SUPPORT, Role.FINANCIAL],
      [Permission.EXPORT_FINANCE],
    );
    expect(() => deny.guard.canActivate(deny.ctx)).toThrow(ForbiddenException);
  });

  it('deve permitir FINANCIAL exportar finanças e aprovar reembolsos mas bloquear gestão de admins', () => {
    const allow = createContext(
      Role.FINANCIAL,
      [Role.ADMIN, Role.FINANCIAL],
      [Permission.EXPORT_FINANCE, Permission.MANAGE_REFUNDS],
    );
    expect(allow.guard.canActivate(allow.ctx)).toBe(true);

    const deny = createContext(
      Role.FINANCIAL,
      [Role.ADMIN, Role.FINANCIAL],
      [Permission.MANAGE_ADMINS],
    );
    expect(() => deny.guard.canActivate(deny.ctx)).toThrow(ForbiddenException);
  });
});
