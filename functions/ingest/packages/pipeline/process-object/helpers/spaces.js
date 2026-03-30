import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export function createSpacesClient(env) {
  return new S3Client({
    region: env.SPACES_REGION,
    endpoint: env.SPACES_ENDPOINT,
    forcePathStyle: false,
    credentials: {
      accessKeyId: env.SPACES_ACCESS_KEY_ID,
      secretAccessKey: env.SPACES_SECRET_ACCESS_KEY
    }
  });
}

export function createSpacesStorage(client) {
  return {
    async readObject(location) {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: location.bucket,
          Key: location.key
        })
      );

      const body = await readBodyAsBuffer(response.Body);

      return {
        body,
        contentType: response.ContentType ?? null,
        etag: response.ETag ?? null,
        sizeBytes: typeof response.ContentLength === "number" ? response.ContentLength : body.byteLength
      };
    },

    async writeJsonObject(location, value) {
      const body = Buffer.from(JSON.stringify(value, null, 2));

      await client.send(
        new PutObjectCommand({
          Bucket: location.bucket,
          Key: location.key,
          Body: body,
          ContentType: "application/json"
        })
      );

      return {
        sizeBytes: body.byteLength
      };
    }
  };
}

export function buildSpacesObjectLocation(bucket, key) {
  return { bucket, key };
}

async function readBodyAsBuffer(body) {
  if (!body) {
    return Buffer.alloc(0);
  }

  if (Buffer.isBuffer(body)) {
    return body;
  }

  if (typeof body.transformToByteArray === "function") {
    return Buffer.from(await body.transformToByteArray());
  }

  if (typeof body.transformToString === "function") {
    return Buffer.from(await body.transformToString(), "utf8");
  }

  if (Symbol.asyncIterator in body) {
    const chunks = [];

    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    return Buffer.concat(chunks);
  }

  throw new Error("Unsupported response body type returned from Spaces.");
}
