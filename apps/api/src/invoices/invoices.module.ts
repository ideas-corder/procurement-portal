import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { SupplierModule } from '../supplier/supplier.module';
import { InvoicesController, SupplierInvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

/** Supplier invoices (F2). SupplierModule for SupplierGuard; AuthModule for JwtAuthGuard. */
@Module({
  imports: [AuthModule, AttachmentsModule, SupplierModule],
  controllers: [SupplierInvoicesController, InvoicesController],
  providers: [InvoicesService],
})
export class InvoicesModule {}
