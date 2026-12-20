/**
 * Splits agent stdout, which Core delivers in chunks of any size, into the
 * newline-delimited JSON-RPC messages ACP uses. No line length limit: a
 * message carrying a large diff arrives across many chunks and is kept whole.
 */
export class LineSplitter {
  private buffer = "";

  /** Adds a chunk and returns every complete line in it (without `\n` or `\r`). */
  feed(chunk: string): string[] {
    this.buffer += chunk;
    const lines: string[] = [];
    let start = 0;
    for (let at = this.buffer.indexOf("\n"); at !== -1; at = this.buffer.indexOf("\n", start)) {
      const line = this.buffer.slice(start, at).replace(/\r$/, "");
      if (line.trim()) lines.push(line);
      start = at + 1;
    }
    this.buffer = this.buffer.slice(start);
    return lines;
  }

  /** What is left without a newline yet. */
  get pending(): string {
    return this.buffer;
  }
}
