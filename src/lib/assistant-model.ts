import "server-only";
import { GoogleGenAI, Type } from "@google/genai";
import { parseAssistantPlan, type ModelPlan } from "./assistant-plan";
import { config } from "./config";
import { thinkingLevel } from "./interpreters/gemini";
import type { Todo } from "./types";

const PLAN_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    ranks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          priority: { type: Type.STRING, enum: ["high", "normal", "low"] },
        },
        required: ["id", "priority"],
      },
    },
    picks: { type: Type.ARRAY, items: { type: Type.STRING } },
    moves: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          dueDate: { type: Type.STRING },
          timeOfDay: { type: Type.STRING, nullable: true },
        },
        required: ["id", "dueDate"],
      },
    },
    merges: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          keepId: { type: Type.STRING },
          dropId: { type: Type.STRING },
        },
        required: ["keepId", "dropId"],
      },
    },
    suggestComplete: { type: Type.ARRAY, items: { type: Type.STRING } },
    suggestDelete: { type: Type.ARRAY, items: { type: Type.STRING } },
    brief: { type: Type.STRING },
  },
  required: ["ranks", "picks", "moves", "merges", "suggestComplete", "suggestDelete", "brief"],
};

/**
 * Titles, ids and dates only. Transcripts and source links stay out, same rule
 * as capture: the model does not receive anything but the list it must rank.
 */
function buildAssistantPrompt(todos: Todo[], today: string, tz: string): string {
  const lines =
    todos.length === 0
      ? "(no open todos)"
      : todos
          .map(
            (todo) =>
              `- id=${todo.id} :: ${todo.title} :: due=${todo.dueDate ?? "none"} :: time=${todo.timeOfDay ?? "none"}`,
          )
          .join("\n");
  return `You plan one person's day. Return ONE JSON object matching the schema. Do not add commentary.

Today is ${today} (timezone ${tz}).

Open todos:
${lines}

Rules:
- picks: at most 3 ids that should be due today. Prefer overdue and time-sensitive titles.
- moves: set a dueDate of today or later for any overdue todo you do not pick. Never use a past date.
- merges: same task said twice. keepId stays, dropId is the duplicate.
- ranks: high, normal or low for each open id.
- suggestComplete and suggestDelete: only when the title itself says the task is finished or should be removed. Do not put those ids in picks.
- brief: one line naming the picks, titles only, no instructions.
Never invent an id.`;
}

export async function planWithGemini(
  todos: Todo[],
  today: string,
  tz: string,
): Promise<ModelPlan | null> {
  const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  const response = await ai.models.generateContent({
    model: config.geminiModel,
    contents: [{ role: "user", parts: [{ text: buildAssistantPrompt(todos, today, tz) }] }],
    config: {
      thinkingConfig: { thinkingLevel: thinkingLevel() },
      responseMimeType: "application/json",
      responseSchema: PLAN_SCHEMA,
    },
  });
  return parseAssistantPlan(response.text ?? "");
}
