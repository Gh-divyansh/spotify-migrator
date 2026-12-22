import {
  buildOperationIdempotencyKey,
  enqueueOperations,
  getOperationByIdempotencyKey,
  markOperationStatus,
  recordMigrationError,
  updateTaskProgress,
  type EntityType,
  type ErrorCategory,
  type OperationType,
  type PrismaClient,
} from '@spotify-migrator/database';
import {
  checkLibraryContains,
  chunkArray,
  LIBRARY_BATCH_SIZE,
  saveLibraryItems,
  SpotifyApiError,
  type SpotifyClient,
} from '@spotify-migrator/spotify';

export interface MigrateLibraryInput {
  prisma: PrismaClient;
  destinationClient: SpotifyClient;
  jobId: string;
  taskId: string;
  snapshotId: string;
  shouldPause?: () => Promise<boolean>;
  verifyBeforeWrite?: boolean;
}

export interface MigrateLibraryResult {
  status: 'COMPLETED' | 'PAUSED' | 'FAILED';
  totalItems: number;
  succeededItems: number;
  skippedItems: number;
  failedItems: number;
  warnings: string[];
}

interface TransferCandidate {
  sourceEntityId: string;
  destinationEntityId: string;
  destinationUri: string;
}

interface SkippedCandidate {
  sourceEntityId: string;
  reason: string;
}

function mapError(error: unknown): {
  category: ErrorCategory;
  httpStatus: number | null;
  endpoint: string | null;
  retryable: boolean;
  message: string;
} {
  if (error instanceof SpotifyApiError) {
    return {
      category: error.category as ErrorCategory,
      httpStatus: error.status || null,
      endpoint: error.endpoint,
      retryable: error.retryable,
      message: error.message,
    };
  }
  return {
    category: 'INTERNAL',
    httpStatus: null,
    endpoint: null,
    retryable: false,
    message: error instanceof Error ? error.message : 'Unexpected library error',
  };
}

