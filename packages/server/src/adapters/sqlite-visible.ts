// D128: the view every agent path reads messages through, so a post that is still pending or failed (the guest owner's own post in a
// mirror, stored before the host has it) is in none of them. Made by each of the three modules that open the messages database, in
// whatever order they open, and again by the store after it has added its columns (`SELECT *` fixes the columns the table has
// when the view is made). Does nothing while there is no messages table yet.
import type { DatabaseSync } from "node:sqlite";

export function ensureVisibleMessages(db: DatabaseSync): void {
  const cols = db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
  if (cols.length === 0) return;
  if (!cols.some((c) => c.name === "delivery")) db.exec("ALTER TABLE messages ADD COLUMN delivery TEXT");
  if (!cols.some((c) => c.name === "delivery_failure")) db.exec("ALTER TABLE messages ADD COLUMN delivery_failure TEXT");
  // The number a delivered post was sent at: the review rules (what the owner has seen) go by this, not by the later number it took.
  if (!cols.some((c) => c.name === "sent_seq")) db.exec("ALTER TABLE messages ADD COLUMN sent_seq INTEGER");
  db.exec("DROP VIEW IF EXISTS messages_visible");
  db.exec("CREATE VIEW messages_visible AS SELECT * FROM messages WHERE delivery IS NULL OR delivery = 'delivered'");
}
