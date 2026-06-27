import { describe, expect, it, beforeEach, afterEach } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { PluginInput } from "@opencode-ai/plugin"
import type { ToolContext } from "@opencode-ai/plugin/tool"
import type { Part } from "@opencode-ai/sdk"
import { server } from "../src/plugin"
import { buildCompactTool, buildCurrentSessionMessageIDsTool, buildCurrentSessionMessageIDsToolWithClient, buildInstructionTool, buildInstructionToolWithClient, type CompactToolClient } from "../src/tool"
import { loadState, _clearCache, _setStorageDir } from "../src/state"
import { estimateVisibleTokens, maybeInjectReminder } from "../src/reminder"
import { applyCompactions } from "../src/hook"

const sid = "ses01TOOL00000000000000"

const messages: Array<{ info: { id: string; sessionID: string }; parts: Part[] }> = [
  { info: { id: "msg01A", sessionID: sid }, parts: [] },
  { info: { id: "msg01B", sessionID: sid }, parts: [] },
  { info: { id: "msg01C", sessionID: sid }, parts: [] },
  { info: { id: "msg01D", sessionID: sid }, parts: [] },
]

function client(): CompactToolClient {
  return {
    session: {
      messages: async () => ({ data: messages }),
    },
  }
}

function clientWith(data: Array<{ info: { id: string; sessionID: string }; parts: Part[] }>): CompactToolClient {
  return {
    session: {
      messages: async () => ({ data }),
    },
  }
}

function context(): ToolContext {
  return {
    sessionID: sid,
    messageID: "msg01CURRENT",
    agent: "build",
    directory: "/tmp/project",
    worktree: "/tmp/project",
    abort: new AbortController().signal,
    metadata: () => {},
    ask: async () => {},
  }
}

function executeCompactWithRawArgs(
  compact: ReturnType<typeof buildCompactTool>,
  args: unknown,
  ctx: ToolContext = context(),
) {
  return compact.execute(args as Parameters<typeof compact.execute>[0], ctx)
}

const pluginClient = {
  ...client(),
  config: {
    get: async () => ({ data: { compaction: { auto: false }, plugin: ["opencode-partial-compact"] } }),
  },
}

function pluginInput(directory: string): PluginInput {
  return {
    client: pluginClient as unknown as PluginInput["client"],
    project: {} as unknown as PluginInput["project"],
    directory,
    worktree: directory,
    experimental_workspace: { register: () => {} },
    serverUrl: new URL("http://127.0.0.1"),
    $: (() => {}) as unknown as PluginInput["$"],
  }
}

