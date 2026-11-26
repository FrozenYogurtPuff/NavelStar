import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVENTS_URL, remoteEventsLive, setEventSourceFactory, subscribeRemoteEvents, type RemoteSignal } from "./remoteEvents";

/** 后台推过来的「什么变了」（MCP 第一步 1b，`remoteEvents.ts`）：一个页面一条 `EventSource`，事件照原样转给订阅的地方，可能漏了的几种时候发「重读一遍」。 */
class FakeSource {
  static made: FakeSource[] = [];
  handlers = new Map<string, Array<(event: MessageEvent) => void>>();
  onerror: ((event: Event) => unknown) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeSource.made.push(this);
  }
  addEventListener(type: string, handler: (event: MessageEvent) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }
  close() {
    this.closed = true;
  }
  send(type: string, data: unknown) {
    for (const handler of this.handlers.get(type) ?? []) handler(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  drop() {
    this.onerror?.(new Event("error"));
  }
}

let signals: RemoteSignal[];
let stop: () => void;

beforeEach(() => {
  FakeSource.made = [];
  setEventSourceFactory((url) => new FakeSource(url));
  signals = [];
  stop = subscribeRemoteEvents((signal) => signals.push(signal));
});

afterEach(() => {
  stop();
});

describe("接后台推送", () => {
  it("一个页面一条连接，订阅的地方都收到；最后一个退订才关", () => {
    const more: RemoteSignal[] = [];
    const stopMore = subscribeRemoteEvents((signal) => more.push(signal));
    expect(FakeSource.made.map((one) => one.url)).toEqual([EVENTS_URL]);
    const [source] = FakeSource.made;
    source.send("ready", { generation: 2, revision: 7, lastId: 0 });
    expect(more).toEqual([{ type: "ready", ready: { generation: 2, revision: 7, lastId: 0 } }]);
    stopMore();
    expect(source.closed).toBe(false);
    stop();
    expect(source.closed).toBe(true);
    stop = () => undefined;
  });

  it("每一种事件照原样交出去（只带编号）；种类和内容对不上、没有代次的不认", () => {
    const [source] = FakeSource.made;
    source.send("ready", { generation: 1, revision: 3, lastId: 0 });
    source.send("rounds", { id: 4, kind: "rounds", generation: 1, threadId: "work~A", roundId: "r1", state: "call", tool: "read_chapter", refused: true });
    source.send("book", { id: 5, kind: "book", generation: 1, threadId: "work~A", revision: 4 });
    source.send("items", { id: 6, kind: "rounds", generation: 1 });
    source.send("handoffs", { id: 7, kind: "handoffs" });
    expect(signals.slice(1)).toEqual([
      { type: "event", event: { id: 4, kind: "rounds", generation: 1, threadId: "work~A", roundId: "r1", state: "call", tool: "read_chapter", refused: true } },
      { type: "event", event: { id: 5, kind: "book", generation: 1, threadId: "work~A", revision: 4 } },
    ]);
    expect(remoteEventsLive()).toBe(true);
  });

  it("断了以后重连上的那一下、后台说漏得太多（reset）、页面切回前台：都发「重读一遍」", () => {
    const [source] = FakeSource.made;
    source.send("ready", { generation: 1, revision: 3, lastId: 0 });
    source.drop();
    expect(remoteEventsLive()).toBe(false);
    source.send("ready", { generation: 1, revision: 5, lastId: 9 });
    source.send("reset", { lastId: 9 });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(signals).toEqual([
      { type: "ready", ready: { generation: 1, revision: 3, lastId: 0 } },
      { type: "resync", reason: "reconnected", ready: { generation: 1, revision: 5, lastId: 9 } },
      { type: "resync", reason: "reset" },
      { type: "resync", reason: "visible" },
    ]);
    expect(remoteEventsLive()).toBe(true);
  });

  it("关了以后切回前台不再发", () => {
    stop();
    stop = () => undefined;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(signals).toEqual([]);
  });
});
