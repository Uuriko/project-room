import { markdownHtml } from "../../../src/conversation.js";
import { escapeHtml } from "../../../src/html-escape.js";
import "./result-view.css";

export function MarkdownResult({ body }: { readonly body: string }) {
  // Room's formatter consumes escaped text. Restore only its literal code delimiter.
  const escaped = escapeHtml(body.replace(/\u0000/g, "")).replace(/&#96;/g, "`");
  const html = markdownHtml(escaped).replace(/<code class="md-fence"[^>]*>[\s\S]*?<\/code>|^(#{1,6})[ \t]+(.+)$/gm,
    (match, marker: string | undefined, title: string) => {
      if (!marker) return match;
      const level = Math.min(marker.length + 1, 6);
      return "<h" + level + ">" + title + "</h" + level + ">";
    });
  return <section className="result-markdown" aria-label="Markdown result"
    dangerouslySetInnerHTML={{ __html: html }} />;
}
