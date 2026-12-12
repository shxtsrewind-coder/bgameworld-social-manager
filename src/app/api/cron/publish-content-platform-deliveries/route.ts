import { after, connection, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { processContentPlatformDeliveries } from "@/lib/auto-pilot/process-content-platform-deliveries";

export const maxDuration = 180;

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
        const summary = await processContentPlatformDeliveries({ supabase, batchSize: 1 });
        console.info("Folder/account delivery publishing completed:", summary);
      } catch (error) {
        console.error("Folder/account delivery publishing failed:", error);
      }
    });
    return NextResponse.json({
      success: true,
      message: "Folder/account delivery publishing started.",
    }, { status: 202 });
  } catch (error) {
    console.error("Could not start delivery publisher:", error);
    return NextResponse.json({ error: "Could not start the delivery publisher." }, { status: 500 });
  }
}
