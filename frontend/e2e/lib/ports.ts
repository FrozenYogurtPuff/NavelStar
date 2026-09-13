import net from "node:net";

/**
 * 要一个此刻没人听的端口。
 *
 * **为什么不能沿用 5173。** `vite.config.ts` 把它钉死成 `strictPort: true`，而作者
 * 本机很可能正开着 dev server。沿用它只有两种结局：抢掉作者正在看的那一个，或者
 * 自己起不来。所以每个世界都问内核要一个。
 *
 * **端口被占绝不许变成 skip。** 这里只负责「要一个」，要不到就抛——判据 5 那条
 * 防线的另一半：这一套里没有任何一条路通向「跳过」。
 */

function once(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    // 只在回环上问。0.0.0.0 上空着不代表 127.0.0.1 上也空着，而我们两个服务都只
    // 听回环。
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("拿不到端口号：listen 回来的不是一个 AddressInfo")));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

/**
 * 内核给的端口和真正 `listen` 之间有一段空窗，别人可以在那一瞬抢走。抢不到就再要
 * 一个新的——**重试的是「换一个端口」，不是「换一种成功的定义」**：`attempts` 次
 * 之后仍然拿不到，调用方会拿到一个异常，然后整套跑挂掉。
 */
export async function freePort(attempts = 5): Promise<number> {
  const failures: string[] = [];
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await once();
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(
    `连着 ${attempts} 次都要不到空闲端口，这一套跑不下去：\n${failures.join("\n")}`,
  );
}
