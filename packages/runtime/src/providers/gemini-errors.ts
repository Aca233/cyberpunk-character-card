import { UpstreamError } from "./http";

/** 缓存创建也会接收提示词；被拦截后禁止降级重发完整提示词。 */
export class GeminiCacheBlockedError extends UpstreamError {
  constructor() {
    super("Gemini 拦截了上下文缓存内容，本次未继续生成，请修改输入后重试");
    this.name = "GeminiCacheBlockedError";
  }
}
