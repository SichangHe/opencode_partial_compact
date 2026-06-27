import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SHARED_PROMPTS_DIR = join(ROOT, "..", "..", "vendor", "agent_partial_compact_common", "prompts")

export function loadSharedPrompt(name: string): string {
  return readFileSync(join(SHARED_PROMPTS_DIR, name), "utf8").trim()
}

export function renderSharedPrompt(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key: string) => values[key] ?? match)
}

export const PCODX_PARTIAL_COMPACT_DEVELOPER_INSTRUCTIONS = [
  "PCODX partial compaction is available in this Codex session through dynamic tools.",
  loadSharedPrompt("partial-compact-instruction.md"),
  "Use visible `msg...` message ids or `cmp...` compacted-range ids in `partial_compact` ranges; call `partial_compact_current_session_message_ids` if you need to refresh the current visible id list.",
  "`cmp...` ids refer to already-compacted ranges and can be used as range endpoints when merging or replacing older summaries.",
  "After a successful PCODX compaction, the next upstream app-server turn starts from a fresh thread seeded only with the compacted ledger render.",
].join("\n")

export const PCODX_PARTIAL_COMPACT_TOOL_DESCRIPTION = renderSharedPrompt(loadSharedPrompt("partial-compact-tool-description.md"), {
  INSTRUCTION_POINTER: loadSharedPrompt("partial-compact-instruction-pointer.md"),
})

export const PCODX_PARTIAL_COMPACT_DYNAMIC_TOOLS = [
  {
    name: "partial_compact_instructions",
    description: loadSharedPrompt("partial-compact-instruction-tool-description.md"),
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "partial_compact_current_session_message_ids",
    description: loadSharedPrompt("current-session-message-ids-tool-description.md"),
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "partial_compact",
    description: PCODX_PARTIAL_COMPACT_TOOL_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        ranges: {
          type: "array",
          description: loadSharedPrompt("partial-compact-arg-ranges.md"),
          minItems: 1,
          items: {
            type: "object",
            properties: {
              from_message_id: { type: "string", description: loadSharedPrompt("partial-compact-range-from-message-id.md") },
              to_message_id: { type: "string", description: loadSharedPrompt("partial-compact-range-to-message-id.md") },
              summary: { type: "string", description: loadSharedPrompt("partial-compact-range-summary.md") },
            },
            required: ["from_message_id", "to_message_id", "summary"],
            additionalProperties: false,
          },
        },
      },
      required: ["ranges"],
      additionalProperties: false,
    },
  },
]
