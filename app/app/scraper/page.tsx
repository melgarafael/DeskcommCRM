import type { Metadata } from "next";

import { Scraper } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scraper" };

export default function ScraperPage() {
  return <Scraper />;
}
