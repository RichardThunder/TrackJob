import { Buffer } from "node:buffer";
import { requireInput } from "./actions.mjs";

export function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export function bindStdio(
  handleMessage,
  {
    input = process.stdin,
    output = process.stdout,
    maxMessageBytes = 4 * 1024 * 1024,
  } = {},
) {
  requireInput(
    Number.isSafeInteger(maxMessageBytes) &&
      maxMessageBytes > 0 &&
      maxMessageBytes <= 2147483647,
    "Invalid maxMessageBytes",
  );

  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let wake = Promise.withResolvers();
  let ending = input.readableEnded || input.destroyed;
  let stopping = false;
  let failure;
  let tail = Promise.resolve();
  const pending = new Set();
  const byteLimitWithCR = maxMessageBytes + 1;
  let buffer = Buffer.alloc(0);
  let size = 0;
  let oversize = false;

  function stop(error) {
    if (stopping) return;
    failure = error;
    stopping = true;
    wake.resolve();
  }

  async function waitForChange() {
    await wake.promise;
    wake = Promise.withResolvers();
  }

  function onReadable() {
    wake.resolve();
  }
  function onEnd() {
    ending = true;
    wake.resolve();
  }
  function onOutputClose() {
    stop(new Error("MCP output closed"));
  }

  input.on("readable", onReadable);
  input.on("end", onEnd);
  input.on("close", onEnd);
  input.on("error", stop);
  output.on("close", onOutputClose);
  output.on("error", stop);
  if (output.destroyed || output.writableEnded) onOutputClose();

  // Keep one writer so concurrent requests cannot interleave frames. Waiting
  // for the callback also propagates backpressure to the input reader.
  function write(response) {
    if (response === null || stopping) return;
    tail = tail.then(() => {
      if (stopping) return;
      return new Promise((resolve) => {
        try {
          output.write(JSON.stringify(response) + "\n", (error) => {
            if (error) stop(error);
            resolve();
          });
        } catch (error) {
          stop(error);
          resolve();
        }
      });
    });
    return tail;
  }

  async function dispatch(line, tooLarge) {
    if (tooLarge)
      return write(rpcError(null, -32600, "Message exceeds maxMessageBytes"));
    let message;
    try {
      const text = decoder.decode(line);
      if (/^[ \t\r]*$/.test(text)) return;
      message = JSON.parse(text);
    } catch {
      return write(rpcError(null, -32700, "Parse error"));
    }
    return write(await handleMessage(message));
  }

  // A slow operation should not block a ping or a dialog response. Cap the
  // number of outstanding frames so large input cannot queue unlimited work.
  async function enqueue(line, tooLarge) {
    while (!stopping && pending.size >= 32) await waitForChange();
    if (stopping) return;
    const request = dispatch(line, tooLarge).catch(stop);
    pending.add(request);
    void request.then(() => {
      pending.delete(request);
      wake.resolve();
    });
  }

  function append(part) {
    if (oversize || part.length === 0) return;
    const needed = size + part.length;
    if (needed > byteLimitWithCR) {
      oversize = true;
      size = 0;
      return;
    }
    if (needed > buffer.length) {
      const capacity = Math.min(
        byteLimitWithCR,
        Math.max(4096, needed, buffer.length * 2),
      );
      const expanded = Buffer.allocUnsafe(capacity);
      buffer.copy(expanded, 0, 0, size);
      buffer = expanded;
    }
    part.copy(buffer, size);
    size = needed;
  }

  async function flushLine() {
    const length = size > 0 && buffer[size - 1] === 13 ? size - 1 : size;
    const tooLarge = oversize || length > maxMessageBytes;
    // dispatch decodes synchronously before the reader reuses the buffer.
    await enqueue(buffer.subarray(0, length), tooLarge);
    size = 0;
    oversize = false;
  }

  async function read() {
    try {
      while (!stopping) {
        const data = input.read();
        if (data === null) {
          if (ending) break;
          await waitForChange();
          continue;
        }
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
        let offset = 0;
        while (offset < chunk.length && !stopping) {
          const newline = chunk.indexOf(10, offset);
          if (newline === -1) {
            append(chunk.subarray(offset));
            break;
          }
          append(chunk.subarray(offset, newline));
          offset = newline + 1;
          await flushLine();
        }
      }
      if (!stopping && (size || oversize)) await flushLine();
      while (!stopping && pending.size > 0) await waitForChange();
      if (failure) throw failure;
    } finally {
      input.off("readable", onReadable);
      input.off("end", onEnd);
      input.off("close", onEnd);
      input.off("error", stop);
      output.off("close", onOutputClose);
      // A failed write can emit an error after invoking its callback.
      const releaseOutput = () => output.off("error", stop);
      if (output.writableLength > 0 && !output.destroyed)
        void tail.then(releaseOutput);
      else setImmediate(releaseOutput);
      input.pause();
    }
  }

  const closed = read();
  return {
    closed,
    close() {
      stop();
      return closed;
    },
  };
}
