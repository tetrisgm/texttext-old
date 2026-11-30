import { expect, it } from "vitest";
import { callTool, listTools } from "../registry";

it("rejects the retired SQL command dispatcher through the hosted registry", async () => {
  expect(listTools().map(tool => String(tool.name)).includes("run_command")).toBe(false);
  const result = await callTool("run_command", { text: "Delete a note", execute: true }, {});
  expect(result.isError).toBe(true);
  expect(result.content).toEqual([{ type: "text", text: expect.stringContaining("does not support run_command") }]);
});
