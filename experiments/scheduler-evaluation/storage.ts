import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { encode } from "./protocol.ts";

export function read<T>(path: string): T {
  const bytes = readFileSync(path);
  return JSON.parse((path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString()) as T;
}

export function commit(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const text = encode(data) + "\n";
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, path.endsWith(".gz") ? gzipSync(text) : text);
  renameSync(temporary, path);
}

export function runOnce<T extends { key: string; fingerprint: string }>(path: string,
  key: string, fingerprint: string, calculate: () => T): T {
  if (existsSync(path)) {
    const result = read<T>(path);
    if (result.key !== key || result.fingerprint !== fingerprint) throw new Error(`Incompatible checkpoint: ${path}`);
    return result;
  }
  const result = calculate();
  if (result.key !== key || result.fingerprint !== fingerprint) throw new Error("Invalid new checkpoint");
  commit(path, result);
  return result;
}
