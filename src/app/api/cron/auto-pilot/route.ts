
import { after, connection, NextResponse } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { generateDailyQueuesForEnabledUsers } from "@/lib/auto-pilot/generate-daily-queue";

export const maxDuration = 180;

export async function GET(request: Request) {
  await connection();

  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret) {
    console.error("CRON_SECRET is not configured.");

    return NextResponse.json(
      { error: "Scheduler authentication is not configured." },
      { status: 500 },
    );
  }

  const authorization = request.headers.get("authorization");

  if (authorization !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { error: "Unauthorized." },
      { status: 401 },
    );
  }

  try {
    const supabase = createAdminClient();

    after(async () => {
      try {
        const results = await generateDailyQueuesForEnabledUsers({
          supabase,
        });

        const summary = results.reduce(
          (totals, result) => ({
            usersProcessed: totals.usersProcessed + 1,
            postsQueued: totals.postsQueued + result.queued,
            postsSkipped: totals.postsSkipped + result.skipped,
            usersWithErrors:
              totals.usersWithErrors +
              (result.errors.length > 0 ? 1 : 0),
          }),
          {
            usersProcessed: 0,
            postsQueued: 0,
            postsSkipped: 0,
            usersWithErrors: 0,
          },
        );

        console.info("Daily Auto-Pilot queue generation completed:", {
          summary,
          results,
        });
      } catch (error) {
        console.error("Auto-Pilot queue generation failed:", error);
      }
    });

    return NextResponse.json(
      {
        success: true,
        message: "Daily queue generation started.",
      },
      { status: 202 },
    );
  } catch (error) {
    console.error("Could not start Auto-Pilot queue generation:", error);

    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Unknown scheduler error.",
      },
      { status: 500 },
    );
  }
}