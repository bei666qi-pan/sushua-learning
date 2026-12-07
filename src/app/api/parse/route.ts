import {withRequestLanguage} from '@/i18n/generation';
import {resultText} from '@/features/energy/usage-v2';
import {directEnergy} from '@/features/energy/direct';
import {siteEnergyUnlimited} from '@/features/energy/server';
import {withCapacityBoundary} from '@/features/capacity/server';
import { NextResponse } from "next/server";
import { orchestrateParse } from "@/lib/parse-orchestrator";
import { aiConfigured, budgetState, chatJSON, recordUsage, EXTRACT_SYSTEM_PROMPT } from "@/lib/deepseek";
import { allow, clientIp } from "@/lib/ratelimit";
import type { DraftQuestion } from "@/lib/types";
import type { ParseMode, QuestionMeta } from "@/lib/import-types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

class ParseRequestError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

interface ParseRequestData {
  text: string;
  filename: string;
  mode: ParseMode;
  confirmFullAi: boolean;
  currentQuestions?: DraftQuestion[];
  currentQuestionMeta?: QuestionMeta[];
  editedBlockIds?: string[];
  deletedBlockIds?: string[];
}

function normalizeMode(value: unknown): ParseMode | null {
  return value === "fast" || value === "repair" || value === "full_ai" ? value : null;
}

async function readRequest(req: Request): Promise<ParseRequestData> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    throw new ParseRequestError("extract_failed", "请先粘贴或输入文字后再解析");
  }
  const body = await req.json() as Record<string, unknown>;
  const mode = normalizeMode(body.mode ?? "fast");
  if (!mode) throw new ParseRequestError("extract_failed", "解析模式无效");
  const text = String(body.text ?? "");
  if (text.length > 500_000) throw new ParseRequestError("text_limit_exceeded", "文字超过 500,000 字限制，请拆分后重试");
  return {
    text,
    filename: String(body.filename ?? ""),
    mode,
    confirmFullAi: body.confirmFullAi === true,
    currentQuestions: Array.isArray(body.currentQuestions) ? body.currentQuestions as DraftQuestion[] : undefined,
    currentQuestionMeta: Array.isArray(body.currentQuestionMeta) ? body.currentQuestionMeta as QuestionMeta[] : undefined,
    editedBlockIds: Array.isArray(body.editedBlockIds) ? body.editedBlockIds.map(String) : undefined,
    deletedBlockIds: Array.isArray(body.deletedBlockIds) ? body.deletedBlockIds.map(String) : undefined,
  };
}

async function aiUnavailableReason(req: Request, mode: ParseMode): Promise<string> {
  if (mode === "fast") return "";
  if (!aiConfigured()) return "ai_not_configured";
  if (budgetState().broken&&!await siteEnergyUnlimited()) return "budget_breaker";
  if (!await allow(`parse:${clientIp(req)}`, 5, 3_600_000)) return "rate_limited";
  return "";
}

async function capacityPost(req: Request) {
  let input: ParseRequestData;
  try {
    input = await readRequest(req);
  } catch (error) {
    if (error instanceof ParseRequestError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.code === "text_limit_exceeded" ? 400 : 422 });
    }
    return NextResponse.json({ error: "请求无法识别，请重试", code: "extract_failed" }, { status: 422 });
  }

  if (!input.text.trim()) {
    return NextResponse.json({ error: "没有可解析的文字内容", code: "empty_text" }, { status: 422 });
  }
  if (input.mode === "full_ai" && !input.confirmFullAi) {
    return NextResponse.json({ error: "全文重解析会替换当前结果，请先确认", code: "confirmation_required" }, { status: 409 });
  }

  const aiSkipReason = await aiUnavailableReason(req, input.mode);
  const energy=directEnergy(req,'legacy-parse','document',Math.ceil(input.text.length/1000),JSON.stringify(input),undefined,[input.text]);
  try{
  const result = await orchestrateParse({
    text: input.text,
    mode: input.mode,
    currentQuestions: input.currentQuestions,
    currentQuestionMeta: input.currentQuestionMeta,
    editedBlockIds: input.editedBlockIds,
    deletedBlockIds: input.deletedBlockIds,
    aiSkipReason,
    ai: async (text) => {const budget=await energy.prepare();return energy.run(async()=>{
      if (budgetState().broken&&!await siteEnergyUnlimited()) throw new Error("budget_breaker");
      const response = await chatJSON(EXTRACT_SYSTEM_PROMPT, text, budget?.maxOutputTokens??2000);
      if (!response) return null;
      recordUsage(response.usage);
      return response.content;
    });},
  });

  await energy.finish(result.questions.length>0,undefined,resultText(result.questions));
  const response=NextResponse.json({
    filename: input.filename,
    ...result,
  });
  if(energy.cookie)response.headers.set('set-cookie',energy.cookie);return response;
  }catch(error){await energy.finish(false);throw error;}
}

export const POST=withRequestLanguage(withCapacityBoundary(capacityPost));
