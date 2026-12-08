const ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => {
    const entity = ENTITIES[c];
    if (entity === undefined) throw new Error(`escapeHtml: no entity for ${JSON.stringify(c)}`);
    return entity;
  });
}

export function fill(text: string, values: Readonly<Record<string, string>>, file: string): string {
  const placeholder = /\{\{([A-Z_]+)\}\}/g;
  if (text.replace(placeholder, "").includes("{{")) throw new Error(`${file}: a {{ is not a {{NAME}} placeholder`);
  return text.replace(placeholder, (_, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) throw new Error(`${file}: no value for {{${name}}}`);
    return value;
  });
}
