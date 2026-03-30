import {
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type { ApiEnv } from "../../../../packages/shared/src/env.js";

export interface SpacesConfig {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  uploadUrlTtlSeconds: number;
}

export interface PresignedUpload {
  uploadUrl: string;
  headers: Record<string, string>;
  expiresInSeconds: number;
}

export interface SpacesObjectHead {
  etag: string | null;
  contentType: string | null;
  sizeBytes: number | null;
}

export interface ListedSpacesObject {
  key: string;
  etag: string | null;
  sizeBytes: number | null;
}

type SpacesEnvLike = Pick<
  ApiEnv,
  | "SPACES_BUCKET"
  | "SPACES_REGION"
  | "SPACES_ENDPOINT"
  | "SPACES_ACCESS_KEY_ID"
  | "SPACES_SECRET_ACCESS_KEY"
> & {
  SPACES_FORCE_PATH_STYLE?: unknown;
  UPLOAD_URL_TTL_SECONDS?: unknown;
};

export function getSpacesConfig(env: SpacesEnvLike): SpacesConfig {
  return {
    bucket: env.SPACES_BUCKET,
    region: env.SPACES_REGION,
    endpoint: env.SPACES_ENDPOINT,
    accessKeyId: env.SPACES_ACCESS_KEY_ID,
    secretAccessKey: env.SPACES_SECRET_ACCESS_KEY,
    forcePathStyle: typeof env.SPACES_FORCE_PATH_STYLE === "boolean" ? env.SPACES_FORCE_PATH_STYLE : false,
    uploadUrlTtlSeconds:
      typeof env.UPLOAD_URL_TTL_SECONDS === "number" ? env.UPLOAD_URL_TTL_SECONDS : 900
  };
}

export function createSpacesClient(config: SpacesConfig) {
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey
    }
  });
}

export function createSpacesService(client: S3Client, config: SpacesConfig) {
  return {
    async createPresignedUpload(key: string, contentType: string): Promise<PresignedUpload> {
      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ContentType: contentType
      });

      const uploadUrl = await getSignedUrl(client, command, {
        expiresIn: config.uploadUrlTtlSeconds
      });

      return {
        uploadUrl,
        headers: {
          "content-type": contentType
        },
        expiresInSeconds: config.uploadUrlTtlSeconds
      };
    },

    async headObject(key: string): Promise<SpacesObjectHead | null> {
      try {
        const response = await client.send(
          new HeadObjectCommand({
            Bucket: config.bucket,
            Key: key
          })
        );

        return {
          etag: response.ETag ?? null,
          contentType: response.ContentType ?? null,
          sizeBytes:
            typeof response.ContentLength === "number" ? response.ContentLength : null
        };
      } catch (error) {
        if (isMissingObjectError(error)) {
          return null;
        }

        throw error;
      }
    },

    async listObjects(prefix: string, maxKeys = 100): Promise<ListedSpacesObject[]> {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: prefix,
          MaxKeys: maxKeys
        })
      );

      return (response.Contents ?? [])
        .filter((item) => typeof item.Key === "string" && item.Key.length > 0)
        .map((item) => ({
          key: item.Key as string,
          etag: item.ETag ?? null,
          sizeBytes: typeof item.Size === "number" ? item.Size : null
        }));
    }
  };
}

function isMissingObjectError(error: unknown) {
  if (error instanceof NoSuchKey || error instanceof NotFound) {
    return true;
  }

  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as {
    name?: string;
    $metadata?: {
      httpStatusCode?: number;
    };
  };

  return (
    candidate.name === "NotFound" ||
    candidate.name === "NoSuchKey" ||
    candidate.$metadata?.httpStatusCode === 404
  );
}
