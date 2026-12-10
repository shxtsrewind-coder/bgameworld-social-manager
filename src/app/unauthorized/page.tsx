export default function UnauthorizedPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <section className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center shadow-2xl">
        <p className="text-sm font-semibold tracking-[0.3em] text-blue-400">
          BGAMEWORLD
        </p>
        <h1 className="mt-5 text-2xl font-bold">Access not assigned</h1>
        <p className="mt-3 text-sm leading-6 text-slate-400">
          Your account is signed in, but it does not currently have an application
          role. Ask the account owner to grant you access.
        </p>
        <form action="/login" method="get" className="mt-7">
          <button
            type="submit"
            className="rounded-xl border border-slate-700 px-5 py-3 text-sm font-semibold transition hover:bg-slate-800"
          >
            Return to sign in
          </button>
        </form>
      </section>
    </main>
  );
}
