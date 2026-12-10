
import { after, connection, NextResponse } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { processPublishingQueue } from "@/lib/auto-pilot/process-publishing-queue";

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

    // Process one post per invocation.
    // The response returns immediately while publishing continues.
    after(async () => {
      try {
        const summary = await processPublishingQueue({
          supabase,
          batchSize: 1,
        });

        console.info("Background publishing completed:", summary);
      } catch (error) {
        console.error("Background publishing failed:", error);
      }
    });

    return NextResponse.json(
      {
        success: true,
        message: "Publishing worker started.",
      },
      { status: 202 },
    );
  } catch (error) {
    console.error("Could not start publishing worker:", error);

    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Unknown publishing worker error.",
      },
      { status: 500 },
    );
  }
}