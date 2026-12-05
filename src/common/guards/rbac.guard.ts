import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import { PERMISSIONS_KEY } from '../decorators/require-permission.decorator.js';
import {
  Permission,
  roleHasPermission,
} from '../types/permission.enum.js';
import { Role } from '../../generated/prisma/client.js';
import { JwtPayload } from '../types/jwt-payload.type.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const requiredPermissions = this.reflector.getAllAndOverride<Permission[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (
      (!requiredRoles || requiredRoles.length === 0) &&
      (!requiredPermissions || requiredPermissions.length === 0)
    ) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest<{ user?: JwtPayload }>();

    if (!user || !user.role) {
      throw new ForbiddenException('Acesso negado: utilizador sem permissões atribuídas.');
    }

    // SUPER_ADMIN tem acesso hierárquico completo a qualquer rota protegida por @Roles/@RequirePermission
    if (user.role === Role.SUPER_ADMIN) {
      return true;
    }

    if (requiredRoles && requiredRoles.length > 0) {
      const hasRole = requiredRoles.includes(user.role);
      if (!hasRole) {
        throw new ForbiddenException(
          `Acesso negado: a sua função (${user.role}) não tem permissão para aceder a este recurso.`,
        );
      }
    }

    if (requiredPermissions && requiredPermissions.length > 0) {
      const hasAllPermissions = requiredPermissions.every((perm) =>
        roleHasPermission(user.role, perm),
      );
      if (!hasAllPermissions) {
        throw new ForbiddenException(
          `Acesso negado: nível administrativo (${user.role}) sem permissão suficiente (${requiredPermissions.join(', ')}).`,
        );
      }
    }

    return true;
  }
}
