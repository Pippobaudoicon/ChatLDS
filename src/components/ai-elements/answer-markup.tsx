// What an answer's Markdown may render. Apart from message.tsx so a test can load it.

import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";
import type { DiagramPlugin, Streamdown } from "streamdown";

// Mermaid fetches images itself (an `@{ img: … }` node, an HTML tag in a label, CSS in the
// diagram's config): such a diagram is not drawn. A list of the known forms, not a full block.
export function withoutImageShapes(plugin: DiagramPlugin): DiagramPlugin {
  return {
    ...plugin,
    getMermaid: (config) => {
      const mermaid = plugin.getMermaid(config);
      return {
        ...mermaid,
        render: (id, source) =>
          /@\{|@import|url\(|<(?:img|image|picture|video|audio|input)\b/i.test(source)
            ? Promise.reject(new Error("Diagrams that load images are not supported"))
            : mermaid.render(id, source),
      };
    },
  };
}

export const streamdownComponents: NonNullable<ComponentProps<typeof Streamdown>["components"]> = {
  // Answers load no images: the address in the text would be fetched as soon as it is shown.
  img: ({ alt }) => alt || null,
  source: () => null,
  a: ({ href, children, ...props }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      {...props}
      className={cn("underline underline-offset-2 hover:opacity-80", props.className)}
    >
      {children}
    </a>
  ),
};
