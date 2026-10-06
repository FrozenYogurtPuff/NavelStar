import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockedWrites, clearBlockedWrites, installWriteGate, WRITE_BLOCKED_MESSAGE, type GateTarget } from "./protoGate";

/**
 * 大纲原型的写入闸（`protoGate.ts`）：非 GET 一律拦下、不发出去、记一笔；GET 照常走；只放行 Agentation 那台本机服务。
 *
 * 闸挂在一个假的「全局」上（`GateTarget`），不碰测试环境真的 `fetch`：问的是闸自己做没做对，不是谁先桩了谁。
 */
function fakeWindow() {
  const network = vi.fn(async (..._args: Parameters<typeof fetch>) => new Response("{}", { status: 200 }));
  const beacon = vi.fn((..._args: [string | URL, (BodyInit | null)?]) => true);
  const target: GateTarget = {
    fetch: network as unknown as typeof fetch,
    navigator: { sendBeacon: beacon },
    location: { href: "http://127.0.0.1:5180/", origin: "http://127.0.0.1:5180" },
  };
  return { target, network, beacon };
}

beforeEach(() => clearBlockedWrites());
afterEach(() => vi.restoreAllMocks());

describe("原型写入闸", () => {
  it("GET 照常发出去，什么都不记", async () => {
    const { target, network } = fakeWindow();
    installWriteGate(target);
    await target.fetch("/api/work");
    await target.fetch("/api/agent/threads/x", { method: "get" });
    expect(network).toHaveBeenCalledTimes(2);
    expect(blockedWrites()).toEqual([]);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("%s：拦下、不发出去、像网络不通那样失败、记一笔", async (method) => {
    const { target, network } = fakeWindow();
    installWriteGate(target);
    await expect(target.fetch("/api/plan-nodes/n1", { method })).rejects.toThrow(WRITE_BLOCKED_MESSAGE);
    expect(network).not.toHaveBeenCalled();
    expect(blockedWrites()).toEqual([expect.objectContaining({ method, url: "/api/plan-nodes/n1", via: "fetch" })]);
  });

  it("method 写在 Request 上的也认", async () => {
    const { target, network } = fakeWindow();
    installWriteGate(target);
    await expect(target.fetch(new Request("http://127.0.0.1:5180/api/agent/chat", { method: "POST" }))).rejects.toThrow();
    expect(network).not.toHaveBeenCalled();
    expect(blockedWrites()).toEqual([expect.objectContaining({ method: "POST", url: "/api/agent/chat" })]);
  });

  it("Agentation 那台本机服务放行（作者在原型上留意见的路）", async () => {
    const { target, network } = fakeWindow();
    installWriteGate(target);
    await target.fetch("http://localhost:4747/sessions", { method: "POST" });
    expect(network).toHaveBeenCalledTimes(1);
    expect(blockedWrites()).toEqual([]);
  });

  it("sendBeacon（永远是 POST）也拦", () => {
    const { target, beacon } = fakeWindow();
    installWriteGate(target);
    expect(target.navigator!.sendBeacon!("/api/log", "x")).toBe(false);
    expect(beacon).not.toHaveBeenCalled();
    expect(blockedWrites()).toEqual([expect.objectContaining({ method: "POST", url: "/api/log", via: "beacon" })]);
  });

  it("XMLHttpRequest 的非 GET 在 send 那一下拦，GET 照常", () => {
    const sent: string[] = [];
    class FakeXhr {
      method = "";
      open(method: string) {
        this.method = method;
      }
      send() {
        sent.push(this.method);
      }
    }
    const { target } = fakeWindow();
    target.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
    const uninstall = installWriteGate(target);
    const read = new FakeXhr();
    read.open("GET");
    read.send();
    const write = new FakeXhr();
    write.open("PUT");
    expect(() => write.send()).toThrow(WRITE_BLOCKED_MESSAGE);
    expect(sent).toEqual(["GET"]);
    expect(blockedWrites()).toEqual([expect.objectContaining({ method: "PUT", via: "xhr" })]);
    uninstall();
    write.send();
    expect(sent).toEqual(["GET", "PUT"]);
  });
});
