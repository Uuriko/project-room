import { readFile } from "node:fs/promises";

const assets = new URL("./chat-first-ui/dist/", import.meta.url);

// Serve only the compiled static candidate in these loopback browser tests.
// Account and Room API traffic stays on the actual Room server.
export async function mountCandidateAssets(page, origin) {
  const prefix = `${origin}/candidate/`;
  await page.route(`${prefix}**`, async route => {
    const path = new URL(route.request().url()).pathname.slice("/candidate/".length);
    if (!path) return route.fulfill({ contentType: "text/html", body: await readFile(new URL("index.html", assets)) });
    if (!/^assets\/[A-Za-z0-9_-]+\.(?:js|css)$/.test(path)) return route.abort();
    return route.fulfill({ contentType: path.endsWith(".js") ? "application/javascript" : "text/css",
      body: await readFile(new URL(path, assets)) });
  });
  return prefix;
}
