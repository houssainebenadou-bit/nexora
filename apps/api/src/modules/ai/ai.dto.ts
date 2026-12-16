import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { trim } from '../common/common';

export class AskAiDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(1000)
  question!: string;

  /**
   * UI locale hint. The answer language is detected from the question
   * itself (FR / EN / Darija) and only falls back to this hint when
   * the question carries no clear language signal.
   */
  @IsOptional()
  @IsIn(['fr', 'en', 'darija'])
  locale?: 'fr' | 'en' | 'darija';
}
