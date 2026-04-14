import { toJSONSchema } from "zod/v4/core";
import { ALL_TOOLS, type ToolContext, type ToolDefinition } from "../tools";

/**
 * OpenAI / Gemini / Anthropic expect a JSON Schema object with type "object".
 * zod-to-json-schema only understands Zod v3; this project uses Zod v4, so we use Zod's native converter.
 */
function toolInputJsonSchema(
  tool: Pick<ToolDefinition<any, any>, "inputSchema">,
): Record<string, unknown> {
  try {
    const raw = toJSONSchema(tool.inputSchema, {
      target: "draft-07",
      io: "input",
    });
    const schema = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
    delete schema.$schema;
    if (schema.type !== "object") {
      return { type: "object", properties: {} };
    }
    return schema;
  } catch {
    return { type: "object", properties: {} };
  }
}

async function executeTool(
  toolName: string,
  toolInput: Record<string, unknown>,
  context: ToolContext,
): Promise<string> {
  const tool = ALL_TOOLS.find((t) => t.name === toolName);
  if (!tool) return `Unknown tool: "${toolName}"`;
  const result = await tool.execute(toolInput as never, context);
  return result.summary;
}

// OPENAI
export function toOpenAITools() {
  return ALL_TOOLS.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toolInputJsonSchema(tool),
    },
  }));
}

export async function handleOpenAIToolCall(
  toolName: string,
  toolArgs: Record<string, unknown>,
  context: ToolContext,
): Promise<string> {
  return executeTool(toolName, toolArgs, context);
}

// ANTHROPIC
export function toAnthropicTools() {
  return ALL_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: toolInputJsonSchema(tool),
  }));
}

export async function handleAnthropicToolCall(
  toolName: string,
  toolInput: Record<string, unknown>,
  context: ToolContext,
): Promise<string> {
  return executeTool(toolName, toolInput, context);
}

// GOOGLE GEMINI
export function toGeminiTools() {
  return {
    functionDeclarations: ALL_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: toolInputJsonSchema(tool),
    })),
  };
}

export async function handleGeminiToolCall(
  toolName: string,
  toolArgs: Record<string, unknown>,
  context: ToolContext,
): Promise<string> {
  return executeTool(toolName, toolArgs, context);
}
