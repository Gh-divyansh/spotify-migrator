import {
  buildOperationIdempotencyKey,
  enqueueOperations,
  getOperationByIdempotencyKey,
  markOperationStatus,
  recordMigrationError,
  updateTaskProgress,
  type ErrorCategory,
  type PrismaClient,
} from '@spotify-migrator/database';
import {
  addItemsToPlaylist,
  chunkArray,
  createPlaylist,
  PLAYLIST_ADD_ITEMS_BATCH_SIZE,
  SpotifyApiError,
  type SpotifyClient,
} from '@spotify-migrator/spotify';

export interface MigratePlaylistInput {
  prisma: PrismaClient;
  destinationClient: SpotifyClient;
  jobId: string;
  taskId: string;
  playlistSnapshotId: string;
  shouldPause?: () => Promise<boolean>;
}

export interface MigratePlaylistResult {
  playlistSnapshotId: string;
  destinationPlaylistId: string | null;
  destinationUri: string | null;
  status: 'COMPLETED' | 'PAUSED' | 'FAILED';
  totalItems: number;
  addedItems: number;
  skippedItems: number;
  failedItems: number;
  warnings: string[];
}

function mapErrorCategory(error: unknown): {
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
    message: error instanceof Error ? error.message : 'Unexpected playlist error',
  };
}

