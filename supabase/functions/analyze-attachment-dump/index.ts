// DROME Attachment Dump analysis stub.
//
// Expected request:
// {
//   file_url?: string,
//   base64?: string,
//   file_type: string,
//   user_id: string,
//   source: "camera" | "gallery" | "file"
// }
//
// Expected response:
// {
//   can_extract_tasks: boolean,
//   reason?: string,
//   tasks: Array<{
//     title: string,
//     category?: string,
//     importance?: string,
//     estimated_minutes?: number,
//     preferred_time?: string,
//     due_date?: string,
//     due_time?: string,
//     confidence?: number
//   }>
// }
//
// TODO: Connect this Edge Function to secure OCR / multimodal AI processing.
// Do not call OpenAI, Claude, or any external AI API directly from the mobile app.
// Keep provider API keys in Supabase Edge Function secrets only.

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json' },
    });
  }

  try {
    await req.json();

    return new Response(
      JSON.stringify({
        status: 'not_implemented',
        can_extract_tasks: false,
        reason: "Attachment analysis isn't connected yet.",
        tasks: [],
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  } catch {
    return new Response(
      JSON.stringify({
        can_extract_tasks: false,
        reason: 'Invalid request body.',
        tasks: [],
      }),
      {
        status: 400,
        headers: { 'content-type': 'application/json' },
      },
    );
  }
});
