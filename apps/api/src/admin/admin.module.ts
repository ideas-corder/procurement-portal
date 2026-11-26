import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { UsersAdminController, UsersAdminService } from './users-admin';

@Module({
  imports: [AuthModule, DbModule, WorkflowModule],
  controllers: [AdminController, UsersAdminController],
  providers: [AdminService, UsersAdminService],
  exports: [AdminService],
})
export class AdminModule {}