describe("partial_compact tool", () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "pc-tool-test-"))
    _setStorageDir(join(tempDir, "plugin", "opencode-partial-compact"))
    _clearCache()
  })

  afterEach(async () => {
    _setStorageDir(null)
    _clearCache()
    await rm(tempDir, { recursive: true, force: true })
  })

  it("compacts multiple disjoint ranges in one call", async () => {
    const compact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })

    const raw = await compact.execute({
      ranges: [
        { from_message_id: "msg01A", to_message_id: "msg01A", summary: "first stale detour" },
        { from_message_id: "msg01C", to_message_id: "msg01D", summary: "second stale detour" },
      ],
    }, context())
    const result = JSON.parse(typeof raw === "string" ? raw : raw.output) as { n_ranges_compacted: number; n_messages_replaced: number }

    expect(result.n_ranges_compacted).toBe(2)
    expect(result.n_messages_replaced).toBe(3)
    const state = await loadState(sid)
    expect(state.compactions.map(rec => rec.from_message_id)).toEqual(["msg01A", "msg01C"])
  })

  it("rejects attempts to compact another session in one call", async () => {
    const otherSid = "ses01OTHER000000000000"
    const compact = buildCompactTool({
      session: {
        messages: async (input) => ({
          data: input.path.id === sid
            ? messages
            : [
                { info: { id: "msg02A", sessionID: otherSid }, parts: [] },
                { info: { id: "msg02B", sessionID: otherSid }, parts: [] },
              ],
        }),
      },
    }, {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })

    const raw = await executeCompactWithRawArgs(compact, {
      ranges: [
        { from_message_id: "msg01A", to_message_id: "msg01A", summary: "current session stale context" },
        { session_id: otherSid, from_message_id: "msg02A", to_message_id: "msg02B", summary: "other session stale context" },
      ],
    })
    const result = JSON.parse(typeof raw === "string" ? raw : raw.output) as { error: string }

    expect(result.error).toContain("current session")
    expect((await loadState(sid)).compactions).toHaveLength(0)
    expect((await loadState(otherSid)).compactions).toHaveLength(0)
  })


  it("accepts a legacy selector only when it matches the current session", async () => {
    const compact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })

    const args = compact.args.ranges.parse([
      { target_session_id: sid, from_message_id: "msg01A", to_message_id: "msg01A", summary: "current session compatibility selector" },
    ])
    const raw = await executeCompactWithRawArgs(compact, {
      ranges: args,
    })
    const result = JSON.parse(typeof raw === "string" ? raw : raw.output) as { ranges_compacted: Array<{ session_id: string }> }

    expect(result.ranges_compacted[0].session_id).toBe(sid)
    expect((await loadState(sid)).compactions).toHaveLength(1)
  })

  it("rejects conflicting target_session_id and legacy session_id", async () => {
    const compact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })

    const raw = await executeCompactWithRawArgs(compact, {
      ranges: [{ target_session_id: "ses01A", session_id: "ses01B", from_message_id: "msg01A", to_message_id: "msg01A", summary: "conflicting selectors" }],
    })
    const result = JSON.parse(typeof raw === "string" ? raw : raw.output) as { error: string }

    expect(result.error).toContain("target_session_id and legacy session_id must match")
    expect((await loadState("ses01A")).compactions).toHaveLength(0)
    expect((await loadState("ses01B")).compactions).toHaveLength(0)
  })

  it("requires ranges without writing state", async () => {
    const compact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })

    const raw = await executeCompactWithRawArgs(compact, {})
    const result = JSON.parse(typeof raw === "string" ? raw : raw.output) as { error: string }

    expect(result.error).toContain("provide ranges")
    expect((await loadState(sid)).compactions).toHaveLength(0)
  })

  it("treats materialized empty optional session_id as current session", async () => {
    const batchCompact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })
    const currentSessionBatchRaw = await executeCompactWithRawArgs(batchCompact, {
      ranges: [{ session_id: "", from_message_id: "msg01C", to_message_id: "msg01C", summary: "current batch summary" }],
    })
    const currentSessionBatchResult = JSON.parse(typeof currentSessionBatchRaw === "string" ? currentSessionBatchRaw : currentSessionBatchRaw.output) as { ranges_compacted: Array<{ session_id: string }> }
    expect(currentSessionBatchResult.ranges_compacted[0].session_id).toBe(sid)
  })

  it("rejects batch ranges with empty summaries", async () => {
    const compact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })

    const raw = await compact.execute({
      ranges: [{ from_message_id: "msg01A", to_message_id: "msg01A", summary: "" }],
    }, context())
    const result = JSON.parse(typeof raw === "string" ? raw : raw.output) as { error: string }

    expect(result.error).toContain("each range must include")
    expect((await loadState(sid)).compactions).toHaveLength(0)
  })

  it("returns the named instruction block", async () => {
    const instructionTool = buildInstructionTool()
    const raw = await instructionTool.execute({}, context())
    const output = typeof raw === "string" ? raw : raw.output

    expect(output).toContain("<instruction name=\"agent-partial-compact\">")
    expect(output).toContain("Partial compaction replaces no-longer-needed messages")
    expect(output).not.toContain("Current-session message IDs for `partial_compact`")
  })

  it("keeps the client-backed instruction tool documentation-only", async () => {
    const instructionTool = buildInstructionToolWithClient(client())
    const raw = await instructionTool.execute({}, context())
    const output = typeof raw === "string" ? raw : raw.output

    expect(output).toContain("<instruction name=\"agent-partial-compact\">")
    expect(output).not.toContain("Current-session message IDs for `partial_compact`")
    expect(output).not.toContain("msg01A, msg01B, msg01C, msg01D")
  })

  it("returns current-session message IDs from the dedicated tool when client-backed", async () => {
    const messageIDsTool = buildCurrentSessionMessageIDsToolWithClient(client())
    const raw = await messageIDsTool.execute({}, context())
    const output = typeof raw === "string" ? raw : raw.output

    expect(output).toContain("Current-session message IDs for `partial_compact`")
    expect(output).toContain("msg01A, msg01B, msg01C, msg01D")
    expect(output).not.toContain("<instruction name=\"opencode-partial-compact\">")
  })

  it("returns an empty current-session message ID list when the dedicated tool has no client", async () => {
    const messageIDsTool = buildCurrentSessionMessageIDsTool()
    const raw = await messageIDsTool.execute({}, context())
    const output = typeof raw === "string" ? raw : raw.output

    expect(output).toContain("Current-session message IDs for `partial_compact`")
    expect(output).toContain("No current-session message IDs are available yet")
    expect(output).not.toContain("<instruction name=\"opencode-partial-compact\">")
  })

  it("returns an empty current-session message ID list when messages cannot be loaded", async () => {
    const failingClient: CompactToolClient = {
      session: {
        messages: async () => { throw new Error("session unavailable") },
      },
    }
    const messageIDsTool = buildCurrentSessionMessageIDsToolWithClient(failingClient)
    const raw = await messageIDsTool.execute({}, context())
    const output = typeof raw === "string" ? raw : raw.output

    expect(output).not.toContain("<instruction name=\"opencode-partial-compact\">")
    expect(output).toContain("No current-session message IDs are available yet")
  })

  it("caps current-session message ID snapshots", async () => {
    const manyMessages = Array.from({ length: 130 }, (_, idx) => ({
      info: { id: `msg${String(idx).padStart(3, "0")}`, sessionID: sid },
      parts: [] as Part[],
    }))
    const messageIDsTool = buildCurrentSessionMessageIDsToolWithClient(clientWith(manyMessages))
    const raw = await messageIDsTool.execute({}, context())
    const output = typeof raw === "string" ? raw : raw.output

    expect(output).toContain("34 older middle IDs omitted")
    expect(output).toContain("msg000")
    expect(output).toContain("msg129")
    expect(output).not.toContain("msg030")
  })

  it("registers separate instruction and message-ID tools from the plugin server", async () => {
    const projectDir = join(tempDir, "project")
    const configDir = join(projectDir, ".opencode")
    await mkdir(configDir, { recursive: true })
    await writeFile(join(configDir, "opencode-partial-compact.jsonc"), '{ "debug_log_path": null }')
    const hooks = await server(pluginInput(projectDir))
    if (!hooks.tool) throw new Error("expected plugin server to register tools")
    const raw = await hooks.tool.partial_compact_instructions.execute({}, context())
    const instructionOutput = typeof raw === "string" ? raw : raw.output
    const idsRaw = await hooks.tool.partial_compact_current_session_message_ids.execute({}, context())
    const idsOutput = typeof idsRaw === "string" ? idsRaw : idsRaw.output

    expect(instructionOutput).toContain("<instruction name=\"agent-partial-compact\">")
    expect(instructionOutput).not.toContain("Current-session message IDs for `partial_compact`")
    expect(idsOutput).toContain("Current-session message IDs for `partial_compact`")
    expect(idsOutput).toContain("msg01A, msg01B, msg01C, msg01D")
  })

  it("omits message IDs hidden by existing current-session compactions", async () => {
    await loadState(sid)
    const compact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })
    await compact.execute({
      ranges: [{ from_message_id: "msg01A", to_message_id: "msg01B", summary: "old range already compacted" }],
    }, context())

    const messageIDsTool = buildCurrentSessionMessageIDsToolWithClient(client())
    const raw = await messageIDsTool.execute({}, context())
    const output = typeof raw === "string" ? raw : raw.output

    expect(output).toContain("msg01C, msg01D")
    expect(output).not.toContain("msg01A")
    expect(output).not.toContain("msg01B")
  })

  it("rebaselines reminder cadence immediately after a successful compaction", async () => {
    const compact = buildCompactTool(client(), {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 16000,
    })

    await compact.execute({
      ranges: [{ from_message_id: "msg01A", to_message_id: "msg01B", summary: "old setup and command output are now durable elsewhere" }],
    }, context())

    const state = await loadState(sid)
    const visible = messages.map(msg => ({ info: msg.info, parts: [...msg.parts] }))
    applyCompactions(visible, state.compactions)

    expect(state.last_reminder?.message_id).toBe("msg01D")
    expect(state.last_reminder?.visible_token_estimate).toBe(estimateVisibleTokens(visible))
  })

  it("does not inject another reminder on the next turn after tool compaction", async () => {
    const bulkyMessages: Array<{ info: { id: string; sessionID: string }; parts: Part[] }> = [
      {
        info: { id: "msg01A", sessionID: sid },
        parts: [{ id: "prt01A", sessionID: sid, messageID: "msg01A", type: "text", text: "x".repeat(9000) }],
      },
      {
        info: { id: "msg01B", sessionID: sid },
        parts: [{ id: "prt01B", sessionID: sid, messageID: "msg01B", type: "text", text: "keep" }],
      },
    ]
    const cfg = {
      enabled: true,
      max_summary_chars: 2000,
      debug_log_path: null,
      reminder_enabled: true,
      reminder_interval_tokens: 100,
    }
    await maybeInjectReminder({ sessionID: sid, output: { system: [] }, messages: bulkyMessages, cfg })
    const compact = buildCompactTool(clientWith(bulkyMessages), cfg)
    await compact.execute({
      ranges: [{
        from_message_id: "msg01A",
        to_message_id: "msg01A",
        summary: "bulky raw output was summarized after its conclusion became durable",
      }],
    }, context())
    const output = { system: [] as string[] }

    await maybeInjectReminder({ sessionID: sid, output, messages: bulkyMessages, cfg })

    expect(output.system).toHaveLength(0)
  })
})
