import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { AppConfigService } from './config/app-config.service';
import { setupSwagger } from './swagger';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(AppConfigService);

  app.useLogger([config.logLevel]);
  app.enableShutdownHooks();

  configureApp(app);
  setupSwagger(app, config);

  await app.listen(config.port);

  const enabled =
    Object.entries(config.features)
      .filter(([, on]) => on)
      .map(([name]) => name)
      .join(',') || 'none';

  new Logger('Bootstrap').log(
    `smart-int-api listening on ${config.port} · env=${config.nodeEnv} · ` +
      `country=${config.country} · features=${enabled}`,
  );
}

void bootstrap();
