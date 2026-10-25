import { getCollection, type CollectionEntry } from "astro:content";

export type Doc = CollectionEntry<"docs">;

export const SECTIONS = ["Get started", "How-to guides", "Concepts", "Reference"] as const;

export async function orderedDocs(): Promise<Doc[]> {
  const docs = await getCollection("docs");
  return docs.sort(
    (a, b) =>
      SECTIONS.indexOf(a.data.section) - SECTIONS.indexOf(b.data.section) ||
      a.data.order - b.data.order,
  );
}

export function docPath(doc: Doc): string {
  return doc.id === "index" ? "/" : `/${doc.id}`;
}

export function withBase(path: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/+$/, "");
  return `${base}${path}` || "/";
}
