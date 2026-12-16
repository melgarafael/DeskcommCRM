import { type NextRequest } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { gatherDigestData, formatDigestMessage } from "@/lib/cadence/daily-digest";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const cronSecret = req.headers.get("authorization")?.replace("Bearer ", "");
  if (cronSecret !== process.env.CRON_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const admin = createAdminClient();

    const { data: orgs } = await admin
      .from("organizations")
      .select("id")
      .eq("is_active", true);

    if (!orgs || orgs.length === 0) {
      return Response.json({ digests_sent: 0, message: "Nenhuma org ativa" });
    }

    const results: { org_id: string; user_id: string; preview: string }[] = [];

    for (const org of orgs) {
      const { data: sdrUsers } = await admin
        .from("cadence_activities")
        .select("assigned_to")
        .eq("organization_id", org.id)
        .eq("status", "pending")
        .not("assigned_to", "is", null);

      if (!sdrUsers || sdrUsers.length === 0) continue;

      const uniqueUserIds = [
        ...new Set(sdrUsers.map((u) => u.assigned_to as string)),
      ];

      for (const userId of uniqueUserIds) {
        const data = await gatherDigestData(admin, org.id, userId);
        const message = formatDigestMessage(data);

        results.push({
          org_id: org.id,
          user_id: userId,
          preview: message.slice(0, 200),
        });

        logger.info("daily-digest.generated", {
          org_id: org.id,
          user_id: userId,
          activities: data.activities_today.total,
        });
      }
    }

    logger.info("daily-digest.cron.completed", {
      digests_sent: results.length,
    });

    return Response.json({
      digests_sent: results.length,
      results,
    });
  } catch (err) {
    logger.error("daily-digest.cron.failed", {
      error: err instanceof Error ? err.message : "unknown",
    });
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
