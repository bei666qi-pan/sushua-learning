import { v7 as uuidv7 } from "uuid";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import { DocumentParseError } from "./document-parser";
import { BAIDU_OCR_PRODUCT, BAIDU_OCR_PROVIDER } from "./baidu-ocr/baidu-client";

export type DocumentParseLedger = {
  reserve(input: { estimatedPages: number }): Promise<string>;
  settle(input: {
    reservationId: string;
    pages: number;
    requestId: string;
    engineVersion: string;
    durationMs: number;
    parseMode: string;
  }): Promise<{ cost: string; billedPages: number }>;
  fail(reservationId: string, errorCode: string): Promise<void>;
  markUnknown(reservationId: string, errorCode: string): Promise<void>;
};

export function createDocumentParseLedger(
  runtime: PostgresRuntime,
  context: { jobId: string; expectedAttempt: number },
): DocumentParseLedger {
  const { jobId, expectedAttempt } = context;
  if (!uuid(jobId) || !Number.isInteger(expectedAttempt) || expectedAttempt < 1) {
    throw new Error("invalid_document_parse_ledger");
  }
  return {
    async reserve(input) {
      const id = uuidv7();
      try {
        return await runtime.withTenant({ learnerId: jobId }, async ({ query }) => {
          const result = await query<{ id: string | null }>(
            "SELECT reserve_document_parse_v1($1,$2,$3,$4,$5,$6) AS id",
            [jobId, expectedAttempt, id, BAIDU_OCR_PROVIDER, BAIDU_OCR_PRODUCT, input.estimatedPages],
          );
          const actual = result.rows[0]?.id;
          if (actual === null) throw new DocumentParseError("parse_budget_exceeded", false);
          if (actual !== id) throw new Error("document_parse_reservation_mismatch");
          return actual;
        });
      } catch (error) {
        if (error instanceof DocumentParseError) throw error;
        throw mapLedgerError(error);
      }
    },
    async settle(input) {
      try {
        return await runtime.withTenant({ learnerId: jobId }, async ({ query }) => {
          const result = await query<{ result: { cost: string | number; billed_pages: number } }>(
            "SELECT settle_document_parse_v1($1,$2,$3,$4,$5::jsonb) AS result",
            [jobId, expectedAttempt, input.reservationId, "settled", JSON.stringify({
              pages: input.pages,
              requestId: input.requestId,
              engineVersion: input.engineVersion,
              durationMs: input.durationMs,
              parseMode: input.parseMode,
            })],
          );
          const row = result.rows[0]?.result;
          const billedPages = Number(row?.billed_pages);
          const cost = row && (typeof row.cost === "string" || typeof row.cost === "number") ? String(row.cost) : "";
          if (!cost || !Number.isInteger(billedPages)) throw new Error("invalid_document_parse_settlement");
          return { cost, billedPages };
        });
      } catch (error) {
        if (error instanceof DocumentParseError) throw error;
        throw mapLedgerError(error);
      }
    },
    async fail(reservationId, errorCode) {
      await finish(runtime, jobId, expectedAttempt, reservationId, "failed", errorCode);
    },
    async markUnknown(reservationId, errorCode) {
      await finish(runtime, jobId, expectedAttempt, reservationId, "unknown", errorCode);
    },
  };
}

async function finish(
  runtime: PostgresRuntime,
  jobId: string,
  expectedAttempt: number,
  reservationId: string,
  state: "failed" | "unknown",
  errorCode: string,
) {
  try {
    await runtime.withTenant({ learnerId: jobId }, ({ query }) => query(
      "SELECT settle_document_parse_v1($1,$2,$3,$4,$5::jsonb)",
      [jobId, expectedAttempt, reservationId, state, JSON.stringify({ errorCode })],
    ));
  } catch (error) {
    throw mapLedgerError(error);
  }
}

export function mapLedgerError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("document_parse_not_configured")) return new DocumentParseError("parse_not_configured", false);
  if (message.includes("parse_budget_exceeded")) return new DocumentParseError("parse_budget_exceeded", false);
  if (message.includes("document_parse_reservation_conflict")) return new DocumentParseError("ocr_unavailable", true);
  if (message.includes("document_parse_job_not_running")) return new DocumentParseError("document_service_unavailable", true);
  return error instanceof Error ? error : new Error("document_parse_ledger_failed");
}

function uuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
