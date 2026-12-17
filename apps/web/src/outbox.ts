// Messages the user sent that the server has not confirmed yet. Only a confirmation removes one,
// so a failed send, a reconnect or a resync never loses what the user typed (spec 08).
import { randomUuid } from "./uuid";
export type OutboxState = "sending" | "failed";
export interface Pending {
  readonly clientId: string;
  /** Sent with every attempt; the server dedupes on it, so a retry never stores a second copy. */
  readonly clientMessageId: string;
  readonly conversationId: string;
  readonly text: string;
  /** Set for a thread reply. */
  readonly parentSeq?: number;
  /** U10: files uploaded for this message, sent with it. */
  readonly attachmentIds?: readonly string[];
  state: OutboxState;
  error?: string;
}

export class Outbox {
  private items: Pending[] = [];
  private counter = 0;
  private frozen = false;

  /** After a revoked session: keep the text visible for copying, but never send it. */
  freeze(): void { this.frozen = true; }
  isFrozen(): boolean { return this.frozen; }
  /** Messages that may be sent now. Nothing while frozen. */
  ready(): readonly Pending[] {
    return this.frozen ? [] : this.items.filter((p) => p.state === "sending");
  }

  add(conversationId: string, text: string, parentSeq?: number, attachmentIds?: readonly string[]): string {
    if (this.frozen) throw new Error("signed out: nothing can be sent");
    const clientId = `local-${++this.counter}`;
    this.items.push({ clientId, clientMessageId: randomUuid(), conversationId, text, ...(parentSeq !== undefined ? { parentSeq } : {}), ...(attachmentIds && attachmentIds.length > 0 ? { attachmentIds: [...attachmentIds] } : {}), state: "sending" });
    return clientId;
  }
  confirm(clientId: string): void {
    this.items = this.items.filter((p) => p.clientId !== clientId);
  }
  /** Confirm from the echoed id on a live message. Returns false for an id this outbox did not send. */
  confirmByClientMessageId(clientMessageId: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((p) => p.clientMessageId !== clientMessageId);
    return this.items.length < before;
  }
  fail(clientId: string, error: string): void {
    const p = this.items.find((x) => x.clientId === clientId);
    if (p) { p.state = "failed"; p.error = error; }
  }
  retry(clientId: string): void {
    if (this.frozen) return;
    const p = this.items.find((x) => x.clientId === clientId);
    if (p) { p.state = "sending"; delete p.error; }
  }
  /** The owner chose to delete a message that failed to send. Only a failed one can go; a sending one cannot. */
  discard(clientId: string): void {
    this.items = this.items.filter((p) => !(p.clientId === clientId && p.state === "failed"));
  }
  /** Every pending message, across conversations (used by the sender to find one by id). */
  all(): readonly Pending[] { return this.items; }
  pending(conversationId: string): readonly Pending[] {
    return this.items.filter((p) => p.conversationId === conversationId);
  }
}
