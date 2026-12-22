import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AuthServiceError } from '../services/auth.js';
import {
  historyExportSchema,
  importListeningHistoryExport,
} from '../services/history-import.js';
import type { JobControlService } from '../services/jobs.js';
import type { MatcherService } from '../services/matcher.js';
import {
  buildReportCsv,
  type ReportService,
} from '../services/reports.js';
import type { ScannerService } from '../services/scanner.js';

const previewQuerySchema = z.object({
  snapshotId: z.string().min(1).optional(),
});

const jobQuerySchema = z.object({
  jobId: z.string().min(1).optional(),
});

const reportQuerySchema = z.object({
  jobId: z.string().min(1).optional(),
  verify: z
    .enum(['true', 'false'])
    .optional()
    .transform((val) => val === 'true'),
});

const jobActionBodySchema = z
  .object({
    jobId: z.string().min(1).optional(),
  })
  .optional();

const startBodySchema = z
  .object({
    snapshotId: z.string().min(1).optional(),
    includePlaylists: z.boolean().optional(),
    includeLikedTracks: z.boolean().optional(),
    includeSavedAlbums: z.boolean().optional(),
    includeFollowedArtists: z.boolean().optional(),
  })
  .optional();

const matchBodySchema = z
  .object({
    snapshotId: z.string().min(1).optional(),
    force: z.boolean().optional(),
  })
  .optional();

const matchesQuerySchema = z.object({
  snapshotId: z.string().min(1).optional(),
  status: z
    .enum([
      'MATCHED',
      'AMBIGUOUS',
      'UNMATCHED',
      'UNAVAILABLE',
      'APPROVED',
      'REJECTED',
      'ALREADY_EXISTS',
    ])
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const reviewParamsSchema = z.object({
  matchId: z.string().min(1),
});

const reviewBodySchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  destinationSpotifyTrackId: z.string().min(1).optional(),
  destinationTrackUri: z.string().min(1).optional(),
  destinationTitle: z.string().min(1).optional(),
  destinationArtists: z.string().min(1).optional(),
});

function handleAuthError(
  error: unknown,
  reply: { status: (code: number) => { send: (payload: unknown) => unknown } },
) {
  if (error instanceof AuthServiceError) {
    return reply.status(error.statusCode).send({
      error: error.code,
      message: error.message,
    });
  }
  throw error;
}

