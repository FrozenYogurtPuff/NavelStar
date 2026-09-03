import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Agentation } from "agentation";
import { App } from "./App";
import "./index.css";

// 标注工具栏只在 dev 挂载；endpoint 指向 agentation-mcp 的本地 HTTP 服务，
// 标注会实时同步给 agent。生产构建里 import.meta.env.DEV 为 false，整段被摇掉。
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    {import.meta.env.DEV && <Agentation endpoint="http://localhost:4747" />}
  </StrictMode>,
);
