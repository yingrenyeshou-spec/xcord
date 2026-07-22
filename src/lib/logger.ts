type LogMeta = Record<string, unknown>;

function write(level: "error" | "warn" | "info", message: string, meta?: LogMeta) {
  const payload = meta ? ` ${JSON.stringify(meta)}` : "";
  const line = `[${level}] ${message}${payload}`;
  if (level === "error") process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const logger = {
  error(message: string, meta?: LogMeta) {
    write("error", message, meta);
  },
  warn(message: string, meta?: LogMeta) {
    write("warn", message, meta);
  },
  info(message: string, meta?: LogMeta) {
    write("info", message, meta);
  },
};
