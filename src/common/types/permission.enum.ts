import { Role } from '../../generated/prisma/client.js';

export enum Permission {
  MANAGE_USERS = 'MANAGE_USERS',
  MANAGE_PROVIDERS = 'MANAGE_PROVIDERS',
  MANAGE_CATEGORIES = 'MANAGE_CATEGORIES',
  MANAGE_DISPUTES = 'MANAGE_DISPUTES',
  MANAGE_COUPONS = 'MANAGE_COUPONS',
  MANAGE_VIRTUAL_CARDS = 'MANAGE_VIRTUAL_CARDS',
  MANAGE_REFUNDS = 'MANAGE_REFUNDS',
  MANAGE_WITHDRAWALS = 'MANAGE_WITHDRAWALS',
  VIEW_FINANCE = 'VIEW_FINANCE',
  EXPORT_FINANCE = 'EXPORT_FINANCE',
  VIEW_AUDIT_LOGS = 'VIEW_AUDIT_LOGS',
  MODERATE_CONTENT = 'MODERATE_CONTENT',
  MANAGE_ADMINS = 'MANAGE_ADMINS',
}

export const ALL_PERMISSIONS: Permission[] = Object.values(Permission);

/**
 * Matriz de permissões por nível administrativo (RBAC hierárquico)
 * - SUPER_ADMIN: acesso total incluindo gestão de outros administradores
 * - ADMIN: acesso administrativo completo operacional e financeiro
 * - SUPPORT: gestão de suporte (disputas, moderação, utilizadores, visualização de auditoria e cartões)
 * - FINANCIAL: contabilidade, relatórios/exportação financeira, reembolsos e saques
 */
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  [Role.SUPER_ADMIN]: [...ALL_PERMISSIONS],
  [Role.ADMIN]: [...ALL_PERMISSIONS],
  [Role.SUPPORT]: [
    Permission.MANAGE_USERS,
    Permission.MANAGE_PROVIDERS,
    Permission.MANAGE_DISPUTES,
    Permission.MODERATE_CONTENT,
    Permission.MANAGE_VIRTUAL_CARDS,
    Permission.VIEW_AUDIT_LOGS,
  ],
  [Role.FINANCIAL]: [
    Permission.VIEW_FINANCE,
    Permission.EXPORT_FINANCE,
    Permission.MANAGE_REFUNDS,
    Permission.MANAGE_WITHDRAWALS,
    Permission.VIEW_AUDIT_LOGS,
  ],
  [Role.CLIENT]: [],
  [Role.PROVIDER]: [],
};

export function roleHasPermission(role: Role, permission: Permission): boolean {
  const perms = ROLE_PERMISSIONS[role] || [];
  return perms.includes(permission);
}

export function isAdminStaffRole(role: Role): boolean {
  return (
    role === Role.SUPER_ADMIN ||
    role === Role.ADMIN ||
    role === Role.SUPPORT ||
    role === Role.FINANCIAL
  );
}
