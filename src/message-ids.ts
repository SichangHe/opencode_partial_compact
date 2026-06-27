import { loadPrompt, renderPrompt } from "./prompt-loader.js"

export type MessageIDLike = {
  info: { id: string; sessionID: string }
  parts?: ReadonlyArray<unknown>
}

const MAX_MESSAGE_IDS = 96
const HEAD_MESSAGE_IDS = 16

function messageIDLines(messages: readonly MessageIDLike[]): string {
  const usable = messages.filter(msg => !isPartialCompactionCarrier(msg))
  if (usable.length === 0) return "- No current-session message IDs are available yet."
  const visible = usable.length <= MAX_MESSAGE_IDS
    ? usable
    : [
      ...usable.slice(0, HEAD_MESSAGE_IDS),
      ...usable.slice(usable.length - (MAX_MESSAGE_IDS - HEAD_MESSAGE_IDS)),
    ]
  const lines: string[] = []
  for (let i = 0; i < visible.length; i += 8) {
    if (usable.length > MAX_MESSAGE_IDS && i === HEAD_MESSAGE_IDS) {
      lines.push(`- ... ${usable.length - MAX_MESSAGE_IDS} older middle IDs omitted; use message search/read tools for current session history if you need them ...`)
    }
    lines.push(`- ${visible.slice(i, i + 8).map(msg => msg.info.id).join(", ")}`)
  }
  return lines.join("\n")
}

function isPartialCompactionCarrier(message: MessageIDLike): boolean {
  return message.parts?.some(part => {
    if (!isRecord(part)) return false
    return part.synthetic === true && part.source === "opencode-partial-compact"
  }) ?? false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function currentSessionMessageIDReference(
  sessionID: string,
  messages: readonly MessageIDLike[],
): string {
  return renderPrompt(loadPrompt("current-session-message-ids.md"), {
    SESSION_ID: sessionID,
    MESSAGE_ID_LINES: messageIDLines(messages),
  })
}
