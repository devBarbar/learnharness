import type { LhMessage } from "../core/native-messages.ts";
import { notebookAttachmentsOf } from "../core/native-messages.ts";
import { changedPageAttachments } from "../core/contracts/notebook.ts";
import { stores } from "./stores.ts";

/** A saved answer keeps its pictures. If the app stopped before they were
 * marked as sent, the notebook would take them for drafts: the next stroke
 * would delete them, and they would go along with another answer. */
export function settleSentPages(chatId: string, messages: readonly LhMessage[] = stores.chatStore.getChat(chatId)?.messages ?? []) {
	const unsent = new Set(changedPageAttachments(stores.notebookStore.read(chatId)).map(a => a.file));
	if (!unsent.size) return;
	const sent = messages.flatMap(notebookAttachmentsOf).filter(a => unsent.has(a.file));
	if (sent.length) stores.notebookStore.markSent(chatId, sent);
}
