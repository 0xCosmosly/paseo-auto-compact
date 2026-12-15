import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerAutoCompact } from "./server/compactor";

export default function contribute(server: PluginServerContext) {
  return registerAutoCompact(server);
}
