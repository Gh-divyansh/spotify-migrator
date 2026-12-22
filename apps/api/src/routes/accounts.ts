import type { AccountRole } from '@spotify-migrator/database';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthService } from '../services/auth.js';

const accountParamsSchema = z.object({
  role: z
    .enum(['source', 'destination', 'SOURCE', 'DESTINATION'])
    .transform((val): AccountRole =>
      val.toUpperCase() === 'SOURCE' ? 'SOURCE' : 'DESTINATION',
    ),
});

export function registerAccountRoutes(
  app: FastifyInstance,
  authService: AuthService,
): void {
  app.get('/accounts', async () => {
    const accounts = await authService.listConnectedAccounts();
    return { accounts };
  });

  app.delete('/accounts/:role', async (request, reply) => {
    const parsed = accountParamsSchema.safeParse(request.params);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_role',
        message: 'Route parameter "role" must be "source" or "destination".',
      });
    }

    const removed = await authService.disconnect(parsed.data.role);
    if (!removed) {
      return reply.status(404).send({
        error: 'account_not_found',
        message: `No ${parsed.data.role} account is currently stored.`,
      });
    }

    return reply.status(200).send({
      disconnected: true,
      role: parsed.data.role,
    });
  });
}
