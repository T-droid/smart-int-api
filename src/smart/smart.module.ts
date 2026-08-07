import { Global, Module } from '@nestjs/common';
import { SmartAuthService } from './auth/smart-auth.service';
import { SmartHttpService } from './http/smart-http.service';

/**
 * The egress boundary. Global because every domain gateway needs it, and
 * exporting only these two services keeps the axios instance itself private —
 * nothing outside this module can bypass the headers or the envelope handling.
 */
@Global()
@Module({
  providers: [SmartAuthService, SmartHttpService],
  exports: [SmartAuthService, SmartHttpService],
})
export class SmartModule {}
