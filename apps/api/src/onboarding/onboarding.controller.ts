import { BadRequestException, Controller, Get, Headers, Param, Post, Query, Req } from '@nestjs/common';
import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';
import { OnboardingService, MAX_DOCUMENTS } from './onboarding.service';
import { AttachmentsService } from '../attachments/attachments.service';

class StatusQueryDto {
  /**
   * Required by the SERVICE (it throws when absent), not by the decorator. An
   * absent query parameter arrives as undefined, and @IsEmail() would reject it
   * with a generic 400 that does not tell the caller what is wrong or that it is
   * fixable. The service's message is the useful one.
   */
  @IsOptional() @IsString() @MaxLength(200) email?: string;
}

/**
 * The PUBLIC vendor application intake (Wave 4 step 3).
 *
 * NO @UseGuards(JwtAuthGuard) — deliberately, and this is the only controller
 * in the app without one. The prototype's screen is a public form that says so
 * in its own alert copy, and the status lookup cannot require a login because
 * the applicant does not have one.
 *
 * What replaces the missing guard is stated in the service: the reference is
 * sequential and therefore guessable, so the status lookup additionally requires
 * the applicant's own email, and returns a subset of the row. Everything that
 * makes this endpoint safe is in OnboardingService's docstrings — read those
 * before adding a field to either response.
 */
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly svc: OnboardingService, private readonly attachments: AttachmentsService) {}

  /** Form copy, field metadata and the real category vocabulary. */
  @Get('form')
  form() {
    return this.svc.form();
  }

  /**
   * Anonymous submission. Returns the DATABASE's reference.
   *
   * One raw request carries the form and its documents:
   *   x-application  — the form fields, JSON, URI-encoded
   *   x-file-names   — each file name URI-encoded, joined by ","
   *   x-file-sizes   — each file's byte length, joined by ","
   *   body           — the files back to back, in that order
   */
  @Post('applications')
  async submit(
    @Req() req: any,
    @Headers('x-application') appHeader?: string,
    @Headers('x-file-names') namesHeader?: string,
    @Headers('x-file-sizes') sizesHeader?: string,
  ) {
    const fail = (m: string): never => { req.resume?.(); throw new BadRequestException(m); };
    let input: any = null;
    try { input = JSON.parse(decodeURIComponent(appHeader ?? '')); } catch { /* below */ }
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('The application form is missing.');
    for (const k of ['legalName', 'ntn', 'contactName', 'contactEmail', 'contactPhone', 'otherCategory']) {
      const v = input[k];
      if (v != null && (typeof v !== 'string' || v.length > 200)) fail(`${k} is not valid.`);
    }
    const c = input.categories;
    if (c != null && !(typeof c === 'string' && c.length <= 500)
        && !(Array.isArray(c) && c.length <= 50 && c.every((x: any) => typeof x === 'string' && x.length <= 100))) {
      fail('categories is not valid.');
    }

    const names = String(namesHeader ?? '').split(',').filter((x) => x !== '');
    const sizes = String(sizesHeader ?? '').split(',').filter((x) => x !== '').map(Number);
    if (names.length === 0) fail('Upload at least one document.');
    if (names.length > MAX_DOCUMENTS) fail(`You can upload at most ${MAX_DOCUMENTS} documents.`);
    if (sizes.length !== names.length || sizes.some((n) => !Number.isInteger(n) || n < 1)) fail('The document list is not valid.');

    const body = await this.attachments.readMultiBody(req, names.length);
    if (body.length !== sizes.reduce((a, b) => a + b, 0)) throw new BadRequestException('The documents did not arrive complete.');
    let at = 0;
    const docs = names.map((n, i) => {
      let name = n;
      try { name = decodeURIComponent(n); } catch { /* keep raw */ }
      const data = body.subarray(at, at + sizes[i]);
      at += sizes[i];
      return { name, type: '', data };
    });
    return this.svc.submit(input, docs);
  }

  /** The applicant's own status lookup. `?email=` is required — see the service. */
  @Get('applications/:reference')
  async status(
    @Param('reference') reference: string,
    @Query() q: StatusQueryDto,
  ) {
    return this.svc.status(reference, q?.email);
  }
}
