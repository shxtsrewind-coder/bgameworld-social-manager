import { after, connection, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateFolderAccountDeliveries } from "@/lib/auto-pilot/generate-folder-account-deliveries";
import { publishFolderAccountDeliveries } from "@/lib/auto-pilot/publish-folder-account-deliveries";
import { refreshAccountStats, type StatsRefreshSummary } from "@/lib/stats/refresh-account-stats";

export const maxDuration = 300;

const RUN_LOG_DAYS = 7;

/** Best-effort run log for the dashboard; never blocks posting if it fails. */
async function startRunLog(supabase: SupabaseClient): Promise<number | null> {
  try {
    const { data, error } = await supabase.from("autopilot_runs").insert({}).select("id").single();
    if (error) throw error;
    const cutoff = new Date(Date.now() - RUN_LOG_DAYS * 24 * 60 * 60 * 1000).toISOString();
    await supabase.from("autopilot_runs").delete().lt("started_at", cutoff);
    return data.id as number;
  } catch (error) {
    console.warn("Could not record the Auto-Pilot run:", error);
    return null;
  }
}

async function finishRunLog(supabase: SupabaseClient, runId: number | null, summary: Record<string, unknown>, error?: string) {
  if (runId === null) return;
  const { error: updateError } = await supabase.from("autopilot_runs")
    .update({ finished_at: new Date().toISOString(), summary, error: error ?? null })
    .eq("id", runId);
  if (updateError) console.warn("Could not finish the Auto-Pilot run record:", updateError);
}

export async function GET(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Scheduler authentication is not configured." }, { status: 500 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const supabase = createAdminClient();
    const runId = await startRunLog(supabase);
    after(async () => {
      try {
        const scheduling = await generateFolderAccountDeliveries({ supabase });
        console.info("Folder/account Auto-Pilot scheduling completed:", scheduling);

        // Keep each invocation capped at five per invocation to keep the run bounded.
        // Remaining due deliveries are picked up on the next scheduler tick.
        const publishing = await publishFolderAccountDeliveries({ supabase, batchSize: 5 });
        console.info("Folder/account Auto-Pilot publishing completed:", publishing);

        // Follower/subscriber counts, at most hourly; never blocks posting.
        let stats: StatsRefreshSummary = { checked: 0, refreshed: 0, errors: [] };
        try {
          stats = await refreshAccountStats({ supabase });
        } catch (error) {
          stats.errors.push(error instanceof Error ? error.message : "Could not refresh account stats.");
        }

        const errors = [...scheduling.errors, ...publishing.errors];
        await finishRunLog(supabase, runId, {
          scheduled: scheduling.deliveriesCreated + scheduling.deliveriesRequeued,
          published: publishing.published,
          failed: publishing.failed,
          uncertain: publishing.uncertain,
          skipped: publishing.skipped,
          foldersUsedUp: scheduling.foldersUsedUp,
          errorCount: errors.length,
          errors: errors.slice(0, 5).map((message) => message.slice(0, 300)),
          statsRefreshed: stats.refreshed,
          statsErrors: stats.errors.slice(0, 5),
        });
      } catch (error) {
        console.error("Folder/account Auto-Pilot run failed:", error);
        await finishRunLog(supabase, runId, {}, error instanceof Error ? error.message.slice(0, 500) : "Unknown error");
      }
    });
    return NextResponse.json({
      success: true,
      message: "Folder/account Auto-Pilot run started.",
    }, { status: 202 });
  } catch (error) {
    console.error("Could not start the folder/account Auto-Pilot run:", error);
    return NextResponse.json({ error: "Could not start Auto-Pilot." }, { status: 500 });
  }
}
