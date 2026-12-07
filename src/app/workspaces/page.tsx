import React from "react";
import {LibraryList} from "@/features/workspace/library-list";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { WorkspaceLibrary } from "./workspace-library";
import {StudySelector} from "@/features/workspace/study-selector";
import {getStudyCapabilities} from "@/features/workspace/study-capabilities";
import { parseStudyIntent, parsePendingClaim } from "@/features/workspace/navigation";

export const dynamic = "force-dynamic";

export default async function WorkspacesPage({ searchParams }: { searchParams: Promise<{ claim?: string; intent?:string }> }) {
  const query=await searchParams;
  const intent=parseStudyIntent(query.intent);
  const capabilities=getStudyCapabilities();
  if(intent)return <StudySelector intent={intent} enabled={capabilities.library && capabilities[intent]}/>;
  if (!capabilities.library) return <main className="study-shell"><LibraryList capabilities={capabilities}/></main>;
  const pendingClaimId = parsePendingClaim((await searchParams).claim);
  const practiceEnabled = isFeatureEnabled("server_attempts") && isFeatureEnabled("grounded_generation");
  return <WorkspaceLibrary claimEnabled={isFeatureEnabled("guest_claim")} pendingClaimId={pendingClaimId} practiceEnabled={practiceEnabled} generationEnabled={isFeatureEnabled("grounded_generation")} wrongEnabled={isFeatureEnabled("wrong_questions_v2")} reviewsEnabled={isFeatureEnabled("flashcards_v1") && isFeatureEnabled("fsrs_v1")} decksEnabled={isFeatureEnabled("flashcards_v1")} uploadsEnabled={isFeatureEnabled("async_ingestion")} />;
}
