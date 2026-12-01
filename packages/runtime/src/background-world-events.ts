/** 本地后台任务的变更通知；不携带世界状态、提示词或连接凭据。 */
export class BackgroundWorldEvents {
  private readonly listeners = new Map<string, Set<() => void>>();

  subscribe(saveId: string, listener: () => void): () => void {
    const listeners = this.listeners.get(saveId) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(saveId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.listeners.get(saveId) === listeners)
        this.listeners.delete(saveId);
    };
  }

  /** UI 订阅失败不能打断已经成功持久化的后台事务。 */
  publish(saveId: string): void {
    const listeners = this.listeners.get(saveId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      try {
        listener();
      } catch {
        // 通知只是重新读取的提示；一个失效订阅不能阻止其他页面订阅读取。
      }
    }
  }
}
