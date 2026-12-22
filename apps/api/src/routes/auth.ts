import type { AccountRole } from '@spotify-migrator/database';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { AuthServiceError, type AuthService } from '../services/auth.js';

const roleParamSchema = z
  .enum(['source', 'destination', 'SOURCE', 'DESTINATION'])
  .transform((val): AccountRole =>
    val.toUpperCase() === 'SOURCE' ? 'SOURCE' : 'DESTINATION',
  );

const connectQuerySchema = z.object({
  role: roleParamSchema,
  format: z.enum(['redirect', 'json']).optional().default('redirect'),
});

const callbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
  format: z.enum(['redirect', 'json']).optional(),
});

function wantsJsonResponse(request: FastifyRequest, format?: string): boolean {
  if (format === 'json') return true;
  if (format === 'redirect') return false;
  const accept = request.headers.accept ?? '';
  return accept.includes('application/json') && !accept.includes('text/html');
}

function redirectWithStatus(
  reply: FastifyReply,
  appBaseUrl: string,
  params: Record<string, string>,
): FastifyReply {
  const url = new URL('/accounts', appBaseUrl);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return reply.redirect(url.toString(), 302);
}

export function registerAuthRoutes(
  app: FastifyInstance,
  env: AppEnv,
  authService: AuthService,
): void {
  app.get('/auth/spotify/connect', async (request, reply) => {
    const parsed = connectQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_role',
        message: 'Query parameter "role" must be "source" or "destination".',
      });
    }

    try {
      const result = authService.startAuthorization(parsed.data.role);
      if (parsed.data.format === 'json') {
        return reply.status(200).send(result);
      }
      return reply.redirect(result.authorizationUrl, 302);
    } catch (error) {
      if (error instanceof AuthServiceError) {
        return reply.status(error.statusCode).send({
          error: error.code,
          message: error.message,
        });
      }
      throw error;
    }
  });

  app.get('/auth/spotify/callback', async (request, reply) => {
    const parsed = callbackQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_callback_query',
        message: 'Malformed Spotify OAuth callback parameters.',
      });
    }

    const preferJson = wantsJsonResponse(request, parsed.data.format);

    try {
      const account = await authService.completeCallback({
        code: parsed.data.code,
        state: parsed.data.state,
        error: parsed.data.error,
      });

      if (preferJson) {
        return reply.status(200).send({ account });
      }
      return redirectWithStatus(reply, env.APP_BASE_URL, {
        status: 'connected',
        role: account.role.toLowerCase(),
      });
    } catch (error) {
      if (error instanceof AuthServiceError) {
        if (preferJson) {
          return reply.status(error.statusCode).send({
            error: error.code,
            message: error.message,
          });
        }
        return redirectWithStatus(reply, env.APP_BASE_URL, {
          status: 'error',
          code: error.code,
        });
      }
      throw error;
    }
  });
}
