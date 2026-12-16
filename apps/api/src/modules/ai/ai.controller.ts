import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { AiService } from './ai.service';
import { AskAiDto } from './ai.dto';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  @RequirePermission('read')
  @Get('status')
  status() {
    return this.ai.status();
  }

  @RequirePermission('ai:ask')
  @HttpCode(200)
  @Post('ask')
  ask(@CurrentAuth() auth: AuthContext, @Body() dto: AskAiDto) {
    return this.ai.ask(auth, dto);
  }
}
