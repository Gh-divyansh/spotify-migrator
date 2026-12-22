-- CreateTable
CREATE TABLE "SpotifyAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "role" TEXT NOT NULL,
    "spotifyUserId" TEXT NOT NULL,
    "displayName" TEXT,
    "country" TEXT,
    "product" TEXT,
    "profileImageUrl" TEXT,
    "externalUrl" TEXT,
    "isConnected" BOOLEAN NOT NULL DEFAULT true,
    "lastVerifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "OAuthCredential" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "encryptedAccessToken" TEXT NOT NULL,
    "encryptedRefreshToken" TEXT,
    "tokenType" TEXT NOT NULL DEFAULT 'Bearer',
    "scope" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "encryptionAlgorithm" TEXT NOT NULL DEFAULT 'aes-256-gcm',
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "lastRefreshedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "OAuthCredential_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SpotifyAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LibrarySnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "roleSnapshot" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCANNING',
    "playlistCount" INTEGER NOT NULL DEFAULT 0,
    "likedTrackCount" INTEGER NOT NULL DEFAULT 0,
    "savedAlbumCount" INTEGER NOT NULL DEFAULT 0,
    "followedArtistCount" INTEGER NOT NULL DEFAULT 0,
    "exportPath" TEXT,
    "errorMessage" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LibrarySnapshot_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SpotifyAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PlaylistSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "snapshotId" TEXT NOT NULL,
    "spotifyPlaylistId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isPublic" BOOLEAN,
    "isCollaborative" BOOLEAN NOT NULL DEFAULT false,
    "ownerSpotifyId" TEXT,
    "ownerDisplayName" TEXT,
    "isOwnedByAccount" BOOLEAN NOT NULL DEFAULT true,
    "totalItems" INTEGER NOT NULL DEFAULT 0,
    "spotifySnapshotId" TEXT,
    "destinationPlaylistId" TEXT,
    "destinationUri" TEXT,
    "rawMetadataJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PlaylistSnapshot_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "LibrarySnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TrackSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "snapshotId" TEXT NOT NULL,
    "trackKey" TEXT NOT NULL,
    "spotifyTrackId" TEXT,
    "spotifyUri" TEXT,
    "isrc" TEXT,
    "title" TEXT NOT NULL,
    "artistNamesJson" TEXT NOT NULL,
    "primaryArtist" TEXT,
    "albumName" TEXT,
    "albumSpotifyId" TEXT,
    "durationMs" INTEGER,
    "explicit" BOOLEAN,
    "isLocal" BOOLEAN NOT NULL DEFAULT false,
    "isUnavailable" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TrackSnapshot_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "LibrarySnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PlaylistTrackItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "playlistSnapshotId" TEXT NOT NULL,
    "trackSnapshotId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "addedAt" DATETIME,
    "addedBySpotifyId" TEXT,
    "isLocal" BOOLEAN NOT NULL DEFAULT false,
    "isUnavailable" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlaylistTrackItem_playlistSnapshotId_fkey" FOREIGN KEY ("playlistSnapshotId") REFERENCES "PlaylistSnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PlaylistTrackItem_trackSnapshotId_fkey" FOREIGN KEY ("trackSnapshotId") REFERENCES "TrackSnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SavedTrackItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "snapshotId" TEXT NOT NULL,
    "trackSnapshotId" TEXT NOT NULL,
    "addedAt" DATETIME,
    "position" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SavedTrackItem_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "LibrarySnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SavedTrackItem_trackSnapshotId_fkey" FOREIGN KEY ("trackSnapshotId") REFERENCES "TrackSnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AlbumSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "snapshotId" TEXT NOT NULL,
    "spotifyAlbumId" TEXT NOT NULL,
    "spotifyUri" TEXT,
    "name" TEXT NOT NULL,
    "artistNamesJson" TEXT NOT NULL,
    "upc" TEXT,
    "releaseDate" TEXT,
    "totalTracks" INTEGER,
    "albumType" TEXT,
    "addedAt" DATETIME,
    "destinationAlbumId" TEXT,
    "matchStatus" TEXT NOT NULL DEFAULT 'UNMATCHED',
    "matchConfidence" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AlbumSnapshot_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "LibrarySnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ArtistSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "snapshotId" TEXT NOT NULL,
    "spotifyArtistId" TEXT NOT NULL,
    "spotifyUri" TEXT,
    "name" TEXT NOT NULL,
    "genresJson" TEXT,
    "imageUrl" TEXT,
    "destinationArtistId" TEXT,
    "matchStatus" TEXT NOT NULL DEFAULT 'UNMATCHED',
    "matchConfidence" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ArtistSnapshot_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "LibrarySnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TrackMatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "snapshotId" TEXT NOT NULL,
    "sourceTrackSnapshotId" TEXT NOT NULL,
    "sourceSpotifyTrackId" TEXT,
    "destinationSpotifyTrackId" TEXT,
    "destinationTrackUri" TEXT,
    "destinationTitle" TEXT,
    "destinationArtists" TEXT,
    "matchMethod" TEXT NOT NULL DEFAULT 'NONE',
    "confidenceScore" REAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'UNMATCHED',
    "failureReason" TEXT,
    "candidatesJson" TEXT,
    "reviewedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TrackMatch_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "LibrarySnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TrackMatch_sourceTrackSnapshotId_fkey" FOREIGN KEY ("sourceTrackSnapshotId") REFERENCES "TrackSnapshot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MigrationJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceAccountId" TEXT NOT NULL,
    "destinationAccountId" TEXT NOT NULL,
    "sourceSnapshotId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "currentStage" TEXT,
    "totalTasks" INTEGER NOT NULL DEFAULT 0,
    "completedTasks" INTEGER NOT NULL DEFAULT 0,
    "failedTasks" INTEGER NOT NULL DEFAULT 0,
    "skippedTasks" INTEGER NOT NULL DEFAULT 0,
    "workerId" TEXT,
    "heartbeatAt" DATETIME,
    "checkpointJson" TEXT,
    "startedAt" DATETIME,
    "pausedAt" DATETIME,
    "completedAt" DATETIME,
    "cancelledAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MigrationJob_sourceAccountId_fkey" FOREIGN KEY ("sourceAccountId") REFERENCES "SpotifyAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MigrationJob_destinationAccountId_fkey" FOREIGN KEY ("destinationAccountId") REFERENCES "SpotifyAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MigrationJob_sourceSnapshotId_fkey" FOREIGN KEY ("sourceSnapshotId") REFERENCES "LibrarySnapshot" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MigrationTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "referenceKey" TEXT NOT NULL DEFAULT '',
    "referenceId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "batchCursor" TEXT,
    "batchSize" INTEGER NOT NULL DEFAULT 40,
    "totalItems" INTEGER NOT NULL DEFAULT 0,
    "processedItems" INTEGER NOT NULL DEFAULT 0,
    "succeededItems" INTEGER NOT NULL DEFAULT 0,
    "failedItems" INTEGER NOT NULL DEFAULT 0,
    "skippedItems" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextRetryAt" DATETIME,
    "lastError" TEXT,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MigrationTask_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "MigrationJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MigrationOperation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "taskId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "operationType" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "sourceEntityId" TEXT NOT NULL,
    "destinationEntityId" TEXT,
    "destinationUri" TEXT,
    "batchIndex" INTEGER,
    "itemPosition" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" DATETIME,
    "nextRetryAt" DATETIME,
    "httpStatus" INTEGER,
    "payloadJson" TEXT,
    "resultJson" TEXT,
    "executedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MigrationOperation_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "MigrationJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MigrationOperation_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "MigrationTask" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MigrationError" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "taskId" TEXT,
    "operationId" TEXT,
    "category" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "httpStatus" INTEGER,
    "errorCode" TEXT,
    "endpoint" TEXT,
    "message" TEXT NOT NULL,
    "detailsJson" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "resolvedAt" DATETIME,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MigrationError_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "MigrationJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MigrationError_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "MigrationTask" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "MigrationError_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "MigrationOperation" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MigrationReport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "summaryJson" TEXT NOT NULL,
    "totalOperations" INTEGER NOT NULL DEFAULT 0,
    "succeededCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "missingTracksCount" INTEGER NOT NULL DEFAULT 0,
    "ambiguousMatchesCount" INTEGER NOT NULL DEFAULT 0,
    "unmatchedAlbumsCount" INTEGER NOT NULL DEFAULT 0,
    "unmatchedArtistsCount" INTEGER NOT NULL DEFAULT 0,
    "duplicatesDetectedCount" INTEGER NOT NULL DEFAULT 0,
    "verificationStatus" TEXT NOT NULL DEFAULT 'NOT_VERIFIED',
    "jsonExportPath" TEXT,
    "csvExportPath" TEXT,
    "generatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MigrationReport_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "MigrationJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ApiCapability" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT,
    "accountRole" TEXT NOT NULL,
    "capabilityKey" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "httpMethod" TEXT NOT NULL,
    "requiredScope" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NOT_YET_TESTED',
    "httpStatus" INTEGER,
    "details" TEXT,
    "testedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ApiCapability_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SpotifyAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SpotifyAccount_role_key" ON "SpotifyAccount"("role");

