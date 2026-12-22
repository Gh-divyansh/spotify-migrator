import { z } from 'zod';

const hex64Regex = /^[0-9a-fA-F]{64}$/;

const optionalNonEmpty = z
  .string()
  .optional()
  .transform((val) => {
    const trimmed = val?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_BASE_URL: z.url().default('http://localhost:3000'),
  API_BASE_URL: z.url().default('http://127.0.0.1:4000'),
  DATABASE_URL: z.string().min(1).default('file:../../../data/spotify-migrator.db'),
  SPOTIFY_CLIENT_ID: optionalNonEmpty,
  SPOTIFY_CLIENT_SECRET: optionalNonEmpty,
  SPOTIFY_REDIRECT_URI: z
    .url()
    .default('http://127.0.0.1:4000/auth/spotify/callback'),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed && trimmed.length > 0 ? trimmed : undefined;
    })
    .refine(
      (val) => val === undefined || hex64Regex.test(val),
      'TOKEN_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).',
    ),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}

export function isSpotifyConfigured(env: AppEnv): boolean {
  return Boolean(
    env.SPOTIFY_CLIENT_ID &&
      env.SPOTIFY_CLIENT_SECRET &&
      env.TOKEN_ENCRYPTION_KEY,
  );
}
