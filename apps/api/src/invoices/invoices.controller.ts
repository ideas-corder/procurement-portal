import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { SupplierGuard } from '../supplier/supplier.guard';
import type { AuthenticatedUser } from '../auth/auth.service';
import { InvoicesService } from './invoices.service';

const u = (req: any) => {
  const x = req.user as AuthenticatedUser;
  return { id: x.id, role: x.role, costCenterIds: x.costCenterIds ?? [], vendorId: x.vendorId };
};

function sendPdf(res: any, file: { stream: any; name: string; mimeType: string; size: number }) {
  const safe = file.name.replace(/["\\]/g, '_');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(file.size));
  res.setHeader('Content-Disposition', `inline; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  // A file missing on disk must end the request, not hang it.
  file.stream.on('error', () => {
    if (!res.headersSent) res.status(404).json({ statusCode: 404, message: 'file not found' });
    else res.destroy();
  });
  file.stream.pipe(res);
}

const safeDecode = (v?: string) => { try { return decodeURIComponent(v ?? ''); } catch { return v ?? ''; } };

/** A supplier's own invoices: upload (raw PDF body + headers) and list. */
@UseGuards(JwtAuthGuard, SupplierGuard)
@Controller('supplier/invoices')
export class SupplierInvoicesController {
  constructor(private readonly svc: InvoicesService) {}

  @Get()
  list(@Req() req: any) { return this.svc.listMine(u(req)); }

  /**
   * POST /supplier/invoices — body: the invoice PDF followed by the PO PDF.
   * Headers: x-file-name (invoice), x-invoice-bytes (its length), x-po-file-name,
   * x-po-number, x-invoice-number, x-invoice-amount.
   */
  @Post()
  upload(
    @Req() req: any,
    @Headers('x-file-name') fileName: string, @Headers('content-type') contentType: string,
    @Headers('x-po-number') po: string, @Headers('x-invoice-number') invoiceNumber: string,
    @Headers('x-invoice-amount') amount: string,
    @Headers('x-invoice-bytes') invoiceBytes: string, @Headers('x-po-file-name') poFileName: string,
  ) {
    return this.svc.upload(u(req), req, {
      fileName: safeDecode(fileName), contentType, po, invoiceNumber, amount,
      invoiceBytes, poFileName: safeDecode(poFileName),
    });
  }

  /** PUT /supplier/invoices/:id — upload a REJECTED invoice again (same body and headers as POST). */
  @Put(':id')
  reupload(
    @Param('id', new ParseUUIDPipe()) id: string, @Req() req: any,
    @Headers('x-file-name') fileName: string, @Headers('content-type') contentType: string,
    @Headers('x-po-number') po: string, @Headers('x-invoice-number') invoiceNumber: string,
    @Headers('x-invoice-amount') amount: string,
    @Headers('x-invoice-bytes') invoiceBytes: string, @Headers('x-po-file-name') poFileName: string,
  ) {
    return this.svc.upload(u(req), req, {
      fileName: safeDecode(fileName), contentType, po, invoiceNumber, amount,
      invoiceBytes, poFileName: safeDecode(poFileName),
    }, id);
  }

  @Get(':id/pdf')
  async pdf(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: any, @Res() res: any, @Query('which') which?: string) {
    sendPdf(res, await this.svc.myPdf(u(req), id, which));
  }
}

/** Every supplier invoice, for staff holding the view_invoices permission. */
@UseGuards(JwtAuthGuard)
@Controller('invoices')
export class InvoicesController {
  constructor(private readonly svc: InvoicesService) {}

  @Get()
  list(@Req() req: any, @Query('q') q?: string) { return this.svc.listAll(u(req), q); }

  @Get(':id/pdf')
  async pdf(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: any, @Res() res: any, @Query('which') which?: string) {
    sendPdf(res, await this.svc.staffPdf(u(req), id, which));
  }

  /** POST /invoices/:id/accept — body: { note? } */
  @Post(':id/accept')
  accept(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: any, @Body() body: { note?: string }) {
    return this.svc.review(u(req), id, 'accept', body?.note);
  }

  /** POST /invoices/:id/reject — body: { note } (required) */
  @Post(':id/reject')
  reject(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: any, @Body() body: { note?: string }) {
    return this.svc.review(u(req), id, 'reject', body?.note);
  }
}
