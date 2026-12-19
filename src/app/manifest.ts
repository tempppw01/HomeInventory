import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "归物 · 家庭物品管理",
    short_name: "归物",
    description: "家庭物品、消耗品与采购提醒管理",
    start_url: "/",
    display: "standalone",
    background_color: "#f8f6f2",
    theme_color: "#a44a26",
    icons: [
      {src:"/app-192.png", sizes:"192x192", type:"image/png", purpose:"any"},
      {src:"/app-512.png", sizes:"512x512", type:"image/png", purpose:"any"},
      {src:"/maskable.png", sizes:"512x512", type:"image/png", purpose:"maskable"},
    ],
    shortcuts: [
      {name:"物品与采购", url:"/items"},
      {name:"扫码盘点", url:"/audit"},
      {name:"家庭任务", url:"/tasks"},
    ],
  };
}
