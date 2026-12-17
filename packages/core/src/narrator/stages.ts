/** 每一轮最多带回的旧记忆条数 */
export const MAX_RECALL = 4;

/** 召回并呈现给叙事模型的单条记忆 */
export interface Memory {
  readonly id?: string | undefined;
  readonly title: string;
  readonly text: string;
}
