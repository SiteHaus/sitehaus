import { type INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { ClientsOriginService } from './clients/clients-origin/clients-origin.service';
import { ApiExceptionFilter } from './http/api-exception.filter';

// Everything the app needs between create() and listen(). Shared by main.ts
// and the HTTP test bootstrap so tests run the same middleware as production.
export async function configureApp(app: INestApplication): Promise<void> {
  const http = app.getHttpAdapter();
  if (http.getType() === 'express') {
    http.getInstance().set('trust proxy', true);
  }

  app.use(
    helmet({
      strictTransportSecurity: {
        maxAge: 31536000,
        includeSubDomains: true,
      },
      frameguard: { action: 'deny' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
        },
      },
      noSniff: true,
      xssFilter: true,
    }),
  );

  app.use(cookieParser());

  const originsSvc = app.get(ClientsOriginService);
  const allowed = await originsSvc.getAllowedOrigins();

  app.enableCors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (allowed.has(origin)) return cb(null, true);
      cb(new Error('Not allowed by CORS'));
    },
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-client-key',
      'x-client-id',
    ],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['Retry-After'],
  });

  app.useGlobalFilters(new ApiExceptionFilter());
}
