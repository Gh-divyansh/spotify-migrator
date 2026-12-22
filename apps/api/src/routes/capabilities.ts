import type { AccountRole } from '@spotify-migrator/database';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CapabilityService } from '../services/capabilities.js';

const roleSchema = z
  .enum(['source', 'destination', 'SOURCE', 'DESTINATION'])
  .transform((val): AccountRole =>
    val.toUpperCase() === 'SOURCE' ? 'SOURCE' : 'DESTINATION',
  );

const getCapabilitiesQuerySchema = z.object({
  role: roleSchema.optional(),
  refresh: z
    .enum(['true', 'false'])
    .optional()
    .transform((val) => val === 'true'),
});

const checkCapabilitiesBodySchema = z
  .object({
    role: roleSchema.optional(),
  })
  .optional();

export function registerCapabilityRoutes(
  app: FastifyInstance,
  capabilityService: CapabilityService,
): void {
  app.get('/capabilities', async (request, reply) => {
    const parsed = getCapabilitiesQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_query',
        message: 'Invalid query parameters for /capabilities.',
      });
    }

    const result = parsed.data.refresh
      ? await capabilityService.checkCapabilities(parsed.data.role)
      : await capabilityService.getCapabilities(parsed.data.role);

    return reply.status(200).send(result);
  });

  app.post('/capabilities/check', async (request, reply) => {
    const parsed = checkCapabilitiesBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_body',
        message: 'Invalid request body for /capabilities/check.',
      });
    }

    const result = await capabilityService.checkCapabilities(
      parsed.data?.role,
    );
    return reply.status(200).send(result);
  });
}
