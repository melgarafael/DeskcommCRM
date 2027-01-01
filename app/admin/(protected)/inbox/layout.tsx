import type { ReactNode } from "react";
import { MolduraDoInbox } from "./_components/MolduraDoInbox";

export default function AdminInboxLayout({ children }: { children: ReactNode }) {
  return <MolduraDoInbox>{children}</MolduraDoInbox>;
}