-- CreateIndex
CREATE UNIQUE INDEX "SpotifyAccount_spotifyUserId_key" ON "SpotifyAccount"("spotifyUserId");

-- CreateIndex
CREATE INDEX "SpotifyAccount_isConnected_idx" ON "SpotifyAccount"("isConnected");

-- CreateIndex
CREATE UNIQUE INDEX "OAuthCredential_accountId_key" ON "OAuthCredential"("accountId");

-- CreateIndex
CREATE INDEX "OAuthCredential_expiresAt_idx" ON "OAuthCredential"("expiresAt");

-- CreateIndex
CREATE INDEX "LibrarySnapshot_accountId_createdAt_idx" ON "LibrarySnapshot"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "LibrarySnapshot_status_idx" ON "LibrarySnapshot"("status");

-- CreateIndex
CREATE INDEX "PlaylistSnapshot_snapshotId_idx" ON "PlaylistSnapshot"("snapshotId");

-- CreateIndex
CREATE INDEX "PlaylistSnapshot_destinationPlaylistId_idx" ON "PlaylistSnapshot"("destinationPlaylistId");

-- CreateIndex
CREATE UNIQUE INDEX "PlaylistSnapshot_snapshotId_spotifyPlaylistId_key" ON "PlaylistSnapshot"("snapshotId", "spotifyPlaylistId");

