// Count reports via the access log. Never persist URLs, cookies, or payloads.
export async function POST(request: Request) {
  await request.body?.cancel().catch(() => {});
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
