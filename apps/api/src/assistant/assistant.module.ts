import { Body, Controller, Get, Module, Post, Req, UseGuards } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { TendersModule } from '../tenders/tenders.module';
import { AssistantService } from './assistant.service';

class AskDto {
  @IsString() @MinLength(1) @MaxLength(500) message!: string;
}

/** The tender assistant (procurement, CS). Read-only; answers from the database. */
@UseGuards(JwtAuthGuard)
@Controller('assistant')
export class AssistantController {
  constructor(private readonly svc: AssistantService) {}

  /** POST /assistant/chat { message } -> { answer, language, intent, engine, suggestions, links } */
  @Post('chat')
  chat(@Body() body: AskDto, @Req() req: any) {
    const u = req.user;
    return this.svc.ask({ id: u.id, role: u.role, costCenterIds: u.costCenterIds ?? [] }, body.message);
  }

  /** GET /assistant/status — is the local model up. */
  @Get('status')
  status() { return this.svc.status(); }
}

@Module({
  imports: [AuthModule, TendersModule],
  controllers: [AssistantController],
  providers: [AssistantService],
})
export class AssistantModule {}
