// Edge Function modules imported by the tests read the global Deno. `deno check` (functions:check)
// types those modules against the real Deno API; this covers only what the tests reach.
declare namespace Deno {
  const args: string[]
  const env: { get(name: string): string | undefined }
  function exit(code?: number): never
  function readTextFile(path: string | URL): Promise<string>
  function readTextFileSync(path: string | URL): string
  function writeTextFile(path: string | URL, data: string): Promise<void>
  function serve(handler: (request: Request) => Response | Promise<Response>): unknown
}
