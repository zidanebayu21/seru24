// Deteksi fungsi RPC yang belum ada di database (migrasi belum dijalankan), bersama web dan mobile.

/** true bila PostgREST menjawab fungsi tidak ditemukan (PGRST202). */
export const isMissingFunction = (error: unknown): boolean =>
  /PGRST202|Could not find the function/.test(error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? ''))
