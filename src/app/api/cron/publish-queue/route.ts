import { NextResponse } from "next/server";

// Legacy approval-queue publishing is retired.
// Folder/account Auto-Pilot is the only active publishing workflow.
export async function GET() {
  return NextResponse.json(
    {
      success: false,
      error: "The legacy publishing queue is disabled. Use folder/account Auto-Pilot.",
    },
    { status: 410 },
  );
}
