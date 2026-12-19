import { Logger, RequestMethod, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import compression from 'compression';
import { json } from 'express';
import { AppModule } from './app.module';
import { MCP_WELL_KNOWN_PATHS } from './mcp/mcp-oauth.controller.js';
import { APP_REDIS } from './common/redis/app-redis.constants.js';
import { RedisIoAdapter } from './common/redis/redis-io.adapter.js';
import { resolveTrustProxy } from './common/http/client-ip.js';
import type Redis from 'ioredis';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // preserve raw body for webhook HMAC verification
  });
  // req.ip = the real client behind host nginx (it appends $remote_addr to
  // X-Forwarded-For). Only private/loopback hops are trusted, so a client
  // cannot choose its own address for rate limits or the login lockout.
  // See common/http/client-ip.ts.
  app.set(
    'trust proxy',
    resolveTrustProxy(process.env.TRUST_PROXY, (msg) =>
      Logger.warn(msg, 'Bootstrap'),
    ),
  );
  // eBay Platform Notifications arrive as SOAP XML (text/xml). JSON and
  // urlencoded parsers are Nest's defaults; this adds a string body + rawBody
  // for XML so POST /api/integrations/ebay/platform-notifications can verify it.
  app.useBodyParser('text', {
    type: ['text/xml', 'application/xml', 'application/soap+xml'],
    limit: '2mb',
  });
  // JSON bodies default to 100 KB. Publish Studio starts a run with up to
  // 5,000 catalogue UUIDs (~195 KB), so allow 5 MB. Nest then skips its own
  // default JSON parser; rawBody is still kept for webhook HMAC checks.
  app.use(['/api/published-listings/pim-reconciliation', '/api/pim-operations/stores/:storeId/drafts'], json({ limit: '8mb' }));
  app.useBodyParser('json', { limit: '5mb' });

  if (process.env.REDIS_SOCKET_ADAPTER === 'true') {
    const pubClient = app.get<Redis>(APP_REDIS);
    const subClient = pubClient.duplicate();
    const redisAdapter = new RedisIoAdapter(app, pubClient, subClient);
    await redisAdapter.connectToRedis();
    app.useWebSocketAdapter(redisAdapter);
  }

  // Gzip/deflate compression — cuts JSON payload size ~70-80%
  app.use(compression({ level: 6, threshold: 1024 }));

  // CORS — trim entries so "origin1, origin2" and Docker defaults match browser Origin exactly
  const defaultCorsOrigins = [
    'http://localhost:3911', // npm run dev (vite)
    'http://localhost:8050', // docker compose frontend (FRONTEND_PORT)
    'https://app.omnicoreholding.com',
    'http://app.omnicoreholding.com',
  ];
  const corsOrigins = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',')
        .map((o) => o.trim())
        .filter(Boolean)
    : defaultCorsOrigins;
  app.enableCors({ origin: corsOrigins });

  // OAuth discovery documents for the MCP connector must sit at the site root.
  app.setGlobalPrefix('api', {
    exclude: MCP_WELL_KNOWN_PATHS.map((path) => ({
      path,
      method: RequestMethod.GET,
    })),
  });

  // Global validation pipe (D3 fix)
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Swagger API docs (D13 fix) — enabled in non-production
  if (process.env.NODE_ENV !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Omni Core API')
      .setDescription('Multi-channel motor parts platform API')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  await app.listen(process.env.PORT ?? 4191);
}
bootstrap();
