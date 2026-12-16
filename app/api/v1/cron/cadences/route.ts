import { type NextRequest } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { processAutoActivities } from "@/lib/cadence/auto-dispatch";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get("authorization")?.replace("Bearer ", "");
  if (cronSecret !== process.env.CRON_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const admin = createAdminClient();
    const result = await processAutoActivities(admin);
    logger.info("cadences.cron.completed", result);
    return Response.json(result);
  } catch (err) {
    logger.error("cadences.cron.failed", {
      error: err instanceof Error ? err.message : "unknown",
    });
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