-- CreateIndex
CREATE INDEX "TrackSnapshot_snapshotId_spotifyTrackId_idx" ON "TrackSnapshot"("snapshotId", "spotifyTrackId");

-- CreateIndex
CREATE INDEX "TrackSnapshot_snapshotId_isrc_idx" ON "TrackSnapshot"("snapshotId", "isrc");

-- CreateIndex
CREATE UNIQUE INDEX "TrackSnapshot_snapshotId_trackKey_key" ON "TrackSnapshot"("snapshotId", "trackKey");

-- CreateIndex
CREATE INDEX "PlaylistTrackItem_trackSnapshotId_idx" ON "PlaylistTrackItem"("trackSnapshotId");

-- CreateIndex
CREATE UNIQUE INDEX "PlaylistTrackItem_playlistSnapshotId_position_key" ON "PlaylistTrackItem"("playlistSnapshotId", "position");

-- CreateIndex
CREATE INDEX "SavedTrackItem_snapshotId_position_idx" ON "SavedTrackItem"("snapshotId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "SavedTrackItem_snapshotId_trackSnapshotId_key" ON "SavedTrackItem"("snapshotId", "trackSnapshotId");

-- CreateIndex
CREATE INDEX "AlbumSnapshot_snapshotId_matchStatus_idx" ON "AlbumSnapshot"("snapshotId", "matchStatus");

-- CreateIndex
CREATE INDEX "AlbumSnapshot_upc_idx" ON "AlbumSnapshot"("upc");

-- CreateIndex
CREATE UNIQUE INDEX "AlbumSnapshot_snapshotId_spotifyAlbumId_key" ON "AlbumSnapshot"("snapshotId", "spotifyAlbumId");

-- CreateIndex
CREATE INDEX "ArtistSnapshot_snapshotId_matchStatus_idx" ON "ArtistSnapshot"("snapshotId", "matchStatus");

-- CreateIndex
CREATE INDEX "ArtistSnapshot_name_idx" ON "ArtistSnapshot"("name");

-- CreateIndex
CREATE UNIQUE INDEX "ArtistSnapshot_snapshotId_spotifyArtistId_key" ON "ArtistSnapshot"("snapshotId", "spotifyArtistId");

-- CreateIndex
CREATE INDEX "TrackMatch_snapshotId_status_idx" ON "TrackMatch"("snapshotId", "status");

-- CreateIndex
CREATE INDEX "TrackMatch_destinationSpotifyTrackId_idx" ON "TrackMatch"("destinationSpotifyTrackId");

-- CreateIndex
CREATE UNIQUE INDEX "TrackMatch_snapshotId_sourceTrackSnapshotId_key" ON "TrackMatch"("snapshotId", "sourceTrackSnapshotId");

-- CreateIndex
CREATE INDEX "MigrationJob_status_idx" ON "MigrationJob"("status");

-- CreateIndex
CREATE INDEX "MigrationJob_destinationAccountId_status_idx" ON "MigrationJob"("destinationAccountId", "status");

-- CreateIndex
CREATE INDEX "MigrationJob_sourceAccountId_createdAt_idx" ON "MigrationJob"("sourceAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "MigrationJob_createdAt_idx" ON "MigrationJob"("createdAt");

-- CreateIndex
CREATE INDEX "MigrationTask_jobId_status_sortOrder_idx" ON "MigrationTask"("jobId", "status", "sortOrder");

-- CreateIndex
CREATE INDEX "MigrationTask_status_nextRetryAt_idx" ON "MigrationTask"("status", "nextRetryAt");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationTask_jobId_type_referenceKey_key" ON "MigrationTask"("jobId", "type", "referenceKey");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationOperation_idempotencyKey_key" ON "MigrationOperation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "MigrationOperation_jobId_status_idx" ON "MigrationOperation"("jobId", "status");

-- CreateIndex
CREATE INDEX "MigrationOperation_taskId_status_idx" ON "MigrationOperation"("taskId", "status");

-- CreateIndex
CREATE INDEX "MigrationOperation_entityType_sourceEntityId_idx" ON "MigrationOperation"("entityType", "sourceEntityId");

-- CreateIndex
CREATE INDEX "MigrationOperation_status_nextRetryAt_idx" ON "MigrationOperation"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "MigrationError_jobId_category_idx" ON "MigrationError"("jobId", "category");

-- CreateIndex
CREATE INDEX "MigrationError_operationId_idx" ON "MigrationError"("operationId");

-- CreateIndex
CREATE INDEX "MigrationError_taskId_idx" ON "MigrationError"("taskId");

-- CreateIndex
CREATE INDEX "MigrationError_resolved_occurredAt_idx" ON "MigrationError"("resolved", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationReport_jobId_key" ON "MigrationReport"("jobId");

-- CreateIndex
CREATE INDEX "ApiCapability_accountId_idx" ON "ApiCapability"("accountId");

-- CreateIndex
CREATE INDEX "ApiCapability_status_idx" ON "ApiCapability"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ApiCapability_accountRole_capabilityKey_key" ON "ApiCapability"("accountRole", "capabilityKey");
