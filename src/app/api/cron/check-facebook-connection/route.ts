import { connection, NextResponse } from "next/server";

const GRAPH_API = "https://graph.facebook.com/v27.0";
const PAGE_ID = "1486405157887685";

type GraphError = {
  error?: {
    code?: number;
    type?: string;
    message?: string;
    error_subcode?: number;
  };
};

export const maxDuration = 30;

export async function GET(request: Request) {
  await connection();

  const cronSecret = process.env.CRON_SECRET;
  const systemToken = process.env.META_SYSTEM_USER_ACCESS_TOKEN;

  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  if (!systemToken) {
    return NextResponse.json(
      { success: false, error: "Facebook system-user token is not configured." },
      { status: 503 },
    );
  }

  try {
    const headers = {
      Authorization: `Bearer ${systemToken}`,
    };

    const [accountsResponse, permissionsResponse] = await Promise.all([
      fetch(
        `${GRAPH_API}/me/accounts?fields=id,name,tasks&limit=100`,
        { headers, cache: "no-store", signal: AbortSignal.timeout(15000) },
      ),
      fetch(
        `${GRAPH_API}/me/permissions`,
        { headers, cache: "no-store", signal: AbortSignal.timeout(15000) },
      ),
    ]);

    const [accountsBody, permissionsBody] = await Promise.all([
      accountsResponse.json() as Promise<{
        data?: Array<{ id: string; name?: string; tasks?: string[] }>;
      } & GraphError>,
      permissionsResponse.json() as Promise<{
        data?: Array<{ permission: string; status: string }>;
      } & GraphError>,
    ]);

    if (!accountsResponse.ok || accountsBody.error) {
      return NextResponse.json(
        {
          success: false,
          check: "page_access",
          httpStatus: accountsResponse.status,
          metaErrorCode: accountsBody.error?.code ?? null,
          metaErrorSubcode: accountsBody.error?.error_subcode ?? null,
          metaErrorType: accountsBody.error?.type ?? null,
          metaMessage: accountsBody.error?.message ?? "Meta returned no error description.",
        },
        { status: 502 },
      );
    }

    if (!permissionsResponse.ok || permissionsBody.error) {
      return NextResponse.json(
        {
          success: false,
          check: "permissions",
          httpStatus: permissionsResponse.status,
          metaErrorCode: permissionsBody.error?.code ?? null,
          metaErrorSubcode: permissionsBody.error?.error_subcode ?? null,
          metaErrorType: permissionsBody.error?.type ?? null,
          metaMessage: permissionsBody.error?.message ?? "Meta returned no error description.",
        },
        { status: 502 },
      );
    }

    const page = accountsBody.data?.find((account) => account.id === PAGE_ID);
    const grantedPermissions = (permissionsBody.data ?? [])
      .filter((item) => item.status === "granted")
      .map((item) => item.permission)
      .sort();

    const pageTasks = page?.tasks ?? [];

    return NextResponse.json({
      success: true,
      pageFound: Boolean(page),
      page: page
        ? { id: page.id, name: page.name ?? null, tasks: pageTasks }
        : null,
      canCreateContent: pageTasks.includes("CREATE_CONTENT"),
      grantedPermissions,
      checkedAt: new Date().toISOString(),
      note: "Read-only check. No media was uploaded and no post was created.",
    });
  } catch {
    return NextResponse.json(
      {
        success: false,
        error: "Could not complete the read-only Meta connection check.",
      },
      { status: 502 },
    );
  }
}
