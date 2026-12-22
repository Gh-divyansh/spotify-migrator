import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import type { PrismaClient } from '@spotify-migrator/database';
import type { FetchLike } from '@spotify-migrator/spotify';
import type { AppEnv } from './config/env.js';
import { registerAccountRoutes } from './routes/accounts.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCapabilityRoutes } from './routes/capabilities.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerMigrationRoutes } from './routes/migration.js';
import { AuthService } from './services/auth.js';
import { CapabilityService } from './services/capabilities.js';
import { JobControlService } from './services/jobs.js';
import { MatcherService } from './services/matcher.js';
import { ReportService } from './services/reports.js';
import { ScannerService } from './services/scanner.js';

const appDir = path.dirname(fileURLToPath(import.meta.url));
const defaultExportsDir = path.resolve(appDir, '../../../exports');
const defaultReportsDir = path.resolve(appDir, '../../../reports');

export interface BuildAppOptions {
  prisma?: PrismaClient;
  authService?: AuthService;
  fetchFn?: FetchLike;
  exportsDir?: string;
  reportsDir?: string;
}

export async function buildApp(
  env: AppEnv,
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      env.NODE_ENV === 'test'
        ? false
        : {
            level: 'info',
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
            ],
          },
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  const allowedOrigin = new URL(env.APP_BASE_URL).origin;
  await app.register(cors, {
    origin: (origin, callback) => {
      callback(null, !origin || origin === allowedOrigin);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  registerHealthRoutes(app, env);

  const authService =
    options.authService ??
    (options.prisma
      ? new AuthService({
          env,
          prisma: options.prisma,
          fetchFn: options.fetchFn,
        })
      : undefined);

  if (authService) {
    registerAuthRoutes(app, env, authService);
    registerAccountRoutes(app, authService);

    if (options.prisma) {
      const capabilityService = new CapabilityService({
        prisma: options.prisma,
        authService,
      });
      registerCapabilityRoutes(app, capabilityService);

      const scannerService = new ScannerService({
        prisma: options.prisma,
        authService,
        exportsDir: options.exportsDir ?? defaultExportsDir,
      });
      const matcherService = new MatcherService({
        prisma: options.prisma,
        authService,
      });
      const reportsDir = options.reportsDir ?? defaultReportsDir;
      const jobControlService = new JobControlService(options.prisma);
      const reportService = new ReportService({
        prisma: options.prisma,
        authService,
        reportsDir,
      });
      registerMigrationRoutes(app, {
        scannerService,
        matcherService,
        jobControlService,
        reportService,
        reportsDir,
      });
    }
  }

  return app;
}
