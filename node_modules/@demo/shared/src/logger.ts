export type LogLevel = "info" | "warn" | "error";

export interface StructuredLogger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export function createLogger(component: string): StructuredLogger {
  return {
    info(event, fields) {
      writeLog("info", component, event, fields);
    },

    warn(event, fields) {
      writeLog("warn", component, event, fields);
    },

    error(event, fields) {
      writeLog("error", component, event, fields);
    }
  };
}

function writeLog(
  level: LogLevel,
  component: string,
  event: string,
  fields: Record<string, unknown> = {}
) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    component,
    event,
    ...fields
  });

  if (level === "error") {
    console.error(line);
    return;
  }

  console.log(line);
}
