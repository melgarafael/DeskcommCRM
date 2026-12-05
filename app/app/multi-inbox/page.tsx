import type { Metadata } from "next";

import { MultiInbox } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Multi-inbox" };

export default function MultiInboxPage() {
  return <MultiInbox />;
}