async function executeLibraryBatchMigration(options: {
  input: MigrateLibraryInput;
  operationType: OperationType;
  entityType: EntityType;
  toTransfer: TransferCandidate[];
  skipped: SkippedCandidate[];
}): Promise<MigrateLibraryResult> {
  const { input, operationType, entityType, toTransfer, skipped } = options;
  const { prisma, destinationClient, jobId, taskId } = input;
  const verifyBeforeWrite = input.verifyBeforeWrite ?? true;
  const warnings: string[] = [];

  await updateTaskProgress(prisma, taskId, {
    status: 'RUNNING',
    attempts: 1,
  });

  // Deduplicate destination URIs so we never send duplicates within a job.
  const seenUris = new Set<string>();
  const uniqueTransfer: TransferCandidate[] = [];
  for (const item of toTransfer) {
    if (seenUris.has(item.destinationUri)) {
      skipped.push({
        sourceEntityId: item.sourceEntityId,
        reason: 'Duplicate destination URI already queued',
      });
      continue;
    }
    seenUris.add(item.destinationUri);
    uniqueTransfer.push(item);
  }

  // Record skipped items idempotently.
  for (const skip of skipped) {
    const skipKey = buildOperationIdempotencyKey({
      jobId,
      operationType,
      entityType,
      sourceEntityId: `skip:${skip.sourceEntityId}`,
    });
    const [skipOp] = await enqueueOperations(prisma, [
      {
        jobId,
        taskId,
        idempotencyKey: skipKey,
        operationType,
        entityType,
        sourceEntityId: skip.sourceEntityId,
      },
    ]);
    if (skipOp && skipOp.status !== 'SKIPPED') {
      await markOperationStatus(prisma, skipOp.id, {
        status: 'SKIPPED',
        resultJson: JSON.stringify({ reason: skip.reason }),
      });
    }
  }

  const totalItems = uniqueTransfer.length + skipped.length;
  let succeededItems = 0;
  let failedItems = 0;
  let skippedItems = skipped.length;

  const batches = chunkArray(uniqueTransfer, LIBRARY_BATCH_SIZE);

  for (const [batchIndex, batch] of batches.entries()) {
    if (input.shouldPause && (await input.shouldPause())) {
      await updateTaskProgress(prisma, taskId, {
        status: 'PAUSED',
        batchCursor: String(batchIndex),
        processedItems: succeededItems + skippedItems + failedItems,
        succeededItems,
        skippedItems,
        failedItems,
      });
      return {
        status: 'PAUSED',
        totalItems,
        succeededItems,
        skippedItems,
        failedItems,
        warnings,
      };
    }

    const batchKey = buildOperationIdempotencyKey({
      jobId,
      operationType,
      entityType,
      sourceEntityId: `batch:${batchIndex}`,
      itemPosition: batchIndex,
    });

    const existingBatch = await getOperationByIdempotencyKey(prisma, batchKey);
    if (existingBatch?.status === 'SUCCEEDED') {
      succeededItems += batch.length;
      continue;
    }

    const [batchOp] = await enqueueOperations(prisma, [
      {
        jobId,
        taskId,
        idempotencyKey: batchKey,
        operationType,
        entityType,
        sourceEntityId: `batch:${batchIndex}`,
        batchIndex,
        itemPosition: batchIndex,
        payloadJson: JSON.stringify({
          uris: batch.map((item) => item.destinationUri),
        }),
      },
    ]);

    try {
      await markOperationStatus(prisma, batchOp!.id, {
        status: 'IN_PROGRESS',
        incrementAttempt: true,
      });

      let urisToSave = batch.map((item) => item.destinationUri);
      let preExistingCount = 0;

      if (verifyBeforeWrite && urisToSave.length > 0) {
        try {
          const contains = await checkLibraryContains(
            destinationClient,
            urisToSave,
          );
          if (contains.length === urisToSave.length) {
            const filtered = urisToSave.filter((_, idx) => !contains[idx]);
            preExistingCount = urisToSave.length - filtered.length;
            urisToSave = filtered;
          }
        } catch (checkError) {
          warnings.push(
            `Pre-write contains check skipped for ${entityType} batch ${batchIndex}: ${checkError instanceof Error ? checkError.message : 'unknown error'}`,
          );
        }
      }

      if (urisToSave.length > 0) {
        await saveLibraryItems(destinationClient, urisToSave);
      }

      await markOperationStatus(prisma, batchOp!.id, {
        status: 'SUCCEEDED',
        httpStatus: 200,
        resultJson: JSON.stringify({
          savedCount: urisToSave.length,
          alreadyPresentCount: preExistingCount,
        }),
      });

      succeededItems += urisToSave.length;
      skippedItems += preExistingCount;

      await updateTaskProgress(prisma, taskId, {
        batchCursor: String(batchIndex + 1),
        processedItems: succeededItems + skippedItems + failedItems,
        succeededItems,
        skippedItems,
        failedItems,
      });
    } catch (error) {
      const info = mapError(error);
      await markOperationStatus(prisma, batchOp!.id, {
        status: 'FAILED',
        httpStatus: info.httpStatus,
        resultJson: JSON.stringify({ error: info.message }),
      });
      await recordMigrationError(prisma, {
        jobId,
        taskId,
        operationId: batchOp!.id,
        category: info.category,
        httpStatus: info.httpStatus,
        endpoint: info.endpoint ?? 'PUT /me/library',
        message: info.message,
        retryable: info.retryable,
      });

      failedItems += batch.length;
      await updateTaskProgress(prisma, taskId, {
        status: 'FAILED',
        batchCursor: String(batchIndex),
        processedItems: succeededItems + skippedItems + failedItems,
        succeededItems,
        skippedItems,
        failedItems,
        lastError: info.message,
      });

      // Halt immediately on permanent auth/permission failures instead of hammering API.
      if (!info.retryable && (info.httpStatus === 401 || info.httpStatus === 403)) {
        return {
          status: 'FAILED',
          totalItems,
          succeededItems,
          skippedItems,
          failedItems,
          warnings,
        };
      }
    }
  }

  const finalStatus = failedItems > 0 ? 'FAILED' : 'COMPLETED';
  await updateTaskProgress(prisma, taskId, {
    status: finalStatus,
    batchCursor: String(batches.length),
    processedItems: succeededItems + skippedItems + failedItems,
    succeededItems,
    skippedItems,
    failedItems,
  });

  return {
    status: finalStatus,
    totalItems,
    succeededItems,
    skippedItems,
    failedItems,
    warnings,
  };
}

