import { Global, Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { AppConfigService } from './app-config.service';
import { validateEnv } from './env.schema';

/**
 * Global so no other module has to import it just to read a feature flag.
 * `validate` runs once at boot and throws on the first problem it finds.
 */
@Global()
@Module({
  imports: [
    NestConfigModule.forRoot({
      isGlobal: false,
      cache: true,
      // Deliberately off. Expansion treats `$NAME` and `${NAME}` inside values
      // as references to other variables and substitutes them away — which
      // silently corrupts any generated secret containing a `$`, and Smart's
      // do. The failure is a bare 401 that looks exactly like wrong
      // credentials. Nothing here needs to reference another variable.
      expandVariables: false,
      envFilePath: ['.env.local', '.env'],
      validate: validateEnv,
    }),
  ],
  providers: [AppConfigService],
  exports: [AppConfigService],
})
export class ConfigModule {}
