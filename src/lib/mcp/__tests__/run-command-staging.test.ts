import { expect, it } from "vitest";
import { callTool, listTools } from "../registry";

it.each(["list_reading_sources", "search_reading", "keep_item", "run_command"])(
  "rejects the retired command %s through the hosted registry",
  async (name) => {
    expect(listTools().map(tool => tool.name)).not.toContain(name);
    await expect(callTool(name, {}, {})).rejects.toThrow(`Unknown tool: ${name}`);
  },
);
