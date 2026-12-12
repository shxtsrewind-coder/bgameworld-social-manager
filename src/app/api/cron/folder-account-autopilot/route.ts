import { after, connection, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateFolderAccountDeliveries } from "@/lib/auto-pilot/generate-folder-account-deliveries";
import { publishFolderAccountDeliveries } from "@/lib/auto-pilot/publish-folder-account-deliveries";

export const maxDuration = 300;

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
    after(async () => {
      try {
        const scheduling = await generateFolderAccountDeliveries({ supabase });
        console.info("Folder/account Auto-Pilot scheduling completed:", scheduling);

        // Keep each invocation capped at five per invocation to keep the run bounded.
        // Remaining due deliveries are picked up on the next scheduler tick.
        const publishing = await publishFolderAccountDeliveries({ supabase, batchSize: 5 });
        console.info("Folder/account Auto-Pilot publishing completed:", publishing);
      } catch (error) {
        console.error("Folder/account Auto-Pilot run failed:", error);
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
