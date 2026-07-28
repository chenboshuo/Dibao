/**
 * Issue 0009: Private network fetch error — end-to-end proof
 *
 * Proves that the app blocks localhost/private-network targets by starting
 * a real HTTP server on a random port and trying to fetch from it through
 * controlledFetchText().  The error chain (ControlledFetchError → API error
 * → userMessageForError) is then verified.
 */
import { createServer, type AddressInfo } from "node:http";
import { describe, expect, it } from "vitest";
import { ControlledFetchError, controlledFetchText } from "./controlled-fetch.js";
// The frontend error formatter is a pure function — no JSX dependency.
import { ApiRequestError, userMessageForError } from "../../web/src/api.js";

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Test Feed</title>
    <link>http://example.com</link>
    <description>A test RSS feed served from localhost</description>
    <item>
      <title>Test Article</title>
      <link>http://example.com/article-1</link>
      <description>Test description</description>
    </item>
  </channel>
</rss>`;

/**
 * Start a plain HTTP server on a random port, serve rss.xml on GET /, and
 * return { server, port, url } for the caller to tear down.
 */
async function startRssServer(): Promise<{
  server: ReturnType<typeof createServer>;
  port: number;
  url: string;
}> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/rss+xml" });
    res.end(RSS_XML);
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve());
    server.once("error", reject);
  });

  const port = (server.address() as AddressInfo).port;
  return { server, port, url: `http://127.0.0.1:${port}/rss.xml` };
}

describe("userMessageForError() drops details.cause", () => {
  it("blocks real localhost feed (expected — controlledFetchText works)", async () => {
    const { server, url } = await startRssServer();
    try {
      const result = controlledFetchText(url, {
        // Use real fetch, *not* a mock — we want to prove a real server
        // running on localhost gets blocked.
        maxBytes: 1024 * 1024
      });

      await expect(result).rejects.toThrow(ControlledFetchError);
      await expect(result).rejects.toMatchObject({
        code: "FETCH_PRIVATE_TARGET"
      } satisfies Partial<ControlledFetchError>);
    } finally {
      server.close();
    }
  });

  it("allows localhost feed with allowPrivateNetwork=true (expected — toggle works)", async () => {
    const { server, url } = await startRssServer();
    try {
      const result = await controlledFetchText(url, {
        allowPrivateNetwork: true,
        maxBytes: 1024 * 1024
      });

      expect(result.body).toContain("<rss");
      expect(result.body).toContain("Test Feed");
    } finally {
      server.close();
    }
  });

  it("drops details.cause from userMessageForError output — THE BUG", () => {
    // Simulate what the server API layer does when it catches a
    // ControlledFetchError w/ FETCH_PRIVATE_TARGET:
    //   sendApiError(reply, 502, "PROVIDER_ERROR", msg, { cause: … })
    const error = new ApiRequestError(
      502,
      "PROVIDER_ERROR",
      "Fetch failed for feed: http://127.0.0.1:9999/rss.xml",
      {
        cause:
          "Attempted to fetch a private network resource without explicit permission. " +
          'Enable "Allow private-network feeds" in Settings, or set DIBAO_FETCH_ALLOW_PRIVATE=true.'
      },
      true
    );

    // The en-US dictionary for api errors
    const messages = {
      requestFailed: "Request failed, please try again later.",
      requestTimeout: "Request timed out.",
      databaseBusy: "System is busy, please try again later.",
      httpError: (status: number) => `Request failed (HTTP ${status}).`
    };

    const result = userMessageForError(error, messages);

    // The message MUST include both the original error AND the cause detail
    expect(result).toContain("private network");
    expect(result).toContain("DIBAO_FETCH_ALLOW_PRIVATE");
    expect(result).not.toContain("(HTTP 502)"); // not the httpError fallback
  });
});
