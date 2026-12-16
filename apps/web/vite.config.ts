import react from "@vitejs/plugin-react";
import { type Connect, defineConfig, type Plugin } from "vite";
import {
  createMemoryWorkshopStore,
  handleCommunityWorkshop,
} from "../../functions/api/community-workshop/core";
import { handleRelay } from "../../functions/api/proxy";

/**
 * 站点根路径：本机和 Cloudflare Pages 是 /；GitHub Pages 的项目站点在 /仓库名/ 下，
 * 构建时用 CP_BASE=/仓库名/ 指定（前后都要有斜杠）
 */
const BASE = process.env.CP_BASE ?? "/";

function forwardWebHandler(
  req: Parameters<Connect.NextHandleFunction>[0],
  res: Parameters<Connect.NextHandleFunction>[1],
  handler: (request: Request) => Promise<Response>,
) {
  const origin = `http://${req.headers.host ?? "127.0.0.1"}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else if (value !== undefined) headers.set(name, value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const controller = new AbortController();
  const abort = () => controller.abort();
  // 等待上游响应头期间也必须响应断开，不能等到开始读取响应体才监听。
  res.once("close", abort);
  if (res.destroyed) abort();
  const request = new Request(`${origin}${req.url ?? "/"}`, {
    method: req.method ?? "GET",
    headers,
    body: hasBody ? (req as unknown as RequestInit["body"]) : null,
    signal: controller.signal,
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
  handler(request)
    .then(async (out) => {
      res.statusCode = out.status;
      out.headers.forEach((value, name) => {
        res.setHeader(name, value);
      });
      if (!out.body) return res.end();
      const reader = out.body.getReader();
      const cancel = () => void reader.cancel().catch(() => {});
      res.on("close", cancel);
      if (res.destroyed) cancel();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
      } finally {
        res.off("close", cancel);
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      if (!res.destroyed) res.end();
    })
    .catch(() => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.statusCode = 502;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("转发响应中断");
    })
    .finally(() => res.off("close", abort));
}

/** 开发和预览时提供与线上一致的 /api/proxy 转发（线上是 functions/api/proxy.ts） */
function relayDevPlugin(): Plugin {
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    if (!req.url?.startsWith("/api/proxy")) return next();
    forwardWebHandler(req, res, handleRelay);
  };
  return {
    name: "cp-relay-dev",
    configureServer: (server) => void server.middlewares.use(middleware),
    configurePreviewServer: (server) => void server.middlewares.use(middleware),
  };
}

/** 开发和预览时提供与线上一致的 /api/community-workshop 社区工坊接口（纯内存模拟 D1） */
function communityWorkshopDevPlugin(): Plugin {
  const store = createMemoryWorkshopStore();
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    if (!req.url?.startsWith("/api/community-workshop")) return next();
    forwardWebHandler(req, res, (request) =>
      handleCommunityWorkshop(request, store, {
        clientIp: req.socket.remoteAddress ?? "127.0.0.1",
      }),
    );
  };
  return {
    name: "cp-community-workshop-dev",
    configureServer: (server) => void server.middlewares.use(middleware),
    configurePreviewServer: (server) => void server.middlewares.use(middleware),
  };
}

export default defineConfig({
  base: BASE,
  plugins: [react(), relayDevPlugin(), communityWorkshopDevPlugin()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /[\\/]node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor-state",
              test: /[\\/]node_modules[\\/](@tanstack|zustand|zod)[\\/]/,
              priority: 25,
            },
            {
              name: "cp-content",
              test: /[\\/]packages[\\/]content[\\/]/,
              priority: 20,
            },
            {
              name: "cp-core",
              test: /[\\/]packages[\\/]core[\\/]/,
              priority: 15,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5177,
    strictPort: true,
  },
  preview: { host: "127.0.0.1", port: 5178 },
});
