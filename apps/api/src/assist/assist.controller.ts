import { Controller, HttpCode, Post } from '@nestjs/common';
import type { z } from 'zod';
import { ImprovePromptSchema } from '@edura/shared';
import { ai } from '../common/lazy.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

@Controller('assist')
export class AssistController {
  @Post('improve')
  @HttpCode(200)
  async improve(
    @Auth() auth: AuthContext,
    @ZBody(ImprovePromptSchema) body: z.infer<typeof ImprovePromptSchema>,
  ): Promise<{ content: string }> {
    const content = await ai().improvePrompt(auth.workspace.id, body.content);
    return { content: content?.trim() ? content : body.content };
  }
}
