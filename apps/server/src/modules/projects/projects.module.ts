import { Module } from '@nestjs/common';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { ResultsModule } from '../results/results.module.js';
import { TestRunsModule } from '../test-runs/test-runs.module.js';
import { DeletedProjectsController, ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { defaultTxtResolver, TXT_RESOLVER, VerificationService } from './verification.service.js';

@Module({
  imports: [OrganizationsModule, PlansModule, ResultsModule, TestRunsModule],
  controllers: [ProjectsController, DeletedProjectsController],
  providers: [
    ProjectsService,
    VerificationService,
    { provide: TXT_RESOLVER, useValue: defaultTxtResolver },
  ],
})
export class ProjectsModule {}