export async function migratePlaylist(
  input: MigratePlaylistInput,
): Promise<MigratePlaylistResult> {
  const { prisma, destinationClient, jobId, taskId, playlistSnapshotId } = input;
  const warnings: string[] = [];

  const playlist = await prisma.playlistSnapshot.findUnique({
    where: { id: playlistSnapshotId },
    include: {
      items: {
        orderBy: { position: 'asc' },
        include: {
          trackSnapshot: true,
        },
      },
    },
  });

  if (!playlist) {
    throw new Error(`PlaylistSnapshot not found: ${playlistSnapshotId}`);
  }

  // Filter trackMatches to this playlist's snapshotId (defense in depth).
  const orderedMatches = await prisma.trackMatch.findMany({
    where: { snapshotId: playlist.snapshotId },
    select: {
      sourceTrackSnapshotId: true,
      status: true,
      destinationSpotifyTrackId: true,
      destinationTrackUri: true,
      failureReason: true,
    },
  });
  const matchByTrackId = new Map(
    orderedMatches.map((match) => [match.sourceTrackSnapshotId, match]),
  );

  await updateTaskProgress(prisma, taskId, {
    status: 'RUNNING',
    attempts: 1,
  });

  // 1. Resolve or create destination playlist idempotently.
  const createOpKey = buildOperationIdempotencyKey({
    jobId,
    operationType: 'CREATE_PLAYLIST',
    entityType: 'PLAYLIST',
    sourceEntityId: playlist.spotifyPlaylistId,
  });

  const [createOp] = await enqueueOperations(prisma, [
    {
      jobId,
      taskId,
      idempotencyKey: createOpKey,
      operationType: 'CREATE_PLAYLIST',
      entityType: 'PLAYLIST',
      sourceEntityId: playlist.spotifyPlaylistId,
      payloadJson: JSON.stringify({
        name: playlist.name,
        isPublic: playlist.isPublic,
        isCollaborative: playlist.isCollaborative,
      }),
    },
  ]);

  let destinationPlaylistId = playlist.destinationPlaylistId;
  let destinationUri = playlist.destinationUri;

  if (!destinationPlaylistId && createOp?.status === 'SUCCEEDED' && createOp.destinationEntityId) {
    destinationPlaylistId = createOp.destinationEntityId;
    destinationUri = createOp.destinationUri;
  }

  if (playlist.isCollaborative) {
    warnings.push(
      `Playlist "${playlist.name}" was collaborative on SOURCE. Collaborative state cannot be automatically reproduced on DESTINATION; created as a private playlist.`,
    );
  }

  if (!destinationPlaylistId) {
    try {
      await markOperationStatus(prisma, createOp!.id, {
        status: 'IN_PROGRESS',
        incrementAttempt: true,
      });

      const created = await createPlaylist(destinationClient, {
        name: playlist.name,
        description: playlist.description,
        // Never request collaborative=true automatically (limitation reported honestly).
        isPublic: playlist.isCollaborative ? false : (playlist.isPublic ?? false),
        collaborative: false,
      });

      destinationPlaylistId = created.id;
      destinationUri = created.uri;

      await prisma.playlistSnapshot.update({
        where: { id: playlist.id },
        data: {
          destinationPlaylistId,
          destinationUri,
        },
      });

      await markOperationStatus(prisma, createOp!.id, {
        status: 'SUCCEEDED',
        destinationEntityId: destinationPlaylistId,
        destinationUri,
        httpStatus: 201,
        resultJson:
          warnings.length > 0 ? JSON.stringify({ warnings }) : null,
      });
    } catch (error) {
      const info = mapErrorCategory(error);
      await markOperationStatus(prisma, createOp!.id, {
        status: 'FAILED',
        httpStatus: info.httpStatus,
        resultJson: JSON.stringify({ error: info.message }),
      });
      await recordMigrationError(prisma, {
        jobId,
        taskId,
        operationId: createOp!.id,
        category: info.category,
        httpStatus: info.httpStatus,
        endpoint: info.endpoint ?? 'POST /me/playlists',
        message: info.message,
        retryable: info.retryable,
      });
      await updateTaskProgress(prisma, taskId, {
        status: 'FAILED',
        lastError: info.message,
      });

      return {
        playlistSnapshotId: playlist.id,
        destinationPlaylistId: null,
        destinationUri: null,
        status: 'FAILED',
        totalItems: playlist.items.length,
        addedItems: 0,
        skippedItems: 0,
        failedItems: playlist.items.length,
        warnings,
      };
    }
  }

  // 2. Partition items into ordered transferable URIs (preserving duplicates) and skipped items.
  const transferableUris: string[] = [];
  let skippedItems = 0;

  for (const item of playlist.items) {
    const track = item.trackSnapshot;
    const match = matchByTrackId.get(track.id);

    const canTransfer =
      match &&
      (match.status === 'MATCHED' ||
        match.status === 'APPROVED' ||
        match.status === 'ALREADY_EXISTS') &&
      Boolean(match.destinationTrackUri || match.destinationSpotifyTrackId);

    if (canTransfer) {
      const uri =
        match.destinationTrackUri ??
        `spotify:track:${match.destinationSpotifyTrackId!}`;
      transferableUris.push(uri);
      continue;
    }

    skippedItems += 1;
    const skipKey = buildOperationIdempotencyKey({
      jobId,
      operationType: 'ADD_PLAYLIST_ITEMS',
      entityType: 'TRACK',
      sourceEntityId: `${playlist.spotifyPlaylistId}:${track.trackKey}`,
      itemPosition: item.position,
    });
    const [skipOp] = await enqueueOperations(prisma, [
      {
        jobId,
        taskId,
        idempotencyKey: skipKey,
        operationType: 'ADD_PLAYLIST_ITEMS',
        entityType: 'TRACK',
        sourceEntityId: `${playlist.spotifyPlaylistId}:${track.trackKey}`,
        itemPosition: item.position,
      },
    ]);
    if (skipOp && skipOp.status !== 'SKIPPED') {
      await markOperationStatus(prisma, skipOp.id, {
        status: 'SKIPPED',
        resultJson: JSON.stringify({
          reason:
            match?.failureReason ??
            (match?.status === 'AMBIGUOUS'
              ? 'Ambiguous match awaiting manual review'
              : 'Track unmatched or unavailable'),
        }),
      });
    }
  }

  // 3. Add transferable URIs in strict order, batches of max 100.
  const batches = chunkArray(transferableUris, PLAYLIST_ADD_ITEMS_BATCH_SIZE);
  let addedItems = 0;

  for (const [batchIndex, batchUris] of batches.entries()) {
    if (input.shouldPause && (await input.shouldPause())) {
      await updateTaskProgress(prisma, taskId, {
        status: 'PAUSED',
        batchCursor: String(batchIndex),
        processedItems: addedItems + skippedItems,
        succeededItems: addedItems,
        skippedItems,
      });
      return {
        playlistSnapshotId: playlist.id,
        destinationPlaylistId,
        destinationUri,
        status: 'PAUSED',
        totalItems: playlist.items.length,
        addedItems,
        skippedItems,
        failedItems: 0,
        warnings,
      };
    }

    const batchOpKey = buildOperationIdempotencyKey({
      jobId,
      operationType: 'ADD_PLAYLIST_ITEMS',
      entityType: 'PLAYLIST',
      sourceEntityId: playlist.spotifyPlaylistId,
      itemPosition: batchIndex,
    });

    const existingBatch = await getOperationByIdempotencyKey(prisma, batchOpKey);
    if (existingBatch?.status === 'SUCCEEDED') {
      addedItems += batchUris.length;
      continue;
    }

    const [batchOp] = await enqueueOperations(prisma, [
      {
        jobId,
        taskId,
        idempotencyKey: batchOpKey,
        operationType: 'ADD_PLAYLIST_ITEMS',
        entityType: 'PLAYLIST',
        sourceEntityId: playlist.spotifyPlaylistId,
        destinationEntityId: destinationPlaylistId,
        destinationUri,
        batchIndex,
        itemPosition: batchIndex,
        payloadJson: JSON.stringify({ count: batchUris.length }),
      },
    ]);

    try {
      await markOperationStatus(prisma, batchOp!.id, {
        status: 'IN_PROGRESS',
        incrementAttempt: true,
      });

      const res = await addItemsToPlaylist(
        destinationClient,
        destinationPlaylistId,
        batchUris,
      );

      await markOperationStatus(prisma, batchOp!.id, {
        status: 'SUCCEEDED',
        destinationEntityId: destinationPlaylistId,
        destinationUri,
        httpStatus: 201,
        resultJson: JSON.stringify({
          snapshot_id: res.snapshot_id ?? null,
          addedCount: batchUris.length,
        }),
      });

      addedItems += batchUris.length;
      await updateTaskProgress(prisma, taskId, {
        batchCursor: String(batchIndex + 1),
        processedItems: addedItems + skippedItems,
        succeededItems: addedItems,
        skippedItems,
      });
    } catch (error) {
      const info = mapErrorCategory(error);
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
        endpoint:
          info.endpoint ??
          `POST /playlists/${destinationPlaylistId}/items`,
        message: info.message,
        retryable: info.retryable,
      });

      const remainingFailed = transferableUris.length - addedItems;
      await updateTaskProgress(prisma, taskId, {
        status: 'FAILED',
        batchCursor: String(batchIndex),
        processedItems: addedItems + skippedItems,
        succeededItems: addedItems,
        skippedItems,
        failedItems: remainingFailed,
        lastError: info.message,
      });

      // Stop before subsequent batches so original track ordering is never corrupted.
      return {
        playlistSnapshotId: playlist.id,
        destinationPlaylistId,
        destinationUri,
        status: 'FAILED',
        totalItems: playlist.items.length,
        addedItems,
        skippedItems,
        failedItems: remainingFailed,
        warnings,
      };
    }
  }

  await updateTaskProgress(prisma, taskId, {
    status: 'COMPLETED',
    batchCursor: String(batches.length),
    processedItems: addedItems + skippedItems,
    succeededItems: addedItems,
    skippedItems,
    failedItems: 0,
  });

  return {
    playlistSnapshotId: playlist.id,
    destinationPlaylistId,
    destinationUri,
    status: 'COMPLETED',
    totalItems: playlist.items.length,
    addedItems,
    skippedItems,
    failedItems: 0,
    warnings,
  };
}
