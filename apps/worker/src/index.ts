/** Answers every request until the routes exist. */
function fetch(): Response {
  return new Response(null, { status: 404 });
}

/** The cron run; no job exists yet. */
function scheduled(): void {}

/** The one Worker: requests under /api and the cron run each minute. */
export default { fetch, scheduled } satisfies ExportedHandler<Cloudflare.Env>;
