import { after, connection, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateFolderAccountDeliveries } from "@/lib/auto-pilot/generate-folder-account-deliveries";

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
        const summary = await generateFolderAccountDeliveries({ supabase });
        console.info("Folder/account Auto-Pilot scheduling completed:", summary);
      } catch (error) {
        console.error("Folder/account Auto-Pilot scheduling failed:", error);
      }
    });
    return NextResponse.json({
      success: true,
      message: "Folder/account Auto-Pilot scheduling started.",
    }, { status: 202 });
  } catch (error) {
    console.error("Could not start folder/account scheduler:", error);
    return NextResponse.json({ error: "Could not start the scheduler." }, { status: 500 });
  }
}
