import { AsyncLocalStorage } from "node:async_hooks";
import type { DocumentParsePath } from "./document-ir";

export const documentParseRoute = new AsyncLocalStorage<DocumentParsePath>();

export function currentDocumentParsePath(fallback: DocumentParsePath): DocumentParsePath {
  return documentParseRoute.getStore() ?? fallback;
}
