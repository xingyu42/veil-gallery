/**
 * Canonical Image URL helper (pure client/server module).
 * Always returns `/api/image/{id}` with no cache-busting query (see GLOSSARY.md).
 */
export function imageUrl(id: number | string): string {
  return `/api/image/${id}`;
}
