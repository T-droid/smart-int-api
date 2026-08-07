import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from './config/config.module';
import { CommonModule } from './common/common.module';
import { SmartModule } from './smart/smart.module';
import { SessionModule } from './session/session.module';
import { EligibilityModule } from './eligibility/eligibility.module';
import { ProvenanceModule } from './provenance/provenance.module';
import { ClaimsModule } from './claims/claims.module';
import { ItemRulesModule } from './item-rules/item-rules.module';
import { PreauthModule } from './preauth/preauth.module';
import { ItemMappingModule } from './item-mapping/item-mapping.module';
import { ClinicalModule } from './clinical/clinical.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    // Order matters at boot: config validates the environment before anything
    // else is constructed, and Smart's client reads that config.
    ConfigModule,
    CommonModule,
    SmartModule,

    SessionModule,
    EligibilityModule,
    ProvenanceModule,
    ClaimsModule,
    ItemRulesModule,
    PreauthModule,
    ItemMappingModule,
    ClinicalModule,
    HealthModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
