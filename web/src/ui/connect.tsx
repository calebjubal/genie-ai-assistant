"use client";
/** Connecting Claude, Cursor or another assistant to the MCP server (M3), and cutting them all off again. */
import { useState } from "react";
import { openDialog } from "./dialog";
import { messageOf, request } from "./request";

function Copy({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }, console.warn);
  return (
    <div className="copy">
      <span>{label}</span>
      <pre tabIndex={0}>{text}</pre>
      <button type="button" aria-label={`Copy: ${label}`} onClick={copy}>
        {copied ? "✓ Copied" : "Copy"}
      </button>
    </div>
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const run = (action: () => Promise<string | null>) =>
    action().then(setMessage, (error) => setMessage(messageOf(error)));
  const url = `${location.origin}/mcp`;
  const header = `Bearer ${token ?? "<token>"}`;
  const isLocal = /^(localhost|127\.0\.0\.1|.*\.localhost)$/.test(location.hostname);
  return (
    <dialog ref={openDialog} onClose={onClose} aria-labelledby="connect-title" className="connect">
      <h2 id="connect-title">Order from Claude, Cursor or any assistant</h2>
      <p className="quiet">
        They use the same cart, diet and allergies as Genie. Twiggy refuses their order unless they checked a fresh
        summary first.
      </p>

      <h3>1. Create a token</h3>
      {token ? (
        <Copy label="Your token, shown only once. Whoever has it can order as you." text={token} />
      ) : (
        <button
          className="primary"
          onClick={() =>
            run(async () => {
              setToken((await request<{ token: string }>("/api/tokens", "POST")).token);
              return null;
            })
          }
        >
          Create a token
        </button>
      )}

      <h3>2. Add Twiggy to your assistant</h3>
      <details>
        <summary>Claude</summary>
        <ol className="plain">
          <li>Open Settings, then Connectors, then “Add custom connector”.</li>
          <li>Paste the address below.</li>
          <li>Choose “API key”, sent as “Authorization: Bearer”, and paste the token.</li>
        </ol>
        {isLocal && (
          <p className="note">
            Claude reaches connectors over the internet, so it cannot use this address on your own computer. Use the
            published site.
          </p>
        )}
        <Copy label="Address" text={url} />
      </details>
      <details>
        <summary>Cursor and others</summary>
        <Copy
          label="Settings for mcp.json"
          text={JSON.stringify(
            { mcpServers: { twiggy: { type: "http", url, headers: { Authorization: header } } } },
            null,
            2,
          )}
        />
      </details>
      <details>
        <summary>Claude Code</summary>
        <Copy
          label="Command"
          text={`claude mcp add --transport http twiggy ${url} --header "Authorization: ${header}"`}
        />
      </details>

      {message && (
        <p role="status" className="note">
          {message}
        </p>
      )}
      <div className="buttons end-of-form">
        <button
          className="danger"
          onClick={() =>
            run(async () => {
              const { revoked } = await request<{ revoked: number }>("/api/tokens", "DELETE");
              setToken(null);
              return revoked ? `Disconnected ${revoked}. You are still logged in.` : "Nothing was connected.";
            })
          }
        >
          Disconnect all
        </button>
        <button onClick={onClose}>Done</button>
      </div>
    </dialog>
  );
}
