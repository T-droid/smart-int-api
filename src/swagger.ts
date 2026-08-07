import { INestApplication, Logger } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { FACILITY_KEY } from './common/decorators/api-docs.decorator';
import type { AppConfigService } from './config/app-config.service';

interface RedirectingResponse {
  redirect(status: number, url: string): void;
}

const DESCRIPTION = `
Integration service between the hospital HMIS and the Smart Provider API.

**This service never creates a visit.** The HMIS creates and owns the visit;
SmartLink creates the session when the cashier forwards the member card. This
service binds the two together and translates between them.

### Reading a response
Every success is \`{ data, meta }\`. Every failure is \`{ error, meta }\`.
Branch on \`error.code\` — never on \`error.message\`, which may be reworded.
\`error.retryable\` tells you whether repeating the identical request could
succeed, or whether something outside this service has to change first.

### Identifiers you must not send
Values such as \`session_id\`, \`location_code\`, \`member_number\` and
\`pool_number\` are read from Smart at activation and echoed into the claim
automatically. Requests carrying them are rejected with \`VALIDATION_FAILED\`
rather than silently ignored — a claim built from an invented identifier is the
most common cause of rejection at the switch.

### Routes answering 501
Some endpoints are specified by Smart but not yet provisioned. They are part of
this contract and answer \`501 FEATURE_NOT_PROVISIONED\` until the corresponding
flag is switched on. No client change is needed when they go live.
`.trim();

/**
 * Mounts Swagger UI and the OpenAPI JSON.
 *
 * Note that SwaggerModule registers directly on the HTTP adapter, below the
 * Nest router — the global ApiKeyGuard does not cover these routes. That is why
 * it is gated on config and off by default in production.
 */
export function setupSwagger(
  app: INestApplication,
  config: AppConfigService,
): OpenAPIObject | undefined {
  if (!config.swaggerEnabled) return undefined;

  const path = config.swaggerPath;

  // SwaggerModule emits its asset tags as paths relative to the page, e.g.
  // "./docs/swagger-ui-bundle.js". Served from /docs that resolves correctly,
  // but from /docs/ the browser resolves it to /docs/docs/... and 404s — the
  // bundle never loads, so the page renders blank with no Authorize button.
  // Registered before setup() so it wins over Swagger's own handler.
  app.use(
    (req: { url: string }, res: RedirectingResponse, next: () => void) => {
      if (req.url === `/${path}/`) {
        res.redirect(301, `/${path}`);
        return;
      }
      next();
    },
  );

  const document = SwaggerModule.createDocument(app, buildConfig());

  SwaggerModule.setup(path, app, document, {
    jsonDocumentUrl: `${path}/json`,
    swaggerOptions: {
      // Grouped by tag, collapsed, and the auth value survives a page reload —
      // this gets opened repeatedly during integration work.
      docExpansion: 'list',
      persistAuthorization: true,
      displayRequestDuration: true,
      tagsSorter: 'alpha',
    },
    customSiteTitle: 'SMART Integration API',
  });

  new Logger('Swagger').log(
    `docs on /${path} · schema on /${path}/json · authorise with the x-api-key scheme`,
  );

  return document;
}

/** Exported so tests can build the document without starting a server. */
export function buildConfig() {
  return new DocumentBuilder()
    .setTitle('SMART Integration API')
    .setDescription(DESCRIPTION)
    .setVersion('0.1.0')
    .addApiKey(
      {
        type: 'apiKey',
        name: 'x-api-key',
        in: 'header',
        description:
          "Your facility's key. Issued by this service, not by Smart — it is how the HMIS authenticates here, and it also resolves which facility the request belongs to.",
      },
      FACILITY_KEY,
    )
    .addTag(
      'Sessions',
      'Bind a hospital visit to the Smart session, and close it when the claim is done',
    )
    .build();
}
