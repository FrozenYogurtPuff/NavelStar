import DirectionA from "./a";
import DirectionB from "./b";
import DirectionC from "./c";
import DirectionD from "./d";
import { DIRECTIONS, PROTO_BASE, protoHref, SIDEBAR_WIDTH } from "./frame";

/**
 * `/proto/collab-history` 底下的分发：索引页，或者三个方向之一。`App.tsx` 只在 dev 下、只在这个
 * 前缀底下把这一格挂上来（见那里）。
 *
 * 换页用普通链接、整页跳：原型之间没有要带过去的状态，宽度开关写在地址里（`frame.tsx`）。
 */
export default function CollabHistoryPrototypes() {
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path === `${PROTO_BASE}/a`) return <DirectionA />;
  if (path === `${PROTO_BASE}/b`) return <DirectionB />;
  if (path === `${PROTO_BASE}/c`) return <DirectionC />;
  if (path === `${PROTO_BASE}/d`) return <DirectionD />;
  return <IndexPage />;
}

function IndexPage() {
  const wide = new URLSearchParams(window.location.search).get("w") === String(SIDEBAR_WIDTH.wide);
  return (
    <div className="h-full overflow-y-auto bg-[#f7f3ee] font-sans text-[#38332e]">
      <main className="mx-auto max-w-[720px] px-6 py-14">
        <p className="text-[12px] tracking-[0.08em] text-[#a0958a]">原型 · 只在本机开发环境里有</p>
        <h1 className="mt-2 font-serif text-[26px] font-semibold text-[#273331]">协作侧栏历史</h1>
        <p className="mt-2 text-[14px] text-[#75695f]">三个方向，同一份样例数据。挑一个。</p>
        <ul className="mt-8 space-y-3">
          {DIRECTIONS.map((direction) => (
            <li key={direction.id}>
              <a
                href={protoHref(direction.id, wide)}
                className="flex items-start gap-4 rounded-xl border border-[#e4dbd0] bg-white px-5 py-4 transition hover:border-[#cdbfae] hover:shadow-sm"
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#f3ece2] font-serif text-[18px] font-semibold text-[#8b5716]">
                  {direction.letter}
                </span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold text-[#3f4844]">
                    {direction.name}
                  </span>
                  <span className="mt-1 block text-[13px] leading-5 text-[#75695f]">
                    {direction.line}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