export async function migrateLikedTracks(
  input: MigrateLibraryInput,
): Promise<MigrateLibraryResult> {
  const savedItems = await input.prisma.savedTrackItem.findMany({
    where: { snapshotId: input.snapshotId },
    orderBy: { position: 'asc' },
    include: { trackSnapshot: true },
  });

  const matches = await input.prisma.trackMatch.findMany({
    where: { snapshotId: input.snapshotId },
  });
  const matchByTrackId = new Map(
    matches.map((match) => [match.sourceTrackSnapshotId, match]),
  );

  const toTransfer: TransferCandidate[] = [];
  const skipped: SkippedCandidate[] = [];

  for (const item of savedItems) {
    const track = item.trackSnapshot;
    const match = matchByTrackId.get(track.id);

    if (match?.status === 'ALREADY_EXISTS') {
      skipped.push({
        sourceEntityId: track.trackKey,
        reason: 'Already exists in destination Liked Songs',
      });
      continue;
    }

    const canSave =
      match &&
      (match.status === 'MATCHED' || match.status === 'APPROVED') &&
      Boolean(match.destinationTrackUri || match.destinationSpotifyTrackId);

    if (canSave) {
      const destinationEntityId =
        match.destinationSpotifyTrackId ??
        match.destinationTrackUri!.replace('spotify:track:', '');
      toTransfer.push({
        sourceEntityId: track.trackKey,
        destinationEntityId,
        destinationUri:
          match.destinationTrackUri ?? `spotify:track:${destinationEntityId}`,
      });
      continue;
    }

    skipped.push({
      sourceEntityId: track.trackKey,
      reason:
        match?.failureReason ??
        (match?.status === 'AMBIGUOUS'
          ? 'Ambiguous match awaiting manual review'
          : 'Track unmatched or unavailable'),
    });
  }

  return executeLibraryBatchMigration({
    input,
    operationType: 'SAVE_TRACK',
    entityType: 'TRACK',
    toTransfer,
    skipped,
  });
}

export async function migrateSavedAlbums(
  input: MigrateLibraryInput,
): Promise<MigrateLibraryResult> {
  const albums = await input.prisma.albumSnapshot.findMany({
    where: { snapshotId: input.snapshotId },
    orderBy: { createdAt: 'asc' },
  });

  const toTransfer: TransferCandidate[] = [];
  const skipped: SkippedCandidate[] = [];

  for (const album of albums) {
    if (album.matchStatus === 'ALREADY_EXISTS') {
      skipped.push({
        sourceEntityId: album.spotifyAlbumId,
        reason: 'Already exists in destination Saved Albums',
      });
      continue;
    }

    if (
      (album.matchStatus === 'MATCHED' || album.matchStatus === 'APPROVED') &&
      album.destinationAlbumId
    ) {
      toTransfer.push({
        sourceEntityId: album.spotifyAlbumId,
        destinationEntityId: album.destinationAlbumId,
        destinationUri: `spotify:album:${album.destinationAlbumId}`,
      });
      continue;
    }

    skipped.push({
      sourceEntityId: album.spotifyAlbumId,
      reason: `Album not transferred (${album.matchStatus})`,
    });
  }

  return executeLibraryBatchMigration({
    input,
    operationType: 'SAVE_ALBUM',
    entityType: 'ALBUM',
    toTransfer,
    skipped,
  });
}

export async function migrateFollowedArtists(
  input: MigrateLibraryInput,
): Promise<MigrateLibraryResult> {
  const artists = await input.prisma.artistSnapshot.findMany({
    where: { snapshotId: input.snapshotId },
    orderBy: { createdAt: 'asc' },
  });

  const toTransfer: TransferCandidate[] = [];
  const skipped: SkippedCandidate[] = [];

  for (const artist of artists) {
    if (artist.matchStatus === 'ALREADY_EXISTS') {
      skipped.push({
        sourceEntityId: artist.spotifyArtistId,
        reason: 'Already followed on destination account',
      });
      continue;
    }

    // Strictly conservative: never follow ambiguous or weak matches automatically.
    if (
      (artist.matchStatus === 'MATCHED' || artist.matchStatus === 'APPROVED') &&
      artist.destinationArtistId
    ) {
      toTransfer.push({
        sourceEntityId: artist.spotifyArtistId,
        destinationEntityId: artist.destinationArtistId,
        destinationUri: `spotify:artist:${artist.destinationArtistId}`,
      });
      continue;
    }

    skipped.push({
      sourceEntityId: artist.spotifyArtistId,
      reason: `Artist skipped conservatively (${artist.matchStatus})`,
    });
  }

  return executeLibraryBatchMigration({
    input,
    operationType: 'FOLLOW_ARTIST',
    entityType: 'ARTIST',
    toTransfer,
    skipped,
  });
}
