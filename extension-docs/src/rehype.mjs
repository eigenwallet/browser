function visit(node, callback) {
  callback(node);
  for (const child of node.children ?? []) visit(child, callback);
}

export function rehypeBase({ base }) {
  return (tree) => {
    if (!base) return;
    visit(tree, (node) => {
      if (node.type === "raw") {
        node.value = node.value.replace(/\b(href|src)="\/(?!\/)/g, `$1="${base}/`);
        return;
      }
      if (node.type !== "element") return;
      for (const attribute of ["href", "src"]) {
        const value = node.properties?.[attribute];
        if (typeof value === "string" && value.startsWith("/") && !value.startsWith("//")) {
          node.properties[attribute] = base + value;
        }
      }
    });
  };
}

const KINDS = { NOTE: "Note", TIP: "Tip", WARNING: "Warning" };

export function rehypeCallouts() {
  return (tree) => {
    visit(tree, (node) => {
      if (node.type !== "element" || node.tagName !== "blockquote") return;
      const paragraph = node.children.find((child) => child.type === "element");
      const first = paragraph?.children?.[0];
      if (paragraph?.tagName !== "p" || first?.type !== "text") return;
      const match = /^\[!(NOTE|TIP|WARNING)\]\s*/.exec(first.value);
      if (!match) return;
      first.value = first.value.slice(match[0].length);
      const kind = match[1].toLowerCase();
      node.tagName = "aside";
      node.properties = { className: ["callout", `callout-${kind}`] };
      node.children.unshift({
        type: "element",
        tagName: "p",
        properties: { className: ["callout-title"] },
        children: [{ type: "text", value: KINDS[match[1]] }],
      });
    });
  };
}

export function rehypeTables() {
  return (tree) => {
    visit(tree, (node) => {
      if (node.properties?.className?.includes("table-scroll")) return;
      node.children = node.children?.map((child) =>
        child.type === "element" && child.tagName === "table"
          ? { type: "element", tagName: "div", properties: { className: ["table-scroll"] }, children: [child] }
          : child,
      );
    });
  };
}
