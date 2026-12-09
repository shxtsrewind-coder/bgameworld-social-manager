
import { Suspense } from "react";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const instant = false;

export default function SupabaseTestPage() {
  return (
    <main className="min-h-screen bg-slate-950 p-10 text-white">
      <div className="mx-auto max-w-2xl">
        <h1 className="mb-6 text-3xl font-bold">
          BGameWorld Supabase Test
        </h1>

        <Suspense
          fallback={
            <div className="rounded-xl border border-slate-700 p-6">
              Checking Supabase connection...
            </div>
          }
        >
          <SupabaseTestContent />
        </Suspense>
      </div>
    </main>
  );
}

async function SupabaseTestContent() {
  await connection();

  const supabase = await createClient();

  const { data, error } = await supabase
    .from("content_categories")
    .select("*")
    .limit(1);

  if (error) {
    return (
      <div className="rounded-xl border border-red-500 bg-red-950 p-6">
        <h2 className="text-xl font-bold text-red-300">
          Connection test returned an error
        </h2>
        <p className="mt-3">{error.message}</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-green-500 bg-green-950 p-6">
      <h2 className="text-xl font-bold text-green-300">
        Supabase is responding!
      </h2>
      <p className="mt-3">
        Your dashboard successfully queried the database.
      </p>
      <p className="mt-3">
        Rows returned: {data?.length ?? 0}
      </p>
    </div>
  );
}