export function registerMigrationRoutes(
  app: FastifyInstance,
  options: {
    scannerService: ScannerService;
    matcherService: MatcherService;
    jobControlService: JobControlService;
    reportService: ReportService;
    reportsDir: string;
  },
): void {
  app.post('/migration/scan', async (_request, reply) => {
    try {
      const result = await options.scannerService.scanSourceAccount();
      return reply.status(200).send(result);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.get('/migration/snapshots/latest', async (_request, reply) => {
    const inventory = await options.scannerService.getLatestSourceInventory();
    if (!inventory) {
      return reply.status(404).send({
        error: 'snapshot_not_found',
        message: 'No completed SOURCE library snapshot exists yet.',
      });
    }
    return reply.status(200).send(inventory);
  });

  app.post('/migration/match', async (request, reply) => {
    const parsed = matchBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_body',
        message: 'Invalid body for /migration/match.',
      });
    }

    try {
      const result = await options.matcherService.runMatching({
        snapshotId: parsed.data?.snapshotId,
        force: parsed.data?.force,
      });
      return reply.status(200).send(result);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.get('/migration/preview', async (request, reply) => {
    const parsed = previewQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_query',
        message: 'Invalid query parameters for /migration/preview.',
      });
    }

    try {
      const preview = await options.matcherService.getPreview(
        parsed.data.snapshotId,
      );
      return reply.status(200).send(preview);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.get('/migration/matches', async (request, reply) => {
    const parsed = matchesQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_query',
        message: 'Invalid query parameters for /migration/matches.',
      });
    }

    try {
      const result = await options.matcherService.listMatches(
        parsed.data.snapshotId,
        {
          status: parsed.data.status,
          limit: parsed.data.limit,
          offset: parsed.data.offset,
        },
      );
      return reply.status(200).send(result);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.post('/migration/matches/:matchId/review', async (request, reply) => {
    const params = reviewParamsSchema.safeParse(request.params);
    const body = reviewBodySchema.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.status(400).send({
        error: 'invalid_review_request',
        message: 'Invalid match review parameters or body.',
      });
    }

    const updated = await options.matcherService.reviewMatch(
      params.data.matchId,
      body.data,
    );
    return reply.status(200).send({ match: updated });
  });

  app.post('/migration/start', async (request, reply) => {
    const parsed = startBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_body',
        message: 'Invalid body for /migration/start.',
      });
    }

    try {
      const result = await options.jobControlService.startMigration(
        parsed.data,
      );
      return reply.status(201).send(result);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.post('/migration/pause', async (request, reply) => {
    const parsed = jobActionBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_body',
        message: 'Invalid body for /migration/pause.',
      });
    }
    try {
      const result = await options.jobControlService.pauseMigration(
        parsed.data?.jobId,
      );
      return reply.status(200).send(result);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.post('/migration/resume', async (request, reply) => {
    const parsed = jobActionBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_body',
        message: 'Invalid body for /migration/resume.',
      });
    }
    try {
      const result = await options.jobControlService.resumeMigration(
        parsed.data?.jobId,
      );
      return reply.status(200).send(result);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.post('/migration/cancel', async (request, reply) => {
    const parsed = jobActionBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_body',
        message: 'Invalid body for /migration/cancel.',
      });
    }
    try {
      const result = await options.jobControlService.cancelMigration(
        parsed.data?.jobId,
      );
      return reply.status(200).send(result);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.get('/migration/status', async (request, reply) => {
    const parsed = jobQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_query',
        message: 'Invalid query parameters for /migration/status.',
      });
    }
    const result = await options.jobControlService.getStatus(
      parsed.data.jobId,
    );
    return reply.status(200).send(result);
  });

  app.get('/migration/report', async (request, reply) => {
    const parsed = reportQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_query',
        message: 'Invalid query parameters for /migration/report.',
      });
    }
    try {
      const report = await options.reportService.generateReport(
        parsed.data.jobId,
        { verifyDestination: parsed.data.verify },
      );
      return reply.status(200).send(report);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.get('/migration/export/json', async (request, reply) => {
    const parsed = reportQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_query',
        message: 'Invalid query parameters for /migration/export/json.',
      });
    }
    try {
      const report = await options.reportService.generateReport(
        parsed.data.jobId,
        { verifyDestination: parsed.data.verify },
      );
      return reply
        .header(
          'Content-Disposition',
          `attachment; filename="migration-report-${report.jobId}.json"`,
        )
        .header('Content-Type', 'application/json; charset=utf-8')
        .status(200)
        .send(report);
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.get('/migration/export/csv', async (request, reply) => {
    const parsed = reportQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_query',
        message: 'Invalid query parameters for /migration/export/csv.',
      });
    }
    try {
      const report = await options.reportService.generateReport(
        parsed.data.jobId,
        { verifyDestination: parsed.data.verify },
      );
      return reply
        .header(
          'Content-Disposition',
          `attachment; filename="migration-report-${report.jobId}.csv"`,
        )
        .header('Content-Type', 'text/csv; charset=utf-8')
        .status(200)
        .send(buildReportCsv(report));
    } catch (error) {
      return handleAuthError(error, reply);
    }
  });

  app.post('/history/import', async (request, reply) => {
    const parsed = historyExportSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'invalid_history_export',
        message:
          'Body must contain "entries" matching Spotify StreamingHistory or Extended Streaming History JSON.',
      });
    }

    const report = importListeningHistoryExport(
      options.reportsDir,
      parsed.data,
    );
    return reply.status(200).send(report);
  });
}
