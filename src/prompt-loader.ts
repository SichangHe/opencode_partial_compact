import { readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const moduleDir = dirname(fileURLToPath(import.meta.url))
const promptsDir = basename(moduleDir) === "src"
  ? join(moduleDir, "..", "vendor", "agent_partial_compact_common", "prompts")
  : join(moduleDir, "prompts")

export function loadPrompt(name: string): string {
  return readFileSync(join(promptsDir, name), "utf8").trim()
}

export function renderPrompt(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key: string) => values[key] ?? match)
}
